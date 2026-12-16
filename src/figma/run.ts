#!/usr/bin/env node
/**
 * ST-DIR export → Figma bundle (local plugin).
 *
 *   npx tsx src/figma/run.ts --app runs/raw-sondaven/app --out runs/raw-sondaven/figma
 *
 * Reads the exported app (not the raw trace — see docs/FIGMA_CONVERTER.md), measures
 * it in Chromium, builds `stdir-figma/0.1` IR, and writes a self-contained plugin:
 *
 *   <out>/ir.json            the IR (also the audit artifact)
 *   <out>/assets/            every bitmap/SVG the file needs
 *   <out>/plugin/manifest.json
 *   <out>/plugin/code.js     interpreter: IR → Figma nodes
 *   <out>/plugin/ui.html     import button, progress, honest report
 *   <out>/REPORT.md          what mapped 1:1 and what did not
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { Command } from 'commander';
import { measureExport } from './measure.js';
import { buildIR, planAssets, type AssetPlan } from './build-ir.js';
import { assembleStoryboard, detectScrollDriven } from './storyboard.js';
import { prepareAssets, prepareFonts, writePluginBundle, writeReport } from './emit.js';
import { writeMcpBundle } from './mcp-emit.js';
import type { IRPage } from './types.js';
import type { Measurement } from './measure.js';

interface Options {
  app?: string;
  dist?: string;
  out?: string;
  title?: string;
  url?: string;
  page?: string;
  viewport: string;
  settle: string;
  assets?: string;
  storyboard?: boolean;
  stops: string;
  port: string;
  json?: boolean;
}

const program = new Command()
  .name('stdir-figma')
  .description('Convert an exported ST-DIR app into a Figma plugin bundle (measured geometry)')
  .option('--app <dir>', 'exported ST-DIR app directory (expects <dir>/dist with index.html)')
  .option('--dist <dir>', 'built export directory to measure (overrides --app/dist)')
  .option('--out <dir>', 'output directory for ir.json, assets and the plugin', 'figma-out')
  .option('--title <text>', 'file/page title used in the report and the Figma page name')
  .option('--url <url>', 'source site URL recorded in the IR metadata')
  .option('--page <name>', 'Figma page name', 'ST-DIR reconstruction')
  .option('--viewport <w>x<h>', 'measurement viewport', '1440x900')
  .option('--settle <ms>', 'settle time after load before measuring', '2500')
  .option('--assets <dir>', 'probe assets directory used to resolve fonts', '')
  .option('--stops <list>', 'storyboard scroll stops as fractions of max scroll', '0,0.25,0.5,0.75,1')
  .option('--no-storyboard', 'always emit one full-document frame, even for scroll-driven pages')
  .option('--port <n>', 'localhost port the plugin manifest allows (must match serve.ts)', '4177')
  .option('--json', 'print the summary as JSON')
  .parse(process.argv);

const options = program.opts<Options>();

async function main(): Promise<void> {
  const appDir = options.app ? path.resolve(options.app) : null;
  const distDir = options.dist
    ? path.resolve(options.dist)
    : appDir
      ? path.join(appDir, 'dist')
      : null;
  if (!distDir) {
    program.help({ error: true });
    return;
  }
  const outDir = path.resolve(options.out ?? 'figma-out');
  const [vw, vh] = options.viewport.split('x').map(Number) as [number, number];
  const viewport: [number, number] = [vw || 1440, vh || 900];

  const sourceDir = appDir ?? path.dirname(distDir);
  const assetsSourceDir = options.assets ? path.resolve(options.assets) : sourceDir;
  let fontManifest: Array<{ family: string; weight?: string; path: string }> | undefined;
  // The probe writes `assets/manifest.json` next to the run directory; the built
  // app may not carry a copy, so both locations are tried.
  const manifestCandidates = [
    path.join(assetsSourceDir, 'assets', 'manifest.json'),
    path.join(assetsSourceDir, '..', 'assets', 'manifest.json'),
    path.join(sourceDir, 'manifest.json'),
  ];
  let manifest: { fonts?: Array<{ family: string; weight?: string; path: string }>; title?: string } | null = null;
  let manifestPath = '';
  for (const candidate of manifestCandidates) {
    const parsed = await fs.readFile(candidate, 'utf8').then(JSON.parse).catch(() => null);
    if (parsed) {
      manifest = parsed;
      manifestPath = candidate;
      break;
    }
  }
  if (manifest?.fonts) {
    fontManifest = manifest.fonts.map((f) => ({
      family: f.family,
      ...(f.weight ? { weight: String(f.weight) } : {}),
      path: f.path,
    }));
  }
  const fontsDir = manifestPath ? path.join(path.dirname(path.dirname(manifestPath)), 'assets', 'fonts') : '';

  // Canvas/WebGL surfaces have no DOM paint to measure, so the probe's own rasters
  // are the only source for them. Read the run's trace.json when it is available.
  const traceFallback = await (async () => {
    // `manifestPath` is `<run>/assets/manifest.json`, so the run directory is two
    // levels up — using a single dirname lands inside `assets/` and finds no trace.
    const manifestDir = manifestPath ? path.dirname(manifestPath) : '';
    const runDir = manifestDir && path.basename(manifestDir) === 'assets' ? path.dirname(manifestDir) : manifestDir;
    if (!runDir) return null;
    const tracePath = path.join(runDir, 'trace.json');
    const trace = await fs.readFile(tracePath, 'utf8').then(JSON.parse).catch(() => null);
    if (!trace?.elements) return null;
    const shots = new Map<string, string[]>();
    const dense = new Set<string>();
    for (const el of trace.elements as Array<Record<string, unknown>>) {
      const id = String(el.id ?? '');
      if (!id) continue;
      const paths: string[] = [];
      if (typeof el.shot === 'string') paths.push(el.shot);
      const frames = el.canvasFrames as Array<{ path?: string }> | undefined;
      if (Array.isArray(frames)) {
        for (const frame of frames) if (frame?.path) paths.push(frame.path);
      }
      if (paths.length > 0) shots.set(id, paths);
      if (el.denseRaster === 1 && paths.length > 0) dense.add(id);
    }
    if (shots.size === 0) return null;
    return {
      shots,
      dense,
      roots: [runDir, path.join(runDir, 'app', 'public'), path.join(runDir, 'app', 'dist')],
    };
  })();

  const assetsOutDir = path.join(outDir, 'plugin', 'assets');
  const title = options.title ?? manifest?.title ?? path.basename(appDir ?? distDir);
  const buildOptions = {
    assetRoots: [distDir, path.join(sourceDir, 'public'), sourceDir],
    assetsOutDir,
    title,
    url: options.url ?? '',
    pageName: options.page ?? 'ST-DIR reconstruction',
    ...(fontManifest ? { fontManifest } : {}),
    ...(traceFallback ? { traceFallback } : {}),
  };

  const settleMs = Number(options.settle) || 2500;
  const stops = options.stops
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 1);
  const wantStoryboard = options.storyboard !== false && stops.length > 1;

  let ir: IRPage;
  let measurement: Measurement;
  let mode: 'single' | 'storyboard' = 'single';

  if (wantStoryboard) {
    // First pass at rest decides the document height and whether the page is
    // scroll-driven at all.
    const rest = await measureExport({ distDir, viewport, settleMs });
    const maxScroll = Math.max(0, rest.document.height - viewport[1]);
    const measurements: Measurement[] = [];
    for (let index = 0; index < stops.length; index += 1) {
      const stop = stops[index]!;
      const scrollY = Math.round(stop * maxScroll);
      // Walk the earlier stops before measuring this one, mirroring how the verifier
      // captures (`captureAtOffsets` visits offsets in order). A direct jump gives a
      // different scroll history, which changes counters and pin progress.
      const arrivalPath = stops.slice(0, index).map((s) => Math.round(s * maxScroll));
      measurements.push(
        scrollY === 0
          ? rest
          : await measureExport({ distDir, viewport, settleMs, scrollTo: scrollY, arrivalPath }),
      );
    }

    // One asset plan for all panels: walk EVERY measurement snapshot without
    // collapsing by element id, because composite media/canvas hosts switch
    // `resolvedMediaSrc` across scroll stops (keeping only the last stop would
    // drop panel 0's active frame when later stops hide it). `planAssets`
    // deduplicates URLs internally.
    const union: Measurement = { ...rest, elements: measurements.flatMap((m) => m.elements) };
    const plan = await planAssets(union, buildOptions);

    const panels: IRPage[] = [];
    for (let index = 0; index < measurements.length; index += 1) {
      const m = measurements[index]!;
      const scrollY = Math.round(stops[index]! * maxScroll);
      panels.push(
        await buildIR(m, {
          ...buildOptions,
          window: { y0: scrollY, y1: scrollY + viewport[1] },
          panel: index,
          plan,
        }),
      );
    }

    const driven = detectScrollDriven(measurements);
    if (driven.driven) {
      mode = 'storyboard';
      ir = assembleStoryboard({ stops, viewport, measurements, panels, title, url: options.url ?? '' });
      measurement = rest;
    } else {
      // Static page: one honest full-document frame is more useful than a repeat.
      measurement = rest;
      ir = await buildIR(rest, { ...buildOptions, plan });
      mode = 'single';
    }
  } else {
    measurement = await measureExport({ distDir, viewport, settleMs });
    ir = await buildIR(measurement, buildOptions);
    mode = 'single';
  }

  await fs.mkdir(outDir, { recursive: true });
  // Planning walks the whole document union (needed so every panel can resolve its
  // URLs), which leaves copied files no layer references. Prune them before
  // normalising so the bundle carries only what the file actually paints.
  const referenced = new Set<string>();
  for (const node of ir.nodes) {
    for (const fill of node.fills ?? []) {
      if (fill.type === 'image') referenced.add(fill.asset);
    }
    if (node.image) referenced.add(node.image.asset);
  }
  let pruned = 0;
  for (const [key, asset] of Object.entries(ir.assets)) {
    if (referenced.has(key)) continue;
    await fs.rm(path.join(assetsOutDir, asset.file), { force: true });
    delete ir.assets[key];
    pruned += 1;
  }
  if (pruned > 0) process.stderr.write(`[figma] pruned ${pruned} unreferenced asset(s)\n`);
  const prepare = await prepareAssets(ir, assetsOutDir);
  await prepareFonts(ir, fontsDir || null, path.join(outDir, 'plugin', 'fonts'));
  // Written once, after asset and font preparation: both steps rewrite file names
  // (WebP/AVIF → PNG, WOFF2 → TTF/OTF) and fill real dimensions, so an earlier
  // write would ship stale IR paths and trigger 404s in preview.html.
  await fs.writeFile(path.join(outDir, 'ir.json'), JSON.stringify(ir, null, 1));
  await writePluginBundle({
    outDir,
    ir,
    measurement,
    fontsSourceDir: null,
    port: Number(options.port) || 4177,
  });
  const mcp = await writeMcpBundle({ outDir, ir, assetsDir: assetsOutDir });
  await writeReport({ outDir, ir, measurement, prepare });

  const summary = {
    out: outDir,
    mode,
    nodes: ir.nodes.length,
    stats: ir.stats,
    assets: Object.keys(ir.assets).length,
    fonts: ir.fonts.length,
    mcp,
    consoleErrors: measurement.consoleErrors.length,
    documentHeight: ir.page.height,
  };
  if (options.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 1)}\n`);
  } else {
    process.stdout.write(
      [
        `Mode    ${mode}${mode === 'storyboard' ? ` · ${ir.panels?.length ?? 0} panels` : ''}`,
        `IR      ${ir.nodes.length} nodes → ${path.join(outDir, 'ir.json')}`,
        `Layers  ${ir.stats.frames} frame · ${ir.stats.texts} text · ${ir.stats.images} image · ${ir.stats.rects} rect`,
        `Assets  ${Object.keys(ir.assets).length} files (${prepare.nativeVectors} native SVG · ${mcp.uniqueRasterFiles} raster ~${Math.round(mcp.totalRasterBytes / 1024)} KB) · ${ir.fonts.length} font style(s)`,
        `Plugin  ${path.join(outDir, 'plugin')}`,
        `MCP     ${mcp.dir} (${mcp.panels} panel script(s) · ${mcp.uploadBatches} upload batch(es))`,
        `Report  ${path.join(outDir, 'REPORT.md')}`,
      ].join('\n') + '\n',
    );
  }
}

await main();
