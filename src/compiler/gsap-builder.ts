import type { STDIRScrollTimeline, STDIRSpec } from '../dsl/types.js';

const PROPERTY_MAP: Record<string, string> = {
  translateY: 'y',
  translateX: 'x',
  translateZ: 'z',
  scale: 'scale',
  scaleX: 'scaleX',
  scaleY: 'scaleY',
  scaleZ: 'scaleZ',
  rotate: 'rotation',
  rotateX: 'rotationX',
  rotateY: 'rotationY',
  rotateZ: 'rotationZ',
  skewX: 'skewX',
  skewY: 'skewY',
  opacity: 'opacity',
  // CSS interpolarsi kompleks (inset 4-sisi hasil kanonikalisasi bridge):
  // GSAP men-tween string dengan struktur angka sepadan.
  clipPath: 'clipPath',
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
  pivots: Array<{ progress: number; value: number | string }>;
}

interface RuntimeTimeline {
  id: string;
  triggerId: string;
  startProgress: number;
  endProgress: number;
  pin: boolean;
  pinSpacing: boolean;
  /** STAGE114: `transform` bila pin berada di dalam lapisan transform (wrapper sendiri / leluhur ber-track). */
  pinType?: 'fixed' | 'transform';
  scrub: boolean | number;
  anticipatePin: number;
  isTrigger?: boolean;
  triggerData?: { duration: number; ease: string; delay: number };
  tracks: RuntimeTrack[];
}

// Peta easing CSS → GSAP. GSAP tak mengenal 'cubic-bezier(...)' tanpa plugin
// CustomEase; kurva yang kita punya dipetakan ke ekuivalen terdekat.
function mapEase(ease: string): string {
  const key = ease.replace(/\s+/g, '').toLowerCase();
  const table: Record<string, string> = {
    'cubic-bezier(0.19,1,0.22,1)': 'expo.out',
    'cubic-bezier(0.445,0.05,0.55,0.95)': 'power1.inOut',
    'cubic-bezier(0.25,0.1,0.25,1)': 'power1.out',
    'cubic-bezier(0.4,0,0.2,1)': 'power2.out',
    'cubic-bezier(0,0,0.2,1)': 'power2.out',
    'ease': 'power1.out',
    'ease-in': 'power1.in',
    'ease-out': 'power1.out',
    'ease-in-out': 'power1.inOut',
    'linear': 'none',
  };
  return table[key] ?? (ease.startsWith('cubic-bezier') ? 'power2.out' : ease);
}

function toRuntimeTimeline(timeline: STDIRScrollTimeline, fixedTriggerIds: Set<string>): RuntimeTimeline {
  const progresses = timeline.tracks.flatMap((track) => track.pivots.map((pivot) => pivot.progress));
  const pivotStart = progresses.length > 0 ? Math.min(...progresses) : 0;
  const pivotEnd = progresses.length > 0 ? Math.max(...progresses) : 1;
  const pinned = timeline.pin ?? false;
  // Measured window only when the runtime will actually pin. A stripped
  // native-fixed trigger keeps the legacy pivot-extent remap.
  const runtimePin = pinned && !fixedTriggerIds.has(timeline.triggerId);
  const pinRange = runtimePin && timeline.pinRange && timeline.pinRange[1] > timeline.pinRange[0]
    ? timeline.pinRange
    : undefined;
  const startProgress = pinRange ? pinRange[0] : pivotStart;
  const endProgress = pinRange ? pinRange[1] : pivotEnd;
  const span = Math.max(1e-6, (pinRange ? pinRange[1] - pinRange[0] : pivotEnd - pivotStart));
  const remapOrigin = pinRange ? pinRange[0] : pivotStart;

  return {
    id: timeline.id,
    triggerId: timeline.triggerId,
    startProgress,
    endProgress,
    // Native fixed positioning already owns the viewport anchor. Pinning it
    // again creates a full-viewport spacer that intercepts unrelated clicks.
    pin: pinned && !fixedTriggerIds.has(timeline.triggerId),
    pinSpacing: !fixedTriggerIds.has(timeline.triggerId),
    // STAGE114: pin di dalam lapisan transform tidak boleh memakai `position: fixed`
    // (koordinat viewport): origin leluhur terhitung dua kali dan pin tidak
    // tertahan — GSAP menahannya lewat translate.
    ...(pinned && !fixedTriggerIds.has(timeline.triggerId) && timeline.pinType === 'transform'
      ? { pinType: 'transform' as const }
      : {}),
    scrub: timeline.scrub === true ? 0.8 : (timeline.scrub ?? 0.8),
    anticipatePin: timeline.anticipatePin ?? 1,
    ...(timeline.isTrigger ? { isTrigger: true } : {}),
    ...(timeline.triggerData
      ? { triggerData: { ...timeline.triggerData, ease: mapEase(timeline.triggerData.ease) } }
      : {}),
    tracks: timeline.tracks.map((track) => ({
      targetId: track.targetId,
      property: PROPERTY_MAP[track.property] ?? track.property,
      pivots: track.pivots.map((pivot) => ({
        progress: pinned ? Math.min(1, Math.max(0, (pivot.progress - remapOrigin) / span)) : pivot.progress,
        value: typeof pivot.value === 'number' ? pivot.value : (Number.isNaN(Number(pivot.value)) ? pivot.value : Number.parseFloat(pivot.value) || 0),
      })),
    })),
  };
}

