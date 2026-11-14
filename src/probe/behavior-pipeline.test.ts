/**
 * Regression guard untuk pipeline behavior (Fase 4.8):
 *
 *   1. Interaction plan contracts — plan yang tidak kontinu/ganda mustahil
 *      direkam (recorder berhenti, bukan mengarang edge).
 *   2. `position` TIDAK boleh menjadi gaya interaksi yang di-replay: referensi
 *      memakai static/absolute swap yang bergantung pada wrapper ter-prune →
 *      replay memindahkan slide ke x=0 (bug nyata: tumpang tindih kolom Mistral).
 *   3. Derivation time-track per-jendela: entrance load/scroll tidak boleh
 *      digabung (join) lintas stimulus; marquee tak-settle tidak difabrikasi;
 *      target milik interaksi dilewati.
 *   4. Compiler menanamkan replay interaksi + time-track.
 *
 * Jalankan: tsx src/probe/behavior-pipeline.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateInteractionPlans, sameBehavior } from './interactions.js';
import {
  assessLoadRunConvergence,
  deriveObservedTimeTracks,
  loadRampSignature,
  TIME_RUN_EPSILON,
} from '../dsl/observed-time.js';
import { validateSTDIR } from '../dsl/validate.js';
import { compileReact } from '../compiler/react-generator.js';
import type { TimeObservation } from './behavior-types.js';
import type { ProbeOutput } from './types.js';
import type { STDIRSpec } from '../dsl/types.js';

console.log('[behavior] Starting behavior-pipeline.test.ts...');

// ── 1. Interaction plan contracts ────────────────────────────────────────────
{
  const fixture = JSON.parse(readFileSync('fixtures/mistral-interactions.json', 'utf8'));
  validateInteractionPlans(fixture); // 12-edge Euler walk must parse

  const discontinuous = structuredClone(fixture);
  discontinuous[0]!.steps[1]!.from = 'sX';
  assert.throws(() => validateInteractionPlans(discontinuous), /discontinuous|invalid/, 'plan tidak kontinu ditolak');

  const duplicate = structuredClone(fixture);
  duplicate[0]!.steps.push({ control: 'spoiler2', from: 's0', to: 's2' });
  assert.throws(() => validateInteractionPlans(duplicate), /duplicate|continuity|invalid/, 'edge (from,control) ganda ditolak');

  const badIndex = structuredClone(fixture);
  badIndex[0]!.targets.spoiler1!.index = -1;
  assert.throws(() => validateInteractionPlans(badIndex), /index/, 'index negatif ditolak');
  console.log('  ✓ Plan contracts: walk 12-edge valid; discontinuous/duplicate/index ditolak');
}

// ── 2. `position` must not be replayable inside interactions ────────────────
{
  const spec = baseSpec();
  const interaction = spec.interactions![0]!;
  const stateA = interaction.states.a!;
  const paintTarget = stateA.c1!;
  // TS sudah menolak `position`; cast longgar menguji validator RUNTIME untuk spec dari JSON.
  paintTarget.style = { position: 'static' } as unknown as typeof paintTarget.style;
  const result = validateSTDIR(spec);
  assert.ok(!result.valid, 'style `position` harus ditolak validator interaksi (bug teleport x=0)');
  console.log('  ✓ Validator menolak `position` sebagai gaya interaksi (regression teleport)');
}

// ── 3. sameBehavior tolerance ────────────────────────────────────────────────
{
  const a = { c1: { style: { opacity: '1' }, attributes: { 'data-active': 'true' } } };
  assert.ok(sameBehavior(a, { c1: { style: { opacity: '0.98' }, attributes: { 'data-active': 'true' } } }), 'opacity dalam toleransi 0.025 dianggap sama');
  assert.ok(!sameBehavior(a, { c1: { style: { opacity: '0.9' }, attributes: { 'data-active': 'true' } } }), 'opacity di luar toleransi berbeda');
  assert.ok(!sameBehavior(a, { c1: { style: { opacity: '1' }, attributes: { 'data-active': 'false' } } }), 'atribut berbeda = state berbeda');
  console.log('  ✓ sameBehavior: toleransi opacity + perubahan atribut');
}

// ── 4. Derivation time-track: jendela independen ─────────────────────────────
{
  const ramp = (t0: number, ms = 300): Array<{ t: number; opacity: number; x: number; y: number }> =>
    Array.from({ length: Math.floor(ms / 25) + 1 }, (_, i) => ({ t: t0 + i * 25, opacity: Math.min(1, i / 8), x: 0, y: 0 }));
  const window = (targetId: string, samples: Array<{ t: number; opacity: number; x: number; y: number }>, trigger: { kind: 'load' } | { kind: 'scroll'; progress: number }) =>
    ({ targetId, trigger, samples });

  const base = {
    metadata: { url: 'https://example.com' },
    legend: '',
    screenshots: [],
    elements: [],
  } as unknown as ProbeOutput;

  const single = { ...base, timeObservations: [window('t1', ramp(0), { kind: 'load' })] } as ProbeOutput;
  const tracks = deriveObservedTimeTracks(single);
  assert.equal(tracks.length, 1, 'entrance settle tunggal → tepat 1 trek');
  assert.equal(tracks[0]!.trigger?.kind, 'load');
  assert.equal(tracks[0]!.samples![0]!.t, 0, 'sampel dimulai relatif terhadap onset');
  assert.equal(tracks[0]!.samples!.at(-1)!.t, tracks[0]!.durationMs, 'sampel berakhir di durationMs');
  assert.equal(tracks[0]!.to, 1);

  const marquee = { ...base, timeObservations: [window('m1', Array.from({ length: 40 }, (_, i) => ({ t: i * 25, opacity: 1, x: i * 12, y: 0 })), { kind: 'load' })] } as ProbeOutput;
  assert.equal(deriveObservedTimeTracks(marquee).filter(t => t.targetId === 'm1').length, 0, 'marquee tak-settle tidak difabrikasi jadi entrance');

  const fadeOut = { ...base, timeObservations: [window('f1', Array.from({ length: 30 }, (_, i) => ({ t: i * 25, opacity: Math.max(0, 1 - i * 0.1), x: 0, y: 0 })), { kind: 'scroll', progress: 0.5 })] } as ProbeOutput;
  assert.equal(deriveObservedTimeTracks(fadeOut).filter(t => t.targetId === 'f1').length, 0, 'fade-out terminal (berakhir < 0.95) tidak dianggap entrance');

  const twoWindows = { ...base, timeObservations: [window('t1', ramp(0), { kind: 'load' }), window('t1', ramp(4000), { kind: 'scroll', progress: 0.5 })] } as ProbeOutput;
  const joined = deriveObservedTimeTracks(twoWindows).filter(t => t.targetId === 't1');
  assert.equal(joined.length, 1, 'dua jendela untuk target sama → tidak boleh digabung (join)');
  assert.equal(joined[0]!.trigger?.kind, 'load', 'amplitudo seri → jendela pertama (load) yang menang; bukan campuran');

  // Best-of-observations: replika stimulus yang SAMA → ramp beramplitudo lebih
  // besar menang (meredam variasi antar-load), tetap tanpa stitch lintas jendela.
  const xRamp = (span: number) => Array.from({ length: 14 }, (_, i) => ({ t: i * 25, opacity: 1, x: Math.min(span, i * (span / 8)), y: 0 }));
  const bestOf = { ...base, timeObservations: [window('m2', xRamp(10), { kind: 'load' }), window('m2', xRamp(50), { kind: 'scroll', progress: 0.5 })] } as ProbeOutput;
  const best = deriveObservedTimeTracks(bestOf).filter(t => t.targetId === 'm2');
  assert.equal(best.length, 1, 'satu trek per target/channel');
  assert.equal(best[0]!.property, 'translateX');
  assert.equal(best[0]!.to, 50, 'ramp amplitudo lebih besar (replika) yang dipilih');
  assert.equal(best[0]!.trigger?.kind, 'scroll');

  const owned = {
    ...base,
    interactions: [{ id: 'g1', scopeId: 's', initial: 'a', states: { a: { t2: { style: { opacity: '1' }, attributes: {} } } }, transitions: [{ controlId: 't2', from: 'a', to: 'a', frames: [{ t: 0, values: { t2: { style: { opacity: '1' }, attributes: {} } } }] }] }],
    timeObservations: [window('t2', ramp(0), { kind: 'load' })],
  } as unknown as ProbeOutput;
  assert.equal(deriveObservedTimeTracks(owned).length, 0, 'target milik graf interaksi tidak di-emit sebagai time track');
  console.log('  ✓ Derivation: settle tunggal, marquee, fade-out, no-join, interaction-owned');

  // Early-exit signatures: consecutive load runs that agree within epsilon may stop.
  {
    const runA = [window('e1', xRamp(40), { kind: 'load' })];
    const runB = [window('e1', xRamp(41), { kind: 'load' })]; // within translate epsilon (3)
    const runC = [window('e1', xRamp(80), { kind: 'load' })]; // far from runA
    const sigA = loadRampSignature(runA as TimeObservation[]);
    const sigB = loadRampSignature(runB as TimeObservation[]);
    const sigC = loadRampSignature(runC as TimeObservation[]);
    const agree = assessLoadRunConvergence(sigA, sigB, TIME_RUN_EPSILON);
    assert.equal(agree.converged, true, 'near-identical load ramps converge');
    assert.ok((agree.maxDelta ?? 99) <= TIME_RUN_EPSILON.translatePx);
    const disagree = assessLoadRunConvergence(sigA, sigC, TIME_RUN_EPSILON);
    assert.equal(disagree.converged, false, 'large amplitude change must continue best-of-N');
    console.log('  ✓ Early-exit: load-run ramp signatures agree/disagree with epsilon');
  }
}

// ── 5. Compiler menanamkan replay ────────────────────────────────────────────
{
  const spec = baseSpec();
  const result = compileReact(spec);
  assert.ok(result.source.includes('applyRecordedBehavior(scopeRef.current)'), 'generated source memanggil applyRecordedBehavior');
  assert.ok(result.source.includes('"g1"'), 'graf interaksi ikut ditanamkan');
  assert.ok(result.source.includes('track.samples'), 'time-track memutar sampel terukur');
  assert.ok(result.source.includes("data-behavior-state"), 'scope memublikasikan state runtime untuk verifikasi');
  assert.match(
    result.source,
    /href=\{"?https:\/\/example\.com\/x"?\}/,
    'anchor terukur memancarkan href nyata (bukan placeholder; bentuk JSX expression atau plain)',
  );
  console.log('  ✓ Compiler: replay interaksi + time-track + state runtime + href');
}

function baseSpec(): STDIRSpec {
  const zero = { style: { opacity: '0' }, attributes: { 'data-active': 'false' } };
  const one = { style: { opacity: '1' }, attributes: { 'data-active': 'true' } };
  return {
    version: '2.0',
    theme: { colors: { ground: '#ffffff', ink: '#111111', accent: '#ff0000' }, typography: { displayFamily: 'X', bodyFamily: 'Y', typeScale: [12, 24, 48] }, scaleRange: 12 },
    root: {
      id: 'root', kind: 'container', role: 'section', children: [
        {
          id: 'g1', kind: 'container', role: 'card', children: [
            { id: 'c1', kind: 'leaf', role: 'button', children: [] },
            { id: 't1', kind: 'leaf', role: 'text', content: 'A', children: [] },
            { id: 'l1', kind: 'leaf', role: 'text', tag: 'a', visual: { link: 'https://example.com/x' }, content: 'x', children: [] },
          ],
        },
      ],
    },
    kinetics: [],
    timeTracks: [{ targetId: 't1', property: 'opacity', from: 0, to: 1, durationMs: 300, delayMs: 50, trigger: { kind: 'load' }, samples: [{ t: 0, value: 0 }, { t: 300, value: 1 }] }],
    interactions: [
      {
        id: 'g1', scopeId: 'g1', initial: 'a',
        states: { a: { c1: one, t1: one }, b: { c1: zero, t1: one } },
        transitions: [{ controlId: 'c1', from: 'a', to: 'b', frames: [{ t: 0, values: { c1: one, t1: one } }, { t: 200, values: { c1: zero, t1: one } }] }],
      },
    ],
  } as unknown as STDIRSpec;
}

console.log('[behavior] All behavior-pipeline regression guards passed.\n');