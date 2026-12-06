/**
 * Craft Verifier (v1) — white-box, calibrated, zero-GPU UI craft scorer.
 *
 * Loads exported weights from `models/craft-verifier-v1.json` and scores either:
 *   1. Full ST-DIR `trace.json` (`ProbeOutput`) — automatically uses `full`
 *      (clean geometry + typography style + spatiotemporal kinetics) when scroll
 *      states are present, or `static` (geometry + typography style) otherwise.
 *   2. Static `PageNodeMetric[]` from `src/eval/run.ts` — uses `geometry_minimal`.
 *
 * Outputs a calibrated 0..1 score, confidence / OOD guard, and per-feature
 * white-box contributions (`z_j * w_j`) that adapt directly into
 * `DiagnosticFeedbackViolation[]` for the LLM critique loop (`src/agent/feedback.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DiagnosticFeedbackViolation } from '../agent/feedback.js';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import type { PageNodeMetric } from './metrics.js';

export type CraftProfileName = 'full' | 'static' | 'geometry_minimal';
export type CraftBand = 'curated' | 'borderline' | 'generic';
export type CraftConfidence = 'high' | 'medium' | 'low';

export interface CraftFeatureMeta {
  label: string;
  direction: 'higher_better' | 'lower_better' | 'neutral';
  low_msg: string;
  high_msg: string;
}

export interface CraftProfileArtifact {
  features: string[];
  impute_median: number[];
  scaler_mean: number[];
  scaler_scale: number[];
  weights: number[];
  intercept: number;
  calibration: {
    platt_a: number;
    platt_b: number;
    oof_brier_raw: number;
    oof_brier_calibrated: number;
  };
  bounds: Record<string, { p05: number; p50: number; p95: number }>;
  cv_summary?: Record<string, number> | null;
  cv_all_generic?: Record<string, number> | null;
}

export interface CraftModelArtifact {
  schemaVersion: string;
  modelVersion: string;
  trainedAt: string;
  trainingCorpus: {
    curatedCount: number;
    genericCount: number;
    genericDomains: string[];
    excludedFromTraining: string[];
  };
  thresholds: {
    curated: number;
    generic: number;
    minElementsHighConfidence: number;
    minElementsMediumConfidence: number;
    oodMaxAbsZ: number;
  };
  featureMeta: Record<string, CraftFeatureMeta>;
  profiles: Record<CraftProfileName, CraftProfileArtifact>;
}

export interface CraftExtracted {
  url: string;
  slug: string;
  viewport: [number, number];
  settled: boolean;
  nElements: number;
  nWindow: number;
  hasKinetics: boolean;
  dominantFont: string;
  features: Record<string, number | null>;
}

export interface CraftFeatureContribution {
  feature: string;
  label: string;
  rawValue: number | null;
  imputed: boolean;
  zScore: number;
  weight: number;
  contribution: number;
  message: string;
}

export interface CraftScoreResult {
  modelVersion: string;
  profile: CraftProfileName;
  url: string;
  slug: string;
  score: number;
  rawLogit: number;
  band: CraftBand;
  confidence: CraftConfidence;
  confidenceReasons: string[];
  nElements: number;
  nWindow: number;
  topNegativeReasons: CraftFeatureContribution[];
  topPositiveReasons: CraftFeatureContribution[];
  contributions: CraftFeatureContribution[];
  features: Record<string, number | null>;
}

export interface CraftScoreOptions {
  profile?: CraftProfileName;
  model?: CraftModelArtifact;
  modelPath?: string;
}

const ROLES = ['heading', 'typography', 'button', 'card', 'media', 'container'] as const;
const HERO_MEDIA_TAGS = new Set(['img', 'video', 'canvas', 'svg', 'picture']);
const NAMED_LUM: Record<string, number | null> = {
  white: 1.0,
  black: 0.0,
  transparent: null,
  none: null,
};

const GENERIC_FONT_TOKENS = new Set([
  '', 'sans-serif', 'serif', 'monospace', 'system-ui', '-apple-system',
  'blinkmacsystemfont', 'segoe ui', 'roboto', 'helvetica', 'helvetica neue',
  'arial', 'noto sans', 'liberation sans', 'dejavu sans', 'times',
  'times new roman', 'georgia', 'courier', 'courier new', 'ui-sans-serif',
  'ui-serif', 'ui-monospace', 'apple color emoji', 'segoe ui emoji',
  'open sans', 'source sans pro', 'source sans 3', 'lato', 'montserrat',
  'poppins', 'nunito', 'ubuntu', 'cantarell', 'fira sans', 'droid sans',
]);

const N_MAX = 256;
const VIEWPORTS = 4.0;

let cachedModel: { path: string; artifact: CraftModelArtifact } | null = null;

export function defaultCraftModelPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'models', 'craft-verifier-v1.json');
}

export function loadCraftModel(modelPath?: string): CraftModelArtifact {
  const resolved = path.resolve(modelPath ?? defaultCraftModelPath());
  if (cachedModel && cachedModel.path === resolved) return cachedModel.artifact;
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8')) as CraftModelArtifact;
  cachedModel = { path: resolved, artifact: parsed };
  return parsed;
}

/** Round half to even (matches Python 3 `round()` for exact parity). */
function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const diff = x - f;
  if (Math.abs(diff - 0.5) < 1e-12) {
    return f % 2 === 0 ? f : f + 1;
  }
  return Math.round(x);
}