const RUNTIME_SOURCE = `
type KinematicsPivot = { progress: number; value: number | string };
type KinematicsTrack = { targetId: string; property: string; pivots: KinematicsPivot[] };
type KinematicsTimeline = {
  id: string;
  triggerId: string;
  startProgress: number;
  endProgress: number;
  pin: boolean;
  pinSpacing: boolean;
  pinType?: 'fixed' | 'transform';
  scrub: boolean | number;
  anticipatePin: number;
  isTrigger?: boolean;
  triggerData?: { duration: number; ease: string; delay: number };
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
        start: () => (timeline.isTrigger ? timeline.startProgress * scrollSpan() : (timeline.pin ? timeline.startProgress * scrollSpan() : 0)),
        end: () =>
          timeline.isTrigger ? timeline.endProgress * scrollSpan() : (timeline.pin
            ? Math.max(timeline.startProgress * scrollSpan() + 1, timeline.endProgress * scrollSpan())
            : scrollSpan()),
        pin: timeline.pin,
        pinSpacing: timeline.pinSpacing,
        ...(timeline.pinType ? { pinType: timeline.pinType } : {}),
        scrub: timeline.isTrigger ? false : (timeline.scrub === true ? 0.8 : (typeof timeline.scrub === 'number' ? timeline.scrub : 0.8)),
        anticipatePin: timeline.anticipatePin,
        ...(timeline.isTrigger ? { toggleActions: 'play none none none', once: true } : {}),
      },
    });
    for (const track of timeline.tracks) {
      const target = scope.querySelector<HTMLElement>('[data-node="' + track.targetId + '"]');
      if (!target) continue;
      // Shadow-DOM mux-player captures contain a transient inner wrapper that
      // moves independently while the player changes from poster to ready
      // state. The real preview-player surface already carries the intended
      // scroll motion; replaying this inner x/y track creates the visible
      // gray gap and left drift. Keep non-positional tracks (opacity/color)
      // intact, but let the surface wrapper remain at its measured origin.
      if (target.dataset.mediaLayer === 'true' && (track.property === 'x' || track.property === 'y')) {
        continue;
      }
      const first = track.pivots[0];
      const last = track.pivots[track.pivots.length - 1];
      if (!first) continue;
      // STAGE120C: GSAP otomatis mengonversi CSS inline matrix(1,0,0,1,-W/2,-H/2)
      // menjadi xPercent:-50 / yPercent:-50, lalu MENJUMLAHKAN track piksel
      // x/y di atasnya (double-apply -50% pada elemen terpusat ber-track,
      // mis. switchblade elem_13 tinggi 756px dengan y=-378 -> drift -378px).
      // Semua track ST-DIR memakai piksel absolut: selalu nolkan xPercent/yPercent.
      const resetPercent =
        track.property === 'x' ? { xPercent: 0 } : track.property === 'y' ? { yPercent: 0 } : {};
      if (timeline.isTrigger && last) {
        tl.fromTo(
          target,
          { ...resetPercent, [track.property]: first.value },
          { 
            ...resetPercent,
            [track.property]: last.value, 
            duration: (timeline.triggerData?.duration || 800) / 1000, 
            ease: timeline.triggerData?.ease || "power2.out", 
            delay: (timeline.triggerData?.delay || 0) / 1000,
            // Nilai from hanya berlaku SAAT PICU. Tanpa ini GSAP menerapkannya
            // sejak halaman dimuat (hero COLLINS: skala 1,0665 menempel di
            // scroll 0 -> drift tepi kiri 59 px, 3 diagnosis alignment).
            immediateRender: false
          },
          0
        );
      } else {
        tl.set(target, { ...resetPercent, [track.property]: first.value }, 0);
        let previousProgress = first.progress;
        let previousValue = first.value;
        for (let index = 1; index < track.pivots.length; index += 1) {
          const pivot = track.pivots[index];
          if (!pivot) continue;
          tl.fromTo(
            target,
            { ...resetPercent, [track.property]: previousValue },
            {
              ...resetPercent,
              [track.property]: pivot.value,
              ease: 'none',
              duration: Math.max(0.0001, pivot.progress - previousProgress),
              immediateRender: false,
            },
            previousProgress,
          );
          previousProgress = pivot.progress;
          previousValue = pivot.value;
        }
      }
    }
    if (!timeline.isTrigger) {
      tl.set({ __durationPad: 0 }, { __durationPad: 1 }, 1);
      // Render awal: terapkan pivot pertama SEBELUM scroll pertama. Tanpa ini
      // GSAP menampilkan elemen tanpa transform di progress 0 (F4: kartu
      // COLLINS tampil rata 0° padahal referensi 50°).
      tl.progress(0);
    }
    triggerById[timeline.id] = tl.scrollTrigger;
  }
  (window as unknown as { __kineticTriggers?: unknown }).__kineticTriggers = triggerById;
}
`.trim();

export function buildKineticsModule(spec: STDIRSpec) {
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

  // C5: payload kinetics dipisah ke kinetics.json — komponen TSX kini ramping
  // (<1000 baris, sebelumnya 206 ribu) dan motion payload bisa dimuat/diaudit
  // terpisah dari pohon DOM.
  const source = [
    'import gsap from "gsap";',
    'import { ScrollTrigger } from "gsap/ScrollTrigger";',
    'import KINETICS_RAW from "./kinetics.json";',
    '',
    'gsap.registerPlugin(ScrollTrigger);',
    '',
    'export const KINETICS = KINETICS_RAW as unknown as KinematicsTimeline[];',
    '',
    RUNTIME_SOURCE,
  ].join('\n');

  return { source, kineticsJson: JSON.stringify(timelines), timelineCount: timelines.length, trackCount, wrapIds };
}
