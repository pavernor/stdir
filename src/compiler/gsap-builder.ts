import type { STDIRScrollTimeline, STDIRSpec } from '../dsl/types.js';

const PROPERTY_MAP: Record<string, string> = {
  translateY: 'y',
  translateX: 'x',
  scale: 'scale',
  rotate: 'rotation',
  opacity: 'opacity',
};

export interface KineticsModule {
  source: string;
  timelineCount: number;
  trackCount: number;
  wrapIds: Set<string>;
}

interface RuntimeTrack {
  targetId: string;
  property: string;
  pivots: Array<{ progress: number; value: number }>;
}

interface RuntimeTimeline {
  id: string;
  triggerId: string;
  startProgress: number;
  endProgress: number;
  pin: boolean;
  pinSpacing: boolean;
  scrub: boolean | number;
  anticipatePin: number;
  tracks: RuntimeTrack[];
}

function toRuntimeTimeline(timeline: STDIRScrollTimeline, fixedTriggerIds: Set<string>): RuntimeTimeline {
  const progresses = timeline.tracks.flatMap((track) => track.pivots.map((pivot) => pivot.progress));
  const startProgress = progresses.length > 0 ? Math.min(...progresses) : 0;
  const endProgress = progresses.length > 0 ? Math.max(...progresses) : 1;
  const pinned = timeline.pin ?? false;
  const span = Math.max(1e-6, endProgress - startProgress);

  return {
    id: timeline.id,
    triggerId: timeline.triggerId,
    startProgress,
    endProgress,
    pin: pinned,
    pinSpacing: !fixedTriggerIds.has(timeline.triggerId),
    scrub: timeline.scrub ?? true,
    anticipatePin: timeline.anticipatePin ?? 1,
    tracks: timeline.tracks.map((track) => ({
      targetId: track.targetId,
      property: PROPERTY_MAP[track.property] ?? 'y',
      pivots: track.pivots.map((pivot) => ({
        progress: pinned ? Math.min(1, Math.max(0, (pivot.progress - startProgress) / span)) : pivot.progress,
        value: typeof pivot.value === 'number' ? pivot.value : Number.parseFloat(pivot.value) || 0,
      })),
    })),
  };
}

const RUNTIME_SOURCE = `
type KinematicsPivot = { progress: number; value: number };
type KinematicsTrack = { targetId: string; property: string; pivots: KinematicsPivot[] };
type KinematicsTimeline = {
  id: string;
  triggerId: string;
  startProgress: number;
  endProgress: number;
  pin: boolean;
  pinSpacing: boolean;
  scrub: boolean | number;
  anticipatePin: number;
  tracks: KinematicsTrack[];
};

function applyKinetics(scope: HTMLElement | null, timelines: KinematicsTimeline[]): void {
  if (!scope) return;
  const scrollSpan = (): number =>
    Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const triggerById: Record<string, unknown> = {};
  for (const timeline of timelines) {
    const trigger = scope.querySelector<HTMLElement>('[data-node="' + timeline.triggerId + '"]');
    if (!trigger) continue;
    const tl = gsap.timeline({
      scrollTrigger: {
        trigger,
        start: () => (timeline.pin ? timeline.startProgress * scrollSpan() : 0),
        end: () =>
          timeline.pin
            ? Math.max(timeline.startProgress * scrollSpan() + 1, timeline.endProgress * scrollSpan())
            : scrollSpan(),
        pin: timeline.pin,
        pinSpacing: timeline.pinSpacing,
        scrub: timeline.scrub,
        anticipatePin: timeline.anticipatePin,
      },
    });
    for (const track of timeline.tracks) {
      const target = scope.querySelector<HTMLElement>('[data-node="' + track.targetId + '"]');
      if (!target) continue;
      const first = track.pivots[0];
      if (!first) continue;
      tl.set(target, { [track.property]: first.value }, 0);
      let previousProgress = first.progress;
      for (let index = 1; index < track.pivots.length; index += 1) {
        const pivot = track.pivots[index];
        if (!pivot) continue;
        tl.to(
          target,
          { [track.property]: pivot.value, ease: 'none', duration: Math.max(0.0001, pivot.progress - previousProgress) },
          previousProgress,
        );
        previousProgress = pivot.progress;
      }
    }
    tl.set({ __durationPad: 0 }, { __durationPad: 1 }, 1);
    triggerById[timeline.id] = tl.scrollTrigger;
  }
  (window as unknown as { __kineticTriggers?: unknown }).__kineticTriggers = triggerById;
}
`.trim();

export function buildKineticsModule(spec: STDIRSpec): KineticsModule {
  const fixedTriggerIds = new Set<string>();
  const walk = (node: STDIRSpec['root']): void => {
    if (node.layout?.position === 'fixed') fixedTriggerIds.add(node.id);
    for (const child of node.children ?? []) walk(child);
  };
  walk(spec.root);

  const timelines = spec.kinetics.map((timeline) => toRuntimeTimeline(timeline, fixedTriggerIds));
  const wrapIds = new Set<string>();
  let trackCount = 0;

  for (const timeline of timelines) {
    for (const track of timeline.tracks) {
      trackCount += 1;
      if (track.targetId.endsWith('__wrap')) wrapIds.add(track.targetId.replace(/__wrap$/, ''));
    }
  }

  const source = [
    'import gsap from "gsap";',
    'import { ScrollTrigger } from "gsap/ScrollTrigger";',
    '',
    'gsap.registerPlugin(ScrollTrigger);',
    '',
    'export const KINETICS: KinematicsTimeline[] = ' + JSON.stringify(timelines, null, 2) + ';',
    '',
    RUNTIME_SOURCE,
  ].join('\n');

  return { source, timelineCount: timelines.length, trackCount, wrapIds };
}
