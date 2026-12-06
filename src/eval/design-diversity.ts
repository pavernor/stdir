/**
 * Inter-Page Design Diversity (blueprint-space) — the missing blind-spot metric.
 *
 * Every existing reward in `design-reward.ts` is *per-page*. None of them measure how far
 * page A sits from page B, which is why a monoculture (`21/21` same skeleton, same CTA,
 * same palette family) could score `0.851` against a `0.853` "ceiling" that was itself a
 * monoculture. This module measures the *batch*:
 *
 *   - pairwise distance between every pair of blueprints across interpretable design
 *     dimensions (display font class, hero strategy, palette ΔE, accent, scale, layout
 *     sequence, headline tone),
 *   - per-dimension category spread (unique count, top-value share, Shannon entropy and
 *     the Hill "effective number of categories"),
 *   - the closest ("twin") pairs, so a monoculture is reported as named evidence.
 *
 * It is blueprint-only on purpose: no compiler, no GPU, no sampling. The number is the
 * model's contribution alone. Pair it with the pixel-space measure (DINOv2/SigLIP cosine
 * distance on rendered hero screenshots) to attribute the remainder to the compiler.
 *
 * This is a REPORT-ONLY metric. Do not fold it into a per-sample reward: a model rewarded
 * for being "different" learns to pick fonts at random (Goodhart), which is why
 * `computeAntiGoodhartReward` only ever uses batch frequency as a regularizer.
 */

import type { DesignBlueprint } from '../compiler/blueprint-compiler.js';

export interface BlueprintPage {
  domain: string;
  blueprint: DesignBlueprint;
}

export type FontClass = 'serif' | 'sans' | 'mono' | 'condensed' | 'display';

const FONT_CLASS: Record<string, FontClass> = {
  gloock: 'serif',
  'crimson pro': 'serif',
  'young serif': 'serif',
  'noto serif display': 'serif',
  'work sans': 'sans',
  'space grotesk': 'sans',
  'big shoulders': 'condensed',
  syne: 'display',
  'geist mono': 'mono',
  'dm mono': 'mono',
  'jetbrains mono': 'mono',
};

/** Coarse typeface class — a serif↔sans swap is a real design change, Gloock↔Crimson Pro is not. */
export function fontClass(family: string | undefined): FontClass {
  const f = String(family ?? '')
    .trim()
    .toLowerCase();
  if (FONT_CLASS[f]) return FONT_CLASS[f]!;
  if (/mono|code|courier|console|plex|terminal/.test(f)) return 'mono';
  if (/condensed|narrow|compressed|bebas|anton|druk|oswald|archivo/.test(f)) return 'condensed';
  if (/serif|garamond|playfair|didot|bodoni|caslon|georgia|times|baskerville|lora|merriweather/.test(f)) {
    return 'serif';
  }
  if (/syne|unbounded|clash|cabinet|monument|grotesk/.test(f)) return 'display';
  return 'sans';
}

// ---------------------------------------------------------------------------
// Color helpers (sRGB -> Lab, CIE76 ΔE)
// ---------------------------------------------------------------------------