function srgbChannel(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function perceptualLuminance(color: unknown): number | null {
  if (color === null || color === undefined) return null;
  const text = String(color).trim();
  if (!text) return null;
  const low = text.toLowerCase();
  if (low in NAMED_LUM) return NAMED_LUM[low] ?? null;
  if (low.startsWith('#')) {
    const digits = low.slice(1);
    if ((digits.length === 3 || digits.length === 4 || digits.length === 6 || digits.length === 8) && /^[0-9a-f]+$/.test(digits)) {
      const unit = digits.length === 3 || digits.length === 6 ? digits.length / 3 : digits.length / 4;
      const denom = 16 ** unit - 1;
      const parts: number[] = [];
      for (let i = 0; i < digits.length; i += unit) {
        parts.push(parseInt(digits.slice(i, i + unit), 16) / denom);
      }
      if (parts.length === 4 && parts[3]! < 0.05) return null;
      const y = 0.2126 * srgbChannel(parts[0]!) + 0.7152 * srgbChannel(parts[1]!) + 0.0722 * srgbChannel(parts[2]!);
      return y ** (1.0 / 2.2);
    }
    return null;
  }
  const m = /^(rgba?|oklch|oklab)\(([^)]*)\)/.exec(low);
  if (!m) return null;
  const kind = m[1]!;
  const args = m[2]!.replace(/[,/]/g, ' ').split(/\s+/).filter(Boolean);
  if (kind === 'rgb' || kind === 'rgba') {
    if (args.length < 3) return null;
    if (args.length >= 4) {
      const aStr = args[3]!;
      const alpha = parseFloat(aStr.replace(/%$/, '')) / (aStr.endsWith('%') ? 100 : 1);
      if (Number.isFinite(alpha) && alpha < 0.05) return null;
    }
    const r = parseFloat(args[0]!) / 255.0;
    const g = parseFloat(args[1]!) / 255.0;
    const b = parseFloat(args[2]!) / 255.0;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    const y = 0.2126 * srgbChannel(r) + 0.7152 * srgbChannel(g) + 0.0722 * srgbChannel(b);
    return y ** (1.0 / 2.2);
  }
  if (kind === 'oklch' || kind === 'oklab') {
    if (args.length < 1) return null;
    const s = args[0]!;
    const val = parseFloat(s.replace(/%$/, ''));
    if (!Number.isFinite(val)) return null;
    return Math.max(0.0, Math.min(1.0, s.endsWith('%') ? val / 100.0 : val));
  }
  return null;
}

function primaryFontName(ff: string | undefined | null): string {
  if (!ff) return '';
  let first = String(ff).split(',')[0]!.trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase();
  first = first.replace(/^__([a-z0-9_-]+?)_[0-9a-f]{6,}$/, '$1');
  return first;
}

function isCustomFont(ff: string | undefined | null): boolean {
  const name = primaryFontName(ff);
  return name.length > 0 && !GENERIC_FONT_TOKENS.has(name);
}

function parseNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const m = /^\s*(-?\d+(?:\.\d+)?)/.exec(v);
    if (m) return parseFloat(m[1]!);
  }
  return null;
}

function percentile(sortedVals: number[], q: number): number {
  if (sortedVals.length === 0) return 0.0;
  if (sortedVals.length === 1) return sortedVals[0]!;
  const pos = q * (sortedVals.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sortedVals.length - 1, lo + 1);
  const frac = pos - lo;
  return sortedVals[lo]! * (1.0 - frac) + sortedVals[hi]! * frac;
}

