#!/usr/bin/env node
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { closeAllBrowsers, createConfig, runProbe, slugifyUrl } from './extractor.js';
import { compareRuns, DEFAULT_THRESHOLD, type ReplicateMetrics } from './replicate.js';
import { validateInteractionPlans } from './interactions.js';
import { PageIntegrityError } from './page-integrity.js';
import type { InteractionPlan } from './behavior-types.js';

interface BenchmarkEntry {
  slug?: string;
  title?: string;
  live_url?: string;
}

interface SummaryEntry {
  slug: string;
  url: string;
  status: 'ok' | 'error' | 'gated';
  outDir: string;
  elementCount?: number;
  estimatedTokens?: number;
  keyframeCoverage?: number;
  screenshots?: number;
  renderingParadigm?: string;
  consentDismissed?: string | null;
  replicateGate?: { deltaRep: number; pass: boolean; threshold: number };
  error?: string;
}

interface CliOptions {
  url?: string;
  benchmark?: string;
  targets?: string;
  limit: number;
  offset: number;
  out?: string;
  steps: string;
  viewport: string;
  maxElements: number;
  maxTextLength: number;
  timeout: number;
  settle: number;
  warmup: number;
  mediaTimeout: number;
  denseScan: boolean;
  denseStep: number;
  denseSettle: number;
  denseAdaptive: boolean;
  maxDenseSamples: number;
  timeWindow: number;
  timeRuns: number;
  interactionDiscover: boolean;
  interactionPlan?: string;
  interactionPlans?: InteractionPlan[];
  maxKeyframes: number;
  replicateGate: boolean;
  gateThreshold: number;
  headful: boolean;
  channel?: string;
  gpuAngle?: string;
  dismissCookies: boolean;
  exportDense: boolean;
  deepWebgl: boolean;
}

const program = new Command();

program
  .name('playwright-dynamic-probe')
  .description(
    'Spatiotemporal extraction probe: semantic DOM pruning + Set-of-Marks grounding + scroll delta sampling',
  )
  .option('--url <url>', 'single target URL')
  .option('--benchmark <path>', 'JSON benchmark file containing live_url entries')
  .option('--targets <csv>', 'restrict the benchmark to these live_url values (resume/sharding)')
  .option('--limit <n>', 'maximum targets taken from the benchmark', (value) => Number.parseInt(value, 10), 3)
  .option('--offset <n>', 'skip the first n benchmark targets (for sharding)', (value) => Number.parseInt(value, 10), 0)
  .option('--out <dir>', 'output directory (single URL) or base directory (benchmark)')
  .option('--steps <csv>', 'normalized scroll steps', '0,0.25,0.5,0.75,1')
  .option('--viewport <WxH>', 'viewport size', '1440x900')
  .option(
    '--max-elements <n>',
    'maximum pruned elements kept per page ("auto"/0 scales with document height & section count; positive number enforces fixed cap)',
    (value) => (value.trim().toLowerCase() === 'auto' ? 0 : Number.parseInt(value, 10)),
    0,
  )
  .option('--max-text-length <n>', 'max retained text chars per node; 0 = unlimited full copy (reconstruction fidelity)', (value) => Number.parseInt(value, 10), 0)
  .option('--timeout <ms>', 'navigation timeout', (value) => Number.parseInt(value, 10), 45000)
  .option('--settle <ms>', 'settle delay per scroll step', (value) => Number.parseInt(value, 10), 300)
  .option('--warmup <ms>', 'extra warmup wait before pruning (heavy loaders/videos)', (value) => Number.parseInt(value, 10), 1000)
  .option('--media-timeout <ms>', 'max wait for a decodable video frame', (value) => Number.parseInt(value, 10), 8000)
  .option('--no-dense-scan', 'disable dense in-memory scrubbing (legacy sparse-only mode)')
  .option('--dense-step <px>', 'dense scan fine step in document pixels (adaptive refine; linear floor 120px when --no-dense-adaptive)', (value) => Number.parseInt(value, 10), 25)
  .option('--dense-settle <ms>', 'settle delay per dense scan sample', (value) => Number.parseInt(value, 10), 50)
  .option('--no-dense-adaptive', 'use legacy even-spaced dense samples instead of coarse→fine adaptive')
  .option(
    '--max-dense-samples <n>',
    'maximum dense scroll samples ("auto"/0 scales 200..360 with document height; positive enforces fixed cap)',
    (value) => (value.trim().toLowerCase() === 'auto' ? 0 : Number.parseInt(value, 10)),
    0,
  )
  .option('--time-window <ms>', 'pre-navigation load recording plus isolated scroll windows; 0 = off', (value) => Number.parseInt(value, 10), 0)
  .option('--time-runs <n>', 'replicate load windows for best-of-N entrance merging (no cross-window joins)', (value) => Number.parseInt(value, 10), 1)
  .option('--interaction-discover', 'auto-discover interaction clusters by differential probing (opt-in; bounded)', false)
  .option('--interaction-plan <path>', 'JSON array of explicit local-control state graphs to record')
  .option('--max-keyframes <n>', 'keyframes kept per element after decimation', (value) => Number.parseInt(value, 10), 80)
  .option('--screenshots', 'capture scroll step screenshots (default: true)', true)
  .option('--replicate-gate', 'benchmark mode: run a dual-run Δrep gate before probing each target', false)
  .option('--gate-threshold <value>', 'Δrep acceptance threshold for the replicate gate', (value) => Number.parseFloat(value), DEFAULT_THRESHOLD)
  .option('--headful', 'run with a visible browser window', false)
  .option('--channel <name>', 'browser channel with proprietary codecs (e.g. chrome, msedge)')
  .option('--gpu-angle <backend>', 'opt-in WebGL ANGLE backend (gl-egl, vulkan, gl, swiftshader; also via STDIR_GPU_ANGLE)')
  .option('--no-dismiss-cookies', 'skip automatic cookie/consent dismissal')
  .option('--export-dense', 'write dense trajectory samples to dense.json (external evaluators)', false)
  .option('--deep-webgl', 'deep WebGL capture on a separate page: full GLSL, texture/FBO inventory, pass log, end-of-frame pixel dumps (webgl-deep.json + WEBGL-DEEP.md; opt-in, adds one page load)', false);

