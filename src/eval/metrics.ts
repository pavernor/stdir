import type { CompactScrollState, DenseScrollSample, ProbeOutput, ScrollState } from '../probe/types.js';
import { parseMatrix2D } from '../probe/matrix.js';

export const TAU_SCROLL_PX = 60;
export const TAU_POS_PX = 14;
export const TAU_OPACITY = 0.08;
export const TAU_SCALE = 0.04;

export interface MetricResult {
  score: number;
  samples: number;
  hits: number;
}

function scrollRange(trace: ProbeOutput): number {
  return Math.max(1, trace.metadata.totalScrollHeight - trace.metadata.viewport[1]);
}

function toKinematicStates(states: CompactScrollState[]): ScrollState[] {
  return states.map((state) => ({
    scrollProgress: state.s,
    viewportY: state.y,
    viewportX: 0,
    width: 0,
    height: 0,
    opacity: state.o ?? 1,
    transformMatrix: state.t ?? null,
    isPinned: state.p === 1,
    isVisible: state.v === 1,
  }));
}

function scaleOf(state: ScrollState): number {
  const matrix = parseMatrix2D(state.transformMatrix);
  if (!matrix) return 1;
  return (Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d)) / 2;
}

interface KinematicValue {
  translateX: number;
  translateY: number;
  opacity: number;
  scale: number;
}

function valueOf(state: ScrollState): KinematicValue {
  const matrix = parseMatrix2D(state.transformMatrix);
  return {
    translateX: matrix?.e ?? 0,
    translateY: matrix?.f ?? 0,
    opacity: state.opacity,
    scale: scaleOf(state),
  };
}

function valuesMatch(a: KinematicValue, b: KinematicValue): boolean {
  return (
    Math.abs(a.translateY - b.translateY) <= TAU_POS_PX &&
    Math.abs(a.translateX - b.translateX) <= TAU_POS_PX &&
    Math.abs(a.opacity - b.opacity) <= TAU_OPACITY &&
    Math.abs(a.scale - b.scale) <= TAU_SCALE
  );
}

function interpolateValue(states: ScrollState[], progress: number): KinematicValue {
  const before = [...states].reverse().find((state) => state.scrollProgress <= progress);
  const after = states.find((state) => state.scrollProgress >= progress);
  if (!before || !after) return valueOf(states[0] ?? after ?? before!);
  if (before === after) return valueOf(before);
  const span = after.scrollProgress - before.scrollProgress || 1;
  const t = (progress - before.scrollProgress) / span;
  const a = valueOf(before);
  const b = valueOf(after);
  return {
    translateX: a.translateX + (b.translateX - a.translateX) * t,
    translateY: a.translateY + (b.translateY - a.translateY) * t,
    opacity: a.opacity + (b.opacity - a.opacity) * t,
    scale: a.scale + (b.scale - a.scale) * t,
  };
}

export function computeKTFwin(reference: ProbeOutput, candidate: DenseScrollSample[]): MetricResult {
  const refScroll = scrollRange(reference);
  const candScroll = Math.max(1, ...candidate.map((sample) => sample.maxScroll));
  let pivots = 0;
  let hits = 0;

  for (const element of reference.elements) {
    const kinematic = toKinematicStates(element.states);
    if (kinematic.length < 2) continue;
    for (let index = 0; index < kinematic.length; index += 1) {
      const pivot = kinematic[index];
      if (!pivot) continue;
      const previous = kinematic[index - 1];
      const pivotValue = valueOf(pivot);
      const deltaY = previous ? pivotValue.translateY - valueOf(previous).translateY : 0;
      const searchWindow = Math.max(200, Math.abs(deltaY));
      const yRef = pivot.scrollProgress * refScroll;

      pivots += 1;
      let hit = false;
      for (const sample of candidate) {
        const state = sample.states[element.id];
        if (!state) continue;
        const yCand = sample.progress * candScroll;
        if (Math.abs(yCand - yRef) > searchWindow) continue;
        if (valuesMatch(valueOf(state), pivotValue) && Math.abs(yCand - yRef) <= TAU_SCROLL_PX) {
          hit = true;
          break;
        }
      }
      if (hit) hits += 1;
    }
  }

  return { score: pivots === 0 ? 1 : hits / pivots, samples: pivots, hits };
}

/**
 * @deprecated Replaced by evaluateSpatiotemporalV3 (Fase 5) which uses ST-DTW and DSRG
 * to prevent blind spots with anisotropic scale collapse and frozen scroll containers.
 */
export function computeKVF(reference: ProbeOutput, candidate: DenseScrollSample[]): MetricResult {
  const byId = new Map(reference.elements.map((element) => [element.id, toKinematicStates(element.states)]));
  let checked = 0;
  let hits = 0;

  for (const sample of candidate) {
    for (const [id, state] of Object.entries(sample.states)) {
      const kinematic = byId.get(id);
      if (!kinematic || kinematic.length < 2) continue;
      const first = kinematic[0];
      const last = kinematic[kinematic.length - 1];
      if (!first || !last) continue;
      if (sample.progress < first.scrollProgress || sample.progress > last.scrollProgress) continue;
      const ref = interpolateValue(kinematic, sample.progress);
      checked += 1;
      if (valuesMatch(valueOf(state), ref)) hits += 1;
    }
  }

  return { score: checked === 0 ? 1 : hits / checked, samples: checked, hits };
}

