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
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { IRPage } from './types.js';
import type { Measurement } from './measure.js';
import { parseOpenTypeMeta, resolveFigmaFontName, type OpenTypeMeta } from './font-meta.js';

const exec = promisify(execFile);
const TEMPLATE_DIR = new URL('./plugin-template/', import.meta.url);

const MAX_EDGE = 4096;
const MAX_NATIVE_SVG_BYTES = 128 * 1024;
const OPAQUE_PNG_JPEG_THRESHOLD = 1024 * 1024;

export interface PrepareResult {
  converted: number;
  nativeVectors: number;
  videoStills: number;
  deduped: number;
  savedBytes: number;
  downscaled: string[];
  unsupported: string[];
  notes: string[];
}

export type MediaFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'svg' | 'mp4' | 'webm' | 'unknown';

/**
 * Sniffs the real container format from file bytes.
 *
 * Extensions lie: on `raw-garonzi1925` all 48 files named `.jpg` are AVIF
 * (`ftypavif`), and `raw-shopify-winter2026` ships WebP files named `.png`.
 * Also detects MP4/WebM videos so they extract cleanly to a still frame instead
 * of failing or exploding into hundreds of ImageMagick frames.
 */
export function sniffImageFormat(buf: Buffer): MediaFormat {
  if (buf.length < 12) return 'unknown';
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpeg';
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (brand === 'avif' || brand === 'avis' || brand === 'heic' || brand === 'heix' || brand === 'mif1') return 'avif';
    if (['isom', 'iso2', 'mp41', 'mp42', 'M4V ', 'qt  ', 'avc1', 'dash', 'MSNV'].includes(brand)) return 'mp4';
  }
  const head = buf.toString('utf8', 0, Math.min(buf.length, 400));
  if (/<svg[\s>]/i.test(head)) return 'svg';
  return 'unknown';
}

/**
 * Decides whether an SVG is safe to keep as a native Figma vector
 * (`figma.createNodeFromSvg`) vs rasterising to PNG.
 */
export function isSafeFigmaSvg(svgText: string): { safe: boolean; reason?: string } {
  if (Buffer.byteLength(svgText, 'utf8') > MAX_NATIVE_SVG_BYTES) {
    return { safe: false, reason: 'exceeds 128 KB native vector budget' };
  }
  if (/<(foreignObject|script|filter|image)\b/i.test(svgText)) {
    return { safe: false, reason: 'uses filter/foreignObject/embedded image' };
  }
  if (/\b(fill-current|stroke-current)\b/.test(svgText)) {
    return { safe: false, reason: 'relies on external CSS utility classes' };
  }
  if (!/(viewBox|width)\s*=/i.test(svgText)) {
    return { safe: false, reason: 'missing viewBox or width' };
  }
  return { safe: true };
}

