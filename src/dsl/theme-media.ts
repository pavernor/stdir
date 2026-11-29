import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import type { CompactElement, CompactScrollState } from '../probe/types.js';
import { isGenericFamily, rankCapturedFamilies, resolveCapturedFamily } from './font-family.js';
import type { STDIRTheme } from './types.js';

export const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function expandHex(hex: string): [number, number, number] | null {
  if (!HEX_RE.test(hex)) return null;
  const body = hex.slice(1);
  const full = body.length === 3 ? body.split('').map((c) => c + c).join('') : body.slice(0, 6);
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

export function saturationOf(hex: string): number {
  const rgb = expandHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((channel) => channel / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

export function hexAlpha(hex: string): number {
  if (!HEX_RE.test(hex)) return 1;
  const body = hex.slice(1);
  if (body.length === 8) {
    return Number.parseInt(body.slice(6, 8), 16) / 255;
  }
  if (body.length === 4) {
    const a = body[3] ?? 'f';
    return Number.parseInt(a + a, 16) / 255;
  }
  return 1;
}

/** Luminance relatif dari berbagai format CSS (hex, rgb[a], oklch) — ink
 *  Mistral ber-`oklch`, dan fallback buta-format membuat krem gagal uji
 *  kontras dan seksi merah menjadi "ground" halaman. */
export function cssLuminance(color: string): number | null {
  const hex = expandHex(color);
  if (hex) {
    const channels = hex.map((channel) => {
      const s = channel / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }) as [number, number, number];
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  const rgb = /rgba?\(([^)]+)\)/i.exec(color);
  if (rgb) {
    const parts = rgb[1]!.split(/[\s,/]+/).filter(Boolean).map(Number.parseFloat);
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      const channels = parts.slice(0, 3).map((channel) => {
        const s = Math.min(255, Math.max(0, channel)) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      }) as [number, number, number];
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }
    return null;
  }
  const oklch = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)(%?)\s+([\d.]+)/i.exec(color);
  if (oklch) {
    let l = Number.parseFloat(oklch[1]!);
    if (oklch[2] === '%') l /= 100;
    let c = Number.parseFloat(oklch[3]!);
    if (oklch[4] === '%') c = (c / 100) * 0.4; // 100% ≡ 0.4 (CSS Color 4)
    const hue = Number.parseFloat(oklch[5]!);
    const radians = (hue * Math.PI) / 180;
    const a = c * Math.cos(radians);
    const b = c * Math.sin(radians);
    // oklab → linear sRGB (Björn Ottosson).
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.291485548 * b;
    const l3 = l_ * l_ * l_, m3 = m_ * m_ * m_, s3 = s_ * s_ * s_;
    const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    const blue = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
    const clamp = (value: number): number => Math.min(1, Math.max(0, value));
    return 0.2126 * clamp(r) + 0.7152 * clamp(g) + 0.0722 * clamp(blue);
  }
  return null;
}

export function relativeLuminance(color: string): number {
  return cssLuminance(color) ?? 0.5;
}

export function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  return sorted.length % 2 === 1 ? (upper ?? 0) : ((lower ?? 0) + (upper ?? 0)) / 2;
}

export function modeOf(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function normalizeCssColorValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^okl(?:ab|ch)\(/i.test(trimmed)) {
    return trimmed.replace(/^(okl(?:ab|ch))\(([^)]+)\)$/i, (_, fn: string, inner: string) => {
      if (inner.includes(' ')) return `${fn}(${inner.replace(/\s+/g, ' ').trim()})`;
      const spaced = inner
        .replace(/(\.\d+)(?=-|[01]\.)/g, '$1 ')
        .replace(/(\d)(?=-)/g, '$1 ');
      return `${fn}(${spaced})`;
    });
  }
  return trimmed;
}

/** Read captured font families from the asset manifest, ranked by byte weight. */
export function loadCapturedFamilies(slugDir?: string): string[] {
  if (!slugDir) return [];
  const manifestPath = path.join(slugDir, 'assets', 'manifest.json');
  if (!existsSync(manifestPath)) return [];
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      fonts?: Array<{ family?: string; url?: string; bytes?: number }>;
    };
    return rankCapturedFamilies(manifest.fonts ?? []);
  } catch {
    return [];
  }
}

