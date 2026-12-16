#!/usr/bin/env node
/**
 * Verify the IR against the source render — app to app.
 *
 * Reference side: the exported ST-DIR app (the artifact that already passed
 * rendering), captured at each scroll stop. Candidate side: the IR rendered with
 * the plugin's mapping rules.
 *
 * Single mode compares full viewports at identical offsets. Storyboard mode
 * compares each panel crop against the app at the panel's own scroll offset,
 * because that is what the panel claims to represent.
 *
 * What this does not prove: that Figma's own rasteriser agrees with the preview.
 * That needs a human opening the file, and the report says so.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { Command } from 'commander';
import type { IRPage } from './types.js';
import { captureAtOffsets } from './capture.js';
import { renderHtml } from './preview.js';
import {
  buildStaticLayer,
  classifyVisualStep,
  comparePngPairInBrowser,
  MIN_LIFT,
  MIN_ABSOLUTE_SCORE,
  type VisualStepDiff,
} from '../eval/visual-diff.js';

interface Options {
  ir: string;
  app: string;
  out: string;
  viewport: string;
  stops: string;
  figmaShots?: string;
  json?: boolean;
}

/**
 * Resolves a real Figma screenshot PNG for panel/offset `index` from a file or directory.
 * Accepts common naming patterns produced by `get_screenshot` workflows:
 *   panel_0.png, panel-0.png, p0.png, figma_panel_0.png, figma_0.png, stop_0.00.png
 */
export async function resolveFigmaShot(
  shotsPath: string,
  index: number,
  stop?: number,
): Promise<string | null> {
  const abs = path.resolve(shotsPath);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat) return null;
  if (stat.isFile()) return index === 0 ? abs : null;
  if (!stat.isDirectory()) return null;

  const candidates = [
    `panel_${index}.png`,
    `panel-${index}.png`,
    `p${index}.png`,
    `figma_panel_${index}.png`,
    `figma-panel-${index}.png`,
    `figma_${index}.png`,
    `figma-${index}.png`,
    ...(stop !== undefined ? [`stop_${stop.toFixed(2)}.png`, `stop-${stop.toFixed(2)}.png`] : []),
  ];
  for (const name of candidates) {
    const p = path.join(abs, name);
    const st = await fs.stat(p).catch(() => null);
    if (st?.isFile()) return p;
  }
  // Fallback: sorted *.png files inside the directory by index.
  const entries = (await fs.readdir(abs).catch(() => []))
    .filter((f) => f.toLowerCase().endsWith('.png'))
    .sort();
  return entries[index] ? path.join(abs, entries[index]!) : null;
}

function round(n: number, places = 4): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

