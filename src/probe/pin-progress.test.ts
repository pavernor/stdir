import assert from 'node:assert/strict';
import { buildKineticsModule } from '../compiler/gsap-builder.js';
import { buildSTDIR } from '../dsl/build-stdir.js';
import { applyMeasuredPinRange } from '../dsl/pin-range.js';
import type { STDIRScrollTimeline } from '../dsl/types.js';
import type { CompactElement, ProbeOutput } from './types.js';
import {
  PIN_PROGRESS_MIN_SPAN_PX,
  attachPinProgress,
  pinPhasesFromVerified,
  pinProgressAt,
} from './pin-progress.js';
import { anchorEvidenceSpans } from './compact-builder.js';
import type { DenseScrollSample, ScrollState } from './types.js';

console.log('[test] Starting pin-progress.test.ts...');

const maxScroll = 2000;
const stick: [number, number, number, number] = [400, 1600, 100, 102];
const blip: [number, number, number, number] = [100, 100 + PIN_PROGRESS_MIN_SPAN_PX - 1, 40, 41];

{
  const phases = pinPhasesFromVerified([blip, stick], maxScroll);
  assert.equal(phases.length, 1, 'a single verification jump is not a pin phase');
  assert.equal(phases[0]!.y0, 400);
  assert.equal(phases[0]!.y1, 1600);
  assert.equal(phases[0]!.s0, 0.2);
  assert.equal(phases[0]!.s1, 0.8);
  assert.equal(pinPhasesFromVerified([stick], 0).length, 0, 'no scroll range ⇒ no phase');
  assert.equal(pinProgressAt(400, phases), 0);
  assert.equal(pinProgressAt(1000, phases), 0.5);
  assert.equal(pinProgressAt(1600, phases), 1);
  assert.equal(pinProgressAt(399, phases), undefined, 'outside the stick is not progress 0');
  console.log('  ✓ pin phases drop short blips and map local progress on actualY');
}

{
  const states: Array<{ s: number; y: number; v: 1; pp?: number }> = [
    { s: 0.2, y: 0, v: 1 },
    { s: 0.5, y: 80, v: 1 },
    { s: 0.9, y: -40, v: 1 },
  ];
  const samples = [
    { progress: 0.2, actualY: 400, maxScroll },
    { progress: 0.5, actualY: 1000, maxScroll },
    { progress: 0.9, actualY: 1800, maxScroll },
  ];
  const pin = attachPinProgress(states, samples, [blip, stick]);
  assert.deepEqual(pin, [[400, 1600, 0.2, 0.8]]);
  assert.equal(states[0]!.pp, 0);
  assert.equal(states[1]!.pp, 0.5);
  assert.equal(states[2]!.pp, undefined, 'released keyframe must not carry pp');
  const untouched: Array<{ s: number; pp?: number }> = [{ s: 0.5 }];
  assert.equal(attachPinProgress(untouched, samples, [blip]), undefined);
  assert.equal(untouched[0]!.pp, undefined, 'no phase ⇒ states untouched');
  console.log('  ✓ attach writes pp only inside a phase and leaves pvc semantics alone');
}

function pinTimeline(partial: Partial<STDIRScrollTimeline> = {}): STDIRScrollTimeline {
  return {
    id: 'tl_pin',
    triggerId: 'sec',
    start: 'top top',
    end: '+=500px',
    pin: true,
    anticipatePin: 1,
    scrub: true,
    tracks: [{
      targetId: 'sec',
      property: 'opacity',
      pivots: [
        { progress: 0.35, value: 0.2 },
        { progress: 0.6, value: 1 },
      ],
    }],
    ...partial,
  };
}

{
  const legacy = pinTimeline({ pin: false });
  assert.equal(applyMeasuredPinRange(legacy, [[400, 1600, 0.2, 0.8]]), legacy, 'non-pin timeline is untouched');
  const outside = pinTimeline({
    tracks: [{
      targetId: 'sec',
      property: 'opacity',
      pivots: [
        { progress: 0.05, value: 0 },
        { progress: 0.5, value: 1 },
      ],
    }],
  });
  assert.equal(
    applyMeasuredPinRange(outside, [[400, 1600, 0.2, 0.8]]),
    outside,
    'a pivot outside the stick must not be swallowed into the pin',
  );
  const extended = applyMeasuredPinRange(pinTimeline(), [[400, 1600, 0.2, 0.8]]);
  assert.deepEqual(extended.pinRange, [0.2, 0.8]);
  assert.equal(extended.end, '+=1200px');
  assert.equal(extended.pin, true);
  assert.equal(extended.tracks[0]!.pivots[0]!.progress, 0.35, 'inside pivots stay in document progress');
  console.log('  ✓ measured window extends a pin only when every pivot is already inside');
}

