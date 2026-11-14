import type { TimeObservation } from '../probe/behavior-types.js';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRTimeTrack } from './types.js';

export const TIME_RUN_EPSILON = {
  /** Absolute span delta on opacity ramps (0–1). */
  opacity: 0.05,
  /** Absolute span delta on translate ramps (px). */
  translatePx: 3,
} as const;

export interface TimeRunEarlyExit {
  requestedRuns: number;
  completedLoadRuns: number;
  stoppedEarly: boolean;
  epsilon: { opacity: number; translatePx: number };
  /** Largest per-key span delta between the last two completed load runs. */
  maxDelta: number | null;
  comparedKeys: number;
  reason: string;
}

type Channel = 'opacity' | 'x' | 'y';
type Property = 'opacity' | 'translateX' | 'translateY';

/** Settled ramp span for one observation/channel, or null if not a valid entrance. */
export function measureSettledRampSpan(
  observation: TimeObservation,
  channel: Channel,
): number | null {
  const points = observation.samples;
  if (points.length < 5) return null;
  if (points.some((p) => !Number.isFinite(p[channel]) || !Number.isFinite(p.t))) return null;
  const epsilon = channel === 'opacity' ? 0.025 : 0.5;
  const last = points.at(-1)!;
  const tail = points.filter((p) => p.t >= last.t - 100);
  if (tail.length < 3 || tail.some((p) => Math.abs(p[channel] - last[channel]) > epsilon)) return null;
  if (channel === 'opacity' && last.opacity < 0.95) return null;
  let start = 0;
  if (channel === 'opacity') start = points.findIndex((p) => p.opacity === Math.min(...points.map((q) => q.opacity)));
  const from = points[start]![channel];
  const to = last[channel];
  if (Math.abs(to - from) < (channel === 'opacity' ? 0.1 : 3)) return null;
  const direction = Math.sign(to - from);
  if (points.slice(start + 1).some((p, i) => (p[channel] - points[start + i]![channel]) * direction < -epsilon)) {
    return null;
  }
  const onset = points.findIndex((p, i) => i > start && Math.abs(p[channel] - from) > epsilon);
  if (onset < 1) return null;
  const end = points.findIndex((p, i) => i >= onset && Math.abs(p[channel] - to) <= epsilon);
  if (end <= onset) return null;
  return Math.abs(to - from);
}

/**
 * Per-target/channel signature of settled load ramps in one replication.
 * Used to decide early-exit of best-of-N without joining windows.
 */
export function loadRampSignature(observations: TimeObservation[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const observation of observations) {
    if (observation.trigger.kind !== 'load') continue;
    for (const [channel, property] of [
      ['opacity', 'opacity'],
      ['x', 'translateX'],
      ['y', 'translateY'],
    ] as const) {
      const span = measureSettledRampSpan(observation, channel);
      if (span === null) continue;
      const key = `${observation.targetId}/${property}`;
      const existing = best.get(key);
      if (existing === undefined || span > existing) best.set(key, span);
    }
  }
  return best;
}

export type TimeRunEpsilon = { opacity: number; translatePx: number };

/** Compare two consecutive load-run signatures; converge when all deltas ≤ epsilon. */
export function assessLoadRunConvergence(
  previous: Map<string, number>,
  current: Map<string, number>,
  epsilon: TimeRunEpsilon = TIME_RUN_EPSILON,
): { converged: boolean; maxDelta: number; comparedKeys: number; epsilon: TimeRunEpsilon } {
  const keys = new Set([...previous.keys(), ...current.keys()]);
  let maxDelta = 0;
  let comparedKeys = 0;
  for (const key of keys) {
    const a = previous.get(key) ?? 0;
    const b = current.get(key) ?? 0;
    // One run found a ramp the other missed → not stable yet.
    if ((previous.has(key) !== current.has(key)) && Math.max(a, b) > 0) {
      return { converged: false, maxDelta: Math.max(a, b), comparedKeys: keys.size, epsilon };
    }
    const limit = key.endsWith('/opacity') ? epsilon.opacity : epsilon.translatePx;
    const delta = Math.abs(a - b);
    comparedKeys += 1;
    if (delta > maxDelta) maxDelta = delta;
    if (delta > limit) {
      return { converged: false, maxDelta, comparedKeys, epsilon };
    }
  }
  // Zero keys on both sides still counts as agreement (no load entrance measured).
  return { converged: true, maxDelta, comparedKeys, epsilon };
}

/** Lower independent windows; never join samples across stimuli (= observation boundaries). */
export function deriveObservedTimeTracks(trace: ProbeOutput): STDIRTimeTrack[] {
  const interactionIds = new Set((trace.interactions ?? []).flatMap((g) => Object.keys(g.states[g.initial] ?? {})));
  // Best-of-observations: repeated runs of the SAME stimulus are replicates of
  // one measurement, so the largest-amplitude settled ramp wins (reduces
  // run-to-run entrance variance). Frames are never stitched across windows.
  const best = new Map<string, { track: STDIRTimeTrack; span: number }>();
  for (const observation of trace.timeObservations ?? []) {
    if (interactionIds.has(observation.targetId)) continue;
    const points = observation.samples;
    if (points.length < 5) continue;
    for (const [channel, property] of [
      ['opacity', 'opacity'],
      ['x', 'translateX'],
      ['y', 'translateY'],
    ] as const satisfies ReadonlyArray<readonly [Channel, Property]>) {
      const key = `${observation.targetId}/${property}`;
      if (best.get(key)?.span === 1 && channel === 'opacity') continue;
      const span = measureSettledRampSpan(observation, channel);
      if (span === null) continue;
      // Rebuild track samples (same path as before; span helper only validates).
      const epsilon = channel === 'opacity' ? 0.025 : 0.5;
      const last = points.at(-1)!;
      let start = 0;
      if (channel === 'opacity') start = points.findIndex((p) => p.opacity === Math.min(...points.map((q) => q.opacity)));
      const from = points[start]![channel];
      const to = last[channel];
      const onset = points.findIndex((p, i) => i > start && Math.abs(p[channel] - from) > epsilon);
      const end = points.findIndex((p, i) => i >= onset && Math.abs(p[channel] - to) <= epsilon);
      const first = points[onset - 1]!;
      const measured = points.slice(onset - 1, end + 1).map((p) => ({ t: p.t - first.t, value: p[channel] }));
      measured[measured.length - 1]!.value = to;
      const existing = best.get(key);
      if (!existing || span > existing.span) {
        best.set(key, {
          span,
          track: {
            targetId: observation.targetId,
            property,
            from: first[channel],
            to,
            delayMs: first.t,
            durationMs: measured.at(-1)!.t,
            trigger: observation.trigger,
            samples: measured,
          },
        });
      }
    }
  }
  return [...best.values()].map((entry) => entry.track);
}