async function main(): Promise<void> {
  const program = new Command()
    .name('stdir-figma-verify')
    .description('Render the IR (or score real Figma get_screenshot PNGs) against the exported app at identical scroll offsets')
    .requiredOption('--ir <file>', 'ir.json produced by src/figma/run.ts')
    .requiredOption('--app <dir>', 'exported ST-DIR app directory (expects <dir>/dist)')
    .option('--out <dir>', 'where preview.html, captures and verification.json go')
    .option('--viewport <w>x<h>', 'viewport for both captures', '1440x900')
    .option('--stops <list>', 'scroll stops as fractions of the document', '0,0.25,0.5,0.75,1')
    .option('--figma-shots <path>', 'directory of real Figma get_screenshot PNGs (panel_0.png/panel-0.png/p0.png) or a single PNG file')
    .option('--json', 'print JSON')
    .parse(process.argv);

  const options = program.opts<Options>();
  const irPath = path.resolve(options.ir);
  const ir = JSON.parse(await fs.readFile(irPath, 'utf8')) as IRPage;
  const outDir = path.resolve(options.out ?? path.dirname(irPath));
  const appDir = path.resolve(options.app);
  const distDir = path.join(appDir, 'dist');
  const [vw, vh] = options.viewport.split('x').map(Number) as [number, number];
  const viewport: [number, number] = [vw || 1440, vh || 900];
  const stops = options.stops.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
  const figmaShotsPath = options.figmaShots ? path.resolve(options.figmaShots) : null;
  const usingFigmaShots = Boolean(figmaShotsPath);
  const matchedFigmaShots: string[] = [];

  if (!usingFigmaShots) {
    await fs.writeFile(path.join(outDir, 'preview.html'), renderHtml(ir));
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const probe = await captureAtOffsets({
      siteDir: distDir,
      entry: 'index.html',
      viewport,
      offsets: [0],
      outDir: path.join(outDir, 'capture', 'app'),
      prefix: 'probe',
      browser,
      settleMs: 2500,
    });
    const maxScroll = Math.max(0, probe.documentHeight - viewport[1]);

    const pixel: Array<Record<string, unknown>> = [];
    const diffs: VisualStepDiff[] = [];
    // Reference screenshots in the same order as `diffs`, needed to build the null
    // baseline that decides pass/fail/vacuous.
    const capturedReferencePaths: string[] = [];

    if (ir.meta.mode === 'storyboard' && ir.panels && ir.panels.length > 0) {
      // Each panel is a crop of the candidate canvas at the panel's own offset.
      const panels = ir.panels;
      const appShots = await captureAtOffsets({
        siteDir: distDir,
        entry: 'index.html',
        viewport,
        offsets: panels.map((p) => p.scrollY),
        outDir: path.join(outDir, 'capture', 'app'),
        prefix: 'app',
        browser,
        settleMs: 2500,
        // Same settle protocol as measurement: wait for the rendered state to stop
        // changing, not for a fixed delay.
        settleCapMs: 15000,
      });
      // Panels sit side by side at known x; the page is as tall as one viewport.
      if (!usingFigmaShots) {
        await fs.writeFile(path.join(outDir, 'preview.html'), renderHtml(ir));
      }
      for (let i = 0; i < panels.length; i += 1) {
        const panel = panels[i]!;
        const appShot = appShots.shots[i];
        if (!appShot) continue;
        let candPath: string | null = null;
        if (usingFigmaShots && figmaShotsPath) {
          candPath = await resolveFigmaShot(figmaShotsPath, panel.index, stops[i]);
          if (!candPath) continue;
          matchedFigmaShots.push(candPath);
        } else {
          const wrapper = ir.nodes.find((n) => n.id === `panel_${panel.index}`);
          const crop = await captureAtOffsets({
            siteDir: outDir,
            entry: 'preview.html',
            viewport,
            offsets: [0],
            outDir: path.join(outDir, 'capture', 'ir'),
            prefix: `panel_${panel.index}`,
            browser,
            settleMs: 600,
            clip: { x: wrapper?.x ?? 0, y: 0, width: ir.panels?.[i] ? (ir.nodes.find((n) => n.id === `panel_${panel.index}`)?.w ?? viewport[0]) : viewport[0], height: viewport[1] },
          });
          candPath = crop.shots[0]?.path ?? null;
        }
        if (!candPath) continue;
        const diff = await comparePngPairInBrowser(browser, appShot.path, candPath, stops[i] ?? i / Math.max(1, panels.length - 1));
        diffs.push(diff);
        capturedReferencePaths.push(appShot.path);
        pixel.push({
          panel: panel.index,
          name: panel.name,
          scrollY: panel.scrollY,
          ...(usingFigmaShots ? { figmaShot: candPath } : {}),
          score: round(diff.combinedScore),
          rgb: round(diff.rgbSimilarity),
          edge: round(diff.edgeSimilarity),
          worstSector: diff.worstSector,
        });
      }
    } else {
      // A page with no vertical scroll (horizontal-scroll sites: raw-garonzi1925 has
      // documentHeight === viewportHeight) maps every stop to offset 0. Comparing the
      // same pair five times would report a fake multi-stop result, so keep one.
      const offsets = [...new Set(stops.map((s) => Math.round(s * maxScroll)))];
      const appShots = await captureAtOffsets({
        siteDir: distDir,
        entry: 'index.html',
        viewport,
        offsets,
        outDir: path.join(outDir, 'capture', 'app'),
        prefix: 'app',
        browser,
        settleMs: 2500,
        settleCapMs: 15000,
      });
      const irShots = usingFigmaShots
        ? null
        : await captureAtOffsets({
            siteDir: outDir,
            entry: 'preview.html',
            viewport,
            offsets,
            outDir: path.join(outDir, 'capture', 'ir'),
            prefix: 'ir',
            browser,
            settleMs: 600,
          });
      for (let i = 0; i < offsets.length; i += 1) {
        const ref = appShots.shots[i];
        let candPath: string | null = null;
        if (usingFigmaShots && figmaShotsPath) {
          candPath = await resolveFigmaShot(figmaShotsPath, i, stops[i]);
          if (candPath) matchedFigmaShots.push(candPath);
        } else {
          candPath = irShots?.shots[i]?.path ?? null;
        }
        if (!ref || !candPath) continue;
        const diff = await comparePngPairInBrowser(browser, ref.path, candPath, stops[i]!);
        diffs.push(diff);
        capturedReferencePaths.push(ref.path);
        pixel.push({
          stop: stops[i],
          offset: offsets[i],
          ...(usingFigmaShots ? { figmaShot: candPath } : {}),
          score: round(diff.combinedScore),
          rgb: round(diff.rgbSimilarity),
          edge: round(diff.edgeSimilarity),
          meanLuma: { reference: round(diff.refMeanLuma, 2), candidate: round(diff.candMeanLuma, 2) },
          polarityInverted: diff.polarityInverted,
          worstSector: diff.worstSector,
        });
      }
    }

    // An absolute threshold alone cannot fail a page dominated by a shared
    // background: a blank frame scores far above 0.55 against a full gallery (the
    // warning is in src/eval/visual-diff.ts:82-90). The repo's contract therefore
    // judges each stop RELATIVE to a measured null baseline, so the same gate is used
    // here instead of a private 0.55 check that passed an all-white render.
    const referencePaths = capturedReferencePaths;
    const staticLayer = await buildStaticLayer(browser, referencePaths);
    const judged: Array<{
      score: number;
      verdict: 'pass' | 'fail' | 'vacuous';
      lift: number | null;
      baseline: number | null;
      baselineSource: string | null;
      polarityInverted: boolean;
    }> = [];
    for (let i = 0; i < diffs.length; i += 1) {
      const stepDiff = diffs[i]!;
      const refPath = referencePaths[i];
      // A candidate matching only the shared chrome has to be judged against the
      // static layer; matching another stop's reference is the other wrong answer.
      let baseline: { score: number; source: string } | null = null;
      if (refPath) {
        for (let j = 0; j < referencePaths.length; j += 1) {
          if (i === j) continue;
          const other = referencePaths[j];
          if (!other) continue;
          const score = (await comparePngPairInBrowser(browser, refPath, other, i)).combinedScore;
          if (!baseline || score > baseline.score) baseline = { score, source: `reference@${j}` };
        }
        if (staticLayer) {
          const score = (await comparePngPairInBrowser(browser, refPath, staticLayer, i)).combinedScore;
          if (!baseline || score > baseline.score) baseline = { score, source: 'static-layer' };
        }
      }
      const decision = classifyVisualStep({
        score: stepDiff.combinedScore,
        polarityInverted: stepDiff.polarityInverted,
        baseline: baseline?.score ?? null,
      });
      judged.push({
        score: stepDiff.combinedScore,
        verdict: decision.verdict,
        lift: decision.lift,
        baseline: baseline ? round(baseline.score) : null,
        baselineSource: baseline?.source ?? null,
        polarityInverted: stepDiff.polarityInverted,
      });
      const target = pixel[i];
      if (target) {
        Object.assign(target, {
          baseline: baseline ? round(baseline.score) : null,
          baselineSource: baseline?.source ?? null,
          lift: decision.lift,
          verdict: decision.verdict,
        });
      }
    }

    const scores = diffs.map((d) => d.combinedScore);
    const mean = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    const worst = scores.length > 0 ? Math.min(...scores) : 0;
    const failed = judged.filter((j) => j.verdict === 'fail');
    const vacuous = judged.filter((j) => j.verdict === 'vacuous');
    const verdict: 'pass' | 'fail' | 'vacuous' =
      failed.length > 0 ? 'fail' : judged.length === 0 || vacuous.length === judged.length ? 'vacuous' : 'pass';
    // Failing the gate must fail the process, otherwise CI and any script reading the
    // exit code treats a broken conversion as a success.
    if (verdict === 'fail') process.exitCode = 1;

    const result = {
      generatedAt: new Date().toISOString(),
      ir: irPath,
      mode: ir.meta.mode ?? 'single',
      reference: { kind: 'exported-app', dir: distDir, documentHeight: probe.documentHeight },
      candidate: usingFigmaShots
        ? { kind: 'figma-screenshot', source: figmaShotsPath, matched: matchedFigmaShots }
        : { kind: 'ir-preview', html: path.join(outDir, 'preview.html'), documentHeight: ir.page.height },
      thresholds: { MIN_ABSOLUTE_SCORE, MIN_LIFT },
      viewport,
      panels: ir.panels ?? null,
      pixel,
      summary: {
        comparisons: diffs.length,
        mean: round(mean),
        worst: round(worst),
        verdict,
        failedStops: failed.length,
        vacuousStops: vacuous.length,
      },
      limitations: usingFigmaShots
        ? [
            'Candidate pixels come from real Figma screenshots (get_screenshot / desktop export) compared against the exported ST-DIR app.',
            'Reference is the exported ST-DIR app (not the live origin website); scores measure app-to-Figma fidelity.',
            ir.meta.mode === 'storyboard'
              ? 'Storyboard mode is a set of sampled stills, not the scroll animation: it shows what each stop looks like, not how it transitions.'
              : 'Scroll-linked motion is not part of the IR: the comparison is layout fidelity at rest.',
          ]
        : [
            'The pixel check renders the IR as HTML with the plugin mapping rules; Figma itself is not executed headless.',
            'Figma text shaping, missing-font substitution and image resampling may differ from this preview.',
            ir.meta.mode === 'storyboard'
              ? 'Storyboard mode is a set of sampled stills, not the scroll animation: it shows what each stop looks like, not how it transitions.'
              : 'Scroll-linked motion is not part of the IR: the comparison is layout fidelity at rest.',
          ],
    };
    const outJson = usingFigmaShots ? 'verification-figma.json' : 'verification.json';
    await fs.writeFile(path.join(outDir, outJson), JSON.stringify(result, null, 1));

    if (options.json) {
      process.stdout.write(`${JSON.stringify(result.summary, null, 1)}\n`);
    } else {
      const label = (p: Record<string, unknown>) =>
        ir.meta.mode === 'storyboard' ? `p${p.panel}` : `${String(p.stop)}`;
      process.stdout.write(
        [
          `Scores    ${pixel.map((p) => `${label(p)}=${Number(p.score).toFixed(3)}`).join('  ')}`,
          `Summary   mean ${result.summary.mean.toFixed(3)} · worst ${result.summary.worst.toFixed(3)} · ${verdict.toUpperCase()} (absolute floor ${MIN_ABSOLUTE_SCORE}, min lift ${MIN_LIFT})`,
          `Gates     ${judged.map((j, i) => `${label(pixel[i] ?? { stop: i })}=${j.verdict}${j.lift !== null ? `(lift ${j.lift})` : ''}`).join('  ')}`,
          `Mode      ${result.mode}`,
          `Reference exported app, ${probe.documentHeight}px tall`,
          `Candidate ${usingFigmaShots ? `Figma screenshots (${matchedFigmaShots.length})` : 'IR HTML preview'}`,
          `Result    ${path.join(outDir, outJson)}`,
        ].join('\n') + '\n',
      );
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