function element(partial: Partial<CompactElement> & { id: string }): CompactElement {
  return {
    tag: 'section',
    role: 'container',
    rect: [40, 1200, 600, 400],
    states: [],
    ...partial,
  };
}

function trace(elements: CompactElement[]): ProbeOutput {
  return {
    metadata: {
      url: 'https://example.com',
      slug: 'pin',
      title: 'pin',
      viewport: [1440, 900],
      totalScrollHeight: 2900,
      scrollProgressMode: 'maxScroll',
      scrollSteps: [0, 1],
      denseScanCount: 2,
      keyframeCoverage: 1,
      sampledAt: '2026-11-12T00:00:00Z',
      elementCount: elements.length,
      rawDomNodeCount: elements.length,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Graphik',
      consentDismissed: null,
      userAgent: 'test',
    },
    legend: '',
    screenshots: [],
    elements,
  };
}

const pinnedStates: CompactElement['states'] = [
  { s: 0.35, y: 80, v: 1, o: 0.2 },
  { s: 0.4, y: 80, v: 1, p: 1, o: 0.6 },
  { s: 0.5, y: 80, v: 1, p: 1, o: 1 },
  { s: 0.6, y: 80, v: 1, p: 1 },
];

{
  const without = buildSTDIR(trace([element({ id: 'sec', states: pinnedStates })])).spec;
  const withPin = buildSTDIR(trace([element({
    id: 'sec',
    states: pinnedStates,
    pin: [[400, 1600, 0.2, 0.8]],
  })])).spec;
  const legacyTl = without.kinetics.find((item) => item.triggerId === 'sec' && item.pin);
  const measured = withPin.kinetics.find((item) => item.triggerId === 'sec' && item.pin);
  assert.ok(legacyTl, 'partial stick still emits a GSAP pin without the new field');
  assert.equal(legacyTl!.pinRange, undefined);
  assert.ok(measured?.pinRange, 'measured phase is consumed when pivots lie inside it');
  assert.deepEqual(measured!.pinRange, [0.2, 0.8]);

  const legacyRuntime = JSON.parse(buildKineticsModule(without).kineticsJson) as Array<{ startProgress: number; endProgress: number; pin: boolean }>;
  const measuredRuntime = JSON.parse(buildKineticsModule(withPin).kineticsJson) as Array<{ startProgress: number; endProgress: number; pin: boolean }>;
  const legacyPin = legacyRuntime.find((item) => item.pin);
  const measuredPin = measuredRuntime.find((item) => item.pin);
  assert.ok(legacyPin && measuredPin);
  assert.equal(legacyPin!.startProgress, 0.35);
  assert.equal(legacyPin!.endProgress, 0.6);
  assert.equal(measuredPin!.startProgress, 0.2, 'ScrollTrigger start follows the stick, not the first pivot');
  assert.equal(measuredPin!.endProgress, 0.8, 'ScrollTrigger end follows the stick, not the last pivot');

  const sticky = buildSTDIR(trace([element({
    id: 'nav',
    style: { pos: 'sticky' },
    states: pinnedStates,
    pin: [[400, 1600, 0.2, 0.8]],
  })])).spec;
  assert.equal(sticky.kinetics.some((item) => item.pin || item.pinRange), false, 'native sticky must not gain a GSAP pin from the new field');
  console.log('  ✓ builder extends only an already-emitted pin; sticky stays native');
}

{
  const spec = buildSTDIR(trace([element({ id: 'sec', states: pinnedStates, pin: [[400, 1600, 0.2, 0.8]] })])).spec;
  const fixed = {
    ...spec,
    root: {
      ...spec.root,
      children: [{ id: 'native-fixed', kind: 'leaf' as const, role: 'section' as const, layout: { position: 'fixed' as const }, children: [] }],
    },
    kinetics: [{
      id: 'pin',
      triggerId: 'native-fixed',
      start: 'top top',
      end: '+=1200px',
      pin: true,
      pinRange: [0.2, 0.8] as [number, number],
      tracks: [{ targetId: 'native-fixed', property: 'opacity' as const, pivots: [{ progress: 0.4, value: 0 }, { progress: 0.5, value: 1 }] }],
    }],
  };
  const runtime = JSON.parse(buildKineticsModule(fixed).kineticsJson)[0] as { pin: boolean; startProgress: number; endProgress: number };
  assert.equal(runtime.pin, false, 'native fixed still does not receive a spacer');
  assert.equal(runtime.startProgress, 0.4, 'stripped pin ignores pinRange and keeps the pivot extent');
  assert.equal(runtime.endProgress, 0.5);
  console.log('  ✓ native fixed ignores pinRange');
}