/**
 * STAGE114 — apakah dua media seganti rect BERBEDA paint pada sampel scroll yang
 * sama? Signature paint = visibilitas + opasitas + clip-path. Dua media yang
 * "terlihat bersamaan dengan clip berbeda" (tumpukan reveal) mengembalikan true
 * dan tidak boleh digabung sebagai duplikat hover-swap; pasangan tanpa state,
 * atau tanpa sampel bersama, mengembalikan false (bukti positif diperlukan).
 */
export function mediaDivergesPerSample(a: CompactElement, b: CompactElement): boolean {
  const round2 = (value: number): number => Math.round(value * 100) / 100;
  const round4 = (value: number): number => Math.round(value * 10000) / 10000;
  const paintSignature = (state: CompactScrollState): string =>
    `${state.v ?? 1}|${round2(state.o ?? 1)}|${String(state.clip ?? '').replace(/\s+/g, '')}`;
  const byProgress = new Map(b.states.map((state) => [round4(state.s), state]));
  return a.states.some((state) => {
    const other = byProgress.get(round4(state.s));
    return other !== undefined && paintSignature(state) !== paintSignature(other);
  });
}

/**
 * Pure-Node PNG pixel check for cleared / alpha-lost WebGL drawing buffers
 * (`preserveDrawingBuffer: false` or `alpha: false` WebGL backing store over a light page).
 *
 * By default returns true iff 100% of pixels are solid opaque black (`R=G=B=0`, `A >= 250`).
 * When `allowAlphaLostBlackCanvas: true` (light ground + `<canvas>` with no CSS background),
 * also returns true if an RGBA PNG has lost alpha transparency (`transpRatio < 0.02`),
 * all 4 corners are opaque pure-black (`R,G,B <= 4, A >= 245`), and at least 80% of all
 * pixels are opaque pure-black (classic WebGL black clear-buffer artifact painted over white).
 */
export interface PngBufferPixelStats {
  /** Mean luma (0–255). */
  mean: number;
  /** Standard deviation of luma (0–255) — near 0 means uniform flat fill. */
  std: number;
  /** Mean normalized alpha (0–1) — near 0 means transparent/cleared buffer. */
  alphaMean: number;
  /** Fraction of pixels with alpha >= 16 (0–1). */
  opaqueRatio: number;
  /** Maximum alpha channel value observed (0–255). */
  maxAlpha: number;
}

/**
 * STAGE122 — Pure-Node, zero-dependency, CSP-immune PNG pixel statistics
 * decoder (`zlib.inflateSync` over IDAT chunks for 8-bit Grayscale,
 * Grayscale+Alpha, RGB, and RGBA non-interlaced PNGs).
 *
 * Replaces browser-side `fetch(dataUrl)` decoding as the primary path so
 * strict page CSP (`connect-src 'self'`) or frozen rAF state can NEVER cause
 * pixel stats to silently return `null` and accept cleared WebGL buffers.
 */