function hexToRgb1(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB hex -> CIE L*a*b* (D65). Invalid hex maps to a neutral mid-gray so one bad token cannot NaN the batch. */
export function hexToLab(hex: string): [number, number, number] {
  const rgb = hexToRgb1(hex) ?? [0.5, 0.5, 0.5];
  const [r, g, b] = rgb.map(srgbToLinear) as [number, number, number];
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function deltaE76(hexA: string, hexB: string): number {
  const A = hexToLab(hexA);
  const B = hexToLab(hexB);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

/** HSV saturation in [0,1] (0 for invalid). */
export function saturation(hex: string): number {
  const rgb = hexToRgb1(hex);
  if (!rgb) return 0;
  const mx = Math.max(...rgb);
  const mn = Math.min(...rgb);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

/** A "real" chromatic accent: visibly saturated and not a near-black/near-white tint. */
export function isChromaticAccent(hex: string | undefined): boolean {
  const rgb = hexToRgb1(String(hex ?? ''));
  if (!rgb) return false;
  const v = Math.max(...rgb);
  return saturation(String(hex)) >= 0.2 && v >= 0.18;
}

// ---------------------------------------------------------------------------
// Structural helpers
// ---------------------------------------------------------------------------

function lcsLen(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** 1 - LCS/max(len): 0 for identical sequences, 1 for nothing in common. */
export function sequenceDistance(a: readonly string[], b: readonly string[]): number {
  const m = Math.max(a.length, b.length);
  return m === 0 ? 0 : 1 - lcsLen(a, b) / m;
}

function resampleLog(sorted: readonly number[], k: number): number[] {
  if (sorted.length === 0) return new Array<number>(k).fill(Math.log(16));
  const logs = sorted.map((v) => Math.log(Math.max(1, v)));
  if (logs.length === 1) return new Array<number>(k).fill(logs[0]!);
  const out: number[] = [];
  for (let i = 0; i < k; i++) {
    const t = (i / (k - 1)) * (logs.length - 1);
    const lo = Math.floor(t);
    const hi = Math.min(logs.length - 1, lo + 1);
    out.push(logs[lo]! + (logs[hi]! - logs[lo]!) * (t - lo));
  }
  return out;
}

/** Mean |log-ratio| between two type scales, normalised so a 4× mismatch on every step = 1. */
export function scaleDistance(a: readonly number[], b: readonly number[]): number {
  const sa = resampleLog([...a].filter((x) => Number.isFinite(x) && x > 0).sort((x, y) => x - y), 5);
  const sb = resampleLog([...b].filter((x) => Number.isFinite(x) && x > 0).sort((x, y) => x - y), 5);
  let acc = 0;
  for (let i = 0; i < sa.length; i++) acc += Math.abs(sa[i]! - sb[i]!);
  return Math.min(1, acc / sa.length / Math.log(4));
}

function headlineTone(bp: DesignBlueprint): { upper: number; len: number } {
  const heads = bp.composition.sections.map((s) => String(s.headline ?? '').trim()).filter(Boolean);
  if (heads.length === 0) return { upper: 0, len: 0 };
  let letters = 0;
  let upper = 0;
  let chars = 0;
  for (const h of heads) {
    for (const ch of h) {
      if (/[a-z]/i.test(ch)) {
        letters++;
        if (ch !== ch.toLowerCase()) upper++;
      }
    }
    chars += h.length;
  }
  return { upper: letters ? upper / letters : 0, len: chars / heads.length };
}

// ---------------------------------------------------------------------------
// Pairwise distance
// ---------------------------------------------------------------------------

export interface BlueprintDistanceBreakdown {
  displayFont: number;
  bodyFont: number;
  heroStrategy: number;
  surfaceMode: number;
  palette: number;
  accent: number;
  scale: number;
  structure: number;
  headlineTone: number;
}

export interface BlueprintDistance extends BlueprintDistanceBreakdown {
  total: number;
}

const DIM_WEIGHTS: Record<keyof BlueprintDistanceBreakdown, number> = {
  displayFont: 0.14,
  bodyFont: 0.06,
  heroStrategy: 0.12,
  surfaceMode: 0.08,
  palette: 0.14,
  accent: 0.12,
  scale: 0.06,
  structure: 0.18,
  headlineTone: 0.1,
};
const WEIGHT_SUM = Object.values(DIM_WEIGHTS).reduce((a, b) => a + b, 0);

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/** Interpretable, bounded [0,1] distance between two blueprints (0 = design twins). */
export function blueprintDistance(a: DesignBlueprint, b: DesignBlueprint): BlueprintDistance {
  const ta = a.theme.typography;
  const tb = b.theme.typography;
  const ca = a.theme.colors;
  const cb = b.theme.colors;

  const da = String(ta.displayFamily ?? '').trim().toLowerCase();
  const db = String(tb.displayFamily ?? '').trim().toLowerCase();
  const fa = fontClass(da);
  const fb = fontClass(db);
  const displayFont = da === db ? 0 : fa === fb ? 0.3 : 1;

  const ba = String(ta.bodyFamily ?? '').trim().toLowerCase();
  const bb = String(tb.bodyFamily ?? '').trim().toLowerCase();
  const bodyFont = ba === bb ? 0 : fontClass(ba) === fontClass(bb) ? 0.4 : 1;

  const hero = String(a.composition.heroStrategy) === String(b.composition.heroStrategy) ? 0 : 1;
  const surface = String(a.theme.surfaceMode) === String(b.theme.surfaceMode) ? 0 : 1;

  const palette = clamp01(
    (deltaE76(ca.ground, cb.ground) + deltaE76(ca.ink, cb.ink) + deltaE76(ca.surface, cb.surface)) / 3 / 100,
  );
  const accent = clamp01(deltaE76(ca.accent, cb.accent) / 80);
  const scale = scaleDistance(
    (ta.scalePx ?? []).map(Number),
    (tb.scalePx ?? []).map(Number),
  );

  const layoutsA = a.composition.sections.map((s) => String(s.layout ?? ''));
  const layoutsB = b.composition.sections.map((s) => String(s.layout ?? ''));
  const rolesA = a.composition.sections.map((s) => String(s.role ?? ''));
  const rolesB = b.composition.sections.map((s) => String(s.role ?? ''));
  const structure = (sequenceDistance(layoutsA, layoutsB) + sequenceDistance(rolesA, rolesB)) / 2;

  const tA = headlineTone(a);
  const tB = headlineTone(b);
  const tone = clamp01(
    Math.abs(tA.upper - tB.upper) * 0.6 + Math.min(1, Math.abs(tA.len - tB.len) / 40) * 0.4,
  );

  const parts: BlueprintDistanceBreakdown = {
    displayFont,
    bodyFont,
    heroStrategy: hero,
    surfaceMode: surface,
    palette,
    accent,
    scale,
    structure,
    headlineTone: tone,
  };
  let total = 0;
  for (const k of Object.keys(DIM_WEIGHTS) as (keyof BlueprintDistanceBreakdown)[]) {
    total += DIM_WEIGHTS[k]! * parts[k];
  }
  return { ...parts, total: clamp01(total / WEIGHT_SUM) };
}

// ---------------------------------------------------------------------------
// Category spread
// ---------------------------------------------------------------------------

export interface CategorySpread {
  unique: number;
  top: string;
  topShare: number;
  entropyBits: number;
  /** Shannon entropy / log(n_pages): 1 only if every page is its own category (Pielou evenness over pages). */
  normalizedEntropy: number;
  /** exp(H): "effective number of categories" actually present (1.0 = monoculture). The interpretable one. */
  effectiveCount: number;
  counts: Record<string, number>;
}

export function categorySpread(values: readonly string[]): CategorySpread {
  const counts: Record<string, number> = {};
  for (const v of values) {
    const k = v || '∅';
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const n = values.length;
  const keys = Object.keys(counts);
  let H = 0;
  for (const k of keys) {
    const p = counts[k]! / Math.max(1, n);
    if (p > 0) H -= p * Math.log2(p);
  }
  const topKey = keys.sort((x, y) => counts[y]! - counts[x]!)[0] ?? '∅';
  return {
    unique: keys.length,
    top: topKey,
    topShare: n ? Math.round((counts[topKey]! / n) * 1000) / 1000 : 0,
    entropyBits: Math.round(H * 1000) / 1000,
    normalizedEntropy: n > 1 ? Math.round((H / Math.log2(n)) * 1000) / 1000 : 0,
    effectiveCount: Math.round(Math.exp(H * Math.LN2) * 100) / 100,
    counts,
  };
}

// ---------------------------------------------------------------------------
// Batch report
// ---------------------------------------------------------------------------

export interface TwinPair {
  a: string;
  b: string;
  distance: number;
  /** Per-dimension breakdown for the pair so a "twin" can be explained, not just counted. */
  breakdown: BlueprintDistanceBreakdown;
}

export interface BlueprintDiversityReport {
  n: number;
  pairs: number;
  meanPairwiseDistance: number;
  medianPairwiseDistance: number;
  minPairwiseDistance: number;
  maxPairwiseDistance: number;
  /** Share of pairs closer than `twinThreshold` (default 0.10, frozen on the pre-grammar baseline). */
  twinPairShare: number;
  /** Total twin count (uncapped); `twinPairs` lists only the closest `maxTwins` as evidence. */
  twinPairCount: number;
  twinPairs: TwinPair[];
  /** Per-page mean distance to the rest of the batch; the lowest is the "most average" page. */
  mostGenericPage: { domain: string; meanDistance: number } | null;
  dimensions: {
    displayFont: CategorySpread;
    displayFontClass: CategorySpread;
    bodyFont: CategorySpread;
    heroStrategy: CategorySpread;
    surfaceMode: CategorySpread;
    layoutSequence: CategorySpread;
    groundHex: CategorySpread;
    accentHex: CategorySpread;
    scaleVector: CategorySpread;
    archetype: CategorySpread;
  };
  chromaticAccentShare: number;
  meanScaleRatio: number;
  /** Mean of each pairwise sub-distance — which dimension is actually carrying the (lack of) variety. */
  meanDimensionDistance: Record<keyof BlueprintDistanceBreakdown, number>;
}

const round = (v: number, d = 4): number => Math.round(v * 10 ** d) / 10 ** d;

export function blueprintDiversityReport(
  pages: readonly BlueprintPage[],
  opts: { twinThreshold?: number; maxTwins?: number } = {},
): BlueprintDiversityReport {
  const twinThreshold = opts.twinThreshold ?? 0.1;
  const maxTwins = opts.maxTwins ?? 8;
  const n = pages.length;
  const dims: Record<keyof BlueprintDistanceBreakdown, number[]> = {
    displayFont: [],
    bodyFont: [],
    heroStrategy: [],
    surfaceMode: [],
    palette: [],
    accent: [],
    scale: [],
    structure: [],
    headlineTone: [],
  };
  const totals: number[] = [];
  const twins: TwinPair[] = [];
  const perPage = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = blueprintDistance(pages[i]!.blueprint, pages[j]!.blueprint);
      totals.push(d.total);
      for (const k of Object.keys(dims) as (keyof BlueprintDistanceBreakdown)[]) dims[k]!.push(d[k]);
      if (d.total < twinThreshold) {
        twins.push({ a: pages[i]!.domain, b: pages[j]!.domain, distance: round(d.total), breakdown: d });
      }
      perPage.set(pages[i]!.domain, [...(perPage.get(pages[i]!.domain) ?? []), d.total]);
      perPage.set(pages[j]!.domain, [...(perPage.get(pages[j]!.domain) ?? []), d.total]);
    }
  }

  const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const sorted = [...totals].sort((a, b) => a - b);
  const meanDimensionDistance = {} as Record<keyof BlueprintDistanceBreakdown, number>;
  for (const k of Object.keys(dims) as (keyof BlueprintDistanceBreakdown)[]) {
    meanDimensionDistance[k] = round(mean(dims[k]!));
  }

  let mostGeneric: BlueprintDiversityReport['mostGenericPage'] = null;
  for (const [domain, xs] of perPage) {
    const m = mean(xs);
    if (!mostGeneric || m < mostGeneric.meanDistance) mostGeneric = { domain, meanDistance: round(m) };
  }

  const val = (fn: (p: BlueprintPage) => string): string[] => pages.map(fn);
  const ratios = pages.map((p) => {
    const s = (p.blueprint.theme.typography.scalePx ?? []).map(Number).filter((x) => x > 0);
    return s.length >= 2 ? Math.max(...s) / Math.min(...s) : Number(p.blueprint.theme.typography.scaleRatio ?? 0);
  });

  twins.sort((x, y) => x.distance - y.distance);
  return {
    n,
    pairs: totals.length,
    meanPairwiseDistance: round(mean(totals)),
    medianPairwiseDistance: round(sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0),
    minPairwiseDistance: round(sorted.length ? sorted[0]! : 0),
    maxPairwiseDistance: round(sorted.length ? sorted[sorted.length - 1]! : 0),
    twinPairShare: totals.length ? round(twins.length / totals.length) : 0,
    twinPairCount: twins.length,
    twinPairs: twins.slice(0, maxTwins),
    mostGenericPage: mostGeneric,
    dimensions: {
      displayFont: categorySpread(val((p) => String(p.blueprint.theme.typography.displayFamily ?? ''))),
      displayFontClass: categorySpread(val((p) => fontClass(p.blueprint.theme.typography.displayFamily))),
      bodyFont: categorySpread(val((p) => String(p.blueprint.theme.typography.bodyFamily ?? ''))),
      heroStrategy: categorySpread(val((p) => String(p.blueprint.composition.heroStrategy ?? ''))),
      surfaceMode: categorySpread(val((p) => String(p.blueprint.theme.surfaceMode ?? ''))),
      layoutSequence: categorySpread(
        val((p) => p.blueprint.composition.sections.map((s) => String(s.layout ?? '')).join(' › ')),
      ),
      groundHex: categorySpread(val((p) => String(p.blueprint.theme.colors.ground ?? ''))),
      accentHex: categorySpread(val((p) => String(p.blueprint.theme.colors.accent ?? ''))),
      scaleVector: categorySpread(val((p) => (p.blueprint.theme.typography.scalePx ?? []).join(','))),
      archetype: categorySpread(val((p) => String(p.blueprint.archetype ?? ''))),
    },
    chromaticAccentShare: n ? round(pages.filter((p) => isChromaticAccent(p.blueprint.theme.colors.accent)).length / n) : 0,
    meanScaleRatio: round(mean(ratios.filter((x) => Number.isFinite(x))), 2),
    meanDimensionDistance,
  };
}

/** Cosine distance (1 - cos) between two L2-normalised vectors. */
export function cosineDistance(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 1;
  return clamp01(1 - dot / Math.sqrt(na * nb));
}

export interface PixelDiversityReport {
  n: number;
  pairs: number;
  meanPairwiseDistance: number;
  medianPairwiseDistance: number;
  p10: number;
  minPairwiseDistance: number;
  maxPairwiseDistance: number;
  /** Share of pairs closer than `twinThreshold` (default 0.06 cosine distance ≈ cos sim 0.94). */
  twinPairShare: number;
  /** Total twin count (uncapped); `twinPairs` lists only the closest `maxTwins` as evidence. */
  twinPairCount: number;
  twinPairs: Array<{ a: string; b: string; distance: number }>;
  mostGenericPage: { domain: string; meanDistance: number } | null;
}

/** Pixel-space batch diversity from per-page embeddings keyed by domain. */
export function pixelDiversityReport(
  embeddings: ReadonlyMap<string, readonly number[]>,
  opts: { twinThreshold?: number; maxTwins?: number } = {},
): PixelDiversityReport {
  const twinThreshold = opts.twinThreshold ?? 0.06;
  const maxTwins = opts.maxTwins ?? 8;
  const domains = [...embeddings.keys()];
  const totals: number[] = [];
  const twins: PixelDiversityReport['twinPairs'] = [];
  const perPage = new Map<string, number[]>();
  for (let i = 0; i < domains.length; i++) {
    for (let j = i + 1; j < domains.length; j++) {
      const d = cosineDistance(embeddings.get(domains[i]!)!, embeddings.get(domains[j]!)!);
      totals.push(d);
      if (d < twinThreshold) twins.push({ a: domains[i]!, b: domains[j]!, distance: round(d) });
      perPage.set(domains[i]!, [...(perPage.get(domains[i]!) ?? []), d]);
      perPage.set(domains[j]!, [...(perPage.get(domains[j]!) ?? []), d]);
    }
  }
  const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const sorted = [...totals].sort((a, b) => a - b);
  let mostGeneric: PixelDiversityReport['mostGenericPage'] = null;
  for (const [domain, xs] of perPage) {
    const m = mean(xs);
    if (!mostGeneric || m < mostGeneric.meanDistance) mostGeneric = { domain, meanDistance: round(m) };
  }
  twins.sort((x, y) => x.distance - y.distance);
  return {
    n: domains.length,
    pairs: totals.length,
    meanPairwiseDistance: round(mean(totals)),
    medianPairwiseDistance: round(sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0),
    p10: round(sorted.length ? sorted[Math.max(0, Math.floor(sorted.length * 0.1))]! : 0),
    minPairwiseDistance: round(sorted.length ? sorted[0]! : 0),
    maxPairwiseDistance: round(sorted.length ? sorted[sorted.length - 1]! : 0),
    twinPairShare: totals.length ? round(twins.length / totals.length) : 0,
    twinPairCount: twins.length,
    twinPairs: twins.slice(0, maxTwins),
    mostGenericPage: mostGeneric,
  };
}

/** Mean cosine distance between two batches' embeddings for the SAME domains (compiler attribution). */
export function crossBatchDistance(
  a: ReadonlyMap<string, readonly number[]>,
  b: ReadonlyMap<string, readonly number[]>,
): { n: number; mean: number; min: number; max: number; perDomain: Record<string, number> } {
  const perDomain: Record<string, number> = {};
  for (const [domain, va] of a) {
    const vb = b.get(domain);
    if (vb) perDomain[domain] = round(cosineDistance(va, vb));
  }
  const xs = Object.values(perDomain);
  return {
    n: xs.length,
    mean: round(xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0),
    min: round(xs.length ? Math.min(...xs) : 0),
    max: round(xs.length ? Math.max(...xs) : 0),
    perDomain,
  };
}
