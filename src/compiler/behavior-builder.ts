import type { STDIRSpec } from '../dsl/types.js';

export function buildBehaviorModule(spec: STDIRSpec): string {
  return `
type RecordedValue = { style: Record<string, string>; attributes: Record<string, string | null> };
type RecordedValues = Record<string, RecordedValue>;
type RecordedFrame = { t: number; values: RecordedValues };
type RecordedGraph = { id: string; scopeId: string; initial: string; states: Record<string, RecordedValues>; transitions: { controlId: string; from: string; to: string; frames: RecordedFrame[] }[] };
type RecordedTime = { targetId: string; property: string; from: number; to: number; durationMs: number; delayMs: number; trigger?: { kind: string; progress?: number }; samples?: { t: number; value: number }[] };
const INTERACTIONS: RecordedGraph[] = ${JSON.stringify(spec.interactions ?? [])};
const TIME_TRACKS: RecordedTime[] = ${JSON.stringify(spec.timeTracks ?? [])};

function applyRecordedBehavior(scope: HTMLElement | null): () => void {
  if (!scope) return () => {};
  const nodes = new Map(Array.from(scope.querySelectorAll<HTMLElement>('[data-node]')).map(el => [el.dataset.node!, el]));
  const cleanups: (() => void)[] = [];
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const status = { interactions: {} as Record<string, { state: string; edges: number }>, timeTracks: {} as Record<string, { installed: boolean; played: boolean; complete: boolean }> };
  const host = window as unknown as { __stdirRuntime?: typeof status };
  host.__stdirRuntime = status;
  const saved = new Map<HTMLElement, { style: string | null; attrs: Record<string, string | null> }>();
  const remember = (el: HTMLElement, attributes: string[]) => {
    const old = saved.get(el) ?? { style: el.getAttribute('style'), attrs: {} };
    for (const key of attributes) if (!(key in old.attrs)) old.attrs[key] = el.getAttribute(key);
    saved.set(el, old);
  };
  const paint = (values: RecordedValues) => {
    for (const [id, value] of Object.entries(values)) {
      const el = nodes.get(id);
      if (!el) throw new Error('Missing interaction target: ' + id);
      remember(el, Object.keys(value.attributes));
      Object.assign(el.style, value.style);
      for (const [key, v] of Object.entries(value.attributes)) { if (v === null) el.removeAttribute(key); else el.setAttribute(key, v); }
    }
  };
  for (const graph of INTERACTIONS) {
    const container = nodes.get(graph.scopeId);
    if (!container) throw new Error('Missing interaction scope: ' + graph.scopeId);
    const controls = new Set(graph.transitions.map(edge => edge.controlId));
    let current = graph.initial, raf = 0, busy = false, snapPending: (() => void) | null = null;
    remember(container, ['data-behavior-state']);
    const publish = () => { container.dataset.behaviorState = current; status.interactions[graph.id] = { state: current, edges: graph.transitions.length }; };
    paint(graph.states[current]!);
    publish();
    const activate = (id: string) => {
      // Klik cepat saat transisi berjalan: selesaikan (snap) transisi lama dulu
      // — perilaku tab nyata; tanpa ini klik diabaikan dan state tertinggal
      // (flake verifikasi "state tidak berubah").
      if (busy && snapPending) snapPending();
      const edge = graph.transitions.find(e => e.from === current && e.controlId === id);
      if (!edge) return;
      const finish = () => { snapPending = null; paint(graph.states[edge.to]!); current = edge.to; busy = false; publish(); };
      if (reduced) { finish(); return; }
      busy = true;
      const start = performance.now();
      let index = 0;
      const tick = () => {
        const elapsed = performance.now() - start;
        while (index + 1 < edge.frames.length && edge.frames[index + 1]!.t <= elapsed) index++;
        paint(edge.frames[index]!.values);
        if (elapsed >= edge.frames[edge.frames.length - 1]!.t) finish();
        else raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      snapPending = () => { cancelAnimationFrame(raf); finish(); };
    };
    for (const id of controls) {
      const el = nodes.get(id);
      if (!el) throw new Error('Missing interaction control: ' + id);
      remember(el, ['role', 'tabindex']);
      const cs = getComputedStyle(el);
      if (cs.pointerEvents === 'none') el.style.pointerEvents = 'auto';
      if (cs.cursor !== 'pointer') el.style.cursor = 'pointer';
      const native = el.tagName === 'BUTTON';
      if (!native) { if (!el.hasAttribute('role')) el.setAttribute('role', 'button'); el.tabIndex = 0; }
      const click = (event: Event) => { event.preventDefault(); activate(id); };
      const key = (event: KeyboardEvent) => { if (!native && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activate(id); } };
      el.addEventListener('click', click);
      el.addEventListener('keydown', key);
      cleanups.push(() => { el.removeEventListener('click', click); el.removeEventListener('keydown', key); });
    }
    cleanups.push(() => cancelAnimationFrame(raf));
  }
  for (const track of TIME_TRACKS) {
    const el = nodes.get(track.targetId);
    if (!el) throw new Error('Missing time-track target: ' + track.targetId);
    const key = track.targetId + '/' + track.property;
    const entry = status.timeTracks[key] = { installed: true, played: false, complete: false };
    const property = track.property === 'translateX' ? 'x' : track.property === 'translateY' ? 'y' : 'opacity';
    remember(el, []);
    gsap.set(el, { [property]: reduced ? track.to : track.from });
    let timeline: gsap.core.Timeline | undefined;
    const play = () => {
      if (entry.played) return;
      entry.played = true;
      if (reduced) { gsap.set(el, { [property]: track.to }); entry.complete = true; return; }
      timeline = gsap.timeline({ delay: track.delayMs / 1000, onComplete: () => { entry.complete = true; } });
      if (track.samples?.length) {
        for (let i = 1; i < track.samples.length; i++) {
          const prev = track.samples[i - 1]!, point = track.samples[i]!;
          timeline.to(el, { [property]: point.value, duration: (point.t - prev.t) / 1000, ease: 'none' });
        }
      } else timeline.to(el, { [property]: track.to, duration: track.durationMs / 1000, ease: 'none' });
    };
    if (track.trigger?.kind === 'load') play();
    else {
      // Threshold scroll trigger: always bind end = startPx so elements whose
      // initial layout bottom sits above startPx never get an inverted (end < start)
      // default "bottom top" range, and allow 1px floor tolerance at stop boundaries
      // so slight scrollHeight rounding never misses an exact stop trigger.
      const isScrollThreshold = track.trigger?.kind === 'scroll';
      const startPx = () => {
        const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
        const raw = (track.trigger!.progress ?? 0) * max;
        return raw > 0 ? Math.max(0, Math.floor(raw) - 1) : 0;
      };
      const trigger = ScrollTrigger.create({
        trigger: el,
        start: isScrollThreshold ? startPx : 'top 92%',
        ...(isScrollThreshold ? { end: startPx } : {}),
        once: true,
        onEnter: play,
      });
      cleanups.push(() => trigger.kill());
    }
    cleanups.push(() => timeline?.kill());
  }
  return () => {
    cleanups.forEach(dispose => dispose());
    for (const [el, value] of saved) {
      if (value.style === null) el.removeAttribute('style'); else el.setAttribute('style', value.style);
      for (const [key, v] of Object.entries(value.attrs)) { if (v === null) el.removeAttribute(key); else el.setAttribute(key, v); }
    }
    if (host.__stdirRuntime === status) delete host.__stdirRuntime;
  };
}
`;
}
