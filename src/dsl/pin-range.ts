import type { STDIRScrollTimeline } from './types.js';

/**
 * A pivot may sit this far outside a phase and still count as inside.
 * Track progress is already rounded to 3 decimals.
 */
export const PIN_RANGE_EPS = 1e-3;

/**
 * Attach a measured stick window to a GSAP pin that would already be emitted.
 *
 * Extends the ScrollTrigger window only when every pivot already lies inside
 * the phase. Motion that continues outside the stick is left on the legacy
 * pivot-extent pin — clipping it into the stick would replay it during the
 * pin. Absent phases, or a timeline that is not already a pin, are returned
 * unchanged (same reference).
 */
export function applyMeasuredPinRange(
  timeline: STDIRScrollTimeline,
  phases: Array<[number, number, number, number]> | undefined,
  scrollScale = 1,
): STDIRScrollTimeline {
  if (!timeline.pin || !phases?.length) return timeline;
  const progresses = timeline.tracks.flatMap((track) => track.pivots.map((pivot) => pivot.progress));
  if (progresses.length === 0) return timeline;
  const pivotStart = Math.min(...progresses);
  const pivotEnd = Math.max(...progresses);

  let best: { y0: number; y1: number; s0: number; s1: number } | null = null;
  let bestOverlap = 0;
  for (const [y0, y1, rawS0, rawS1] of phases) {
    const s0 = clamp01(rawS0 * scrollScale);
    const s1 = clamp01(rawS1 * scrollScale);
    if (!(s1 > s0)) continue;
    const overlap = Math.min(s1, pivotEnd) - Math.max(s0, pivotStart);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = { y0, y1, s0, s1 };
    }
  }
  if (!best) return timeline;
  const covers = pivotStart >= best.s0 - PIN_RANGE_EPS && pivotEnd <= best.s1 + PIN_RANGE_EPS;
  if (!covers) return timeline;

  return {
    ...timeline,
    pinRange: [round3(best.s0), round3(best.s1)],
    end: `+=${Math.round(best.y1 - best.y0)}px`,
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