export interface PageNodeMetric {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  hasText: boolean;
}

export function computeRCI(
  baseline: PageNodeMetric[],
  sweeps: Array<{ height: number; nodes: PageNodeMetric[]; viewportWidth: number }>,
): MetricResult {
  let tested = 0;
  let bad = 0;

  const orderBase = [...baseline].sort((a, b) => a.y - b.y || a.x - b.x).map((node) => node.id);
  const positionBase = new Map(orderBase.map((id, index) => [id, index]));

  for (const sweep of sweeps) {
    for (const node of sweep.nodes) {
      tested += 1;
      if (node.x + node.width > sweep.viewportWidth + 2 || node.x < -2) bad += 1;
    }
    const orderSweep = [...sweep.nodes].sort((a, b) => a.y - b.y || a.x - b.x).map((node) => node.id);
    tested += (orderSweep.length * (orderSweep.length - 1)) / 2;
    for (let i = 0; i < orderSweep.length; i += 1) {
      for (let j = i + 1; j < orderSweep.length; j += 1) {
        const a = orderSweep[i];
        const b = orderSweep[j];
        if (!a || !b) continue;
        if ((positionBase.get(a) ?? 0) > (positionBase.get(b) ?? 0)) bad += 1;
      }
    }
  }

  return { score: tested === 0 ? 1 : 1 - bad / tested, samples: tested, hits: tested - bad };
}

export function computeTCA(
  nodes: PageNodeMetric[],
  viewportWidth: number,
): MetricResult & { scaleRange: number; asymmetry: number } {
  const sizes = nodes.map((node) => node.fontSize).filter((size) => size > 0);
  const min = Math.min(...sizes);
  const max = Math.max(...sizes);
  const scaleRange = min > 0 && Number.isFinite(min) ? max / min : 1;

  const textNodes = nodes.filter((node) => node.hasText && node.width > 0);
  const mass = textNodes.reduce((sum, node) => sum + node.width, 0);
  const centerX =
    mass === 0
      ? viewportWidth / 2
      : textNodes.reduce((sum, node) => sum + node.width * (node.x + node.width / 2), 0) / mass;
  const asymmetry = Math.abs(centerX / viewportWidth - 0.5);

  const scalePass = scaleRange >= 10;
  const asymmetryPass = asymmetry >= 0.038;
  return {
    score: scalePass && asymmetryPass ? 1 : 0,
    samples: 2,
    hits: (scalePass ? 1 : 0) + (asymmetryPass ? 1 : 0),
    scaleRange: Math.round(scaleRange * 100) / 100,
    asymmetry: Math.round(asymmetry * 1000) / 1000,
  };
}

/**
 * Glyph Box Parity (GBP) — Fase 4.5, Tahap 5.
 *
 *   GBP = (1 / N_text) * Σ_i max(0, 1 - |w_rendered,i - w_reference,i| / w_reference,i)
 *
 * `w` is the glyph-run width (Range.getBoundingClientRect over an element's
 * direct text nodes). Keys are `"<fontSizePx>|<text>"` so the same string is
 * only paired at the same rendered size (size-aware pairing); each measurement
 * side collapses duplicates per key by median. Texts absent on either side are
 * reported as coverage loss, never imputed.
 */
export interface GBPMetric extends MetricResult {
  coverage: number;
  matches: number;
  textNodes: number;
  meanAbsErrPx: number;
  worst: Array<{ text: string; reference: number; rendered: number; score: number }>;
}

export interface GBPMetricEm extends MetricResult {
  coverage: number;
  matches: number;
  textNodes: number;
  worst: Array<{ text: string; referenceEm: number; renderedEm: number; score: number }>;
}

function parseTextKey(key: string): { size: number | null; text: string } {
  const separator = key.indexOf('|');
  if (separator > 0) {
    const size = Number.parseFloat(key.slice(0, separator));
    if (Number.isFinite(size)) return { size, text: key.slice(separator + 1) };
  }
  return { size: null, text: key };
}