function mean(vals: number[]): number {
  if (vals.length === 0) return 0.0;
  let sum = 0;
  for (const v of vals) sum += v;
  return sum / vals.length;
}

function popStd(vals: number[]): number {
  if (vals.length < 2) return 0.0;
  const m = mean(vals);
  let acc = 0;
  for (const v of vals) acc += (v - m) ** 2;
  return Math.sqrt(acc / vals.length);
}

interface InternalItem {
  x: number;
  y: number;
  w: number;
  h: number;
  fs: number;
  fw: number;
  ls: number | null;
  lumC: number | null;
  lumBg: number | null;
  role: number;
  isText: boolean;
  isHeroMedia: boolean;
}

function unionFoldCoverage(items: InternalItem[], vw: number, vh: number, gridStep = 10): number {
  const gw = Math.max(1, roundHalfEven(vw / gridStep));
  const gh = Math.max(1, roundHalfEven(vh / gridStep));
  const grid = new Uint8Array(gw * gh);
  for (const it of items) {
    if (it.y >= vh || it.y + it.h <= 0 || it.x >= vw || it.x + it.w <= 0) continue;
    const c0 = Math.max(0, Math.floor(it.x / gridStep));
    const c1 = Math.min(gw, Math.ceil((it.x + it.w) / gridStep));
    const r0 = Math.max(0, Math.floor(it.y / gridStep));
    const r1 = Math.min(gh, Math.ceil((it.y + it.h) / gridStep));
    for (let r = r0; r < r1; r += 1) {
      const base = r * gw;
      for (let c = c0; c < c1; c += 1) {
        grid[base + c] = 1;
      }
    }
  }
  let filled = 0;
  for (let i = 0; i < grid.length; i += 1) filled += grid[i]!;
  return filled / (gw * gh);
}

function findEqualRows(items: InternalItem[], vw: number, widthTol = 2.0): Set<number> {
  const used = new Set<number>();
  const inRow = new Set<number>();
  for (const role of [2, 3, 4]) {
    const idxs: number[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (items[i]!.role === role && !used.has(i)) idxs.push(i);
    }
    idxs.sort((a, b) => items[a]!.y - items[b]!.y || items[a]!.x - items[b]!.x);
    for (const i of idxs) {
      if (used.has(i)) continue;
      const top = items[i]!.y;
      const height = items[i]!.h;
      const members = idxs.filter((j) => {
        if (used.has(j)) return false;
        const item = items[j]!;
        if (Math.abs(item.h - height) > 0.12 * height) return false;
        const overlapV = Math.min(item.y + item.h, top + height) - Math.max(item.y, top);
        return overlapV >= 0.5 * Math.min(item.h, height);
      });
      if (members.length < 3) continue;
      members.sort((a, b) => items[a]!.x - items[b]!.x);
      let overlapsH = false;
      for (let k = 0; k + 1 < members.length; k += 1) {
        const a = items[members[k]!]!;
        const b = items[members[k + 1]!]!;
        if (a.x + a.w > b.x + 0.02 * vw) {
          overlapsH = true;
          break;
        }
      }
      if (overlapsH) continue;
      let minW = Infinity;
      let maxW = -Infinity;
      for (const j of members) {
        const w = items[j]!.w;
        if (w < minW) minW = w;
        if (w > maxW) maxW = w;
      }
      if (maxW - minW > widthTol) continue;
      for (const j of members) {
        used.add(j);
        inRow.add(j);
      }
    }
  }
  return inRow;
}

function restBoxes(trace: Pick<ProbeOutput, 'metadata' | 'elements'>): { boxes: Record<string, { rendered?: [number, number, number, number] }>; settled: boolean } {
  const settledGeom = trace.metadata?.settledGeometry;
  if (Array.isArray(settledGeom)) {
    const zero = settledGeom.find((s) => s.progress === 0);
    if (zero && zero.scrollY === 0) {
      return { boxes: (zero.boxes ?? {}) as Record<string, { rendered?: [number, number, number, number] }>, settled: true };
    }
  }
  return { boxes: {}, settled: false };
}

function everVisible(el: CompactElement): boolean {
  const states = el.states;
  if (!states || states.length === 0) return true;
  return states.some((s) => (s.v ?? 1) !== 0);
}

/**
 * Extract all craft features identically to `experiments/verifier-05/extract_rich.py`.
 */
