/**
 * Measured render → Figma IR.
 *
 * Design rules (all auditable in the emitted IR, not implicit):
 *  - One Figma frame per measured node that has children or a paint of its own.
 *  - The DOM parent chain is kept as measured. There is NO reparenting: frames only
 *    clip when `clipsContent` is set from the measured `overflow`, so a child that
 *    paints outside its parent in the browser also paints outside in Figma. An
 *    earlier "lifting" repair reordered paint and blanked a whole panel (see
 *    docs/FIGMA_CONVERTER.md).
 *  - Text becomes a fixed-size TEXT node with the measured line box, so wrapping
 *    and alignment match the render instead of reflowing with Figma's metrics. When
 *    the source element also paints a box, that paint moves to a wrapper frame
 *    because Figma text nodes cannot carry fills.
 *  - Images/backgrounds become image paints. SVG is rasterised at emit time, because
 *    `figma.createImage` accepts PNG/JPEG/GIF only.
 *  - Content the probe captured as a dense raster replaces its DOM children: those
 *    children are animated copies that report opacity 0 at that stop.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { MeasuredElement, Measurement } from './measure.js';
import type { IRAsset, IREffect, IRFont, IRNode, IRPage, IRPaint, IRText } from './types.js';

const TRANSPARENT = new Set(['rgba(0, 0, 0, 0)', 'transparent', '']);

function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/** CSS colour → `#rrggbbaa`-free hex + alpha, as Figma wants 0..1 floats. */
export function parseColor(css: string): { hex: string; alpha: number } | null {
  const c = (css ?? '').trim();
  if (!c || TRANSPARENT.has(c)) return null;
  if (c.startsWith('#')) {
    const h = c.slice(1);
    if (h.length === 3) return { hex: `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`, alpha: 1 };
    if (h.length === 6) return { hex: `#${h}`, alpha: 1 };
    if (h.length === 8) return { hex: `#${h.slice(0, 6)}`, alpha: Number.parseInt(h.slice(6, 8), 16) / 255 };
    return null;
  }
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(c);
  if (!m) return null;
  const to = (v: string) => Math.max(0, Math.min(255, Math.round(Number(v))));
  const hex = `#${[to(m[1]!), to(m[2]!), to(m[3]!)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const alpha = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])));
  return { hex, alpha };
}

function cssUrl(value: string): string | null {
  const m = /url\((["']?)([^"')]+)\1\)/.exec(value ?? '');
  return m ? m[2]!.trim() : null;
}

/** Splits a CSS value on top-level commas (outside nested `(...)`). */
function splitTopLevelCommas(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      out.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/** Extracts the balanced interior of the first `linear-gradient(...)` call in CSS. */
export function parseLinearGradient(
  css: string,
): { angleDeg: number; stops: Array<{ position: number; color: string; opacity?: number }> } | null {
  const idx = (css ?? '').toLowerCase().indexOf('linear-gradient(');
  if (idx < 0) return null;
  let depth = 0;
  let end = -1;
  const start = idx + 'linear-gradient('.length;
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === '(') depth += 1;
    else if (css[i] === ')') {
      if (depth === 0) {
        end = i;
        break;
      }
      depth -= 1;
    }
  }
  if (end < 0) return null;
  const parts = splitTopLevelCommas(css.slice(start, end));
  if (parts.length < 2) return null;

  let angleDeg = 180;
  let stopStart = 0;
  const first = parts[0]!.toLowerCase();
  const degM = /^(-?[\d.]+)(deg|rad|turn|grad)$/.exec(first);
  if (degM) {
    const v = Number(degM[1]);
    const u = degM[2];
    angleDeg = u === 'rad' ? (v * 180) / Math.PI : u === 'turn' ? v * 360 : u === 'grad' ? v * 0.9 : v;
    stopStart = 1;
  } else if (first.startsWith('to ')) {
    const dirMap: Record<string, number> = {
      'to top': 0,
      'to top right': 45,
      'to right top': 45,
      'to right': 90,
      'to bottom right': 135,
      'to right bottom': 135,
      'to bottom': 180,
      'to bottom left': 225,
      'to left bottom': 225,
      'to left': 270,
      'to top left': 315,
      'to left top': 315,
    };
    const normDir = first.replace(/\s+/g, ' ').trim();
    if (normDir in dirMap) {
      angleDeg = dirMap[normDir]!;
      stopStart = 1;
    }
  }

  const rawStops: Array<{ color: string; alpha: number; pos: number | null }> = [];
  for (let i = stopStart; i < parts.length; i += 1) {
    const token = parts[i]!;
    const colorMatch = /(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}|\btransparent\b)/.exec(token);
    if (!colorMatch) continue;
    const rawColor = colorMatch[1]!;
    const parsed = rawColor === 'transparent' ? { hex: '#000000', alpha: 0 } : parseColor(rawColor);
    if (!parsed) continue;
    const rest = token.slice(colorMatch.index + rawColor.length).trim();
    const pctMatch = /(-?[\d.]+)%/.exec(rest);
    const pos = pctMatch ? Math.max(0, Math.min(1, Number(pctMatch[1]) / 100)) : null;
    rawStops.push({ color: parsed.hex, alpha: parsed.alpha, pos });
  }
  if (rawStops.length < 2) return null;

  if (rawStops[0]!.pos === null) rawStops[0]!.pos = 0;
  if (rawStops[rawStops.length - 1]!.pos === null) rawStops[rawStops.length - 1]!.pos = 1;
  for (let i = 1; i < rawStops.length - 1; i += 1) {
    if (rawStops[i]!.pos !== null) continue;
    let next = i + 1;
    while (next < rawStops.length && rawStops[next]!.pos === null) next += 1;
    const prevPos = rawStops[i - 1]!.pos!;
    const nextPos = rawStops[next]!.pos!;
    const span = next - (i - 1);
    for (let k = i; k < next; k += 1) {
      rawStops[k]!.pos = prevPos + ((nextPos - prevPos) * (k - (i - 1))) / span;
    }
  }

  return {
    angleDeg: round(((angleDeg % 360) + 360) % 360, 2),
    stops: rawStops.map((s) => ({
      position: round(s.pos ?? 0, 4),
      color: s.color,
      ...(s.alpha < 0.999 ? { opacity: round(s.alpha, 3) } : {}),
    })),
  };
}

/** Parses CSS `box-shadow` (as serialised by Chromium `getComputedStyle`) into Figma effects. */
export function parseBoxShadow(css: string): IREffect[] {
  const raw = (css ?? '').trim();
  if (!raw || raw === 'none') return [];
  const effects: IREffect[] = [];
  for (const part of splitTopLevelCommas(raw)) {
    const inset = /\binset\b/i.test(part);
    const colorMatch = /(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8})/.exec(part);
    const parsed = colorMatch ? parseColor(colorMatch[1]!) : { hex: '#000000', alpha: 1 };
    if (!parsed || parsed.alpha <= 0) continue;
    const withoutColor = (colorMatch
      ? part.slice(0, colorMatch.index) + ' ' + part.slice(colorMatch.index + colorMatch[1]!.length)
      : part
    ).replace(/\binset\b/gi, '');
    const nums = [...withoutColor.matchAll(/(-?[\d.]+)(?:px)?\b/g)].map((m) => Number(m[1]));
    if (nums.length < 2) continue;
    const offsetX = round(nums[0] ?? 0, 2);
    const offsetY = round(nums[1] ?? 0, 2);
    const radius = round(Math.max(0, nums[2] ?? 0), 2);
    const spread = round(nums[3] ?? 0, 2);
    if (offsetX === 0 && offsetY === 0 && radius === 0 && spread === 0) continue;
    effects.push({
      type: inset ? 'INNER_SHADOW' : 'DROP_SHADOW',
      color: parsed.hex,
      opacity: round(parsed.alpha, 3),
      offsetX,
      offsetY,
      radius,
      spread,
    });
  }
  return effects;
}

function sanitizeAssetName(url: string): string {
  const base = url.split('?')[0]!.split('/').pop() ?? 'asset';
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 8);
  return `${hash}_${clean}`;
}

function figmaBlend(css: string): string | undefined {
  const v = (css ?? '').trim();
  if (!v || v === 'normal') return undefined;
  const map: Record<string, string> = {
    'soft-light': 'SOFT_LIGHT',
    'hard-light': 'HARD_LIGHT',
    multiply: 'MULTIPLY',
    screen: 'SCREEN',
    overlay: 'OVERLAY',
    darken: 'DARKEN',
    lighten: 'LIGHTEN',
    'color-dodge': 'COLOR_DODGE',
    'color-burn': 'COLOR_BURN',
    difference: 'DIFFERENCE',
    exclusion: 'EXCLUSION',
    hue: 'HUE',
    saturation: 'SATURATION',
    color: 'COLOR',
    luminosity: 'LUMINOSITY',
  };
  return map[v];
}

function fontStyleFor(weight: number): string {
  if (weight <= 100) return 'Thin';
  if (weight <= 200) return 'ExtraLight';
  if (weight <= 300) return 'Light';
  if (weight <= 400) return 'Regular';
  if (weight <= 500) return 'Medium';
  if (weight <= 600) return 'SemiBold';
  if (weight <= 700) return 'Bold';
  if (weight <= 800) return 'ExtraBold';
  return 'Black';
}

function textCaseFor(css: string): IRText['textCase'] | undefined {
  if (css === 'uppercase') return 'UPPER';
  if (css === 'lowercase') return 'LOWER';
  if (css === 'capitalize') return 'TITLE';
  return undefined;
}

function alignFor(css: string): IRText['align'] {
  if (css === 'center') return 'CENTER';
  if (css === 'right' || css === 'end') return 'RIGHT';
  if (css === 'justify') return 'JUSTIFIED';
  return 'LEFT';
}

/** A box `inner` is inside `outer` when its painted area is contained, allowing 2px slack. */
function contains(outer: { x: number; y: number; w: number; h: number }, inner: { x: number; y: number; w: number; h: number }): boolean {
  const slack = 2;
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.w <= outer.x + outer.w + slack &&
    inner.y + inner.h <= outer.y + outer.h + slack
  );
}

export interface BuildOptions {
  /**
   * Candidate roots for `/assets/...` URLs, tried in order. A probe run keeps media
   * in `<run>/assets/media`, while the built app keeps copies in
   * `<run>/app/public/assets` and `<run>/app/dist/assets`; a bundle must resolve all.
   */
  assetRoots: string[];
  /** Where bundled assets are written, usually `<out>/plugin/assets`. */
  assetsOutDir: string;
  /** Optional font manifest from the probe (`assets/manifest.json`). */
  fontManifest?: Array<{ family: string; weight?: string; path: string }>;
  title: string;
  url: string;
  pageName?: string;
  /** Largest image edge accepted by Figma's createImage is 4096. */
  maxImageEdge?: number;
  /**
   * Only keep elements whose box intersects this document band, and shift them so
   * the band's top becomes y=0. Used by storyboard panels.
   */
  window?: { y0: number; y1: number };
  /** Panel index stamped on emitted nodes (storyboard mode). */
  panel?: number;
  /** Reuse an asset plan across panels so each file is copied once. */
  plan?: AssetPlan;
  /**
   * Probe trace for the same page. Used as a fallback source of last resort for
   * content the exported DOM does not carry: WebGL/canvas surfaces exist only as
   * captured rasters (`shot`, `canvasFrames`) in the trace, so an empty canvas box
   * in the render would otherwise become an empty layer.
   */
  traceFallback?: {
    /** element id → raster paths, in the probe output. */
    shots: Map<string, string[]>;
    /**
     * Elements the probe captured as a dense raster (`denseRaster: 1`). Their DOM
     * children are animated copies the browser does not paint at this stop, so the
     * raster is the only truthful content (raw-sondaven elem_117: the heading lives
     * in dense-0.png while every child div reports opacity 0).
     */
    dense: Set<string>;
    /** Directories that may hold those rasters. */
    roots: string[];
  };
}

interface AssetPlan {
  assets: Record<string, IRAsset>;
  /** Remote URL → asset key, for images that must be embedded. */
  byUrl: Map<string, string>;
  /** Elements whose paint was dropped because the file was unavailable. */
  missing: string[];
  notes: string[];
}

export type { AssetPlan };

/** Detects 1x1 transparent GIF tracking beacons (e.g. 42-byte ga-audiences.bin). */
function isTrackingPixelGif(buf: Buffer): boolean {
  if (buf.length > 100 || buf.length < 10) return false;
  if (buf.toString('ascii', 0, 3) !== 'GIF') return false;
  const w = buf.readUInt16LE(6);
  const h = buf.readUInt16LE(8);
  return w <= 1 && h <= 1;
}

/** Resolves `/assets/...` and `data:` URLs against the probe output and copies them into the bundle. */
export async function planAssets(measurement: Measurement, options: BuildOptions): Promise<AssetPlan> {
  const assets: Record<string, IRAsset> = {};
  const byUrl = new Map<string, string>();
  const missing: string[] = [];
  const notes: string[] = [];
  let skippedTrackers = 0;
  await fs.mkdir(options.assetsOutDir, { recursive: true });

  /** Resolves a page URL against every candidate root; first existing file wins. */
  const resolveLocal = async (url: string): Promise<string | null> => {
    if (url.startsWith('data:')) return null;
    const stripped = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
    if (!stripped.startsWith('/')) return null;
    for (const root of options.assetRoots) {
      const candidate = path.join(root, stripped);
      const stat = await fs.stat(candidate).catch(() => null);
      if (stat?.isFile()) return candidate;
    }
    return null;
  };

  for (const el of measurement.elements) {
    const srcRaw = el.src && el.src !== 'inline-svg' ? el.src : null;
    const mediaRaw = el.resolvedMediaSrc && el.resolvedMediaSrc !== 'inline-svg' ? el.resolvedMediaSrc : null;
    const bgRaw = cssUrl(el.style.backgroundImage);
    for (const url of [srcRaw, mediaRaw, bgRaw]) {
      if (!url || byUrl.has(url)) continue;
      if (url.startsWith('data:')) {
        const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
        if (!m) continue;
        const mime = m[1]!;
        const buffer = m[2] ? Buffer.from(m[3]!, 'base64') : Buffer.from(decodeURIComponent(m[3]!), 'utf8');
        if (isTrackingPixelGif(buffer)) {
          skippedTrackers += 1;
          continue;
        }
        const ext = mime.includes('svg') ? 'svg' : mime.includes('png') ? 'png' : mime.includes('jpeg') ? 'jpg' : 'bin';
        const key = sanitizeAssetName(`inline-${createHash('sha1').update(url).digest('hex').slice(0, 10)}.${ext}`);
        const target = path.join(options.assetsOutDir, key);
        await fs.writeFile(target, buffer);
        assets[key] = { file: key, bytes: buffer.byteLength, width: 0, height: 0, source: 'inline data URL' };
        byUrl.set(url, key);
        continue;
      }
      const filePath = await resolveLocal(url);
      if (!filePath) {
        missing.push(url);
        continue;
      }
      const stat = await fs.stat(filePath).catch(() => null);
      if (!stat?.isFile()) {
        missing.push(url);
        continue;
      }
      if (stat.size <= 100) {
        const head = await fs.readFile(filePath).catch(() => null);
        if (head && isTrackingPixelGif(head)) {
          skippedTrackers += 1;
          continue;
        }
      }
      const key = sanitizeAssetName(url);
      const target = path.join(options.assetsOutDir, key);
      await fs.copyFile(filePath, target);
      assets[key] = {
        file: key,
        bytes: stat.size,
        width: 0,
        height: 0,
        source: path.relative(path.dirname(options.assetRoots[0] ?? ''), filePath),
      };
      byUrl.set(url, key);
    }
  }

  if (skippedTrackers > 0) {
    notes.push(`${skippedTrackers} 1×1 tracking pixel GIF(s) skipped.`);
  }
  if (missing.length > 0) {
    notes.push(`${missing.length} media URL(s) not present in the probe output; those paints were dropped.`);
  }
  return { assets, byUrl, missing, notes };
}

/** Reads intrinsic size from PNG/JPEG/WebP/SVG headers without extra dependencies. */
async function intrinsicSize(filePath: string): Promise<{ width: number; height: number } | null> {  const buf = await fs.readFile(filePath).catch(() => null);
  if (!buf) return null;
  if (buf.length > 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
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
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length > 30) {
      const w = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
      const h = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8 ' && buf.length > 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8L' && buf.length > 25) {
      const bits = buf.readUInt32LE(21);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
    }
  }
  if (buf.toString('utf8', 0, 400).includes('<svg')) {
    const head = buf.toString('utf8', 0, 2000);
    const wAttr = /width=["']([\d.]+)/.exec(head);
    const hAttr = /height=["']([\d.]+)/.exec(head);
    const vb = /viewBox=["']([\d.\s-]+)["']/.exec(head);
    if (vb) {
      const parts = vb[1]!.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) return { width: parts[2]!, height: parts[3]! };
    }
    if (wAttr && hAttr) return { width: Number(wAttr[1]), height: Number(hAttr[1]) };
  }
  return null;
}

export async function buildIR(measurement: Measurement, options: BuildOptions): Promise<IRPage> {
  const plan = options.plan ?? (await planAssets(measurement, options));
  // A page may have several DOM roots: on raw-197historiasilustradas the header is
  // one root (52px, opacity 0.017) and the whole page body is another (1430x900).
  // Assuming the FIRST root is the page put every other root inside that 52px header
  // and clipped the file to blank white. Roots are siblings on the page instead.
  const roots = measurement.elements.filter((el) => !el.parentId);
  if (roots.length === 0) throw new Error('measurement has no root element (data-node container missing)');
  const rootEl = roots.reduce((a, b) => (b.box.w * b.box.h > a.box.w * a.box.h ? b : a), roots[0]!);

  // Storyboard panels measure one band of the document: keep only the elements
  // that intersect it, and express every box relative to the band top so the
  // panel frame is a viewport-sized crop rather than a whole-document copy.
  const band = options.window ?? null;
  const rootIds = new Set(roots.map((r) => r.id));
  const elements = band
    ? measurement.elements.filter((el) => {
        if (rootIds.has(el.id)) return true;
        // Filter in RAW document coordinates: `box.y` must not be compared against
        // the band after shifting, or every element fails the test.
        const b = el.box;
        return b.y + b.h > band.y0 - 1 && b.y < band.y1 + 1;
      })
    : measurement.elements;
  const byId = new Map(elements.map((el) => [el.id, el]));
  const shiftY = band ? band.y0 : 0;
  const boxOf = (el: MeasuredElement) => {
    const b = el.textBox ?? el.box;
    return { x: b.x, y: b.y - shiftY, w: b.w, h: b.h };
  };

  // Pre-write inline <svg> markup asynchronously before `emit` runs so
  // `prepareAssets` finds real files on disk (resolving `currentColor` to the
  // measured CSS hex color so standalone SVGs do not turn white icons black).
  const inlineSvgFor = new Map<string, string>();
  for (const el of elements) {
    if (!el.svgMarkup || el.tag !== 'svg') continue;
    const colorHex = parseColor(el.style.color)?.hex ?? '#000000';
    let markup = el.svgMarkup;
    if (/currentColor/i.test(markup)) {
      markup = markup.replace(/currentColor/gi, colorHex);
    }
    if (!/xmlns=/.test(markup)) {
      markup = markup.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    const key = `${el.id}__inline.svg`;
    const bytes = Buffer.from(markup, 'utf8');
    await fs.writeFile(path.join(options.assetsOutDir, key), bytes);
    plan.assets[key] = { file: key, bytes: bytes.byteLength, width: 0, height: 0, source: 'inline <svg> markup' };
    plan.byUrl.set(`svg:${el.id}`, key);
    inlineSvgFor.set(el.id, key);
  }

  // Pre-resolve canvas/WebGL rasters: `emit` is synchronous, so any filesystem work
  // has to happen here. Element id → bundled asset key.
  const canvasShotFor = new Map<string, string>();
  if (options.traceFallback) {
    for (const el of elements) {
      const isDense = options.traceFallback.dense.has(el.id);
      const hasResolvedMedia = Boolean(el.resolvedMediaSrc && plan.byUrl.has(el.resolvedMediaSrc));
      if ((el.hasText || el.src || hasResolvedMedia) && !isDense) continue;
      const candidates = options.traceFallback.shots.get(el.id);
      if (!candidates || candidates.length === 0) continue;
      // Prefer the last captured frame: it is the most settled pose.
      const chosen = candidates[candidates.length - 1]!;
      let resolved: string | null = null;
      for (const root of options.traceFallback.roots) {
        const p = path.join(root, chosen);
        const stat = await fs.stat(p).catch(() => null);
        if (stat?.isFile()) {
          resolved = p;
          break;
        }
      }
      if (!resolved) continue;
      const key = `${el.id}__shot.png`;
      await fs.copyFile(resolved, path.join(options.assetsOutDir, key));
      const stat = await fs.stat(path.join(options.assetsOutDir, key));
      plan.assets[key] = { file: key, bytes: stat.size, width: 0, height: 0, source: resolved };
      canvasShotFor.set(el.id, key);
    }
  }

  // --- pass 1: parent chain from measurement, repaired for out-of-parent boxes.
  const parentIndex = new Map<string, string | null>();
  const liftNotes = new Map<string, string>();
  for (const el of elements) {
    parentIndex.set(el.id, el.parentId);
  }
  // Parent chain is kept exactly as the DOM has it. No "lifting": Figma frames only
  // clip when `clipsContent` is true, which is set from the measured `overflow`, so a
  // child that paints outside its parent in the browser also paints outside in Figma.
  // Lifting was tried and it reorders paint layers — on `raw-polpharmabiologics` it put
  // a skewed teal panel above the hero and blanked the panel. Boxes outside their parent
  // are recorded as notes instead, so the report stays honest.
  for (const el of elements) {
    // Additional roots hang off the page frame so one Figma frame still holds the page.
    parentIndex.set(el.id, el.parentId ?? (el.id === rootEl.id ? null : rootEl.id));
    const parentEl = el.parentId ? byId.get(el.parentId) : null;
    if (parentEl) {
      // Compare in the SAME shifted coordinate space: `target` is band-relative while
      // `parentEl.box` is document-relative. Mixing them flagged nearly every node in
      // panels 1..N as "paints outside" (303/339 on raw-floema vs 6/45 in panel 0).
      const shiftedParent = { x: parentEl.box.x, y: parentEl.box.y - shiftY, w: parentEl.box.w, h: parentEl.box.h };
      if (!contains(shiftedParent, boxOf(el))) {
        liftNotes.set(el.id, `paints outside its parent box (parent ${parentEl.id}); kept in place to preserve stacking`);
      }
    }
  }
  // Re-root anything that lost its ancestor.
  for (const el of elements) {
    const parent = parentIndex.get(el.id);
    if (parent && !byId.has(parent)) parentIndex.set(el.id, rootEl.id);
  }
  // --- pass 2: node identity. Text-only leaves become TEXT, media becomes IMAGE/RECT.
  const nodes: IRNode[] = [];
  const indexById = new Map<string, number>();
  const childIds = new Map<string | null, string[]>();
  for (const el of elements) {
    const parent = el.id === rootEl.id ? null : parentIndex.get(el.id) ?? rootEl.id;
    const list = childIds.get(parent) ?? [];
    // Stable paint order: z-index, then DOM order.
    list.push(el.id);
    childIds.set(parent, list);
  }
  // CSS stacking propagation for transparent pass-through wrappers (e.g. ST-DIR
  // `*__slot` wrappers with `z-index: auto` hosting a `sticky z-[3]` child).
  // Without this, sorting siblings strictly by own `zIndex ?? 0` buries the slot
  // beneath a sibling with `zIndex: 2` (observed on raw-polpharmabiologics panel 1).
  const isTransparentPassThrough = (el: MeasuredElement): boolean =>
    el.style.zIndex === null &&
    !(Number.isFinite(el.style.opacity) && el.style.opacity < 0.999) &&
    !(el.style.transform && el.style.transform !== 'none') &&
    !(el.style.mixBlendMode && el.style.mixBlendMode !== 'normal') &&
    !(el.style.clipPath && el.style.clipPath !== 'none') &&
    !el.hasText &&
    !el.src &&
    !el.resolvedMediaSrc &&
    !parseColor(el.style.backgroundColor) &&
    !el.style.backgroundImage;

  const effectiveZMemo = new Map<string, number>();
  const effectiveZ = (id: string, depth = 0): number => {
    const cached = effectiveZMemo.get(id);
    if (cached !== undefined) return cached;
    const el = byId.get(id);
    if (!el) return 0;
    if (el.style.zIndex !== null) {
      effectiveZMemo.set(id, el.style.zIndex);
      return el.style.zIndex;
    }
    if (depth > 4 || !isTransparentPassThrough(el)) {
      effectiveZMemo.set(id, 0);
      return 0;
    }
    let best = 0;
    let found = false;
    for (const cid of childIds.get(id) ?? []) {
      const cz = effectiveZ(cid, depth + 1);
      if (!found || cz > best) {
        best = cz;
        found = true;
      }
    }
    const val = found ? best : 0;
    effectiveZMemo.set(id, val);
    return val;
  };

  for (const [key, list] of childIds) {
    list.sort((a, b) => {
      const ea = byId.get(a)!;
      const eb = byId.get(b)!;
      const za = effectiveZ(a);
      const zb = effectiveZ(b);
      if (za !== zb) return za - zb;
      return elements.indexOf(ea) - elements.indexOf(eb);
    });
    childIds.set(key, list);
  }

  const emit = (el: MeasuredElement, parentNodeIndex: number | null): number => {
    const nodeIndex = nodes.length;
    const measuredBox = boxOf(el);
    const node: IRNode = {
      id: el.id,
      parent: parentNodeIndex,
      ...(options.panel !== undefined ? { panel: options.panel } : {}),
      kind: 'frame',
      name: `${el.id} · ${el.tag}`,
      x: round(measuredBox.x),
      y: round(measuredBox.y),
      w: Math.max(1, round(measuredBox.w)),
      h: Math.max(1, round(measuredBox.h)),
      geometry: 'measured',
    };
    const notes: string[] = [];
    if (el.hidden) {
      // display:none / visibility:hidden must not paint in Figma either. The flag was
      // measured but never written, so hidden elements appeared as visible layers.
      node.visible = false;
      notes.push('hidden in the source (display:none/visibility:hidden)');
    }
    const lift = liftNotes.get(el.id);
    if (lift) notes.push(lift);

    // Opacity / blend
    if (Number.isFinite(el.style.opacity) && el.style.opacity < 0.999) node.opacity = round(el.style.opacity, 3);
    const blend = figmaBlend(el.style.mixBlendMode);
    if (blend) node.blendMode = blend;

    // Fills: solid background first, then linear-gradient or background-image on top.
    const fills: IRPaint[] = [];
    const bg = parseColor(el.style.backgroundColor);
    if (bg) fills.push({ type: 'solid', color: bg.hex, ...(bg.alpha < 0.999 ? { opacity: round(bg.alpha, 3) } : {}) });
    const bgUrl = cssUrl(el.style.backgroundImage);
    if (bgUrl) {
      const assetKey = plan.byUrl.get(bgUrl);
      if (assetKey) {
        fills.push({ type: 'image', asset: assetKey, scaleMode: 'FILL' });
      } else {
        notes.push('background-image dropped: asset missing from probe output');
      }
    } else if (el.style.backgroundImage) {
      const grad = parseLinearGradient(el.style.backgroundImage);
      if (grad) {
        fills.push({ type: 'gradient-linear', ...grad });
      } else if (/radial-gradient|conic-gradient/i.test(el.style.backgroundImage)) {
        notes.push('radial/conic CSS gradient not reproduced 1:1');
      }
    }
    if (fills.length > 0) node.fills = fills;

    const effects = el.style.boxShadow ? parseBoxShadow(el.style.boxShadow) : [];
    if (effects.length > 0) node.effects = effects;

    // Strokes: per-side borders collapse into one stroke when all four agree.
    const sides = [el.style.borderTop, el.style.borderRight, el.style.borderBottom, el.style.borderLeft];
    const widths = sides.map((s) => s.width);
    const maxSide = Math.max(...widths);
    if (maxSide > 0) {
      const colors = sides.filter((s) => s.width > 0).map((s) => parseColor(s.color)?.hex ?? '#000000');
      const uniform = widths.every((w) => Math.abs(w - maxSide) < 0.01) && new Set(colors).size === 1;
      if (uniform) {
        node.strokes = [{ color: colors[0] ?? '#000000', weight: round(maxSide) }];
      } else {
        node.strokes = [
          {
            color: colors[0] ?? '#000000',
            weight: round(maxSide),
            sides: {
              top: widths[0] ?? 0,
              right: widths[1] ?? 0,
              bottom: widths[2] ?? 0,
              left: widths[3] ?? 0,
            },
          },
        ];
        notes.push('non-uniform border sides: Figma stroke applies the largest weight to all sides');
      }
    }

    if (el.style.borderRadius > 0) {
      // CSS "rounded-full" resolves to an absurd value (33554400 on
      // raw-shopify-winter2026). Figma rejects radii larger than the box, so clamp to
      // half the shorter side, which is exactly what a pill/circle looks like.
      const half = Math.min(Math.max(1, round(el.box.w)), Math.max(1, round(el.box.h))) / 2;
      node.cornerRadius = round(Math.min(el.style.borderRadius, half));
    }
    if (/hidden|clip|scroll|auto/.test(el.style.overflow)) node.clipsContent = true;
    if (el.style.clipPath && el.style.clipPath !== 'inset(0%)') {
      notes.push(`clip-path "${el.style.clipPath}" not reproduced (Figma frames only clip rectangles)`);
    }

    // Media: <img>, <video>, [data-canvas-frames], or [data-media-host] with a resolvable source.
    const src = el.src && el.src !== 'inline-svg' ? el.src : null;
    const mediaSrc = el.resolvedMediaSrc && el.resolvedMediaSrc !== 'inline-svg' ? el.resolvedMediaSrc : null;
    const effectiveSrc = src ?? mediaSrc;
    const isMediaTag = ['img', 'video', 'canvas', 'picture'].includes(el.tag) || Boolean(mediaSrc);
    const hasNodeChildren = (childIds.get(el.id) ?? []).some((c) => byId.has(c));
    // A tiny inline SVG reused by several hosts is a WebGL texture, not layout
    // content: stretching it over a 1440x960 box painted a 4x4 sprite full-screen
    // (raw-sondaven elem_148/163/356/379 all share one 4x4 data URI). The same URI
    // appearing on several elements is what identifies it as a texture.
    const sharedSvgDataUri =
      effectiveSrc?.startsWith('data:image/svg+xml') === true &&
      measurement.elements.filter((other) => other.src === effectiveSrc).length > 1;
    const isTextureLike = sharedSvgDataUri === true;
    if (effectiveSrc && isMediaTag && !hasNodeChildren && !isTextureLike) {
      const assetKey = plan.byUrl.get(effectiveSrc);
      if (assetKey) {
        node.kind = 'image';
        node.image = {
          asset: assetKey,
          scaleMode: el.style.objectFit === 'contain' ? 'FIT' : 'FILL',
          ...(el.style.objectFit ? { fit: el.style.objectFit } : {}),
        };
        node.name = `${el.id} · ${mediaSrc && !src ? 'active media' : 'image'}`;
        if (el.tag === 'video') notes.push('<video> captured as a still frame');
        else if (mediaSrc && !src) notes.push('composite media/canvas host resolved to its active frame at this stop');
        else if (el.tag !== 'img') notes.push(`<${el.tag}> captured as a still frame`);
      } else {
        notes.push('image dropped: source file missing from probe output');
      }
    } else if (options.traceFallback && canvasShotFor.has(el.id) && options.traceFallback.dense.has(el.id)) {
      // A dense raster is a measured snapshot of what this element actually paints.
      // Its children are the animated DOM that reports opacity 0, so the raster
      // replaces them instead of stacking invisible layers.
      const key = canvasShotFor.get(el.id)!;
      node.kind = 'image';
      node.image = { asset: key, scaleMode: 'FILL' };
      node.name = `${el.id} · dense raster`;
      node.fills = undefined;
      notes.push('captured as a dense raster by the probe; DOM children are not painted at this stop and were dropped');
    } else if (inlineSvgFor.has(el.id)) {
      // An inline <svg> is real vector content in the DOM, written asynchronously
      // before `emit` with `currentColor` resolved to the measured CSS color.
      const key = inlineSvgFor.get(el.id)!;
      node.kind = 'image';
      node.image = { asset: key, scaleMode: 'FIT' };
      node.name = `${el.id} · inline svg`;
      node.fills = undefined;
      notes.push('inline <svg> serialised from the DOM (native vector when Figma-safe, rasterised otherwise)');
    } else if (
      !el.hasText &&
      options.traceFallback &&
      // Do NOT gate on the rendered tag: a WebGL canvas re-renders as a plain <div>
      // in the export (raw-shopify-winter2026 elem_24 is a <canvas> in the trace and
      // a <div> at render time), so tag gating dropped the hero. What identifies a
      // captured surface is the probe raster being present for this exact id.
      canvasShotFor.has(el.id) &&
      !(childIds.get(el.id) ?? []).some((c) => byId.has(c))
    ) {
      // WebGL/canvas surfaces have no <img src>: the exported DOM renders them live
      // and nothing is left to measure, so fall back to the raster the probe kept.
      // Resolution happens up-front (see `canvasShotFor`) because emit is sync.
      const prepared = canvasShotFor.get(el.id);
      if (prepared) {
        node.kind = 'image';
        node.image = { asset: prepared, scaleMode: 'FILL' };
        node.name = `${el.id} · captured canvas`;
        notes.push('canvas surface has no DOM paint; used the probe raster frame');
      } else if (options.traceFallback.shots.has(el.id)) {
        notes.push('canvas surface: probe raster listed but missing on disk');
      }
    }

    // Screen-reader / sr-only copy (1px overflow-hidden box, clip:rect(0), etc.)
    // is not painted visibly by the browser; keep it hidden in Figma too.
    if (el.hasText && el.visuallyHidden) {
      node.visible = false;
      notes.push('visually hidden in the source (sr-only / clipped box); kept hidden');
    }
    if (el.hasText && el.textBox && !el.visuallyHidden) {
      if (node.kind === 'image') {
        notes.push('element has both an image source and direct text: text skipped');
      } else {
        const scale = el.effScale || 1;
        const textColor = parseColor(el.style.color);
        // A text node cannot carry box fills or box borders in Figma. When the
        // source element paints a button pill or bordered box, keep that paint on a
        // wrapping frame instead of deleting it — this is how "Start for free" lost
        // its white pill.
        const hasBoxPaint =
          Boolean(node.fills && node.fills.length > 0) ||
          Boolean(node.strokes && node.strokes.length > 0) ||
          Boolean(node.effects && node.effects.length > 0);
        node.kind = 'text';
        node.name = `${el.id} · ${el.text.slice(0, 24)}`;
        node.x = round(measuredBox.x);
        node.y = round(measuredBox.y);
        node.w = Math.max(1, round(measuredBox.w));
        node.h = Math.max(1, round(measuredBox.h));
        if (hasBoxPaint) {
          // Keep the paint for the wrapper the emit step creates below.
          notes.push('text sits on a painted box: fill/border kept on a wrapper frame');
        } else {
          node.fills = undefined;
          node.strokes = undefined;
        }
        node.text = {
          characters: el.text,
          fontFamily: el.style.fontFamily || 'Inter',
          fontStyle: fontStyleFor(el.style.fontWeight),
          fontSize: round(el.style.fontSize * scale, 2),
          lineHeightPx: round(el.style.lineHeightPx * scale, 2),
          letterSpacingPx: round(el.style.letterSpacingPx * scale, 2),
          ...(textCaseFor(el.style.textTransform) ? { textCase: textCaseFor(el.style.textTransform)! } : {}),
          align: alignFor(el.style.textAlign),
          color: textColor?.hex ?? '#000000',
          ...(textColor && textColor.alpha < 0.999 ? { opacity: round(textColor.alpha, 3) } : {}),
          width: Math.max(1, round(el.textBox.w)),
          height: Math.max(1, round(el.textBox.h)),
        };
        const singleLine =
          el.style.whiteSpace.includes('nowrap') ||
          (el.textBox.lines === 1 && !el.text.includes('\n'));
        if (singleLine) {
          // The measured box fits THIS site's font. After Figma substitutes a wider
          // family, even white-space:normal single-line labels (e.g. "Winter '26" at
          // 66px when Inter needs 67px) wrap and clip against the fixed 1-line height.
          // Record single-line intent so the plugin widens the box instead of wrapping.
          node.text.nowrap = true;
          notes.push('single-line text: box may be widened after font substitution');
        }
        if (el.childIds.length > 0) notes.push(`${el.childIds.length} child element(s) kept as separate layers`);
      }
    } else if (!src && !el.hasText && !node.image && !node.fills && (childIds.get(el.id) ?? []).length === 0) {
      // Nothing paints and nothing sits inside: keep the layer for structural fidelity.
      node.kind = 'rect';
      notes.push('no paint, no text, no children: empty structural layer');
    }

    if (notes.length > 0) node.notes = notes;

    // A text node keeps box fills/borders/shadows on a wrapper frame so buttons/pills survive.
    if (
      node.kind === 'text' &&
      ((node.fills && node.fills.length > 0) ||
        (node.strokes && node.strokes.length > 0) ||
        (node.effects && node.effects.length > 0))
    ) {
      const textNode: IRNode = {
        ...node,
        parent: nodeIndex,
        kind: 'text',
        name: `${el.id} · text`,
        fills: undefined,
        strokes: undefined,
        effects: undefined,
        cornerRadius: undefined,
        id: `${el.id}::text`,
      };
      const wrapper: IRNode = {
        ...node,
        parent: parentNodeIndex,
        kind: 'frame',
        name: `${el.id} · box`,
        // The wrapper carries only the paint; the text child owns the glyph box.
        x: round(el.box.x),
        y: round(el.box.y - shiftY),
        w: Math.max(1, round(el.box.w)),
        h: Math.max(1, round(el.box.h)),
        text: undefined,
        clipsContent: false,
      };
      nodes.push(wrapper);
      indexById.set(el.id, nodeIndex);
      // Register the synthetic child in parentIndex so the post-emit parent pass
      // keeps it inside `wrapper` instead of re-parenting it to `rootEl`.
      parentIndex.set(textNode.id, el.id);
      nodes.push(textNode);
      indexById.set(textNode.id, nodes.length - 1);
      for (const childId of childIds.get(el.id) ?? []) {
        const childEl = byId.get(childId);
        if (!childEl) continue;
        emit(childEl, nodeIndex);
      }
      return nodeIndex;
    }

    nodes.push(node);
    indexById.set(el.id, nodeIndex);
    // A dense raster already contains this element's painted children; emitting them
    // again would stack invisible layers over the snapshot.
    if (node.kind === 'image' && options.traceFallback?.dense.has(el.id)) {
      return nodeIndex;
    }
    for (const childId of childIds.get(el.id) ?? []) {
      const childEl = byId.get(childId);
      if (!childEl) continue;
      emit(childEl, nodeIndex);
    }
    return nodeIndex;
  };

  const rootIndex = emit(rootEl, null);
  void rootIndex;

  // Parent indices were assigned before children were emitted; resolve them now.
  for (const node of nodes) {
    if (node.parent === null) continue;
    const parentElId = parentIndex.get(node.id) ?? (node.id === rootEl.id ? null : rootEl.id);
    node.parent = parentElId ? indexById.get(parentElId) ?? null : null;
  }

  // Figma TEXT nodes hold no children: move them beside the text box instead of
  // losing them, and say so in the notes.
  for (const node of nodes) {
    if (node.kind !== 'text') continue;
    const hasChildren = nodes.some((n) => n.parent === indexById.get(node.id));
    if (!hasChildren) continue;
    const target = node.parent;
    for (const child of nodes) {
      if (child.parent === indexById.get(node.id)) child.parent = target;
    }
    node.notes = [...(node.notes ?? []), 'children moved to the parent layer: Figma text nodes cannot contain children'];
  }

  // Duplicate stacking: the export renders some labels twice at the identical box
  // (motion fallback layers). Both are real DOM nodes, so they stay in the file,
  // but the duplicate is hidden instead of producing a double-painted label.
  const seenBox = new Map<string, string>();
  for (const node of nodes) {
    if (node.kind !== 'text') continue;
    const key = `${node.text?.characters ?? ''}@${node.x},${node.y},${node.w},${node.h}`;
    const first = seenBox.get(key);
    if (!first) {
      seenBox.set(key, node.id);
      continue;
    }
    node.visible = false;
    node.notes = [...(node.notes ?? []), `duplicate of ${first} (same text at the same box); hidden`];
  }

  // --- assets: intrinsic sizes + downscale plan
  const maxEdge = options.maxImageEdge ?? 4096;
  const oversize: string[] = [];
  for (const [key, asset] of Object.entries(plan.assets)) {
    const size = await intrinsicSize(path.join(options.assetsOutDir, asset.file));
    if (size) {
      asset.width = size.width;
      asset.height = size.height;
      if (Math.max(size.width, size.height) > maxEdge) oversize.push(key);
    }
  }
  if (oversize.length > 0) {
    plan.notes.push(`${oversize.length} image(s) exceed Figma's ${maxEdge}px limit and must be downscaled before upload.`);
  }

  // --- fonts
  const fonts: IRFont[] = [];
  const seenFont = new Set<string>();
  for (const el of elements) {
    if (!el.hasText) continue;
    const family = el.style.fontFamily || 'Inter';
    const style = fontStyleFor(el.style.fontWeight);
    const key = `${family}::${style}`;
    if (seenFont.has(key)) continue;
    seenFont.add(key);
    // Match family AND weight: polpharma ships Seasonsans Regular and Medium, and a
    // family-only match mapped both styles to Medium.woff2.
    const manifestHit =
      options.fontManifest?.find(
        (f) =>
          f.family.toLowerCase() === family.toLowerCase() &&
          (!f.weight || Number(f.weight) === el.style.fontWeight),
      ) ??
      options.fontManifest?.find((f) => f.family.toLowerCase() === family.toLowerCase());
    fonts.push({
      family,
      style,
      weight: el.style.fontWeight,
      ...(manifestHit ? { file: path.basename(manifestHit.path) } : {}),
    });
  }

  const hidden = elements.filter((el) => el.hidden).length;
  const annotated = nodes.filter((n) => n.notes?.length).length;
  return {
    version: 'stdir-figma/0.1',
    meta: {
      title: options.title,
      url: options.url,
      viewport: measurement.viewport,
      documentHeight: measurement.document.height,
      geometrySource: 'measured-render',
      measuredNodes: elements.length,
      totalNodes: nodes.length,
      generatedAt: new Date().toISOString(),
    },
    page: {
      name: options.pageName ?? 'ST-DIR reconstruction',
      width: Math.max(1, measurement.document.width),
      height: band ? Math.max(1, Math.round(band.y1 - band.y0)) : Math.max(1, measurement.document.height),
      background: parseColor(measurement.background)?.hex ?? '#ffffff',
    },
    fonts,
    assets: plan.assets,
    nodes,
    stats: {
      frames: nodes.filter((n) => n.kind === 'frame').length,
      texts: nodes.filter((n) => n.kind === 'text').length,
      images: nodes.filter((n) => n.kind === 'image').length,
      svgs: nodes.filter((n) => n.kind === 'svg').length,
      rects: nodes.filter((n) => n.kind === 'rect').length,
      hidden,
      annotated,
    },
  };
}