function parseSteps(csv: string): number[] {
  const parsed = csv
    .split(',')
    .map((chunk) => Number.parseFloat(chunk.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  const unique = [...new Set(parsed)].sort((a, b) => a - b);
  return unique.length > 0 ? unique : [0, 0.25, 0.5, 0.75, 1];
}

function parseViewport(raw: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/i.exec(raw.trim());
  if (!match) throw new Error(`Invalid viewport "${raw}", expected WxH (e.g. 1440x900)`);
  return { width: Number.parseInt(match[1] ?? '', 10), height: Number.parseInt(match[2] ?? '', 10) };
}

function commonOverrides(options: CliOptions) {
  return {
    steps: parseSteps(options.steps),
    viewport: parseViewport(options.viewport),
    maxElements: Number.isFinite(options.maxElements) ? options.maxElements : 0,
    maxTextLength: Number.isFinite(options.maxTextLength) ? options.maxTextLength : 0,
    timeoutMs: Number.isFinite(options.timeout) ? options.timeout : 45000,
    settleMs: Number.isFinite(options.settle) ? options.settle : 300,
    warmupMs: Number.isFinite(options.warmup) ? options.warmup : 1000,
    mediaTimeoutMs: Number.isFinite(options.mediaTimeout) ? options.mediaTimeout : 8000,
    denseScan: options.denseScan,
    denseStepPx: Number.isFinite(options.denseStep) ? options.denseStep : 25,
    denseSettleMs: Number.isFinite(options.denseSettle) ? options.denseSettle : 50,
    denseAdaptive: options.denseAdaptive,
    maxDenseSamples: Number.isFinite(options.maxDenseSamples) ? options.maxDenseSamples : 0,
    timeWindowMs: Number.isFinite(options.timeWindow) ? options.timeWindow : 0,
    timeRuns: Number.isFinite(options.timeRuns) ? Math.max(1, options.timeRuns) : 1,
    interactionDiscovery: options.interactionDiscover,
    interactionPlans: options.interactionPlans,
    maxKeyframes: Number.isFinite(options.maxKeyframes) ? options.maxKeyframes : 80,
    headless: !options.headful,
    channel: options.channel && options.channel.length > 0 ? options.channel : null,
    gpuAngle: options.gpuAngle && options.gpuAngle.length > 0 ? options.gpuAngle : null,
    dismissCookies: options.dismissCookies,
    exportDense: options.exportDense,
    deepWebgl: options.deepWebgl,
  };
}

async function runSingle(options: CliOptions): Promise<number> {
  const url = options.url;
  if (!url) throw new Error('--url is required');
  const outDir = options.out ?? path.join('runs', slugifyUrl(url));

  console.log(`[probe] target  : ${url}`);
  console.log(`[probe] outDir  : ${outDir}`);

  const result = await runProbe(createConfig({ url, outDir, ...commonOverrides(options) }));

  console.log(
    `[probe] capture : elements=${result.metadata.elementCount} of ${result.metadata.rawDomNodeCount} nodes, ` +
      `scrollHeight=${result.metadata.totalScrollHeight}px, screenshots=${result.screenshots.length}`,
  );
  console.log(
    `[probe] coverage: KCR=${result.metadata.keyframeCoverage.toFixed(2)} ` +
      `(dense samples=${result.metadata.denseScanCount}` +
      (result.metadata.denseAdaptive
        ? `, ${result.metadata.denseAdaptive.mode}` +
          (result.metadata.denseAdaptive.mode === 'adaptive'
            ? ` quiet=${result.metadata.denseAdaptive.quietSegments} refine=${result.metadata.denseAdaptive.refineSegments} fine=${result.metadata.denseAdaptive.fineSamplesAdded}` +
              (result.metadata.denseAdaptive.effectiveBudget ? `/${result.metadata.denseAdaptive.effectiveBudget}` : '')
            : '')
        : '') +
      `)`,
  );
  console.log(
    `[probe] payload : ~${result.metadata.estimatedTokens} tokens, consent=${result.metadata.consentDismissed ?? 'none'}`,
  );
  if (result.contract) {
    console.log(
      `[probe] contract: ${result.contract.valid ? 'VALID' : 'INVALID'} ` +
        `(errors=${result.contract.errors.length}, warnings=${result.contract.warnings.length})`,
    );
  }
  console.log(`[probe] trace   : ${result.tracePath}`);
  return 0;
}

async function runReplicateGate(
  url: string,
  slug: string,
  options: CliOptions,
  baseOut: string,
): Promise<ReplicateMetrics> {
  const runs: Awaited<ReturnType<typeof runProbe>>[] = [];
  for (let index = 0; index < 2; index += 1) {
    runs.push(
      await runProbe(
        createConfig({
          url,
          outDir: path.join(baseOut, '_gate', slug, `rep${index + 1}`),
          ...commonOverrides(options),
          captureScreenshots: false,
          denseScan: true,
          // STAGE129: gerbang Δrep hanya mengukur replikasi — kanal deep WebGL (dua page
          // load tambahan per target) tidak diperlukan di sini.
          deepWebgl: false,
        }),
      ),
    );
  }
  const baseline = runs[0];
  const replicate = runs[1];
  if (!baseline || !replicate) throw new Error('Replicate gate produced incomplete runs');
  return compareRuns(baseline, replicate);
}

async function runBenchmark(options: CliOptions): Promise<number> {
  const benchmarkPath = options.benchmark;
  if (!benchmarkPath) throw new Error('--benchmark is required');
  const raw = await fs.readJson(benchmarkPath);
  if (!Array.isArray(raw)) throw new Error(`Benchmark ${benchmarkPath} must be a JSON array`);

  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : 3;
  const offset = Number.isFinite(options.offset) && options.offset > 0 ? options.offset : 0;
  const wanted = options.targets && options.targets.length > 0
    ? new Set(options.targets.split(',').map((value) => value.trim()))
    : null;
  const targets = (raw as BenchmarkEntry[])
    .filter((entry) => typeof entry?.live_url === 'string' && /^https?:\/\//i.test(entry.live_url))
    .filter((entry) => !wanted || wanted.has(entry.live_url ?? ''))
    .slice(offset, offset + limit);

  if (targets.length === 0) throw new Error('No usable live_url entries found in benchmark');

  const baseOut = options.out ?? 'runs';
  const results: SummaryEntry[] = [];

  for (let index = 0; index < targets.length; index += 1) {
    const entry = targets[index];
    if (!entry?.live_url) continue;
    const slug = entry.slug && entry.slug.length > 0 ? entry.slug : slugifyUrl(entry.live_url);
    const outDir = path.join(baseOut, slug);

    console.log(`[probe] (${index + 1}/${targets.length}) ${entry.title ?? slug} -> ${entry.live_url}`);

    if (options.replicateGate) {
      console.log(`[probe]   gate  : dual-run Δrep (threshold=${options.gateThreshold})`);
      try {
        const metrics = await runReplicateGate(entry.live_url, slug, options, baseOut);
        if (metrics.deltaRep > options.gateThreshold) {
          results.push({
            slug,
            url: entry.live_url,
            status: 'gated',
            outDir,
            replicateGate: { deltaRep: metrics.deltaRep, pass: false, threshold: options.gateThreshold },
          });
          console.log(
            `[probe]   GATED : Δrep=${metrics.deltaRep.toFixed(5)} > ${options.gateThreshold} ` +
              `(kin=${metrics.kinetics.toFixed(5)}, drift=${metrics.driftElements.length}) — skipped`,
          );
          continue;
        }
        console.log(`[probe]   gate  : PASS Δrep=${metrics.deltaRep.toFixed(5)}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.log(`[probe]   gate  : inconclusive (${message}) — proceeding`);
      }
    }

    try {
      const result = await runProbe(
        createConfig({ url: entry.live_url, outDir, ...commonOverrides(options) }),
      );
      results.push({
        slug,
        url: entry.live_url,
        status: 'ok',
        outDir,
        elementCount: result.metadata.elementCount,
        estimatedTokens: result.metadata.estimatedTokens,
        keyframeCoverage: result.metadata.keyframeCoverage,
        screenshots: result.screenshots.length,
        renderingParadigm: result.metadata.renderingParadigm,
        consentDismissed: result.metadata.consentDismissed,
      });
      console.log(
        `[probe]   ok elements=${result.metadata.elementCount} tokens≈${result.metadata.estimatedTokens} ` +
          `KCR=${result.metadata.keyframeCoverage.toFixed(2)} paradigm=${result.metadata.renderingParadigm} ` +
          `screenshots=${result.screenshots.length}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ slug, url: entry.live_url, status: 'error', outDir, error: message });
      console.log(`[probe]   error: ${message}`);
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    benchmark: benchmarkPath,
    limit,
    results,
  };
  await fs.ensureDir(baseOut);
  const summaryPath = path.join(baseOut, 'summary.json');
  await fs.writeJson(summaryPath, summary, { spaces: 2 });
  console.log(`[probe] summary : ${summaryPath}`);

  const succeeded = results.filter((entry) => entry.status === 'ok').length;
  return succeeded > 0 ? 0 : 1;
}

async function main(): Promise<void> {
  const options = program.parse(process.argv).opts<CliOptions>();
  if (options.interactionPlan) {
    const plans: unknown = await fs.readJson(options.interactionPlan);
    validateInteractionPlans(plans);
    options.interactionPlans = plans;
  }
  if (options.url && options.benchmark) {
    console.error('[probe] choose either --url or --benchmark, not both');
    process.exitCode = 1;
    return;
  }
  if (!options.url && !options.benchmark) {
    program.help({ error: true });
    return;
  }
  const code = options.url ? await runSingle(options) : await runBenchmark(options);
  process.exitCode = code;
}

process.once('SIGINT', () => {
  void closeAllBrowsers().finally(() => process.exit(130));
});
process.once('SIGTERM', () => {
  void closeAllBrowsers().finally(() => process.exit(143));
});

void main().catch((error) => {
  // STAGE127: integritas halaman = kegagalan pengukuran yang sudah terdiagnosis —
  // cetak alasannya tanpa jejak tumpukan; exit ≠ 0 supaya pemanggil (bridge, stdir)
  // tidak menulis "completed" atas halaman error.
  if (error instanceof PageIntegrityError) {
    console.error(`[probe] PAGE INTEGRITY: ${error.message}`);
    if (error.evidencePath) console.error(`[probe]   bukti: ${error.evidencePath}`);
    process.exitCode = 1;
    return;
  }
  console.error(`[probe] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