export function extractCraftFeaturesFromTrace(trace: Pick<ProbeOutput, 'metadata' | 'elements'>): CraftExtracted {
  const meta = trace.metadata;
  const url = (meta?.url ?? '').trim();
  const slug = meta?.slug ?? '';
  const vw = Number(meta?.viewport?.[0] ?? 1440);
  const vh = Number(meta?.viewport?.[1] ?? 900);
  const totalH = Number(meta?.totalScrollHeight ?? 0);
  const { boxes, settled } = restBoxes(trace);
  const domFont = meta?.dominantFontFamily ?? '';

  const rawItems: InternalItem[] = [];
  let nVisAll = 0;
  let nAnimTransform = 0;
  let nAnimOpacity = 0;
  let nLocalMotion = 0;
  let nMidpagePin = 0;
  let anyMultiState = false;
  const velBuckets = new Set<number>();
  const fontFamilies = new Set<string>();
  if (domFont) fontFamilies.add(primaryFontName(domFont));

  for (const el of trace.elements ?? []) {
    if (el.hid) continue;
    if (!everVisible(el)) continue;
    const rendered = boxes[el.id]?.rendered;
    const rect = rendered ?? el.rect;
    if (!rect || rect.length < 4) continue;
    const [x, y, w, h] = [Number(rect[0]), Number(rect[1]), Number(rect[2]), Number(rect[3])];
    if (w < 1.0 || h < 1.0) continue;
    if (totalH > 0 && x <= 1.0 && w >= vw - 2.0 && h >= 0.9 * totalH) continue;

    nVisAll += 1;
    const style = el.style ?? {};
    const tag = (el.tag ?? '').toLowerCase();
    const roleIdx = ROLES.indexOf(el.role as (typeof ROLES)[number]);
    const role = roleIdx >= 0 ? roleIdx : ROLES.indexOf('container');
    const text = el.text ?? '';
    const hasText = text.length > 0;
    const isText = hasText || role === 0 || role === 1 || role === 2;
    const isHeroMedia = HERO_MEDIA_TAGS.has(tag);

    const parsedFs = parseNum(style.fs);
    const fs = parsedFs !== null && parsedFs > 0 ? parsedFs : 16.0;
    const parsedFw = parseNum(style.fw);
    const fw = parsedFw !== null && parsedFw > 0 ? parsedFw : 400.0;
    const ls = parseNum(style.ls);
    const lumC = perceptualLuminance(style.c);
    const lumBg = perceptualLuminance(style.bg);
    const ff = style.ff ?? domFont;
    if (ff) fontFamilies.add(primaryFontName(ff));

    const states = el.states ?? [];
    if (states.length >= 2) {
      anyMultiState = true;
      const ts = new Set<string>();
      let hasMissingT = false;
      let minO = Infinity;
      let maxO = -Infinity;
      let isPinnedAny = false;
      const lms: Array<[number, [number, number]]> = [];
      for (const s of states) {
        if (s.t !== undefined && s.t !== null && s.t !== '' && s.t !== 'none') {
          ts.add(s.t);
        } else {
          hasMissingT = true;
        }
        const op = s.o !== undefined ? Number(s.o) : 1.0;
        if (op < minO) minO = op;
        if (op > maxO) maxO = op;
        if (s.p) isPinnedAny = true;
        if (Array.isArray(s.lm) && s.lm.length >= 2) {
          lms.push([Number(s.s ?? 0), [Number(s.lm[0]), Number(s.lm[1])]]);
        }
      }
      if (ts.size >= 2 || (ts.size === 1 && hasMissingT)) nAnimTransform += 1;
      if (maxO - minO >= 0.05) nAnimOpacity += 1;
      if (isPinnedAny && y >= 120.0) nMidpagePin += 1;
      if (!isPinnedAny && lms.length > 0) {
        let minDx = Infinity, maxDx = -Infinity, minDy = Infinity, maxDy = -Infinity, maxMag = 0;
        for (const [, [dx, dy]] of lms) {
          if (dx < minDx) minDx = dx;
          if (dx > maxDx) maxDx = dx;
          if (dy < minDy) minDy = dy;
          if (dy > maxDy) maxDy = dy;
          const m = Math.max(Math.abs(dx), Math.abs(dy));
          if (m > maxMag) maxMag = m;
        }
        if (Math.max(maxDx - minDx, maxDy - minDy, maxMag) > 5.0) {
          nLocalMotion += 1;
          if (totalH > vh && lms.length >= 2) {
            const ds = lms[lms.length - 1]![0] - lms[0]![0];
            const scrollSpan = ds * (totalH - vh);
            if (Math.abs(scrollSpan) > 50.0) {
              const vel = (lms[lms.length - 1]![1][1] - lms[0]![1][1]) / scrollSpan;
              const b = roundHalfEven(vel * 10) / 10;
              if (Math.abs(b) >= 0.1 && Math.abs(b - 1.0) >= 0.1) velBuckets.add(b);
            }
          }
        }
      }
    }

    rawItems.push({ x, y, w, h, fs, fw, ls, lumC, lumBg, role, isText, isHeroMedia });
  }

  let win = rawItems.filter((it) => it.y < VIEWPORTS * vh);
  if (win.length > N_MAX) {
    win = [...win].sort((a, b) => -(a.w * a.h) + (b.w * b.h)).slice(0, N_MAX);
  }
  win.sort((a, b) => a.y - b.y || a.x - b.x);

  const textItems = win.filter((it) => it.isText);
  const fsVals = textItems.map((it) => it.fs).sort((a, b) => a - b);
  const headFs = win.filter((it) => it.role === 0).map((it) => it.fs);
  const bodyFs = textItems.filter((it) => it.role !== 0).map((it) => it.fs).sort((a, b) => a - b);

  let typeRange = 0.0;
  if (fsVals.length > 1) {
    const fsMinRobust = Math.max(percentile(fsVals, 0.05), 8.0);
    const fsMaxRobust = Math.min(fsVals[fsVals.length - 1]!, 400.0);
    typeRange = Math.log2(Math.max(fsMaxRobust / fsMinRobust, 1.0));
  }
  const headBodyRatio =
    headFs.length > 0 && bodyFs.length > 0
      ? Math.log2(Math.max(...headFs) / Math.max(percentile(bodyFs, 0.5), 1.0))
      : 0.0;
  const headingScale = headFs.length > 0 ? Math.log2(Math.max(...headFs) / 16.0) : 0.0;

  const roundedCounts = new Map<number, number>();
  for (const v of fsVals) {
    const r = roundHalfEven(v * 2.0) / 2.0;
    roundedCounts.set(r, (roundedCounts.get(r) ?? 0) + 1);
  }
  let totalFs = 0;
  for (const c of roundedCounts.values()) totalFs += c;
  let fontEntropy = 0.0;
  if (roundedCounts.size > 1 && totalFs > 0) {
    let hAcc = 0;
    for (const c of roundedCounts.values()) {
      const p = c / totalFs;
      hAcc -= p * Math.log(p);
    }
    fontEntropy = hAcc / Math.log(roundedCounts.size);
  }
  const logFontVariety = Math.log(Math.max(roundedCounts.size, 1));

  const foldMediaItems = win.filter((it) => it.isHeroMedia);
  const foldTextItems = win.filter((it) => it.isText);
  const foldInkItems = win.filter((it) => it.isText || it.isHeroMedia);
  const mediaCov = unionFoldCoverage(foldMediaItems, vw, vh);
  const textCov = unionFoldCoverage(foldTextItems, vw, vh);
  const inkCov = unionFoldCoverage(foldInkItems, vw, vh);

  let inkSum = 0.0;
  for (const it of foldInkItems) {
    const visH = Math.max(0.0, Math.min(it.y + it.h, vh) - Math.max(it.y, 0.0));
    const visW = Math.max(0.0, Math.min(it.x + it.w, vw) - Math.max(it.x, 0.0));
    inkSum += visW * visH;
  }
  const inkSumRatio = inkSum / (vw * vh);
  const foldLayerRatio = Math.log(Math.max(inkSumRatio / Math.max(inkCov, 1e-3), 1.0));
  const logFoldMedia = Math.log(mediaCov + 1e-3);
  const logFoldText = Math.log(textCov + 1e-3);

  const top2 = foldInkItems.filter((it) => it.y < 2.0 * vh);
  let leftArea = 0.0;
  let rightArea = 0.0;
  let totalMass = 0.0;
  let centeredSum = 0.0;
  for (const it of top2) {
    const x0 = Math.max(0.0, Math.min(it.x, vw));
    const x1 = Math.max(0.0, Math.min(it.x + it.w, vw));
    const h = Math.max(0.0, it.h);
    const lw = Math.max(0.0, Math.min(x1, vw / 2.0) - x0);
    const rw = Math.max(0.0, x1 - Math.max(x0, vw / 2.0));
    leftArea += lw * h;
    rightArea += rw * h;
    const m = it.w * it.h;
    const cx = it.x + it.w / 2.0;
    totalMass += m;
    if (Math.abs(cx - vw / 2.0) < 0.04 * vw) centeredSum += m;
  }
  const asymmetryTrue = leftArea + rightArea > 0 ? Math.abs(leftArea - rightArea) / (leftArea + rightArea) : 0.0;
  const centeredMass = totalMass > 0 ? centeredSum / totalMass : 0.0;

  const cardIdxs: number[] = [];
  for (let i = 0; i < win.length; i += 1) {
    if (win[i]!.role === 3 || win[i]!.role === 4) cardIdxs.push(i);
  }
  const inRow = findEqualRows(win, vw, 2.0);
  let cardInRow = 0;
  for (const i of cardIdxs) if (inRow.has(i)) cardInRow += 1;
  const equalRowFraction = cardIdxs.length > 0 ? cardInRow / cardIdxs.length : 0.0;

  const blocks = win
    .filter((it) => it.role === 0 || (it.role === 1 && it.isText && it.w > 0.15 * vw))
    .sort((a, b) => a.y - b.y);
  const gaps: number[] = [];
  if (blocks.length >= 2) {
    let maxBottom = blocks[0]!.y + blocks[0]!.h;
    for (let i = 1; i < blocks.length; i += 1) {
      const blk = blocks[i]!;
      const g = blk.y - maxBottom;
      if (g > 0) gaps.push(g);
      const b = blk.y + blk.h;
      if (b > maxBottom) maxBottom = b;
    }
  }
  const gapsSorted = [...gaps].sort((a, b) => a - b);
  const gapCv = gaps.length > 1 && mean(gaps) > 0 ? popStd(gaps) / mean(gaps) : null;
  const logMedianGap = gapsSorted.length > 0 ? Math.log(percentile(gapsSorted, 0.5) / vh + 1e-3) : null;

  const cardHeights = cardIdxs.map((i) => win[i]!.h);
  const cardHeightCv = cardHeights.length > 1 && mean(cardHeights) > 0 ? popStd(cardHeights) / mean(cardHeights) : null;

  let customFontCount = 0;
  for (const f of fontFamilies) if (isCustomFont(f)) customFontCount += 1;
  const customFontFlag = customFontCount > 0 ? 1.0 : 0.0;
  const logScrollDepth = totalH > 0 ? Math.log(Math.max(totalH / vh, 1.0)) : 0.0;

  let negLsCount = 0;
  const fwBuckets = new Set<number>();
  for (const it of textItems) {
    if (it.ls !== null && it.ls <= -0.15) negLsCount += 1;
    fwBuckets.add(roundHalfEven(it.fw / 100.0) * 100);
  }
  const negTrackingFrac = textItems.length > 0 ? negLsCount / textItems.length : 0.0;
  const logWeightVariety = Math.log(Math.max(fwBuckets.size, 1));

  const bgLums = win.map((it) => it.lumBg).filter((v): v is number => v !== null);
  const bgLumStd = bgLums.length >= 2 ? popStd(bgLums) : 0.0;
  const textLums = textItems.map((it) => it.lumC).filter((v): v is number => v !== null);
  const textLumMean = textLums.length > 0 ? mean(textLums) : 0.5;

  const denomK = Math.max(nVisAll, 1);
  const animTransformFrac = nAnimTransform / denomK;
  const animOpacityFrac = nAnimOpacity / denomK;
  const localMotionFrac = nLocalMotion / denomK;
  const midpagePinFrac = nMidpagePin / denomK;
  const logParallaxDiversity = Math.log(1.0 + velBuckets.size);
  const paradigm = meta?.renderingParadigm as string | undefined;
  const hasWebgl = paradigm === 'webgl' || paradigm === 'webgl-canvas' || paradigm === 'hybrid' ? 1.0 : 0.0;
  const capFonts = Number(meta?.capturedAssets?.fonts ?? 0);
  const logCapturedFonts = Math.log(1.0 + capFonts);

  return {
    url,
    slug,
    viewport: [vw, vh],
    settled,
    nElements: nVisAll,
    nWindow: win.length,
    hasKinetics: anyMultiState,
    dominantFont: domFont,
    features: {
      type_range: typeRange,
      head_body_ratio: headBodyRatio,
      heading_scale: headingScale,
      font_entropy: fontEntropy,
      log_font_variety: logFontVariety,
      log_fold_media: logFoldMedia,
      log_fold_text: logFoldText,
      fold_layer_ratio: foldLayerRatio,
      asymmetry_true: asymmetryTrue,
      centered_mass: centeredMass,
      equal_row_fraction: equalRowFraction,
      gap_cv: gapCv,
      log_median_gap: logMedianGap,
      card_height_cv: cardHeightCv,
      custom_font_flag: customFontFlag,
      log_scroll_depth: logScrollDepth,
      neg_tracking_frac: negTrackingFrac,
      log_weight_variety: logWeightVariety,
      bg_lum_std: bgLumStd,
      text_lum_mean: textLumMean,
      anim_transform_frac: animTransformFrac,
      anim_opacity_frac: animOpacityFrac,
      local_motion_frac: localMotionFrac,
      midpage_pin_frac: midpagePinFrac,
      log_parallax_diversity: logParallaxDiversity,
      has_webgl: hasWebgl,
      log_captured_fonts: logCapturedFonts,
    },
  };
}

