#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'fs-extra';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { Command } from 'commander';
import { createConfig, runProbe } from '../probe/extractor.js';
import { waitForMeasurementProtocol } from '../probe/protocol.js';
import { computeGBP, computeGBPEm, computeKTFwin, computeRCI, computeTCA, type PageNodeMetric } from './metrics.js';
import { evaluateV3 } from './v3-adapter.js';
import type { EvaluationReportV3 } from './metrics-v3.js';
import { candidateProbeSettings, referenceEnvironment } from './protocol.js';
import { buildFontScaffold } from '../compiler/font-scaffold.js';
import type { STDIRSpec } from '../dsl/types.js';
import type { ProbeOutput } from '../probe/types.js';

const PORT = process.env.EVAL_PORT ? Number.parseInt(process.env.EVAL_PORT, 10) : 4180 + (process.pid % 97);
const BASE = `http://localhost:${PORT}`;
const PLAYGROUND = process.env.EVAL_PLAYGROUND && process.env.EVAL_PLAYGROUND.length > 0
  ? process.env.EVAL_PLAYGROUND
  : 'playground';
const OUT_DIR = process.env.EVAL_OUT_DIR && process.env.EVAL_OUT_DIR.length > 0
  ? process.env.EVAL_OUT_DIR
  : 'runs/eval';
const SWEEP_HEIGHTS = [700, 1100];
// Fase 4.6: responsive width sweep (the pre-4.6 RCI only varied viewport height).
const SWEEP_WIDTHS = [390, 768, 1024];

interface CliOptions {
  variants?: string;
  denseStep?: number;
  refDir?: string;
  specRefDir?: string;
  suffix?: string;
  fontMode?: string;
  textWidthsOnly?: boolean;
  genericCensus?: boolean;
}

async function waitForServer(url: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`preview server did not start at ${url}`);
}

function run(command: string, args: string[], options: { cwd?: string } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: 'ignore' });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))));
    child.on('error', reject);
  });
}

async function collectPageMetrics(page: Page): Promise<PageNodeMetric[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-node]')).map((el) => {
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        id: el.getAttribute('data-node') ?? '',
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        fontSize: Number.parseFloat(cs.fontSize) || 0,
        hasText: ((el as HTMLElement).innerText || '').trim().length > 0,
      };
    }),
  );
}

/**
 * Candidate-side glyph-run widths keyed by `"<fontSizePx>|<text>"` (Fase 4.5,
 * Tahap 5). The key convention MUST stay in sync with
 * `scripts/sweep-fonts-91.mjs` (`measureTextWidths`): direct text nodes only,
 * whitespace-collapsed, <=160 chars, integer font size prefix.
 */
async function collectTextWidths(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const MAX_KEYS = 400;
    const MAX_TEXT = 160;
    const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();
    const collected = new Map<string, number[]>();

    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const direct = Array.from(el.childNodes).filter(
        (node) => node.nodeType === 3 && node.nodeValue && node.nodeValue.trim().length > 0,
      );
      if (direct.length === 0) continue;
      const text = normalize(direct.map((node) => node.nodeValue ?? '').join(''));
      if (text.length < 2 || text.length > MAX_TEXT) continue;
      const cs = getComputedStyle(el);
      const fontSize = Number.parseFloat(cs.fontSize) || 0;
      if (fontSize <= 0) continue;
      try {
        const range = document.createRange();
        range.setStartBefore(direct[0]!);
        range.setEndAfter(direct[direct.length - 1]!);
        const rect = range.getBoundingClientRect();
        if (!rect || rect.width <= 0) continue;
        // Single-line runs only: wrapped text measures its union box (layout
        // artifact), which is not comparable across pages for GBP.
        const lineHeight = Number.parseFloat(cs.lineHeight) || fontSize * 1.2;
        const lines = lineHeight > 0 ? Math.round((rect.height + 1) / lineHeight) : 1;
        if (lines > 1) continue;
        const key = `${Math.round(fontSize)}|${text}`;
        const bucket = collected.get(key) ?? [];
        bucket.push(Math.round(rect.width * 100) / 100);
        collected.set(key, bucket);
      } catch {
        /* detached nodes are skipped */
      }
      if (collected.size >= MAX_KEYS) break;
    }

    const out: Record<string, number> = {};
    for (const [key, widths] of collected) {
      const sorted = [...widths].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 1
        ? sorted[middle]!
        : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
      out[key] = Math.round(median * 100) / 100;
    }
    return out;
  });
}

