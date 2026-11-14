/**
 * Pin-progress — local progress through a verified stick phase.
 *
 * Additive to kontrak A. Does not change `p` (claim), `pv` (point evidence),
 * or `pvc` / `pfc` / `pvo` (interval evidence). A phase is a `pvc` span long
 * enough to be a pin. A single verification jump stays in `pvc` only.
 *
 * Sampling: do not put this progress in the dense fingerprint. Coarse samples
 * already record `actualY` through a quiet pin; fingerprinting progress would
 * refill every pin and undo the adaptive skip.
 */

/** 2 × PIN_SCROLL_DELTA (40). One verified jump is not a pin phase. */
export const PIN_PROGRESS_MIN_SPAN_PX = 80;

export interface PinPhase {
  /** Stick start, scroll px (actualY — canonical with pvc). */
  y0: number;
  /** Stick end, scroll px. */
  y1: number;
  /** Stick start as a maxScroll fraction (same unit as state.s). */
  s0: number;
  /** Stick end as a maxScroll fraction. */
  s1: number;
}

export function pinPhasesFromVerified(
  pvc: Array<[number, number, number, number]>,
  maxScroll: number,
  minSpanPx = PIN_PROGRESS_MIN_SPAN_PX,
): PinPhase[] {
  if (!(maxScroll > 0) || !Number.isFinite(maxScroll)) return [];
  const phases: PinPhase[] = [];
  for (const span of pvc) {
    const y0 = span[0];
    const y1 = span[1];
    if (!Number.isFinite(y0) || !Number.isFinite(y1) || y1 - y0 < minSpanPx) continue;
    phases.push({
      y0,
      y1,
      s0: clamp01(round3(y0 / maxScroll)),
      s1: clamp01(round3(y1 / maxScroll)),
    });
  }
  return phases;
}

/** Local progress 0–1 inside a phase. Undefined outside every phase. */
export function pinProgressAt(actualY: number, phases: PinPhase[]): number | undefined {
  if (!Number.isFinite(actualY)) return undefined;
  for (const phase of phases) {
    if (actualY < phase.y0 - 1e-6 || actualY > phase.y1 + 1e-6) continue;
    const span = phase.y1 - phase.y0;
    if (span <= 0) continue;
    return round3(clamp01((actualY - phase.y0) / span));
  }
  return undefined;
}

/**
 * Write `pp` onto keyframes that fall inside a pin phase, and return the
 * compact `pin` tuples. No phase ⇒ undefined, and states are not touched.
 */
export function attachPinProgress(
  states: Array<{ s: number; pp?: number }>,
  samples: Array<{ progress: number; actualY: number; maxScroll: number }>,
  pvc: Array<[number, number, number, number]>,
): Array<[number, number, number, number]> | undefined {
  const maxScroll = samples.reduce((max, sample) => Math.max(max, sample.maxScroll), 0);
  const phases = pinPhasesFromVerified(pvc, maxScroll);
  if (phases.length === 0) return undefined;
  const byProgress = new Map<string, number>();
  for (const sample of samples) byProgress.set(sample.progress.toFixed(6), sample.actualY);
  for (const state of states) {
    const actualY = byProgress.get(state.s.toFixed(6)) ?? nearestActualY(state.s, samples);
    if (actualY === undefined) continue;
    const pp = pinProgressAt(actualY, phases);
    if (pp !== undefined) state.pp = pp;
  }
  return phases.map((phase) => [phase.y0, phase.y1, phase.s0, phase.s1]);
}

function nearestActualY(
  progress: number,
  samples: Array<{ progress: number; actualY: number }>,
): number | undefined {
  let best: { d: number; y: number } | null = null;
  for (const sample of samples) {
    const d = Math.abs(sample.progress - progress);
    if (d > 1e-4) continue;
    if (!best || d < best.d) best = { d, y: sample.actualY };
  }
  return best?.y;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