/**
 * Convert bare `PageNodeMetric[]` (from `src/eval/run.ts`) into a minimal
 * `CraftExtracted` structure compatible with the `geometry_minimal` profile.
 */
export function extractCraftFeaturesFromNodes(
  nodes: PageNodeMetric[],
  viewport: { width: number; height: number } = { width: 1440, height: 900 },
  slug = 'candidate',
): CraftExtracted {
  const synthTrace: Pick<ProbeOutput, 'metadata' | 'elements'> = {
    metadata: {
      url: '',
      slug,
      title: slug,
      viewport: [viewport.width, viewport.height],
      totalScrollHeight: Math.max(viewport.height, ...nodes.map((n) => n.y + n.height)),
    } as ProbeOutput['metadata'],
    elements: nodes.map((n) => ({
      id: n.id,
      tag: n.hasText ? 'p' : 'div',
      role: n.hasText ? 'typography' : 'container',
      text: n.hasText ? 'x' : '',
      rect: [n.x, n.y, n.width, n.height],
      style: { fs: n.fontSize > 0 ? n.fontSize : 16 },
      states: [],
    })) as unknown as CompactElement[],
  };
  return extractCraftFeaturesFromTrace(synthTrace);
}

export function scoreExtractedCraft(
  extracted: CraftExtracted,
  options: CraftScoreOptions = {},
): CraftScoreResult {
  const model = options.model ?? loadCraftModel(options.modelPath);
  const profileName: CraftProfileName =
    options.profile ?? (extracted.hasKinetics ? 'full' : 'static');
  const profile = model.profiles[profileName];
  if (!profile) {
    throw new Error(`Unknown craft-verifier profile: ${profileName}`);
  }

  let logit = profile.intercept;
  let maxAbsZ = 0;
  let missingCount = 0;
  const contributions: CraftFeatureContribution[] = [];

  for (let i = 0; i < profile.features.length; i += 1) {
    const feat = profile.features[i]!;
    const raw = extracted.features[feat] ?? null;
    const imputed = raw === null || !Number.isFinite(raw);
    if (imputed) missingCount += 1;
    const val = imputed ? profile.impute_median[i]! : raw;
    const scale = profile.scaler_scale[i]! === 0 ? 1.0 : profile.scaler_scale[i]!;
    const z = (val - profile.scaler_mean[i]!) / scale;
    const w = profile.weights[i]!;
    const contrib = z * w;
    logit += contrib;
    if (Math.abs(z) > maxAbsZ) maxAbsZ = Math.abs(z);

    const meta = model.featureMeta[feat];
    contributions.push({
      feature: feat,
      label: meta?.label ?? feat,
      rawValue: raw,
      imputed,
      zScore: z,
      weight: w,
      contribution: contrib,
      message: contrib < 0 ? (meta?.low_msg ?? `${feat} menarik skor ke arah generik.`) : (meta?.high_msg ?? `${feat} mendukung profil kurasi.`),
    });
  }

  const calLogit = profile.calibration.platt_a * logit + profile.calibration.platt_b;
  const score = 1.0 / (1.0 + Math.exp(-calLogit));

  const band: CraftBand =
    score >= model.thresholds.curated
      ? 'curated'
      : score <= model.thresholds.generic
        ? 'generic'
        : 'borderline';

  const confidenceReasons: string[] = [];
  let confidence: CraftConfidence = 'high';
  if (extracted.nElements < model.thresholds.minElementsMediumConfidence) {
    confidence = 'low';
    confidenceReasons.push(`elemen terlalu sedikit (${extracted.nElements} < ${model.thresholds.minElementsMediumConfidence})`);
  } else if (extracted.nElements < model.thresholds.minElementsHighConfidence) {
    confidence = 'medium';
    confidenceReasons.push(`elemen di bawah ambang latih (${extracted.nElements} < ${model.thresholds.minElementsHighConfidence})`);
  }
  if (maxAbsZ > model.thresholds.oodMaxAbsZ) {
    confidence = confidence === 'low' ? 'low' : 'medium';
    confidenceReasons.push(`ada fitur ekstrem di luar rentang latih (|z|_max=${maxAbsZ.toFixed(1)} > ${model.thresholds.oodMaxAbsZ})`);
  }
  if (extracted.viewport[0] !== 1440 || extracted.viewport[1] !== 900) {
    confidence = confidence === 'low' ? 'low' : 'medium';
    confidenceReasons.push(`viewport ${extracted.viewport[0]}x${extracted.viewport[1]} berbeda dari latih 1440x900`);
  }
  if (missingCount > 2) {
    confidence = 'low';
    confidenceReasons.push(`${missingCount} fitur hilang dan diimputasi`);
  }

  const sortedByAbs = [...contributions].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  const topNegativeReasons = [...contributions]
    .filter((c) => c.contribution < -0.05)
    .sort((a, b) => a.contribution - b.contribution)
    .slice(0, 4);
  const topPositiveReasons = [...contributions]
    .filter((c) => c.contribution > 0.05)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 4);

  return {
    modelVersion: model.modelVersion,
    profile: profileName,
    url: extracted.url,
    slug: extracted.slug,
    score,
    rawLogit: logit,
    band,
    confidence,
    confidenceReasons,
    nElements: extracted.nElements,
    nWindow: extracted.nWindow,
    topNegativeReasons,
    topPositiveReasons,
    contributions: sortedByAbs,
    features: extracted.features,
  };
}