function parseSvgSize(svgText: string): { width: number; height: number } | null {
  const head = svgText.slice(0, 2000);
  const vb = /viewBox=["']([\d.\s-]+)["']/.exec(head);
  if (vb) {
    const parts = vb[1]!.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) return { width: parts[2]!, height: parts[3]! };
  }
  const wAttr = /width=["']([\d.]+)/.exec(head);
  const hAttr = /height=["']([\d.]+)/.exec(head);
  if (wAttr && hAttr && Number(wAttr[1]) > 0 && Number(hAttr[1]) > 0) {
    return { width: Number(wAttr[1]), height: Number(hAttr[1]) };
  }
  return null;
}

async function isOpaqueImage(filePath: string): Promise<boolean> {
  try {
    const { stdout } = await exec('magick', ['identify', '-format', '%[opaque]', filePath]);
    return stdout.trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

function shortSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

const FIGMA_NATIVE = new Set<MediaFormat>(['png', 'jpeg', 'gif']);

/**
 * Normalises and optimises every asset for both the local Figma plugin and the
 * hybrid MCP (`upload_assets` + `use_figma`) path:
 *
 *  - Clean standalone SVGs (<= 128 KB, no filters/foreignObject/CSS-only classes,
 *    not used as CSS background fills) are preserved as `.svg` so Figma imports
 *    them as native editable vectors (`figma.createNodeFromSvg`).
 *  - Complex/oversized SVGs and SVG CSS fills are rasterised via `rsvg-convert`
 *    (falling back to ImageMagick), capped at 4096px.
 *  - MP4/WebM videos extract frame 0 via `ffmpeg` (JPEG for opaque MP4, PNG for
 *    potentially alpha-channel WebM).
 *  - Non-native rasters (WebP, AVIF) re-encode to JPEG q92 when opaque (5–10×
 *    smaller than lossless PNG) or PNG when transparent.
 *  - Oversized native images (> 4096px) are downscaled, and > 1 MB opaque PNGs
 *    are compressed to JPEG q92 when it saves > 40% bytes.
 *  - Identical prepared assets are deduplicated by SHA-256 on disk.
 */
export async function prepareAssets(ir: IRPage, pluginAssetsDir: string): Promise<PrepareResult> {
  const result: PrepareResult = {
    converted: 0,
    nativeVectors: 0,
    videoStills: 0,
    deduped: 0,
    savedBytes: 0,
    downscaled: [],
    unsupported: [],
    notes: [],
  };
  const renamed: string[] = [];

  // Assets referenced as frame background-image fills require a raster IMAGE paint
  // (Figma cannot attach a `createNodeFromSvg` tree as a fill paint).
  const usedAsFill = new Set<string>();
  for (const node of ir.nodes) {
    for (const fill of node.fills ?? []) {
      if (fill.type === 'image') usedAsFill.add(fill.asset);
    }
  }

  for (const [assetKey, asset] of Object.entries(ir.assets)) {
    const file = path.join(pluginAssetsDir, asset.file);
    const bytes = await fs.readFile(file).catch(() => null);
    if (!bytes) {
      result.unsupported.push(`${asset.file}: unreadable`);
      continue;
    }
    const format = sniffImageFormat(bytes);

    // 1. SVG: preserve native vector when Figma-safe; otherwise rasterise cleanly.
    if (format === 'svg') {
      const svgText = bytes.toString('utf8');
      const safety = isSafeFigmaSvg(svgText);
      const svgSize = parseSvgSize(svgText);
      if (svgSize && (asset.width === 0 || asset.height === 0)) {
        asset.width = Math.round(svgSize.width);
        asset.height = Math.round(svgSize.height);
      }

      if (!usedAsFill.has(assetKey) && safety.safe) {
        const target = asset.file.endsWith('.svg') ? asset.file : `${asset.file.replace(/\.[^.]+$/, '')}.svg`;
        if (target !== asset.file) {
          await fs.rename(file, path.join(pluginAssetsDir, target));
          asset.file = target;
        }
        asset.kind = 'svg';
        asset.bytes = bytes.byteLength;
        asset.sha256 = shortSha256(bytes);
        result.nativeVectors += 1;
        continue;
      }

      const target = `${asset.file.replace(/\.[^.]+$/, '')}.png`;
      const targetPath = path.join(pluginAssetsDir, target);
      try {
        let rasterised = false;
        if (svgSize && svgSize.width > 0 && svgSize.height > 0) {
          const factor = Math.max(1, Math.min(4, MAX_EDGE / Math.max(svgSize.width, svgSize.height)));
          const outW = Math.min(MAX_EDGE, Math.max(1, Math.round(svgSize.width * factor)));
          try {
            await exec('rsvg-convert', ['-w', String(outW), '--keep-aspect-ratio', '-o', targetPath, file]);
            rasterised = true;
          } catch {
            rasterised = false;
          }
        }
        if (!rasterised) {
          await exec('magick', ['-density', '384', '-background', 'none', file, '-resize', `${MAX_EDGE}x${MAX_EDGE}>`, targetPath]);
        }
        await fs.rm(file, { force: true });
        const outBuf = await fs.readFile(targetPath);
        const previous = asset.file;
        asset.file = target;
        asset.bytes = outBuf.byteLength;
        asset.kind = 'raster';
        asset.convertedFrom = 'svg';
        asset.sha256 = shortSha256(outBuf);
        result.converted += 1;
        renamed.push(`${previous} → ${target} (svg rasterised: ${usedAsFill.has(assetKey) ? 'css fill' : safety.reason})`);
        const size = await readHeaderSize(targetPath);
        if (size) {
          asset.width = size.width;
          asset.height = size.height;
        }
      } catch (err) {
        result.unsupported.push(`${asset.file}: ${String(err).slice(0, 120)}`);
      }
      continue;
    }

    // 2. Video (MP4/WebM): extract single still frame via ffmpeg.
    if (format === 'mp4' || format === 'webm') {
      const ext = format === 'webm' ? '.png' : '.jpg';
      const target = `${asset.file.replace(/\.[^.]+$/, '')}${ext}`;
      const targetPath = path.join(pluginAssetsDir, target);
      const vf = `scale='min(${MAX_EDGE},iw)':'min(${MAX_EDGE},ih)':force_original_aspect_ratio=decrease`;
      const extra = ext === '.jpg' ? ['-q:v', '2'] : [];
      try {
        await exec('ffmpeg', ['-y', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', vf, ...extra, targetPath]);
        await fs.rm(file, { force: true });
        const outBuf = await fs.readFile(targetPath);
        const previous = asset.file;
        result.savedBytes += Math.max(0, bytes.byteLength - outBuf.byteLength);
        asset.file = target;
        asset.bytes = outBuf.byteLength;
        asset.kind = 'raster';
        asset.convertedFrom = format;
        asset.sha256 = shortSha256(outBuf);
        result.converted += 1;
        result.videoStills += 1;
        renamed.push(`${previous} → ${target} (${format} frame 0)`);
        const size = await readHeaderSize(targetPath);
        if (size) {
          asset.width = size.width;
          asset.height = size.height;
        }
      } catch (err) {
        result.unsupported.push(`${asset.file}: ${String(err).slice(0, 120)}`);
      }
      continue;
    }

    // 3. Native rasters (PNG/JPEG/GIF): downscale if > 4096px, optionally JPEG-compress huge opaque PNGs.
    const native = FIGMA_NATIVE.has(format);
    const headerSize = await readHeaderSize(file);
    if (headerSize) {
      asset.width = headerSize.width;
      asset.height = headerSize.height;
    }
    const tooBig = Math.max(asset.width, asset.height) > MAX_EDGE;

    if (native && !tooBig) {
      if (format === 'png' && bytes.byteLength > OPAQUE_PNG_JPEG_THRESHOLD && (await isOpaqueImage(file))) {
        const jpgName = `${asset.file.replace(/\.[^.]+$/, '')}.jpg`;
        const jpgPath = path.join(pluginAssetsDir, jpgName);
        try {
          await exec('magick', [file, '-strip', '-quality', '92', jpgPath]);
          const jpgBuf = await fs.readFile(jpgPath);
          if (jpgBuf.byteLength < bytes.byteLength * 0.6) {
            await fs.rm(file, { force: true });
            result.savedBytes += bytes.byteLength - jpgBuf.byteLength;
            const previous = asset.file;
            asset.file = jpgName;
            asset.bytes = jpgBuf.byteLength;
            asset.kind = 'raster';
            asset.convertedFrom = 'opaque-png';
            asset.sha256 = shortSha256(jpgBuf);
            result.converted += 1;
            renamed.push(`${previous} → ${jpgName} (opaque PNG → JPEG, saved ${Math.round((bytes.byteLength - jpgBuf.byteLength) / 1024)}KB)`);
            continue;
          }
          await fs.rm(jpgPath, { force: true });
        } catch {
          await fs.rm(jpgPath, { force: true });
        }
      }
      asset.kind = 'raster';
      asset.bytes = bytes.byteLength;
      asset.sha256 = shortSha256(bytes);
      continue;
    }

    // 4. Non-native rasters (WebP/AVIF/unknown) or oversized native rasters.
    const opaque = format === 'jpeg' ? true : await isOpaqueImage(file);
    const outExt = opaque ? '.jpg' : '.png';
    const target = `${asset.file.replace(/\.[^.]+$/, '')}${outExt}`;
    const targetPath = path.join(pluginAssetsDir, target);
    const resize = tooBig ? ['-resize', `${MAX_EDGE}x${MAX_EDGE}>`] : [];
    const quality = outExt === '.jpg' ? ['-strip', '-quality', '92'] : ['-strip'];
    try {
      await exec('magick', [file, ...resize, ...quality, targetPath]);
      if (target !== asset.file) await fs.rm(file, { force: true });
      const outBuf = await fs.readFile(targetPath);
      const previous = asset.file;
      asset.file = target;
      asset.bytes = outBuf.byteLength;
      asset.kind = 'raster';
      asset.sha256 = shortSha256(outBuf);
      if (previous !== target || !native) {
        asset.convertedFrom = format === 'unknown' ? path.extname(previous) : format;
        result.converted += 1;
        renamed.push(`${previous} → ${target} (${asset.convertedFrom}${outExt === '.jpg' ? ', opaque→JPEG' : ''})`);
      }
      if (tooBig) result.downscaled.push(target);
      const size = await readHeaderSize(targetPath);
      if (size) {
        asset.width = size.width;
        asset.height = size.height;
      }
    } catch (err) {
      result.unsupported.push(`${asset.file}: ${String(err).slice(0, 120)}`);
    }
  }

  // 5. Deduplicate identical prepared files by (kind + sha256) so upload_assets
  //    and the plugin bundle store each distinct media blob once.
  const canonicalByDigest = new Map<string, string>();
  for (const asset of Object.values(ir.assets)) {
    if (!asset.sha256) continue;
    const digestKey = `${asset.kind ?? 'raster'}:${asset.sha256}`;
    const existing = canonicalByDigest.get(digestKey);
    if (!existing) {
      canonicalByDigest.set(digestKey, asset.file);
      continue;
    }
    if (existing !== asset.file) {
      await fs.rm(path.join(pluginAssetsDir, asset.file), { force: true });
      result.savedBytes += asset.bytes;
      result.deduped += 1;
      asset.file = existing;
    }
  }

  if (result.nativeVectors > 0) {
    result.notes.push(`${result.nativeVectors} clean SVG asset(s) kept as native vectors (imported via figma.createNodeFromSvg).`);
  }
  if (result.videoStills > 0) {
    result.notes.push(`${result.videoStills} video asset(s) extracted to frame-0 stills via ffmpeg.`);
  }
  if (result.converted > 0) {
    result.notes.push(`${result.converted} asset(s) converted/optimised for Figma (opaque→JPEG q92, alpha→PNG).`);
    for (const line of renamed.slice(0, 12)) result.notes.push(`  ${line}`);
  }
  if (result.deduped > 0) {
    result.notes.push(`${result.deduped} duplicate asset file(s) collapsed by SHA-256.`);
  }
  if (result.savedBytes > 10 * 1024) {
    result.notes.push(`Asset optimisation saved ~${Math.round(result.savedBytes / 1024)} KB.`);
  }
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

export interface FontPrepareResult {
  converted: number;
  copied: number;
  renamed: Record<string, string>;
  resolved: number;
}

/**
 * Detects whether a decompressed SFNT font carries CFF outlines (`OTTO` → .otf)
 * or TrueType outlines (0x00010000 / `true` → .ttf).
 */
export function sniffFontExtension(buf: Buffer): '.otf' | '.ttf' {
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OTTO') return '.otf';
  return '.ttf';
}

/**
 * Copies and decompresses captured fonts into `plugin/fonts/`, choosing the real
 * `.otf` or `.ttf` extension from the SFNT header, reading OpenType `name`/`fvar`
 * metadata from each binary, and updating `ir.fonts` with the exact `file`,
 * `figmaFamily`, and `figmaStyle` that Figma indexes locally.
 */
export async function prepareFonts(
  ir: IRPage,
  fontsSourceDir: string | null | undefined,
  pluginFontsDir: string,
): Promise<FontPrepareResult> {
  const result: FontPrepareResult = { converted: 0, copied: 0, renamed: {}, resolved: 0 };
  if (!fontsSourceDir) return result;
  const fontFiles = await fs.readdir(fontsSourceDir).catch(() => []);
  if (fontFiles.length === 0) return result;

  await fs.mkdir(pluginFontsDir, { recursive: true });
  const metaByFile = new Map<string, OpenTypeMeta>();

  for (const file of fontFiles) {
    const from = path.join(fontsSourceDir, file);
    const stat = await fs.stat(from).catch(() => null);
    if (!stat?.isFile()) continue;

    if (/\.woff2?$/i.test(file)) {
      const tmp = path.join(pluginFontsDir, `${file}.sfnt.tmp`);
      let decompressed = false;
      if (/\.woff2$/i.test(file)) {
        try {
          // The CLI takes -o; passing a second positional is rejected.
          await exec('fonttools', ['ttLib.woff2', 'decompress', '-o', tmp, from]);
          decompressed = true;
        } catch {
          try {
            await exec('python3', [
              '-c',
              'import sys,fontTools.ttLib.woff2 as w; w.decompress(sys.argv[1], sys.argv[2])',
              from,
              tmp,
            ]);
            decompressed = true;
          } catch {
            decompressed = false;
          }
        }
      } else {
        try {
          await exec('python3', [
            '-c',
            'import sys; from fontTools.ttLib import TTFont; TTFont(sys.argv[1]).save(sys.argv[2])',
            from,
            tmp,
          ]);
          decompressed = true;
        } catch {
          decompressed = false;
        }
      }

      if (decompressed) {
        try {
          const buf = await fs.readFile(tmp);
          const ext = sniffFontExtension(buf);
          const finalName = file.replace(/\.woff2?$/i, ext);
          await fs.rename(tmp, path.join(pluginFontsDir, finalName));
          result.renamed[file] = finalName;
          result.converted += 1;
          const meta = parseOpenTypeMeta(buf);
          if (meta) metaByFile.set(finalName, meta);
          continue;
        } catch {
          await fs.rm(tmp, { force: true });
        }
      } else {
        await fs.rm(tmp, { force: true });
      }
    }

    const dest = path.join(pluginFontsDir, file);
    await fs.copyFile(from, dest);
    result.copied += 1;
    const buf = await fs.readFile(dest).catch(() => null);
    if (buf) {
      const meta = parseOpenTypeMeta(buf);
      if (meta) metaByFile.set(file, meta);
    }
  }

  for (const font of ir.fonts) {
    if (!font.file) continue;
    const mapped = result.renamed[font.file];
    if (mapped) font.file = mapped;
    const meta = metaByFile.get(font.file);
    if (meta) {
      const figmaName = resolveFigmaFontName(meta, font.weight);
      font.figmaFamily = figmaName.family;
      font.figmaStyle = figmaName.style;
      if (meta.postScriptName) font.postScriptName = meta.postScriptName;
      if (meta.variable) font.variable = true;
      result.resolved += 1;
    }
  }
  return result;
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
  // plugin: the designer has to install these on their machine first. Callers that
  // already ran `prepareFonts` before writing `ir.json` pass `fontsSourceDir: null`.
  if (options.fontsSourceDir) {
    await prepareFonts(ir, options.fontsSourceDir, path.join(pluginDir, 'fonts'));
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
  const fontList = ir.fonts.map((f) => {
    const figmaPart = f.figmaFamily
      ? ` → Figma \`${f.figmaFamily} ${f.figmaStyle || f.style}\`${f.variable ? ' (variable)' : ''}`
      : '';
    const filePart = f.file ? ` — file \`${f.file}\`` : ' — no captured font file';
    return `\`${f.family} ${f.style}\`${figmaPart}${filePart}`;
  });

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
    const installable = ir.fonts.filter((f) => f.file && /\.(otf|ttf)$/i.test(f.file));
    if (installable.length > 0) {
      lines.push(
        `- ${installable.length} installable font file(s) (.ttf/.otf) were written to \`plugin/fonts/\`; install those before importing.`,
      );
    }
    const webOnly = ir.fonts.filter((f) => f.file && /\.woff2?$/i.test(f.file));
    if (webOnly.length > 0) {
      lines.push(
        `- ${webOnly.length} font file(s) remained as .woff2/.woff (fonttools unavailable); convert them to .ttf/.otf before installing.`,
      );
    }
    const cssNames = ir.fonts.filter((f) => !f.figmaFamily && /^(font|ui-|system-|-apple-)/i.test(f.family));
    if (cssNames.length > 0) {
      lines.push(
        `- ${cssNames.length} font name(s) came from a CSS stack with no captured binary ` +
          `(${cssNames.map((f) => `\`${f.family}\``).join(', ')}); set the Figma family name manually.`,
      );
    }
  }
  lines.push('');
  lines.push('## Fonts');
  lines.push('');
  for (const line of fontList) lines.push(`- ${line}`);
  lines.push('');
  if (
    prepare &&
    (prepare.converted > 0 ||
      prepare.nativeVectors > 0 ||
      prepare.videoStills > 0 ||
      prepare.deduped > 0 ||
      prepare.downscaled.length > 0 ||
      prepare.unsupported.length > 0)
  ) {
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
