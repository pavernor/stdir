/**
 * IR → Figma plugin bundle.
 *
 * The bundle is a local development plugin (manifest + code.js + ui.html + assets).
 * It stays local on purpose: a design file with hundreds of measured layers does not
 * fit an MCP tool-call payload, and a plugin can import it in one pass with progress
 * and an honest failure list.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { IRPage } from './types.js';
import type { Measurement } from './measure.js';

const exec = promisify(execFile);
const TEMPLATE_DIR = new URL('./plugin-template/', import.meta.url);

/** Extensions Figma's `createImage` accepts. Everything else has to be re-encoded. */
const IMAGE_OK = new Set(['.png', '.jpg', '.jpeg', '.gif']);
const MAX_EDGE = 4096;

export interface PrepareResult {
  converted: number;
  downscaled: string[];
  unsupported: string[];
  notes: string[];
}

/**
 * Normalises assets for `figma.createImage`: WebP/AVIF → PNG, and any edge above
 * 4096px is downscaled (Figma rejects larger images outright).
 */
export async function prepareAssets(ir: IRPage, pluginAssetsDir: string): Promise<PrepareResult> {
  const result: PrepareResult = { converted: 0, downscaled: [], unsupported: [], notes: [] };
  for (const [key, asset] of Object.entries(ir.assets)) {
    const file = path.join(pluginAssetsDir, asset.file);
    const ext = path.extname(asset.file).toLowerCase();
    const tooBig = Math.max(asset.width, asset.height) > MAX_EDGE;
    const needsEncode = !IMAGE_OK.has(ext) && ext !== '.svg';
    if (!needsEncode && !tooBig) continue;
    if (ext === '.svg') continue;

    const target = needsEncode ? `${asset.file.replace(/\.[^.]+$/, '')}.png` : asset.file;
    const targetPath = path.join(pluginAssetsDir, target);
    const resize = tooBig ? ['-resize', `${MAX_EDGE}x${MAX_EDGE}>`] : [];
    try {
      await exec('magick', [file, ...resize, targetPath]);
      if (needsEncode) await fs.rm(file, { force: true });
      const stat = await fs.stat(targetPath);
      asset.file = target;
      asset.bytes = stat.size;
      if (needsEncode) {
        asset.convertedFrom = ext;
        result.converted += 1;
      }
      if (tooBig) result.downscaled.push(key);
      // Re-read the header so the IR reports the size the file really has.
      const size = await readHeaderSize(targetPath);
      if (size) {
        asset.width = size.width;
        asset.height = size.height;
      }
      void ir.assets[key];
    } catch (err) {
      result.unsupported.push(`${key}: ${String(err).slice(0, 120)}`);
    }
  }
  if (result.converted > 0) result.notes.push(`${result.converted} asset(s) re-encoded to PNG (Figma accepts PNG/JPEG/GIF only).`);
  if (result.downscaled.length > 0) result.notes.push(`${result.downscaled.length} asset(s) downscaled to ${MAX_EDGE}px.`);
  return result;
}

async function readHeaderSize(filePath: string): Promise<{ width: number; height: number } | null> {
  const buf = await fs.readFile(filePath).catch(() => null);
  if (!buf) return null;
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1]!;
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
  }
  return null;
}

export interface BundleOptions {
  outDir: string;
  ir: IRPage;
  measurement: Measurement;
  /** Port of the local static server the plugin fetches from during development. */
  port?: number;
  /** Directory holding the captured font binaries, copied next to the plugin. */
  fontsSourceDir?: string | null;
}

const DEFAULT_PORT = 4177;