export function decodePngPixelStats(buf: Buffer): PngBufferPixelStats | null {
  try {
    if (buf.length < 33) return null;
    if (
      buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
      buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
    ) {
      return null;
    }
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = -1;
    let interlace = 0;
    const idats: Buffer[] = [];
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buf.length) break;
      if (type === 'IHDR' && length >= 13) {
        width = buf.readUInt32BE(dataStart);
        height = buf.readUInt32BE(dataStart + 4);
        bitDepth = buf[dataStart + 8]!;
        colorType = buf[dataStart + 9]!;
        interlace = buf[dataStart + 12]!;
      } else if (type === 'IDAT') {
        idats.push(buf.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }
    if (width <= 0 || height <= 0 || width * height > 12_000_000) return null;
    if (bitDepth !== 8 || interlace !== 0) return null;
    const bpp =
      colorType === 0 ? 1
      : colorType === 2 ? 3
      : colorType === 4 ? 2
      : colorType === 6 ? 4
      : 0;
    if (bpp === 0 || idats.length === 0) return null;

    const raw = inflateSync(Buffer.concat(idats));
    const rowBytes = width * bpp;
    const stride = rowBytes + 1;
    if (raw.length < height * stride) return null;

    let prev = new Uint8Array(rowBytes);
    let curr = new Uint8Array(rowBytes);
    const paeth = (a: number, b: number, c: number): number => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };

    let sum = 0;
    let sum2 = 0;
    let alphaSum = 0;
    let opaqueCount = 0;
    let maxAlpha = 0;
    const totalPixels = width * height;

    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * stride;
      const filter = raw[rowOffset]!;
      for (let i = 0; i < rowBytes; i += 1) {
        const x = raw[rowOffset + 1 + i]!;
        const a = i >= bpp ? curr[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        let recon = x;
        if (filter === 1) recon = (x + a) & 0xff;
        else if (filter === 2) recon = (x + b) & 0xff;
        else if (filter === 3) recon = (x + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) recon = (x + paeth(a, b, c)) & 0xff;
        else if (filter !== 0) return null;
        curr[i] = recon;
      }

      if (colorType === 6) {
        for (let i = 0; i < rowBytes; i += 4) {
          const luma = 0.299 * curr[i]! + 0.587 * curr[i + 1]! + 0.114 * curr[i + 2]!;
          const alpha = curr[i + 3]!;
          sum += luma;
          sum2 += luma * luma;
          alphaSum += alpha;
          if (alpha >= 16) opaqueCount += 1;
          if (alpha > maxAlpha) maxAlpha = alpha;
        }
      } else if (colorType === 2) {
        for (let i = 0; i < rowBytes; i += 3) {
          const luma = 0.299 * curr[i]! + 0.587 * curr[i + 1]! + 0.114 * curr[i + 2]!;
          sum += luma;
          sum2 += luma * luma;
        }
        alphaSum += width * 255;
        opaqueCount += width;
        maxAlpha = 255;
      } else if (colorType === 4) {
        for (let i = 0; i < rowBytes; i += 2) {
          const luma = curr[i]!;
          const alpha = curr[i + 1]!;
          sum += luma;
          sum2 += luma * luma;
          alphaSum += alpha;
          if (alpha >= 16) opaqueCount += 1;
          if (alpha > maxAlpha) maxAlpha = alpha;
        }
      } else {
        for (let i = 0; i < rowBytes; i += 1) {
          const luma = curr[i]!;
          sum += luma;
          sum2 += luma * luma;
        }
        alphaSum += width * 255;
        opaqueCount += width;
        maxAlpha = 255;
      }

      const tmp = prev;
      prev = curr;
      curr = tmp;
    }

    const mean = sum / Math.max(1, totalPixels);
    return {
      mean,
      std: Math.sqrt(Math.max(0, sum2 / Math.max(1, totalPixels) - mean * mean)),
      alphaMean: alphaSum / (Math.max(1, totalPixels) * 255),
      opaqueRatio: opaqueCount / Math.max(1, totalPixels),
      maxAlpha,
    };
  } catch {
    return null;
  }
}

/**
 * STAGE122 — Distinguishes genuinely empty/cleared transparent WebGL buffers
 * (`alphaMean < 0.003 && opaqueRatio < 0.003`, e.g. `preserveDrawingBuffer:false`
 * cleared PNGs) from legitimate sparse 3D wireframes/meshes rendered over a
 * transparent canvas (`opaqueRatio >= 0.005`, `std >= 6`, `maxAlpha >= 200`).
 */
export function isCanvasPngTransparent(
  stats: { std: number; alphaMean: number; opaqueRatio?: number; maxAlpha?: number } | null,
  alphaFloor = 0.02,
): boolean {
  if (!stats) return false;
  if (stats.alphaMean < 0.003 && (stats.opaqueRatio ?? stats.alphaMean) < 0.003) {
    return true;
  }
  if (stats.alphaMean < alphaFloor) {
    const crispSparseObject =
      (stats.opaqueRatio ?? 0) >= 0.005 &&
      stats.std >= 6 &&
      (stats.maxAlpha ?? 0) >= 200;
    return !crispSparseObject;
  }
  return false;
}