/**
 * Text-overflow (clipping) census over the generated text boxes. `selector`
 * is `[data-node]` for instrumented (pipeline) pages; the direct-baseline arm
 * has no instrumentation, so its census scans all text-bearing elements -
 * otherwise it would report a vacuous 0/0 and look better than it is.
 */
async function collectTextOverflow(page: Page, selector: string): Promise<{ textNodes: number; overflowing: number }> {
  return page.evaluate((querySelector: string) => {
    let textNodes = 0;
    let overflowing = 0;
    for (const el of Array.from(document.querySelectorAll(querySelector))) {
      const inner = ((el as HTMLElement).innerText ?? '').trim();
      if (inner.length === 0) continue;
      textNodes += 1;
      if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 4) overflowing += 1;
    }
    return { textNodes, overflowing };
  }, selector);
}

/**
 * Generic element census for uninstrumented candidate pages (direct baseline):
 * every visible box >= 8x8 px. Used only for the horizontal-spill census; the
 * id-dependent order metric (RCI) is not scored for such pages.
 */
async function collectGenericNodes(page: Page): Promise<PageNodeMetric[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('body *')).map((el, index) => {
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        id: `gen_${index}`,
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        fontSize: Number.parseFloat(cs.fontSize) || 0,
        hasText: ((el as HTMLElement).innerText || '').trim().length > 0,
      };
    }).filter((node) => node.width >= 8 && node.height >= 8),
  );
}

async function readReferenceTextWidths(refDir: string, slug: string): Promise<Record<string, number>> {
  const manifestPath = path.join(refDir, slug, 'assets', 'manifest.json');
  if (!(await fs.pathExists(manifestPath))) return {};
  try {
    const manifest = (await fs.readJson(manifestPath)) as { textWidths?: Record<string, number> };
    return manifest.textWidths ?? {};
  } catch {
    return {};
  }
}

async function writeCandidateTextWidths(
  slug: string,
  textWidths: Record<string, number>,
  candidateDir: string,
  viewport: [number, number],
): Promise<void> {
  const manifestPath = path.join(candidateDir, 'assets', 'manifest.json');
  const existing = (await fs.pathExists(manifestPath))
    ? ((await fs.readJson(manifestPath)) as Record<string, unknown>)
    : {};
  await fs.ensureDir(path.dirname(manifestPath));
  await fs.writeJson(
    manifestPath,
    {
      ...existing,
      generatedAt: new Date().toISOString(),
      source: 'eval-candidate',
      textWidths,
      textWidthsMeta: { measuredAt: new Date().toISOString(), viewport },
    },
    { spaces: 2 },
  );
}

