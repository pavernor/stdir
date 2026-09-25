/** Shared M5a injection and application check for dev and held-out runners.
 * This audits the mutation; it does not change the registered +60px stimulus
 * or the evaluator's motion threshold.
 */
import { isDeepStrictEqual } from 'node:util';
import type { CompactElement } from '../src/probe/types.js';
import type { DiagnosticViolation, MediaChannelEntryInput } from '../src/eval/metrics-v3.js';
import { MEDIA_MOTION_TOLERANCE_PX } from '../src/eval/metrics-v3.js';

export type MotionMutationAttempt = {
  elements: CompactElement[];
  statesChanged: boolean;
  reason: 'TARGET_MISSING' | 'TARGET_AMBIGUOUS' | 'STATES_UNCHANGED' | null;
};

export function injectIndependentMotion(elements: CompactElement[], contentId: string, gainPx = 60): MotionMutationAttempt {
  const matches = elements.filter((element) => element.id === contentId);
  if (matches.length !== 1) {
    return { elements, statesChanged: false, reason: matches.length ? 'TARGET_AMBIGUOUS' : 'TARGET_MISSING' };
  }
  const content = matches[0]!;
  const states = content.states;
  const mutatedStates = states.length >= 2
    ? (() => {
        const first = states[0]!.s;
        const span = states[states.length - 1]!.s - first || 1;
        return states.map((state) => ({
          ...state,
          lm: [state.lm?.[0] ?? 0, (state.lm?.[1] ?? 0) + gainPx * ((state.s - first) / span)] as [number, number],
        }));
      })()
    : [
        { s: 0, y: 0, v: 1 as const, lm: [0, 0] as [number, number] },
        { s: 1, y: 0, v: 1 as const, lm: [0, gainPx] as [number, number] },
      ];
  if (isDeepStrictEqual(states, mutatedStates)) {
    return { elements, statesChanged: false, reason: 'STATES_UNCHANGED' };
  }
  return {
    elements: elements.map((element) => element === content ? { ...content, states: mutatedStates } : element),
    statesChanged: true,
    reason: null,
  };
}

export type MotionMutationEvidence = {
  hostId: string;
  contentId: string;
  gainPx: number;
  statesChanged: boolean;
  applied: boolean;
  reason: MotionMutationAttempt['reason'] | 'PAIR_NOT_MEASURED' | 'NO_MEASURABLE_EFFECT' | null;
  baselineGenMotion: number | null;
  mutatedGenMotion: number | null;
  refMotion: number | null;
  firingThreshold: number | null;
};

/** FIRE must belong to the mutated host, not to some unrelated media pair. */
export function assessMotionMutation(
  target: MediaChannelEntryInput & { contentId: string },
  mutatedEntry: MediaChannelEntryInput | undefined,
  attempt: MotionMutationAttempt,
  violations: DiagnosticViolation[],
  gainPx = 60,
): { observed: 'FIRE' | 'SILENT' | 'UNMEASURED'; evidence: MotionMutationEvidence } {
  const baselineGenMotion = target.gen.motion;
  const refMotion = target.ref.motion;
  const mutatedGenMotion = mutatedEntry?.hostId === target.hostId && mutatedEntry.contentId === target.contentId
    ? mutatedEntry.gen.motion : null;
  const firingThreshold = refMotion === null ? null : Math.max(MEDIA_MOTION_TOLERANCE_PX, refMotion + MEDIA_MOTION_TOLERANCE_PX);
  const reason = attempt.reason ?? (
    !attempt.statesChanged || baselineGenMotion === null || refMotion === null || mutatedGenMotion === null
      ? 'PAIR_NOT_MEASURED'
      : Math.abs(mutatedGenMotion - baselineGenMotion) <= 1e-9
        ? 'NO_MEASURABLE_EFFECT'
        : null
  );
  const evidence: MotionMutationEvidence = {
    hostId: target.hostId,
    contentId: target.contentId,
    gainPx,
    statesChanged: attempt.statesChanged,
    applied: reason === null,
    reason,
    baselineGenMotion,
    mutatedGenMotion,
    refMotion,
    firingThreshold,
  };
  if (reason) return { observed: 'UNMEASURED', evidence };
  const firedOnTarget = violations.some((violation) =>
    violation.type === 'MEDIA_MOTION_DECOUPLING' && violation.target === target.hostId);
  return { observed: firedOnTarget ? 'FIRE' : 'SILENT', evidence };
}