{
  // STAGE114: pin di dalam lapisan transform memakai `pinType: 'transform'` — wajib sampai ke
  // runtime (ScrollTrigger vars), bukan berhenti di spec.
  const base = buildSTDIR(trace([element({ id: 'sec', states: pinnedStates, pin: [[400, 1600, 0.2, 0.8]] })])).spec;
  const marked = { ...base, kinetics: base.kinetics.map((timeline) => (timeline.pin ? { ...timeline, pinType: 'transform' as const } : timeline)) };
  type RuntimePin = { pin: boolean; pinType?: string };
  const runtimePin = (JSON.parse(buildKineticsModule(marked).kineticsJson) as RuntimePin[]).find((item) => item.pin);
  assert.equal(runtimePin?.pinType, 'transform', 'pinType transform diteruskan ke kinetics.json runtime');
  const legacyPin = (JSON.parse(buildKineticsModule(base).kineticsJson) as RuntimePin[]).find((item) => item.pin);
  assert.equal(legacyPin?.pinType, undefined, 'tanpa pinType di spec → fixed bawaan (tidak ada bidang di runtime)');
  assert.ok(buildKineticsModule(marked).source.includes('pinType: timeline.pinType'), 'runtime meneruskan pinType ke ScrollTrigger');
  console.log('  ✓ pinType transform diteruskan ke runtime ScrollTrigger');
}

{
  // STAGE128F: regresi resolusi-invarian — sampel fine 25px (< PIN_SCROLL_DELTA=40)
  // dan stop visual berjarak 32px/18px dari anchor coarse wajib mempertahankan
  // satu fase `pvc`/`pin` kontinu, bukan terpecah karena pengecekan berurutan saja.
  const mkSample = (y: number, vy: number, wobbleVy = vy): DenseScrollSample => {
    const base: ScrollState = {
      scrollProgress: y / 10000,
      viewportY: vy,
      viewportX: 0,
      width: 400,
      height: 300,
      opacity: 1,
      transformMatrix: null,
      isPinned: false,
      isVisible: true,
    };
    return {
      progress: y / 10000,
      actualY: y,
      maxScroll: 10000,
      states: {
        sticky: base,
        flowing: { ...base, viewportY: 8000 - y },
        wobble: { ...base, viewportY: wobbleVy },
      },
    };
  };
  const ys = [7600, 7625, 7650, 7675, 7700, 7725, 7750, 7800, 7850, 7882, 7900];
  const samples = ys.map((y, i) => mkSample(y, 60, i % 2 === 1 ? 85 : 60));
  const stickyEv = anchorEvidenceSpans('sticky', samples);
  assert.deepEqual(
    stickyEv.pvc,
    [[7600, 7900, 60, 60]],
    `sampel fine 25px + stop 7882 (Δ32/18) membentuk satu pvc kontinu [7600, 7900] (got ${JSON.stringify(stickyEv.pvc)})`,
  );
  const flowEv = anchorEvidenceSpans('flowing', samples);
  assert.equal(flowEv.pvc.length, 0, 'elemen mengalir normal di grid 25px tidak boleh jadi pvc');
  assert.deepEqual(
    flowEv.pfc,
    [[7600, 7900]],
    `elemen mengalir normal di grid 25px tetap mencatat pfc penuh (got ${JSON.stringify(flowEv.pfc)})`,
  );
  const wobbleEv = anchorEvidenceSpans('wobble', samples);
  assert.equal(wobbleEv.pvc.length, 0, 'elemen berosilasi 60↔85 di titik tengah tidak boleh lolos pvc');
  console.log('  ✓ STAGE128F: anchorEvidenceSpans invarian terhadap sampel fine 25px & stop Δ<40px (pvc kontinu, pfc utuh, wobble ditolak)');
}

console.log('[test] All pin-progress tests passed successfully!\n');