export async function writePluginBundle(options: BundleOptions): Promise<void> {
  const { outDir, ir } = options;
  const pluginDir = path.join(outDir, 'plugin');
  const port = options.port ?? DEFAULT_PORT;
  await fs.mkdir(pluginDir, { recursive: true });

  const codeTemplate = await fs.readFile(new URL('code.js', TEMPLATE_DIR), 'utf8');
  const uiTemplate = await fs.readFile(new URL('ui.html', TEMPLATE_DIR), 'utf8');

  const manifest = {
    name: `ST-DIR import · ${ir.meta.title}`.slice(0, 60),
    id: 'stdir-figma-local',
    api: '1.0.0',
    main: 'code.js',
    ui: 'ui.html',
    documentAccess: 'dynamic-page',
    editorType: ['figma'],
    networkAccess: {
      allowedDomains: ['none'],
      devAllowedDomains: [`http://localhost:${port}`, `http://127.0.0.1:${port}`],
      reasoning: 'Local development import: the plugin streams the measured IR and its assets from a static server on this machine.',
    },
  };
  await fs.writeFile(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await fs.writeFile(
    path.join(pluginDir, 'code.js'),
    codeTemplate.replace('__STDIR_ORIGIN__', `http://localhost:${port}`),
  );
  await fs.writeFile(
    path.join(pluginDir, 'ui.html'),
    uiTemplate
      .replaceAll('__STDIR_ORIGIN__', `http://localhost:${port}`)
      .replace('__STDIR_TITLE__', escapeHtml(ir.meta.title))
      .replace('__STDIR_COUNTS__', escapeHtml(`${ir.nodes.length} layers · ${ir.stats.texts} text · ${ir.stats.images} image`)),
  );

  // Fonts travel with the bundle because Figma cannot load a font file from a
  // plugin: the designer has to install these on their machine first.
  const fontSource = options.fontsSourceDir;
  if (fontSource) {
    const fontDir = path.join(pluginDir, 'fonts');
    const fontFiles = await fs.readdir(fontSource).catch(() => []);
    if (fontFiles.length > 0) {
      await fs.mkdir(fontDir, { recursive: true });
      for (const file of fontFiles) {
        await fs.copyFile(path.join(fontSource, file), path.join(fontDir, file));
      }
    }
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export interface ReportOptions {
  outDir: string;
  ir: IRPage;
  measurement: Measurement;
  prepare?: PrepareResult;
}

export async function writeReport(options: ReportOptions): Promise<void> {
  const { ir, measurement, prepare } = options;
  const annotated = ir.nodes.filter((n) => n.notes?.length);
  const hidden = ir.nodes.filter((n) => n.visible === false);
  const texts = ir.nodes.filter((n) => n.kind === 'text');
  const images = ir.nodes.filter((n) => n.kind === 'image');
  const noteCount = new Map<string, number>();
  for (const node of annotated) {
    for (const note of node.notes ?? []) {
      const bucket = note.replace(/\d+/g, 'N');
      noteCount.set(bucket, (noteCount.get(bucket) ?? 0) + 1);
    }
  }
  const fontList = ir.fonts.map((f) => `\`${f.family} ${f.style}\`${f.file ? ` — file \`${f.file}\`` : ' — no captured font file'}`);

  const lines: string[] = [];
  lines.push(`# Figma import report — ${ir.meta.title || ir.meta.url || 'ST-DIR export'}`);
  lines.push('');
  lines.push(`Source: \`${ir.meta.url || '(no URL recorded)'}\``);
  const geometryLine =
    ir.meta.mode === 'storyboard' && ir.panels && ir.panels.length > 0
      ? `Geometry: **measured render** (${measurement.viewport[0]}×${measurement.viewport[1]} viewport). Page is ${ir.meta.documentHeight}px tall; the file is a ${ir.panels.length}-panel storyboard of ${ir.page.width}×${ir.page.height}px.`
      : `Geometry: **measured render** (${measurement.viewport[0]}×${measurement.viewport[1]}, document ${ir.page.width}×${ir.page.height}px)`;
  lines.push(geometryLine);
  lines.push(`Generated: ${ir.meta.generatedAt}`);
  lines.push('');
  lines.push('## What was produced');
  lines.push('');
  lines.push('| Item | Count |');
  lines.push('|---|---|');
  lines.push(`| Layers | ${ir.nodes.length} |`);
  lines.push(`| Frames | ${ir.stats.frames} |`);
  lines.push(`| Text nodes | ${ir.stats.texts} |`);
  lines.push(`| Image nodes | ${ir.stats.images} |`);
  lines.push(`| Empty structural layers | ${ir.stats.rects} |`);
  lines.push(`| Assets | ${Object.keys(ir.assets).length} |`);
  lines.push(`| Font styles | ${ir.fonts.length} |`);
  lines.push(`| Layers with annotations | ${annotated.length} |`);
  lines.push(`| Measured DOM nodes | ${ir.meta.measuredNodes} |`);
  lines.push(`| Duplicate layers hidden | ${hidden.length} |`);
  lines.push('');
  lines.push('## How to import');
  lines.push('');
  lines.push('```bash');
  const relOut = path.relative(process.cwd(), options.outDir);
  const outRef = relOut && !relOut.startsWith('..') ? relOut : options.outDir;
  lines.push(`npx tsx src/figma/serve.ts --dir ${outRef} --port 4177`);
  lines.push('# Figma desktop → Plugins → Development → Import plugin from manifest…');
  lines.push(`# pick ${path.join(outRef, 'plugin', 'manifest.json')}`);
  lines.push('# then run the plugin in the target file');
  lines.push('```');
  lines.push('');
  lines.push('## Honest limits');
  lines.push('');
  lines.push('- Geometry is the rendered box of each measured node, so it is pixel position, not an editable auto-layout structure. Moving one layer does not move its neighbours.');
  lines.push('- Scroll-linked motion is not carried over: the file is the layout at rest. Scroll timelines live only in the ST-DIR export (`kinetics.json`).');
  lines.push('- Figma text nodes are fixed-size boxes with the measured wrapping. Editing a long string can overflow the box instead of reflowing.');
  if (ir.fonts.length > 0) {
    lines.push('- Custom fonts must be installed on the machine running Figma; a plugin cannot register a font file. Without them Figma substitutes and text metrics shift.');
  }
  lines.push('');
  lines.push('## Fonts');
  lines.push('');
  for (const line of fontList) lines.push(`- ${line}`);
  lines.push('');
  if (prepare && (prepare.converted > 0 || prepare.downscaled.length > 0 || prepare.unsupported.length > 0)) {
    lines.push('## Asset preparation');
    lines.push('');
    for (const note of prepare.notes) lines.push(`- ${note}`);
    for (const item of prepare.unsupported) lines.push(`- failed: ${item}`);
    lines.push('');
  }
  if (noteCount.size > 0) {
    lines.push('## Per-layer annotations');
    lines.push('');
    lines.push('| Note | Layers |');
    lines.push('|---|---|');
    for (const [note, count] of [...noteCount].sort((a, b) => b[1] - a[1])) {
      lines.push(`| ${note} | ${count} |`);
    }
    lines.push('');
  }
  if (annotated.length > 0) {
    lines.push('## Annotated layers (first 25)');
    lines.push('');
    for (const node of annotated.slice(0, 25)) {
      lines.push(`- \`${node.id}\` (${node.kind}) — ${node.notes!.join('; ')}`);
    }
    lines.push('');
  }
  if (measurement.consoleErrors.length > 0) {
    lines.push('## Console errors during measurement');
    lines.push('');
    for (const err of measurement.consoleErrors.slice(0, 10)) lines.push(`- \`${err}\``);
    lines.push('');
  }
  lines.push('## Text and media coverage');
  lines.push('');
  lines.push(`- Text layers: ${texts.length} of ${ir.nodes.length}.`);
  lines.push(`- Image layers: ${images.length}; ${Object.values(ir.assets).filter((a) => a.convertedFrom).length} were re-encoded to PNG.`);
  lines.push('');

  await fs.writeFile(path.join(options.outDir, 'REPORT.md'), `${lines.join('\n')}\n`);
}