interface VariantReport {
  slug: string;
  ktfWin: number;
  ktfPivots: number;
  fidelityV3: number;
  dtwCostV3: number;
  eprV3: number;
  dtwExceededV3: boolean;
  /** Raw id-collision values, recorded only for uninstrumented candidates (upper bounds). */
  ktfWinRaw?: number;
  fidelityV3Raw?: number;
  rci: number;
  rciWidths?: number;
  instrumented?: boolean;
  census?: string;
  overflowByWidth?: Record<string, { nodes: number; bad: number; rate: number; instrumented?: boolean }>;
  tca: { scaleRange: number; asymmetry: number; pass: boolean };
  candidateDocHeight: number;
  referenceDocHeight: number;
  fonts?: number;
  fontsFallback?: number;
  fontMode?: string;
  gbp?: number;
  gbpSamples?: number;
  gbpMatches?: number;
  gbpCoverage?: number;
  gbpMeanAbsErrPx?: number;
  gbpWorst?: Array<{ text: string; reference: number; rendered: number; score: number }>;
  gbpEm?: number;
  gbpEmSamples?: number;
  gbpEmMatches?: number;
  gbpEmCoverage?: number;
  gbpEmWorst?: Array<{ text: string; referenceEm: number; renderedEm: number; score: number }>;
  gbpAll?: number;
  gbpAllSamples?: number;
  gbpEmAll?: number;
  gbpEmAllSamples?: number;
  textNodes?: number;
  textOverflowNodes?: number;
  textOverflowRate?: number;
  /** P0: status kesetaraan kondisi pengukuran referensi ↔ kandidat. */
  contextStatus?: string;
  contextMismatches?: string[];
  /** P1/P3: ringkasan observabilitas (textAlign, data-node, kanal horizontal). */
  textAlignCoverage?: number;
  dataNodesDom?: number;
  dataNodesTraced?: number;
  horizontalStatus?: string;
  missingPrimary?: number;
  /** Pilar 4: pelanggaran diagnostik evaluator (untuk loop kritik LLM). */
  v3Violations?: Array<{ type: string; target: string; severity: string }>;
  /** Pilar 4: bukti visual multi-fase (scroll 0/400/1000) untuk kritik multimodal. */
  phaseProofs?: string[];
  errors: string[];
}

