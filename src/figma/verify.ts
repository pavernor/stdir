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
import { comparePngPairInBrowser, type VisualStepDiff, MIN_LIFT, MIN_ABSOLUTE_SCORE } from '../eval/visual-diff.js';

interface Options {
  ir: string;
  app: string;
  out: string;
  viewport: string;
  stops: string;
  json?: boolean;
}

const program = new Command()
  .name('stdir-figma-verify')
  .description('Render the IR and compare it with the exported app render at identical scroll offsets')
  .requiredOption('--ir <file>', 'ir.json produced by src/figma/run.ts')
  .requiredOption('--app <dir>', 'exported ST-DIR app directory (expects <dir>/dist)')
  .option('--out <dir>', 'where preview.html, captures and verification.json go')
  .option('--viewport <w>x<h>', 'viewport for both captures', '1440x900')
  .option('--stops <list>', 'scroll stops as fractions of the document', '0,0.25,0.5,0.75,1')
  .option('--json', 'print JSON')
  .parse(process.argv);

const options = program.opts<Options>();

function round(n: number, places = 4): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

async function main(): Promise<void> {
  const irPath = path.resolve(options.ir);
  const ir = JSON.parse(await fs.readFile(irPath, 'utf8')) as IRPage;
  const outDir = path.resolve(options.out ?? path.dirname(irPath));
  const appDir = path.resolve(options.app);
  const distDir = path.join(appDir, 'dist');
  const [vw, vh] = options.viewport.split('x').map(Number) as [number, number];
  const viewport: [number, number] = [vw || 1440, vh || 900];
  const stops = options.stops.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));

  await fs.writeFile(path.join(outDir, 'preview.html'), renderHtml(ir));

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
        // Match the measurement's arrival protocol: the app keeps animating for
        // ~1s after a jump, so capture at the same settled point it was measured.
        waitMs: 1200,
      });
      // Panels sit side by side at known x; the page is as tall as one viewport.
      await fs.writeFile(path.join(outDir, 'preview.html'), renderHtml(ir));
      for (let i = 0; i < panels.length; i += 1) {
        const panel = panels[i]!;
        const appShot = appShots.shots[i];
        if (!appShot) continue;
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
        const cand = crop.shots[0];
        if (!cand) continue;
        const diff = await comparePngPairInBrowser(browser, appShot.path, cand.path, stops[i] ?? i / Math.max(1, panels.length - 1));
        diffs.push(diff);
        pixel.push({
          panel: panel.index,
          name: panel.name,
          scrollY: panel.scrollY,
          score: round(diff.combinedScore),
          rgb: round(diff.rgbSimilarity),
          edge: round(diff.edgeSimilarity),
          worstSector: diff.worstSector,
        });
      }
    } else {
      const offsets = stops.map((s) => Math.round(s * maxScroll));
      const appShots = await captureAtOffsets({
        siteDir: distDir,
        entry: 'index.html',
        viewport,
        offsets,
        outDir: path.join(outDir, 'capture', 'app'),
        prefix: 'app',
        browser,
        settleMs: 2500,
        waitMs: 1200,
      });
      const irShots = await captureAtOffsets({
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
        const cand = irShots.shots[i];
        if (!ref || !cand) continue;
        const diff = await comparePngPairInBrowser(browser, ref.path, cand.path, stops[i]!);
        diffs.push(diff);
        pixel.push({
          stop: stops[i],
          offset: offsets[i],
          score: round(diff.combinedScore),
          rgb: round(diff.rgbSimilarity),
          edge: round(diff.edgeSimilarity),
          meanLuma: { reference: round(diff.refMeanLuma, 2), candidate: round(diff.candMeanLuma, 2) },
          polarityInverted: diff.polarityInverted,
          worstSector: diff.worstSector,
        });
      }
    }

    const scores = diffs.map((d) => d.combinedScore);
    const mean = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    const worst = scores.length > 0 ? Math.min(...scores) : 0;
    const verdict = worst >= MIN_ABSOLUTE_SCORE ? 'pass' : 'fail';

    const result = {
      generatedAt: new Date().toISOString(),
      ir: irPath,
      mode: ir.meta.mode ?? 'single',
      reference: { kind: 'exported-app', dir: distDir, documentHeight: probe.documentHeight },
      candidate: { kind: 'ir-preview', html: path.join(outDir, 'preview.html'), documentHeight: ir.page.height },
      thresholds: { MIN_ABSOLUTE_SCORE, MIN_LIFT },
      viewport,
      panels: ir.panels ?? null,
      pixel,
      summary: { comparisons: diffs.length, mean: round(mean), worst: round(worst), verdict },
      limitations: [
        'The pixel check renders the IR as HTML with the plugin mapping rules; Figma itself is not executed headless.',
        'Figma text shaping, missing-font substitution and image resampling may differ from this preview.',
        ir.meta.mode === 'storyboard'
          ? 'Storyboard mode is a set of sampled stills, not the scroll animation: it shows what each stop looks like, not how it transitions.'
          : 'Scroll-linked motion is not part of the IR: the comparison is layout fidelity at rest.',
      ],
    };
    await fs.writeFile(path.join(outDir, 'verification.json'), JSON.stringify(result, null, 1));

    if (options.json) {
      process.stdout.write(`${JSON.stringify(result.summary, null, 1)}\n`);
    } else {
      const label = (p: Record<string, unknown>) =>
        ir.meta.mode === 'storyboard' ? `p${p.panel}` : `${String(p.stop)}`;
      process.stdout.write(
        [
          `Scores    ${pixel.map((p) => `${label(p)}=${Number(p.score).toFixed(3)}`).join('  ')}`,
          `Summary   mean ${result.summary.mean.toFixed(3)} · worst ${result.summary.worst.toFixed(3)} · ${verdict.toUpperCase()} (min ${MIN_ABSOLUTE_SCORE})`,
          `Mode      ${result.mode}`,
          `Reference exported app, ${probe.documentHeight}px tall`,
          `Result    ${path.join(outDir, 'verification.json')}`,
        ].join('\n') + '\n',
      );
    }
  } finally {
    await browser.close();
  }
}

await main();
