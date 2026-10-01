import type { CompactElement, DenseScrollSample, ProbeRunResult } from './types.js';

export const DEFAULT_THRESHOLD = 0.04523;
const Y_TOLERANCE_PX = 8;
const OPACITY_TOLERANCE = 0.05;
const MATCH_MIN_SCORE = 0.5;

export interface MatchedPair {
  a: CompactElement;
  b: CompactElement;
  score: number;
}

export interface DriftElement {
  idA: string;
  idB: string;
  text: string;
  deltaY: number;
}

export interface ReplicateMetrics {
  deltaRep: number;
  identity: number;
  rect: number;
  kinetics: number;
  matchedPairs: number;
  elementsA: number;
  elementsB: number;
  driftElements: DriftElement[];
}

function normalizeText(text?: string): string {
  return (text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenOverlap(a: string, b: string): number {
  const setA = new Set(a.split(' ').filter(Boolean));
  const setB = new Set(b.split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let common = 0;
  for (const token of setA) if (setB.has(token)) common += 1;
  return (2 * common) / (setA.size + setB.size);
}

function matchElements(a: CompactElement[], b: CompactElement[], viewportDiag: number): MatchedPair[] {
  const candidates: MatchedPair[] = [];
  for (const elementA of a) {
    for (const elementB of b) {
      const textA = normalizeText(elementA.text);
      const textB = normalizeText(elementB.text);
      let score = 0;
      if (textA.length > 0 && textB.length > 0) {
        score += textA === textB ? 0.45 : tokenOverlap(textA, textB) * 0.3;
      } else if (textA.length === 0 && textB.length === 0) {
        score += 0.1;
      }
      if (elementA.role === elementB.role) score += 0.25;
      if (elementA.tag === elementB.tag) score += 0.2;
      const distance =
        Math.abs(elementA.rect[0] - elementB.rect[0]) +
        Math.abs(elementA.rect[1] - elementB.rect[1]);
      score += 0.1 * Math.max(0, 1 - distance / viewportDiag);
      candidates.push({ a: elementA, b: elementB, score });
    }
  }
  candidates.sort(
    (x, y) =>
      y.score - x.score ||
      x.a.id.localeCompare(y.a.id) ||
      x.b.id.localeCompare(y.b.id),
  );

  const usedA = new Set<CompactElement>();
  const usedB = new Set<CompactElement>();
  const pairs: MatchedPair[] = [];
  for (const candidate of candidates) {
    if (candidate.score < MATCH_MIN_SCORE) break;
    if (usedA.has(candidate.a) || usedB.has(candidate.b)) continue;
    usedA.add(candidate.a);
    usedB.add(candidate.b);
    pairs.push(candidate);
  }
  return pairs;
}

function rectDelta(
  a: CompactElement,
  b: CompactElement,
  viewportWidth: number,
  viewportHeight: number,
): number {
  const [ax, ay, aw, ah] = a.rect;
  const [bx, by, bw, bh] = b.rect;
  const diff =
    Math.abs(ax - bx) + Math.abs(ay - by) + Math.abs(aw - bw) + Math.abs(ah - bh);
  return Math.min(1, diff / (viewportWidth + viewportHeight));
}

function nearestSample(samples: DenseScrollSample[], progress: number): DenseScrollSample | undefined {
  let best: DenseScrollSample | undefined;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const sample of samples) {
    const delta = Math.abs(sample.progress - progress);
    if (delta < bestDelta) {
      best = sample;
      bestDelta = delta;
    }
  }
  return best;
}

function kinematicDelta(
  samplesA: DenseScrollSample[] | undefined,
  samplesB: DenseScrollSample[] | undefined,
  idA: string,
  idB: string,
): number {
  // STAGE74: guard trace bridge (tanpa denseSamples) — jangan crash.
  if (!samplesA || !samplesB || samplesA.length === 0 || samplesB.length === 0) return 0;
  let compared = 0;
  let mismatched = 0;
  for (const sampleA of samplesA) {
    const sampleB = nearestSample(samplesB, sampleA.progress);
    if (!sampleB) continue;
    const stateA = sampleA.states[idA];
    const stateB = sampleB.states[idB];
    if (!stateA || !stateB) continue;
    compared += 1;
    const bothFlow = !stateA.isPinned && !stateB.isPinned;
    const documentDelta = Math.abs(
      stateA.viewportY + sampleA.actualY - (stateB.viewportY + sampleB.actualY),
    );
    const viewportDelta = Math.abs(stateA.viewportY - stateB.viewportY);
    const yDelta = bothFlow ? documentDelta : viewportDelta;
    const opacityDelta = Math.abs(stateA.opacity - stateB.opacity);
    const mismatch =
      yDelta > Y_TOLERANCE_PX ||
      opacityDelta > OPACITY_TOLERANCE ||
      stateA.transformMatrix !== stateB.transformMatrix ||
      stateA.isPinned !== stateB.isPinned ||
      stateA.isVisible !== stateB.isVisible;
    if (mismatch) mismatched += 1;
  }
  return compared === 0 ? 0 : mismatched / compared;
}

function driftDelta(
  samplesA: DenseScrollSample[] | undefined,
  samplesB: DenseScrollSample[] | undefined,
  idA: string,
  idB: string,
): number {
  if (!samplesA || !samplesB || samplesA.length === 0 || samplesB.length === 0) return 0;
  const firstA = samplesA[0];
  const firstB = samplesB[0];
  if (!firstA || !firstB) return 0;
  const stateA = firstA.states[idA];
  const stateB = firstB.states[idB];
  if (!stateA || !stateB) return 0;
  if (stateA.isPinned || stateB.isPinned) {
    return Math.abs(stateA.viewportY - stateB.viewportY);
  }
  return Math.abs(stateA.viewportY + firstA.actualY - (stateB.viewportY + firstB.actualY));
}

export function compareRuns(runA: ProbeRunResult, runB: ProbeRunResult): ReplicateMetrics {
  const viewportWidth = runA.metadata.viewport[0] ?? 1440;
  const viewportHeight = runA.metadata.viewport[1] ?? 900;
  const viewportDiag = Math.hypot(viewportWidth, viewportHeight);
  const pairs = matchElements(runA.elements, runB.elements, viewportDiag);
  const total = runA.elements.length + runB.elements.length;
  const identity = total === 0 ? 0 : 1 - (2 * pairs.length) / total;

  let rectSum = 0;
  let kinematicsSum = 0;
  const driftElements: DriftElement[] = [];

  for (const pair of pairs) {
    rectSum += rectDelta(pair.a, pair.b, viewportWidth, viewportHeight);
    kinematicsSum += kinematicDelta(runA.denseSamples, runB.denseSamples, pair.a.id, pair.b.id);
    const drift = driftDelta(runA.denseSamples, runB.denseSamples, pair.a.id, pair.b.id);
    if (drift > Y_TOLERANCE_PX) {
      driftElements.push({
        idA: pair.a.id,
        idB: pair.b.id,
        text: (pair.a.text ?? pair.b.text ?? '').slice(0, 60),
        deltaY: Math.round(drift * 100) / 100,
      });
    }
  }

  const rect = pairs.length === 0 ? 0 : rectSum / pairs.length;
  const kinetics = pairs.length === 0 ? 0 : kinematicsSum / pairs.length;
  const deltaRep = 0.4 * identity + 0.3 * rect + 0.3 * kinetics;

  driftElements.sort((a, b) => b.deltaY - a.deltaY);
  return {
    deltaRep: Math.round(deltaRep * 100000) / 100000,
    identity: Math.round(identity * 100000) / 100000,
    rect: Math.round(rect * 100000) / 100000,
    kinetics: Math.round(kinetics * 100000) / 100000,
    matchedPairs: pairs.length,
    elementsA: runA.elements.length,
    elementsB: runB.elements.length,
    driftElements: driftElements.slice(0, 10),
  };
}