export function isClearedOpaqueBlackPng(
  absPath: string,
  options?: { allowAlphaLostBlackCanvas?: boolean },
): boolean {
  try {
    if (!existsSync(absPath)) return false;
    const buf = readFileSync(absPath);
    if (buf.length < 33) return false;
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
      buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
    ) {
      return false;
    }
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = -1;
    let interlace = 0;
    const idats: Buffer[] = [];
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buf.length) break;
      if (type === 'IHDR' && length >= 13) {
        width = buf.readUInt32BE(dataStart);
        height = buf.readUInt32BE(dataStart + 4);
        bitDepth = buf[dataStart + 8]!;
        colorType = buf[dataStart + 9]!;
        interlace = buf[dataStart + 12]!;
      } else if (type === 'IDAT') {
        idats.push(buf.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }
    if (width <= 0 || height <= 0 || width * height > 8_000_000) return false;
    if (bitDepth !== 8 || interlace !== 0) return false;
    const bpp = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : 0;
    if (bpp === 0 || idats.length === 0) return false;

    const raw = inflateSync(Buffer.concat(idats));
    const rowBytes = width * bpp;
    const stride = rowBytes + 1;
    if (raw.length < height * stride) return false;

    const checkAlphaLost = Boolean(options?.allowAlphaLostBlackCanvas && (colorType === 6 || colorType === 2));
    let allPureBlack = true;
    let opaqueBlackPixels = 0;
    let transparentPixels = 0;
    let cornersOpaqueBlack = true;
    const totalPixels = width * height;

    let prev = new Uint8Array(rowBytes);
    let curr = new Uint8Array(rowBytes);
    const paeth = (a: number, b: number, c: number): number => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };

    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * stride;
      const filter = raw[rowOffset]!;
      for (let i = 0; i < rowBytes; i += 1) {
        const x = raw[rowOffset + 1 + i]!;
        const a = i >= bpp ? curr[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        let recon = x;
        if (filter === 1) recon = (x + a) & 0xff;
        else if (filter === 2) recon = (x + b) & 0xff;
        else if (filter === 3) recon = (x + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) recon = (x + paeth(a, b, c)) & 0xff;
        else if (filter !== 0) return false;
        curr[i] = recon;
      }
      const isCornerRow = y === 0 || y === height - 1;
      if (colorType === 2) {
        for (let i = 0; i < rowBytes; i += 3) {
          const r = curr[i]!;
          const g = curr[i + 1]!;
          const b = curr[i + 2]!;
          if (r !== 0 || g !== 0 || b !== 0) {
            allPureBlack = false;
            if (!checkAlphaLost) return false;
          }
          if (checkAlphaLost) {
            const nearBlack = r <= 4 && g <= 4 && b <= 4;
            if (nearBlack) opaqueBlackPixels += 1;
            if (isCornerRow && (i === 0 || i === rowBytes - 3) && !nearBlack) {
              cornersOpaqueBlack = false;
            }
          }
        }
      } else if (colorType === 6) {
        for (let i = 0; i < rowBytes; i += 4) {
          const r = curr[i]!;
          const g = curr[i + 1]!;
          const b = curr[i + 2]!;
          const a = curr[i + 3]!;
          if (r !== 0 || g !== 0 || b !== 0 || a < 250) {
            allPureBlack = false;
            if (!checkAlphaLost) return false;
          }
          if (checkAlphaLost) {
            if (a < 245) {
              transparentPixels += 1;
              if (isCornerRow && (i === 0 || i === rowBytes - 4)) cornersOpaqueBlack = false;
            } else {
              const nearBlack = r <= 4 && g <= 4 && b <= 4;
              if (nearBlack) opaqueBlackPixels += 1;
              if (isCornerRow && (i === 0 || i === rowBytes - 4) && !nearBlack) {
                cornersOpaqueBlack = false;
              }
            }
          }
        }
      } else {
        for (let i = 0; i < rowBytes; i += 1) {
          if (curr[i] !== 0) return false;
        }
      }
      const swap = prev;
      prev = curr;
      curr = swap;
    }
    if (allPureBlack) return true;
    if (
      checkAlphaLost &&
      cornersOpaqueBlack &&
      transparentPixels / totalPixels < 0.02 &&
      opaqueBlackPixels / totalPixels >= 0.8
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Index content-addressed media files (`<sha256[:12]>_<name>`) already saved in
 * `assets/media/` so captured assets still resolve offline even when a lazy load
 * arrived after `assets/manifest.json` was written.
 */
export function loadCapturedMediaByHash(slugDir?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!slugDir) return out;
  const mediaDir = path.join(slugDir, 'assets', 'media');
  if (!existsSync(mediaDir)) return out;
  try {
    for (const file of readdirSync(mediaDir)) {
      const m = /^([0-9a-f]{12})_/i.exec(file);
      if (m) out.set(m[1]!.toLowerCase(), file);
    }
  } catch {
    /* unreadable media dir must not block the builder */
  }
  return out;
}