function canonicalKey(key: string, foldCase: boolean): string {
  if (!foldCase) return key;
  const { size, text } = parseTextKey(key);
  const folded = text.toLowerCase();
  return size === null ? folded : `${size}|${folded}`;
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : (((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

/**
 * Case-folded key canonicalisation for GBP pairing (Fase 4.6). The reference
 * sweep keys glyph runs on *raw* text-node values, while the trace carries
 * `innerText`, which bakes in `text-transform` case (Chrome applies the
 * transform). Folding pairs "About us" with "ABOUT US" while the measured
 * widths remain the exact rendered glyph-run widths. Duplicate folded keys
 * collapse per key by median.
 */
export function canonicalizeWidthKeys(
  widths: Record<string, number>,
  foldCase: boolean,
): Record<string, number> {
  if (!foldCase) return widths;
  const buckets = new Map<string, number[]>();
  for (const [key, width] of Object.entries(widths ?? {})) {
    if (!Number.isFinite(width) || width <= 0) continue;
    const canonical = canonicalKey(key, foldCase);
    const bucket = buckets.get(canonical) ?? [];
    bucket.push(width);
    buckets.set(canonical, bucket);
  }
  const out: Record<string, number> = {};
  for (const [key, values] of buckets) {
    out[key] = Math.round(medianOf(values) * 100) / 100;
  }
  return out;
}

export function computeGBP(
  referenceTextWidths: Record<string, number>,
  candidateTextWidths: Record<string, number>,
  options: { minWidth?: number; maxWorst?: number; foldCase?: boolean } = {},
): GBPMetric {
  const minWidth = options.minWidth ?? 8;
  const foldCase = options.foldCase ?? true;
  const reference = canonicalizeWidthKeys(referenceTextWidths, foldCase);
  const candidate = canonicalizeWidthKeys(candidateTextWidths, foldCase);
  let tested = 0;
  let matched = 0;
  let sum = 0;
  let absErr = 0;
  const worst: GBPMetric['worst'] = [];

  for (const [key, referenceWidth] of Object.entries(reference)) {
    if (!Number.isFinite(referenceWidth) || referenceWidth < minWidth) continue;
    tested += 1;
    const renderedWidth = candidate[key];
    if (typeof renderedWidth !== 'number' || !Number.isFinite(renderedWidth) || renderedWidth <= 0) continue;
    matched += 1;
    const relativeError = Math.abs(renderedWidth - referenceWidth) / referenceWidth;
    const score = Math.max(0, 1 - relativeError);
    sum += score;
    absErr += Math.abs(renderedWidth - referenceWidth);
    const { text } = parseTextKey(key);
    worst.push({
      text: text.length > 80 ? `${text.slice(0, 77)}...` : text,
      reference: referenceWidth,
      rendered: renderedWidth,
      score: Math.round(score * 1000) / 1000,
    });
  }

  worst.sort((a, b) => a.score - b.score);
  return {
    score: matched === 0 ? 0 : Math.round((sum / matched) * 1000) / 1000,
    samples: tested,
    hits: matched,
    matches: matched,
    coverage: tested === 0 ? 0 : Math.round((matched / tested) * 1000) / 1000,
    textNodes: tested,
    meanAbsErrPx: matched === 0 ? 0 : Math.round((absErr / matched) * 10) / 10,
    worst: worst.slice(0, options.maxWorst ?? 5),
  };
}

/**
 * Em-normalised Glyph Box Parity: compares advance width per font-size unit
 * (`w / fontSize`) for the same text across any rendered size. This isolates
 * font-metric fidelity from layout/size choices and therefore pairs more texts
 * than the size-aware variant.
 */
export function computeGBPEm(
  referenceTextWidths: Record<string, number>,
  candidateTextWidths: Record<string, number>,
  options: { minEmWidth?: number; maxWorst?: number; foldCase?: boolean } = {},
): GBPMetricEm {
  const minEmWidth = options.minEmWidth ?? 0.5;
  const foldCase = options.foldCase ?? true;
  const normalizeText = (text: string): string => (foldCase ? text.toLowerCase() : text);
  const candidateByText = new Map<string, number[]>();
  for (const [key, width] of Object.entries(candidateTextWidths ?? {})) {
    const { size, text } = parseTextKey(key);
    if (size === null || size <= 0 || !Number.isFinite(width) || width <= 0) continue;
    const bucket = candidateByText.get(normalizeText(text)) ?? [];
    bucket.push(width / size);
    candidateByText.set(normalizeText(text), bucket);
  }

  let tested = 0;
  let matched = 0;
  let sum = 0;
  const worst: GBPMetricEm['worst'] = [];

  for (const [key, width] of Object.entries(referenceTextWidths ?? {})) {
    const { size, text } = parseTextKey(key);
    if (size === null || size <= 0 || !Number.isFinite(width) || width <= 0) continue;
    const referenceEm = width / size;
    if (referenceEm < minEmWidth) continue;
    tested += 1;
    const candidates = candidateByText.get(normalizeText(text));
    if (!candidates || candidates.length === 0) continue;
    const renderedEm = candidates.reduce((s, value) => s + value, 0) / candidates.length;
    matched += 1;
    const relativeError = Math.abs(renderedEm - referenceEm) / referenceEm;
    const score = Math.max(0, 1 - relativeError);
    sum += score;
    worst.push({
      text: text.length > 80 ? `${text.slice(0, 77)}...` : text,
      referenceEm: Math.round(referenceEm * 10000) / 10000,
      renderedEm: Math.round(renderedEm * 10000) / 10000,
      score: Math.round(score * 1000) / 1000,
    });
  }

  worst.sort((a, b) => a.score - b.score);
  return {
    score: matched === 0 ? 0 : Math.round((sum / matched) * 1000) / 1000,
    samples: tested,
    hits: matched,
    matches: matched,
    coverage: tested === 0 ? 0 : Math.round((matched / tested) * 1000) / 1000,
    textNodes: tested,
    worst: worst.slice(0, options.maxWorst ?? 5),
  };
}