async function evaluateVariant(
  slug: string,
  denseStep: number,
  refDir: string,
  suffix: string,
  fontMode: 'on' | 'off',
  textWidthsOnly: boolean,
  specRefDir: string,
  genericCensus: boolean,
): Promise<VariantReport> {
  const errors: string[] = [];
  const reference: ProbeOutput = await fs.readJson(path.join(refDir, slug, 'trace.json'));
  // P0: kandidat diukur pada kondisi referensi (viewport, gutter scrollbar,
  // DPR, UA, locale, skema warna) — bukan 1440×900 tetap.
  const refEnv = referenceEnvironment(reference);
  const probeSettings = candidateProbeSettings(refEnv);
  const viewport = probeSettings.viewport ?? { width: 1440, height: 900 };

  await fs.remove(path.join(PLAYGROUND, 'dist'));
  const componentDir = path.join('src/generated', `${slug}${suffix}`);
  await fs.copyFile(
    path.join(componentDir, 'GeneratedPage.tsx'),
    path.join(PLAYGROUND, 'src', 'GeneratedPage.tsx'),
  );
  // C5: payload kinetika dipisah ke kinetics.json — tanpa menyalinnya build
  // kandidat gagal ("Could not resolve ./kinetics.json") dan tidak ada arm
  // evaluator yang bisa berjalan pada komponen ST-DIR modern.
  const kineticsFile = path.join(componentDir, 'kinetics.json');
  if (await fs.pathExists(kineticsFile)) {
    await fs.copyFile(kineticsFile, path.join(PLAYGROUND, 'src', 'kinetics.json'));
  } else {
    await fs.remove(path.join(PLAYGROUND, 'src', 'kinetics.json'));
  }

  const specFile = suffix.endsWith('llm') ? 'stdir-llm.json' : 'stdir.json';
  const specPath = path.join(specRefDir, slug, specFile);
  const specExists = await fs.pathExists(specPath);
  const scaffold = fontMode === 'off' || !specExists
    ? { css: '', fontCount: 0, fallbackCount: 0, families: [] as string[], files: [] as string[] }
    : await buildFontScaffold({
        spec: (await fs.readJson(specPath)) as STDIRSpec,
        slugDir: path.join(refDir, slug),
        publicDir: path.join(PLAYGROUND, 'public', 'fonts'),
        clean: true,
      });
  await fs.writeFile(
    path.join(PLAYGROUND, 'src', 'fonts.css'),
    scaffold.css.length > 0 ? scaffold.css : '/* no captured fonts for this variant */\n',
  );
  await run('npm', ['run', 'build'], { cwd: PLAYGROUND });

  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: PLAYGROUND,
    stdio: 'ignore',
  });

  try {
    await waitForServer(BASE);

    let candidate: Awaited<ReturnType<typeof runProbe>> | null = null;
    // Per-arm candidate directory: det/llm and font-on/off arms must never
    // overwrite each other's candidate traces (GBP recomputation depends on it).
    const candidateDir = path.join(OUT_DIR, slug, `candidate${suffix}${fontMode === 'off' ? '-nofonts' : ''}`);
    if (!textWidthsOnly) {
      candidate = await runProbe(
        createConfig({
          url: BASE,
          outDir: candidateDir,
          captureScreenshots: false,
          denseScan: true,
          denseStepPx: denseStep,
          denseSettleMs: 60,
          // Paritas budget node dengan referensi: tanpa ini pruner kandidat
          // (default 40) membuang simpul heuristik yang justru dinilai. Simpul
          // data-node selalu dipertahankan terlepas dari budget ini.
          maxElements: Math.max(200, (reference.metadata.elementCount ?? 40) + 60),
          ...probeSettings,
          // P3: stimulus horizontal yang sama dengan scrubH referensi.
          hpass: true,
          hStepPx: 25,
        }),
      );
    }

    const browser = await chromium.launch({
      headless: true,
      args: probeSettings.showScrollbars ? [] : ['--hide-scrollbars'],
      ...(probeSettings.showScrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}),
    });
    const page = await browser.newPage({
      viewport,
      deviceScaleFactor: probeSettings.deviceScaleFactor ?? 1,
      ...(probeSettings.userAgent ? { userAgent: probeSettings.userAgent } : {}),
      ...(probeSettings.locale ? { locale: probeSettings.locale } : {}),
      colorScheme: probeSettings.colorScheme ?? 'light',
      reducedMotion: probeSettings.reducedMotion ?? 'no-preference',
    });
    // esbuild keepNames emits __name(...) inside evaluated functions; provide the
    // same shim the probe installs, or page.evaluate throws ReferenceError.
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
    // P0: protokol tunggu yang sama dengan probe (font + predikat media), bukan
    // 'networkidle' — stream HLS terus mengambil segmen sehingga networkidle
    // tak pernah tercapai dan varian gagal secara acak.
    await page.goto(BASE, { waitUntil: 'load', timeout: 30000 });
    await waitForMeasurementProtocol(page, { mediaTimeoutMs: 8000 });
    await page.waitForTimeout(600);
    // Instrumentation check: pipeline pages emit data-node; the direct baseline
    // does not. Determines which metrics are meaningful for this candidate.
    const instrumented = await page.evaluate(() => document.querySelectorAll('[data-node]').length > 0);

    let rci = { score: 0, samples: 0, hits: 0 };
    let rciWidths: number | undefined;
    let overflowByWidth: Record<string, { nodes: number; bad: number; rate: number; instrumented?: boolean }> | undefined;
    let tca = { scaleRange: 0, asymmetry: 0, pass: false };
    if (!textWidthsOnly) {
      const baseline = await collectPageMetrics(page);
      const sweeps: Array<{ height: number; nodes: PageNodeMetric[]; viewportWidth: number }> = [];
      for (const height of SWEEP_HEIGHTS) {
        await page.setViewportSize({ width: viewport.width, height });
        await page.waitForTimeout(500);
        sweeps.push({ height, nodes: await collectPageMetrics(page), viewportWidth: viewport.width });
      }
      await page.setViewportSize(viewport);
      await page.waitForTimeout(400);
      rci = computeRCI(baseline, sweeps);
      const tcaMetric = computeTCA(baseline, viewport.width);
      tca = { scaleRange: tcaMetric.scaleRange, asymmetry: tcaMetric.asymmetry, pass: tcaMetric.score === 1 };

      // Fase 4.6: mobile/tablet/desktop width sweep. `rciWidths` reuses the
      // order-invariance + horizontal-overflow definition of computeRCI;
      // `overflowByWidth` reports the raw horizontal spill per breakpoint.
      const widthSweeps: Array<{ height: number; nodes: PageNodeMetric[]; viewportWidth: number }> = [];
      overflowByWidth = {};
      for (const width of SWEEP_WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(500);
        const nodes = await collectPageMetrics(page);
        widthSweeps.push({ height: 900, nodes, viewportWidth: width });
        const spillNodes = instrumented && !genericCensus ? nodes : await collectGenericNodes(page);
        const bad = spillNodes.filter((node) => node.x + node.width > width + 2 || node.x < -2).length;
        overflowByWidth[String(width)] = {
          nodes: spillNodes.length,
          bad,
          rate: spillNodes.length === 0 ? 0 : Math.round((bad / spillNodes.length) * 1000) / 1000,
          instrumented: instrumented && !genericCensus,
        };
      }
      rciWidths = Math.round(computeRCI(baseline, widthSweeps).score * 1000) / 1000;
      await page.setViewportSize(viewport);
      await page.waitForTimeout(400);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);

      // Fase 4.6: an uninstrumented candidate (e.g. the direct-to-JSX baseline,
      // which never emits `data-node`) cannot be scored on order by vacuous
      // truth - zero observed structure against a moving reference is a 0.
      if (baseline.length === 0) {
        rci = { score: 0, samples: 0, hits: 0 };
        rciWidths = 0;
        tca = { scaleRange: 0, asymmetry: 0, pass: false };
      }
    }

    let candidateTextWidths: Record<string, number> = {};
    try {
      candidateTextWidths = await collectTextWidths(page);
    } catch (error) {
      errors.push(`textWidths: ${error instanceof Error ? error.message : String(error)}`);
    }
    const overflow = await collectTextOverflow(page, instrumented && !genericCensus ? '[data-node]' : 'body *').catch(() => ({ textNodes: 0, overflowing: 0 }));
    if (!instrumented) {
      errors.push('candidate is uninstrumented (no data-node): KTFwin/KVF/RCI/TCA scored 0; text overflow measured on a generic census');
    }
    const candidateDocHeight = textWidthsOnly
      ? await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0)
      : (candidate?.metadata.totalScrollHeight ?? 0);

    // Pilar 4: bukti visual multi-fase (Frame 0 / 400 px / 1000 px) supaya loop
    // kritik LLM dapat "melihat" reveal yang membeku, header yang meluncur, dan
    // layer media bertumpuk, bukan hanya membaca JSON yang sudah dipangkas.
    const phaseProofs: string[] = [];
    try {
      const proofDir = path.join(OUT_DIR, slug, 'proof');
      await fs.ensureDir(proofDir);
      for (const phase of [0, 400, 1000]) {
        await page.evaluate((y) => window.scrollTo(0, y), phase);
        await page.waitForTimeout(450);
        const file = path.join(proofDir, `generated_scroll_${phase}${suffix || ''}.png`);
        await page.screenshot({ path: file });
        phaseProofs.push(file);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    } catch (error) {
      errors.push(`phaseProofs: ${error instanceof Error ? error.message : String(error)}`);
    }

    await browser.close();

    await writeCandidateTextWidths(slug, candidateTextWidths, candidateDir, [viewport.width, viewport.height]);

    const referenceTextWidths = await readReferenceTextWidths(refDir, slug);
    // GBP (primary) is evaluated on the texts the pipeline actually models, i.e.
    // texts present in the pruned trace; GBPAll keeps the full-page reference set
    // for transparency about unmodelled text.
    const traceTexts = new Set(
      reference.elements
        .map((element) => (element.text ?? '').replace(/\s+/g, ' ').trim())
        .filter((text) => text.length > 0),
    );
    // Fase 4.6: the primary set pairs case-insensitively because the reference
    // keys use raw text-node values while the trace/rendered page carry the
    // text-transform-applied case (Chrome innerText).
    const traceTextsFolded = new Set([...traceTexts].map((text) => text.toLowerCase()));
    const traceFilteredWidths: Record<string, number> = {};
    for (const [key, value] of Object.entries(referenceTextWidths)) {
      const separator = key.indexOf('|');
      const text = separator >= 0 ? key.slice(separator + 1) : key;
      if (traceTexts.has(text) || traceTextsFolded.has(text.toLowerCase())) traceFilteredWidths[key] = value;
    }
    const gbp = computeGBP(traceFilteredWidths, candidateTextWidths, { foldCase: true });
    const gbpEm = computeGBPEm(traceFilteredWidths, candidateTextWidths, { foldCase: true });
    const gbpAll = computeGBP(referenceTextWidths, candidateTextWidths, { foldCase: true });
    const gbpEmAll = computeGBPEm(referenceTextWidths, candidateTextWidths, { foldCase: true });

    const ktfRaw = candidate ? computeKTFwin(reference, candidate.denseSamples) : { score: 0, samples: 0, hits: 0 };
    const EMPTY_V3_REPORT: EvaluationReportV3 = {
      fidelity_score: 0,
      topological_evaluation: { epr: 0, total_edges: 0, preserved_edges: 0, broken_count: 0, violations: [] },
      kinematic_evaluation: { dtw_cost: 999, corridor_exceeded: true, violations: [] },
      appearance_evaluation: { color_fidelity: 0, elements_evaluated: 0, violations: [] },
      verdict: 'NO_DATA',
    };
    const v3ReportRaw: EvaluationReportV3 = candidate ? evaluateV3(reference, candidate) : EMPTY_V3_REPORT;
    if (v3ReportRaw.evaluation_context?.status === 'INVALID_EVALUATION_CONTEXT') {
      errors.push(`INVALID_EVALUATION_CONTEXT: ${v3ReportRaw.evaluation_context.mismatches.join(', ')}`);
    }
    
    // Uninstrumented candidates (direct baseline) carry positional ids with no
    // correspondence to the reference element ids; keeping the raw values would
    // grant coincidental credit. Score 0 with reference-side denominators, but
    // record the raw value as an upper bound for transparency.
    const ktf = candidate && !instrumented ? { score: 0, samples: ktfRaw.samples, hits: 0 } : ktfRaw;
    let v3Report = v3ReportRaw;
    if (candidate && !instrumented) {
      v3Report = {
        ...EMPTY_V3_REPORT,
        kinematic_evaluation: { ...EMPTY_V3_REPORT.kinematic_evaluation, dtw_cost: 999, corridor_exceeded: true },
      };
    }
    const v3Violations = [
      ...(v3Report.topological_evaluation?.violations ?? []),
      ...(v3Report.kinematic_evaluation?.violations ?? []),
      ...(v3Report.appearance_evaluation?.violations ?? []),
    ].map((violation) => ({ type: violation.type, target: violation.target, severity: violation.severity }));

    // Pilar 4: laporan v3 mentah + bukti visual = input `stdir-llm --feedback`.
    if (candidate && instrumented) {
      const referenceShots = (() => {
        try {
          const dir = path.join(refDir, slug, 'screenshots');
          return fs.existsSync(dir)
            ? fs.readdirSync(dir).filter((file) => file.endsWith('.png')).sort().slice(0, 6)
                .map((file) => path.join(dir, file))
            : [];
        } catch {
          return [];
        }
      })();
      await fs.writeJson(
        path.join(OUT_DIR, slug, `report-v3${suffix || ''}.json`),
        { ...v3Report, visualDiffImages: phaseProofs, referenceImages: referenceShots },
        { spaces: 2 },
      );
    }

    const report: VariantReport = {
      slug,
      ktfWin: Math.round(ktf.score * 1000) / 1000,
      ktfPivots: ktf.samples,
      fidelityV3: v3Report.fidelity_score,
      dtwCostV3: v3Report.kinematic_evaluation.dtw_cost,
      eprV3: v3Report.topological_evaluation.epr,
      dtwExceededV3: v3Report.kinematic_evaluation.corridor_exceeded,
      ...(instrumented ? {} : { ktfWinRaw: Math.round(ktfRaw.score * 1000) / 1000, fidelityV3Raw: v3ReportRaw.fidelity_score }),
      ...(v3ReportRaw.evaluation_context
        ? {
            contextStatus: v3ReportRaw.evaluation_context.status,
            contextMismatches: v3ReportRaw.evaluation_context.mismatches,
          }
        : {}),
      ...(v3ReportRaw.observability
        ? {
            textAlignCoverage: v3ReportRaw.observability.textAlign.coverage,
            dataNodesDom: v3ReportRaw.observability.dataNodes?.semantic_dom,
            dataNodesTraced: v3ReportRaw.observability.dataNodes?.semantic_traced,
            missingPrimary: v3ReportRaw.observability.missing.filter(
              (entry) => entry.class === 'semantic' || entry.class === 'media-host',
            ).length,
          }
        : {}),
      horizontalStatus: v3ReportRaw.kinematic_evaluation.horizontal?.status,

      rci: Math.round(rci.score * 1000) / 1000,
      rciWidths,
      instrumented,
      census: instrumented && !genericCensus ? 'instrumented' : 'generic',
      overflowByWidth,
      tca,
      candidateDocHeight,
      referenceDocHeight: reference.metadata.totalScrollHeight,
      fonts: scaffold.fontCount,
      fontsFallback: scaffold.fallbackCount,
      fontMode,
      gbp: gbp.score,
      gbpSamples: gbp.samples,
      gbpMatches: gbp.matches,
      gbpCoverage: gbp.coverage,
      gbpMeanAbsErrPx: gbp.meanAbsErrPx,
      gbpWorst: gbp.worst,
      gbpEm: gbpEm.score,
      gbpEmSamples: gbpEm.samples,
      gbpEmMatches: gbpEm.matches,
      gbpEmCoverage: gbpEm.coverage,
      gbpEmWorst: gbpEm.worst,
      gbpAll: gbpAll.score,
      gbpAllSamples: gbpAll.samples,
      gbpEmAll: gbpEmAll.score,
      gbpEmAllSamples: gbpEmAll.samples,
      textNodes: overflow.textNodes,
      textOverflowNodes: overflow.overflowing,
      textOverflowRate: overflow.textNodes === 0
        ? 0
        : Math.round((overflow.overflowing / overflow.textNodes) * 1000) / 1000,
      ...(v3Violations.length > 0 ? { v3Violations } : {}),
      ...(phaseProofs.length > 0 ? { phaseProofs } : {}),
      errors,
    };
    await fs.ensureDir(path.join(OUT_DIR, slug));
    const reportName = `report${suffix || ''}${fontMode === 'off' ? '-nofonts' : ''}.json`;
    await fs.writeJson(path.join(OUT_DIR, slug, reportName), report, { spaces: 2 });
    return report;
  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

const program = new Command()
  .name('eval')
  .description('Fase 4 evaluator: KTF_win, KVF, RCI, TCA, GBP on generated pages vs reference traces')
  .option('--variants <csv>', 'comma separated variant slugs', 'p2-fixture,numa,velour-check')
  .option('--dense-step <px>', 'dense scrub step for candidate probing', (value) => Number.parseInt(value, 10), 100)
  .option('--ref-dir <dir>', 'directory containing reference {slug}/trace.json', 'runs')
  .option('--spec-ref-dir <dir>', 'directory containing {slug}/stdir.json specs for font scaffolding (defaults to --ref-dir)', '')
  .option('--suffix <suffix>', 'component dir suffix under src/generated (e.g. -det, -llm)', '')
  .option('--font-mode <mode>', 'font scaffolding: on (captured @font-face) | off (ablation arm)', 'on')
  .option('--generic-census', 'measure text overflow / spill on a generic element census (comparable across instrumented and uninstrumented candidates)', false)
  .option('--text-widths-only', 'skip kinematic probing: only measure candidate glyph-run widths (GBP ablation)', false);

program.parse(process.argv);
const options = program.opts<CliOptions>();

async function main(): Promise<void> {
  const variants = (options.variants ?? 'p2-fixture,numa,velour-check')
    .split(',')
    .map((slug) => slug.trim())
    .filter(Boolean);
  const denseStep = typeof options.denseStep === 'number' && Number.isFinite(options.denseStep) ? options.denseStep : 100;
  const refDir = options.refDir && options.refDir.length > 0 ? options.refDir : 'runs';
  const specRefDir = options.specRefDir && options.specRefDir.length > 0 ? options.specRefDir : refDir;
  const suffix = options.suffix ?? '';
  const fontMode: 'on' | 'off' = options.fontMode === 'off' ? 'off' : 'on';
  const textWidthsOnly = Boolean(options.textWidthsOnly);
  const genericCensus = Boolean(options.genericCensus);

  const reports: VariantReport[] = [];
  for (const slug of variants) {
    try {
      const report = await evaluateVariant(slug, denseStep, refDir, suffix, fontMode, textWidthsOnly, specRefDir, genericCensus);
      reports.push(report);
      console.log(
        `[eval] ${slug.padEnd(14)} KTFwin=${report.ktfWin.toFixed(3)} (${report.ktfPivots} pivots) ` +
          `FidelityV3=${report.fidelityV3.toFixed(3)} (DTW=${report.dtwCostV3.toFixed(2)}, EPR=${report.eprV3.toFixed(3)}) RCI=${report.rci.toFixed(3)} ` +
          `RCIw=${report.rciWidths !== undefined ? report.rciWidths.toFixed(3) : 'n/a'} ` +
          `TCA=${report.tca.scaleRange}x/asym=${report.tca.asymmetry} ${report.tca.pass ? 'PASS' : 'FAIL'} ` +
          `GBP=${report.gbp?.toFixed(3)} (${report.gbpMatches ?? 0}/${report.gbpSamples ?? 0} keys, cov=${report.gbpCoverage ?? 0}) ` +
          `GBPem=${report.gbpEm?.toFixed(3)} (${report.gbpEmMatches ?? 0}/${report.gbpEmSamples ?? 0}) ` +
          `fonts=${report.fonts ?? 0}+${report.fontsFallback ?? 0}fb overflow=${report.textOverflowNodes ?? 0}/${report.textNodes ?? 0} ` +
          `v3violations=${report.v3Violations?.length ?? 0} ` +
          `context=${report.contextStatus ?? 'n/a'}${report.contextMismatches?.length ? `(${report.contextMismatches.join(',')})` : ''} ` +
          `taCov=${report.textAlignCoverage ?? 'n/a'} semanticDataNode=${report.dataNodesTraced ?? 0}/${report.dataNodesDom ?? 0} ` +
          `hpass=${report.horizontalStatus ?? 'n/a'} missingPrimary=${report.missingPrimary ?? 'n/a'} ` +
          `docH ${report.referenceDocHeight}->${report.candidateDocHeight}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`[eval] ${slug.padEnd(14)} ERROR: ${message}`);
      reports.push({
        slug,
        ktfWin: 0, ktfPivots: 0, fidelityV3: 0, dtwCostV3: 999, eprV3: 0, dtwExceededV3: true, rci: 0,
        tca: { scaleRange: 0, asymmetry: 0, pass: false },
        candidateDocHeight: 0, referenceDocHeight: 0,
        errors: [message],
      });
    }
  }

  await fs.ensureDir(OUT_DIR);
  await fs.writeJson(
    path.join(OUT_DIR, `summary${suffix || ''}${fontMode === 'off' ? '-nofonts' : ''}.json`),
    { generatedAt: new Date().toISOString(), fontMode, textWidthsOnly, reports },
    { spaces: 2 },
  );
  console.log(`[eval] summary: ${OUT_DIR}/summary${suffix || ''}${fontMode === 'off' ? '-nofonts' : ''}.json`);
}

void main().catch((error) => {
  console.error(`[eval] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});