/** Map absolute media URLs to captured local file names from the asset manifest. */
export function loadCapturedMedia(slugDir?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!slugDir) return out;
  const manifestPath = path.join(slugDir, 'assets', 'manifest.json');
  if (!existsSync(manifestPath)) return out;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      media?: Array<{ url?: string; path?: string }>;
    };
    for (const entry of manifest.media ?? []) {
      if (typeof entry.url !== 'string' || typeof entry.path !== 'string') continue;
      const base = path.basename(entry.path);
      out.set(entry.url, base);
      const withoutQuery = entry.url.split('?')[0];
      if (withoutQuery) out.set(withoutQuery, base);
    }
  } catch {
    /* corrupted manifest must not block the builder */
  }
  return out;
}

export function deriveTheme(
  elements: CompactElement[],
  dominantFontFamily: string,
  viewportWidth: number,
  capturedFamilies: string[] = [],
): STDIRTheme {
  const textColors = elements
    .filter((element) => (element.role === 'heading' || element.role === 'typography') && element.style?.c)
    .map((element) => element.style?.c ?? '');
  const ink = modeOf(textColors) ?? modeOf(elements.map((element) => element.style?.c ?? '').filter(Boolean)) ?? '#111111';

  // Area-weighted spatial background energy (Gestalt Figure-Ground segregation):
  // Disenfranchise small leaf components (< 3% of viewport area) like buttons and chips from dictating canvas ground
  const minGroundArea = viewportWidth * 900 * 0.03;
  const bgWeights = new Map<string, number>();

  for (const element of elements) {
    const bg = element.style?.bg;
    if (!bg || !HEX_RE.test(bg)) continue;
    const area = (element.rect[2] ?? 0) * (element.rect[3] ?? 0);
    if (element.role === 'container' || element.role === 'card' || area >= minGroundArea) {
      bgWeights.set(bg, (bgWeights.get(bg) ?? 0) + area);
    }
  }

  const sortedBgs = [...bgWeights.entries()].sort((a, b) => b[1] - a[1]);
  // Kanvas = latar DOKUMEN (html/body), bukan mode area: pada halaman dengan
  // seksi gelap besar (COLLINS) mode area memilih seksi, bukan kanvas.
  const opaque = (color: string): boolean => {
    const rgba = /rgba?\(([^)]+)\)/.exec(color);
    if (rgba) {
      const parts = rgba[1]!.split(',').map((v) => Number.parseFloat(v.trim()));
      const alpha = parts.length > 3 ? parts[3]! : 1;
      return alpha >= 0.9;
    }
    return true; // hex
  };
  const isColor = (color: string): boolean => /^#|^rgb/.test(color);
  // STAGE106: "kanvas" harus page-scale — bar header 1440x36 (stripe: aside gelap elem_0)
  // tidak boleh mendikte ground (membuat seluruh kandidat gelap POLARITY_INVERTED).
  // body/html selalu dihitung sebagai kanvas walau tinggi terekam pendek.
  const isPageCanvas = (el: CompactElement): boolean =>
    el.tag === 'body' || el.tag === 'html' ||
    (el.rect[2] >= viewportWidth * 0.9 && el.rect[3] >= 900 * 0.5);
  const docGround = (() => {
    // Utamakan html/body — id q0 (trace v3) atau elem_0 (trace elem-N):
    // urutan elemen trace dimulai dari shadow-DOM sehingga "yang lebar
    // pertama" bisa seksi gelap. STAGE106: tetap harus page-scale.
    const body = elements.find((el) =>
      (/^(q0(\.\d+)?|elem_0)$/.test(el.id) || (el.d === 0 && el.tag === 'body')) && el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg) && isPageCanvas(el));
    if (body?.style?.bg) return body.style.bg;
    return elements.find((el) =>
      el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg)
      && isPageCanvas(el))?.style?.bg ?? null;
  })();
  let ground: string | null = null;
  const bodyCanvas = elements.find((el) =>
    el.tag === 'body' && el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg));
  const hasWideOpaqueCanvas = elements.some((el) =>
    el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg) && isPageCanvas(el));
  if (bodyCanvas) {
    // Kanvas body OPAK tercatat: keputusan = AREA TERBOBOT — wrapper/blok
    // besar bisa menutupi body (dua26: body #f8eee8 tertutup wrapper
    // #fffff1; COLLINS: seksi gelap besar). Loop memilih yang terlihat
    // dominan di beranda.
    for (const [candidate] of sortedBgs) {
      if (contrastRatio(candidate, ink) >= 2.5) {
        ground = candidate;
        break;
      }
    }
    if (!ground) ground = bodyCanvas.style!.bg ?? null;
  } else if (hasWideOpaqueCanvas) {
    // Tanpa kanvas body (transparan/tidak direkam): elemen selebar ≥90% opak
    // adalah kanvas efektif (nav putih howvideo — latar live putih).
    ground = docGround;
  } else {
    // Kanvas transparan = putih browser: tint blok berulang (blockquote
    // howvideo #bedcf2) bukan kanvas — tanpa guard ini halaman jadi biru.
    ground = '#ffffff';
  }

  // Bayesian prior fallback based on text ink luminance:
  // Dark text (ink < 0.45) requires light ground (#ffffff).
  // Light text (ink >= 0.45) requires dark ground (#0a0a0a).
  if (!ground) {
    ground = relativeLuminance(ink) < 0.45 ? '#ffffff' : '#0a0a0a';
  }

  const accentCandidates = new Map<string, number>();
  for (const element of elements) {
    const color = element.style?.c;
    if (!color || color === ink || !HEX_RE.test(color)) continue;
    if (saturationOf(color) < 0.25) continue;
    accentCandidates.set(color, (accentCandidates.get(color) ?? 0) + 1);
  }
  let accent = ink;
  let accentCount = 0;
  for (const [color, count] of accentCandidates) {
    if (count > accentCount) {
      accent = color;
      accentCount = count;
    }
  }

  const fontSizes = elements
    .map((element) => element.style?.fs)
    .filter((size): size is number => typeof size === 'number' && size > 0)
    .sort((a, b) => a - b);
  const clusters: number[] = [];
  for (const size of fontSizes) {
    const last = clusters[clusters.length - 1];
    if (last !== undefined && Math.abs(size - last) / last < 0.04) continue;
    clusters.push(round1(size));
  }
  // M4 (skala tipografi ≥ 10×) dihitung dari RENTANG PENUH klaster. slice(0,10)
  // lama memotong klaster ekstrem pada trace padat — dua26: 12 klaster
  // [11.9 … 128] terpotong di 80 → 6.7 (false FAIL); rentang aslinya
  // 128/11.9 = 10.8 (PASS). typeScale tetap ≤10 entri tapi ekstrem
  // dipertahankan (8 pertama + 2 terakhir) karena fontRole/klaunp turunannya
  // membaca ujung skala.
  const typeScale =
    clusters.length > 10 ? [...clusters.slice(0, 8), ...clusters.slice(-2)] : clusters;
  const minScale = clusters[0] ?? 0;
  const maxScale = clusters[clusters.length - 1] ?? 0;
  const scaleRange = minScale > 0 ? round1(maxScale / minScale) : 1;

  const bodyMedian = median(fontSizes);
  const families = elements.map((element) => element.style?.ff).filter((family): family is string => Boolean(family));
  const displayFamilies = elements
    .filter((element) => (element.style?.fs ?? 0) >= bodyMedian * 1.6)
    .map((element) => element.style?.ff ?? dominantFontFamily)
    .filter(Boolean);

  // Fase 4.5 Tahap 2: bind the theme to the authentic family that was actually
  // captured (asset manifest) whenever CSS metadata is generic or missing.
  // STAGE114: pencocokan longgar hanya untuk kualifikasi gaya/bobot/format generik
  // (lihat familiesMatch) dan identik ternormalisasi selalu didahulukan —
  // "KTF Metro Blueline" tidak lagi jatuh ke "KTF Metro Roman".
  const canonicalize = (name: string): string => {
    if (!name) return '';
    const match = resolveCapturedFamily(name, capturedFamilies);
    return match ?? name;
  };
  const dominantCandidate = isGenericFamily(dominantFontFamily) ? '' : dominantFontFamily;
  const fallbackFamily = capturedFamilies[0] ?? dominantFontFamily ?? 'system-ui';
  // Display = keluarga elemen berukuran besar (judul) → referensi memakai
  // Portrait Text untuk headline dan Graphik untuk body. Dominan teks hanya
  // fallback display (kalau dipakai untuk keduanya, Portrait tak pernah termuat).
  const displayFamily = canonicalize(modeOf(displayFamilies) || dominantCandidate || fallbackFamily);
  const bodyFamily = canonicalize(dominantCandidate || modeOf(families) || fallbackFamily);

  return {
    colors: { ground, ink, accent },
    typography: { displayFamily, bodyFamily, typeScale },
    scaleRange,
  };
}