export function scoreCraftFromTrace(trace: Pick<ProbeOutput, 'metadata' | 'elements'>, options: CraftScoreOptions = {}): CraftScoreResult {
  const extracted = extractCraftFeaturesFromTrace(trace);
  return scoreExtractedCraft(extracted, options);
}

export function scoreCraftFromNodes(
  nodes: PageNodeMetric[],
  viewport: { width: number; height: number } = { width: 1440, height: 900 },
  options: Omit<CraftScoreOptions, 'profile'> = {},
): CraftScoreResult {
  const extracted = extractCraftFeaturesFromNodes(nodes, viewport);
  return scoreExtractedCraft(extracted, { ...options, profile: 'geometry_minimal' });
}

/**
 * Translate negative craft verifier drags into structured `DiagnosticFeedbackViolation[]`
 * consumable by `src/agent/feedback.ts` for iterative LLM refinement.
 */
export function craftToFeedbackViolations(
  result: CraftScoreResult,
  maxItems = 3,
): DiagnosticFeedbackViolation[] {
  if (result.band === 'curated') return [];
  const severity: 'HIGH' | 'MEDIUM' = result.band === 'generic' ? 'HIGH' : 'MEDIUM';
  return result.topNegativeReasons.slice(0, maxItems).map((item) => ({
    type: `CRAFT_${item.feature.toUpperCase()}`,
    target: `page#${result.slug || 'root'}`,
    severity,
    message: `${item.label}: ${item.message}`,
    actual: item.rawValue === null ? 'missing' : item.rawValue.toFixed(3),
    expected: `kontribusi positif (saat ini ${item.contribution.toFixed(2)}, z=${item.zScore.toFixed(2)})`,
  }));
}

export function formatCraftReport(result: CraftScoreResult): string {
  const lines: string[] = [];
  const label = result.slug || result.url || 'page';
  lines.push(
    `[craft-verifier ${result.modelVersion} | ${result.profile}] ${label}: ` +
      `score=${result.score.toFixed(3)} (${result.band.toUpperCase()}, confidence=${result.confidence}, n=${result.nElements})`,
  );
  if (result.confidenceReasons.length > 0) {
    lines.push(`  ⚠ catatan keyakinan: ${result.confidenceReasons.join('; ')}`);
  }
  if (result.topNegativeReasons.length > 0) {
    lines.push('  Penarik ke arah generik (prioritas perbaikan):');
    for (const r of result.topNegativeReasons.slice(0, 3)) {
      lines.push(`    - ${r.feature} (${r.contribution.toFixed(2)}): ${r.message}`);
    }
  }
  if (result.topPositiveReasons.length > 0) {
    lines.push('  Kekuatan utama:');
    for (const r of result.topPositiveReasons.slice(0, 3)) {
      lines.push(`    + ${r.feature} (+${r.contribution.toFixed(2)}): ${r.label}`);
    }
  }
  return lines.join('\n');
}
