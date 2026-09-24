import assert from 'node:assert/strict';
import { synthesizeEnvelope, mergeSpecs, normalizeSTDIR } from './generator.js';
import { buildDiagnosticPrompt, feedbackFromReport, violationTargetIds } from './feedback.js';
import type { STDIRNode, STDIRSpec } from '../dsl/types.js';
import type { ProbeOutput } from '../probe/types.js';

console.log('[test] Starting generator.test.ts...');

// -------------------------------------------------------------
// Test 1: synthesizeEnvelope calculation must NOT produce negative dimensions
// -------------------------------------------------------------
{
  const rectById = new Map<string, [number, number, number, number]>();
  rectById.set('elem_1', [10, 7200, 400, 30]);
  rectById.set('elem_2', [15, 7220, 500, 40]);

  const wrapper: STDIRNode = {
    id: 'wrapper',
    kind: 'container',
    role: 'section',
    children: [
      { id: 'elem_1', kind: 'leaf', role: 'text', children: [] },
      { id: 'elem_2', kind: 'leaf', role: 'text', children: [] },
    ],
  };

  const docBoxMap = new Map<STDIRNode, [number, number, number, number]>();
  const box = synthesizeEnvelope(wrapper, rectById, docBoxMap, false);

  assert.ok(box !== null, 'Envelope box should not be null');
  assert.equal(box[0], 10, 'minX should be 10');
  assert.equal(box[1], 7200, 'minY should be 7200');
  assert.equal(box[2], 505, 'width should be maxX (515) - minX (10) = 505');
  assert.equal(box[3], 60, 'height should be maxY (7260) - minY (7200) = 60');

  // Verify wrapper layout and sizing
  assert.equal(wrapper.layout?.position, 'absolute');
  assert.equal(wrapper.sizing?.width, '505px');
  assert.equal(wrapper.sizing?.minHeight, '60px');
  assert.ok(!wrapper.sizing?.minHeight.includes('-'), 'minHeight must never be negative');

  console.log('  ✓ Test 1: synthesizeEnvelope correctly unions child bounding boxes and sets non-negative dimensions');
}

// -------------------------------------------------------------
// Test 2: Double-offsetting prevention via local offsets
// -------------------------------------------------------------
{
  const detSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#0000ff' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24, 32] },
      scaleRange: 10,
    },
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'leaf_a',
          kind: 'leaf',
          role: 'text',
          layout: { position: 'absolute', inset: 'top-[1000px] left-[50px]' },
          sizing: { width: '200px', minHeight: '50px' },
          children: [],
        },
      ],
    },
    kinetics: [],
  };

  // LLM wraps leaf_a in a synthetic section
  const llmSpec: STDIRSpec = {
    version: '2.0',
    theme: detSpec.theme,
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'section_hero',
          kind: 'container',
          role: 'section',
          children: [
            {
              id: 'leaf_a',
              kind: 'leaf',
              role: 'text',
              children: [],
            },
          ],
        },
      ],
    },
    kinetics: [],
  };

  const trace = {
    metadata: {
      title: 'Test',
      url: 'http://test.local',
      viewport: [1440, 900],
      totalScrollHeight: 3000,
      renderingParadigm: 'dom',
      sampledAt: new Date().toISOString(),
    },
    elements: [
      {
        id: 'leaf_a',
        tag: 'div',
        role: 'typography',
        rect: [50, 1000, 200, 50],
        states: [{ s: 0, y: 1000, v: 1 }],
      },
    ],
  } as unknown as ProbeOutput;

  const merged = mergeSpecs(llmSpec, detSpec, trace);
  const sec = merged.root.children.find((c) => c.id === 'section_hero');
  assert.ok(sec, 'section_hero should be present');
  assert.equal(sec.layout?.position, 'absolute');
  assert.equal(sec.layout?.inset, 'top-[1000px] left-[50px]');

  const leaf = sec.children.find((c) => c.id === 'leaf_a');
  assert.ok(leaf, 'leaf_a should be present under section_hero');
  assert.equal(leaf.layout?.position, 'absolute');
  // Local offset should be 0 because leaf is at top-left of section_hero!
  assert.equal(leaf.layout?.inset, 'top-[0px] left-[0px]', 'Nested element must have local offset relative to parent container');

  console.log('  ✓ Test 2: Double-offsetting prevented: child local offset is relative to parent container');
}

// -------------------------------------------------------------
// Test 3: Relative positioned container establishes containing block
// -------------------------------------------------------------
{
  const detSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#0000ff' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24, 32] },
      scaleRange: 10,
    },
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [],
    },
    kinetics: [],
  };

  const llmSpec: STDIRSpec = {
    version: '2.0',
    theme: detSpec.theme,
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'relative_hero',
          kind: 'container',
          role: 'hero',
          layout: { position: 'relative' },
          children: [
            {
              id: 'child_card',
              kind: 'leaf',
              role: 'card',
              layout: { position: 'absolute' },
              children: [],
            },
          ],
        },
      ],
    },
    kinetics: [],
  };

  const trace = {
    metadata: {
      title: 'Test',
      url: 'http://test.local',
      viewport: [1440, 900],
      totalScrollHeight: 4000,
      renderingParadigm: 'dom',
      sampledAt: new Date().toISOString(),
    },
    elements: [
      {
        id: 'child_card',
        tag: 'div',
        role: 'card',
        rect: [100, 1500, 300, 200],
        states: [{ s: 0, y: 1500, v: 1 }],
      },
    ],
  } as unknown as ProbeOutput;

  const merged = mergeSpecs(llmSpec, detSpec, trace);
  const relHero = merged.root.children.find((c) => c.id === 'relative_hero');
  assert.ok(relHero);

  const card = relHero.children.find((c) => c.id === 'child_card');
  assert.ok(card);
  // relative_hero envelope: docX=100, docY=1500
  // child_card: docX=100, docY=1500 -> localX=0, localY=0 relative to relative_hero!
  assert.equal(card.layout?.inset, 'top-[0px] left-[0px]', 'Relative container must establish containing block');

  console.log('  ✓ Test 3: Relative container correctly establishes containing block for absolute children');
}

// -------------------------------------------------------------
// Test 4: mergeSpecs without trace (fallback to det geometry)
// -------------------------------------------------------------
{
  const detSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#0000ff' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24, 32] },
      scaleRange: 10,
    },
    metadata: {
      title: 'Test',
      url: 'http://test.local',
      viewport: [1440, 900],
      totalScrollHeight: 5000,
      renderingParadigm: 'dom',
      sampledAt: new Date().toISOString(),
      generatedBy: 'deterministic',
    },
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'heading_1',
          kind: 'leaf',
          role: 'text',
          layout: { position: 'absolute', inset: 'top-[2000px] left-[40px]' },
          sizing: { width: '600px', minHeight: '80px' },
          children: [],
        },
      ],
    },
    kinetics: [],
  };

  const llmSpec: STDIRSpec = {
    version: '2.0',
    theme: detSpec.theme,
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'section_about',
          kind: 'container',
          role: 'section',
          children: [
            {
              id: 'heading_1',
              kind: 'leaf',
              role: 'text',
              children: [],
            },
          ],
        },
      ],
    },
    kinetics: [],
  };

  // Call mergeSpecs WITHOUT trace
  const merged = mergeSpecs(llmSpec, detSpec);
  const sec = merged.root.children.find((c) => c.id === 'section_about');
  assert.ok(sec, 'section_about must exist');
  assert.equal(sec.layout?.position, 'absolute');
  assert.equal(sec.layout?.inset, 'top-[2000px] left-[40px]');
  assert.equal(sec.sizing?.width, '600px');
  assert.equal(sec.sizing?.minHeight, '80px');

  const heading = sec.children.find((c) => c.id === 'heading_1');
  assert.ok(heading);
  assert.equal(heading.layout?.inset, 'top-[0px] left-[0px]', 'Local offset should be 0px relative to parent');

  console.log('  ✓ Test 4: mergeSpecs without trace gracefully falls back to det geometry');
}

// -------------------------------------------------------------
// Test 5: Root clamping with zero-height elements
// -------------------------------------------------------------
{
  const detSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#0000ff' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24, 32] },
      scaleRange: 10,
    },
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [],
    },
    kinetics: [],
  };

  const llmSpec: STDIRSpec = {
    version: '2.0',
    theme: detSpec.theme,
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'bottom_anchor',
          kind: 'leaf',
          role: 'section',
          layout: { position: 'absolute' },
          children: [],
        },
      ],
    },
    kinetics: [],
  };

  const trace = {
    metadata: {
      title: 'Test',
      url: 'http://test.local',
      viewport: [1440, 900],
      totalScrollHeight: 2000,
      renderingParadigm: 'dom',
      sampledAt: new Date().toISOString(),
    },
    elements: [
      {
        id: 'bottom_anchor',
        tag: 'div',
        role: 'container',
        rect: [0, 2500, 100, 0], // Height is 0, placed beyond totalScrollHeight (2000)
        states: [{ s: 0, y: 2500, v: 1 }],
      },
    ],
  } as unknown as ProbeOutput;

  const merged = mergeSpecs(llmSpec, detSpec, trace);
  const anchor = merged.root.children.find((c) => c.id === 'bottom_anchor');
  assert.ok(anchor);
  // Since totalScrollHeight is 2000 and anchor y is 2500 with height 0,
  // it must be clamped to documentHeight (2000)!
  assert.equal(anchor.layout?.inset, 'top-[2000px] left-[0px]', 'Zero-height element must be clamped to documentHeight');

  console.log('  ✓ Test 5: Zero-height root element correctly clamped to documentHeight');
}

// -------------------------------------------------------------
// Test 6 (Pilar 4): diagnostic feedback → critique prompt + unlocked kinetics
// -------------------------------------------------------------
{
  const report: import('../eval/metrics-v3.js').EvaluationReportV3 = {
    fidelity_score: 0.62,
    verdict: 'FAIL',
    topological_evaluation: {
      epr: 0.7,
      total_edges: 10,
      preserved_edges: 7,
      broken_count: 3,
      violations: [
        {
          type: 'COMPOUND_MEDIA_COLLISION',
          target: 'img#q0.1.0',
          expected: 'one canonical media node',
          actual: 'img @y=889 and mux-player @y=979 overlap 87%',
          diagnosis: 'Compound media layers stacked at the same coordinates.',
          severity: 'HIGH',
        },
      ],
    },
    kinematic_evaluation: {
      dtw_cost: 1.4,
      corridor_exceeded: false,
      violations: [
        {
          type: 'FROZEN_REVEAL_ANOMALY',
          target: 'div#q0.1.0',
          expected: 'clip-path reveal animates over 32% of the box area',
          actual: 'clip-path static',
          diagnosis: 'Scroll-driven clip-path reveal was frozen.',
          severity: 'HIGH',
        },
      ],
    },
    appearance_evaluation: { color_fidelity: 1, elements_evaluated: 1, violations: [] },
    evaluation_context: {
      status: 'VALID', reference: { viewport: [1440, 900] }, candidate: { viewport: [1440, 900] },
      fields: [], mismatches: [], unverified: [],
    },
    observability: { textAlign: { evaluated: 1, reference_measured: 1, candidate_measured: 1, coverage: 1 }, missing: [] },
  };

  const feedback = feedbackFromReport(report, { visualDiffImages: ['proof/scroll_0.png', 'proof/scroll_400.png'] });
  assert.equal(feedback.violations.length, 2, 'both violations must be carried');
  assert.deepEqual(violationTargetIds(feedback), ['q0.1.0'], 'duplicate targets collapse to unique ids');

  const prompt = buildDiagnosticPrompt(feedback);
  assert.ok(prompt.includes('COMPOUND_MEDIA_COLLISION'), 'critique prompt names the violation type');
  assert.ok(prompt.includes('target=img#q0.1.0'), 'critique prompt carries the violation target with its tag');
  assert.ok(prompt.includes('lock is OPEN'), 'critique prompt states the kinetics unlock');

  // LLM kinetics for an unlocked target replace the deterministic timeline …
  const theme = {
    colors: { ground: '#ffffff', ink: '#000000', accent: '#0000ff' },
    typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24, 32] },
    scaleRange: 10,
  };
  const detSpec: STDIRSpec = {
    version: '2.0',
    theme,
    root: { id: 'root', kind: 'container', role: 'section', children: [{ id: 'q0.1.0', tag: 'div', kind: 'container', role: 'section', children: [] }] },
    kinetics: [
      { id: 'tl_q0.1.0', triggerId: 'q0.1.0', start: 'top bottom', end: 'bottom top', scrub: true, tracks: [{ targetId: 'q0.1.0', property: 'translateY', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: 50 }] }] },
      { id: 'tl_q0.2', triggerId: 'q0.2', start: 'top bottom', end: 'bottom top', scrub: true, tracks: [{ targetId: 'q0.2', property: 'opacity', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: 1 }] }] },
    ],
    metadata: { totalScrollHeight: 2000 },
  };
  const llmSpec: STDIRSpec = {
    version: '2.0',
    theme,
    root: { id: 'root', kind: 'container', role: 'section', children: [{ id: 'q0.1.0', tag: 'div', kind: 'container', role: 'section', children: [] }] },
    kinetics: [
      { id: 'tl_q0.1.0', triggerId: 'q0.1.0', start: 'top bottom', end: 'bottom top', scrub: true, tracks: [{ targetId: 'q0.1.0', property: 'clipPath', pivots: [{ progress: 0, value: 'inset(0% 10% 15% 10% round 16px)' }, { progress: 1, value: 'inset(0% 0% 0% 0% round 16px)' }] }] },
      { id: 'tl_q0.2', triggerId: 'q0.2', start: 'top bottom', end: 'bottom top', scrub: true, tracks: [{ targetId: 'q0.2', property: 'opacity', pivots: [{ progress: 0, value: 0.5 }, { progress: 1, value: 0.5 }] }] },
    ],
    metadata: { totalScrollHeight: 2000 },
  };
  const trace = { metadata: { totalScrollHeight: 2000 }, elements: [] } as unknown as ProbeOutput;

  const merged = mergeSpecs(llmSpec, detSpec, trace, { unlocked: new Set(violationTargetIds(feedback)) });
  const unlockedTimeline = merged.kinetics.find((timeline) => timeline.id === 'tl_q0.1.0')!;
  assert.equal(unlockedTimeline.tracks[0]?.property, 'clipPath', 'unlocked target keeps the LLM-corrected kinetics');
  const lockedTimeline = merged.kinetics.find((timeline) => timeline.id === 'tl_q0.2')!;
  assert.equal(lockedTimeline.tracks[0]?.pivots[0]?.value, 0, 'locked target keeps sensor kinetics (LLM ignored)');

  // … but without the unlock the old saturating behaviour must be preserved.
  const lockedMerge = mergeSpecs(llmSpec, detSpec, trace);
  assert.equal(lockedMerge.kinetics.find((timeline) => timeline.id === 'tl_q0.1.0')?.tracks[0]?.property, 'translateY', 'kinetics stay sensor-locked without a violation flag');

  console.log('  ✓ Test 6: diagnostic feedback converts to a critique prompt and opens kinetics only for violated targets');
}

// -------------------------------------------------------------
// Test 7 (P5): the critique loop only consumes valid, observed measurements
// -------------------------------------------------------------
{
  type Report = import('../eval/metrics-v3.js').EvaluationReportV3;
  const violation = (type: string, target: string, severity: 'FATAL' | 'HIGH' | 'MEDIUM') =>
    ({ type, target, expected: '', actual: '', diagnosis: type, severity }) as Report['topological_evaluation']['violations'][number];
  const base = (overrides: Partial<Report>): Report => ({
    fidelity_score: 0.7,
    verdict: 'FAIL',
    topological_evaluation: {
      epr: 0.8, total_edges: 10, preserved_edges: 8, broken_count: 2,
      violations: [violation('ALIGNMENT_INVERSION', 'h1#q0.1', 'HIGH'), violation('MISSING_SEMANTIC_NODE', 'p#q0.2', 'FATAL')],
    },
    kinematic_evaluation: {
      dtw_cost: 0.5, corridor_exceeded: false,
      violations: [violation('FROZEN_CONTAINER_F6', 'q0.3', 'FATAL')],
      horizontal: { status: 'UNMEASURED', stimulus_coverage: 0, scrollers: [] },
    },
    appearance_evaluation: { color_fidelity: 1, elements_evaluated: 1, violations: [violation('TYPOGRAPHY_MISMATCH', 'h1#q0.1', 'MEDIUM')] },
    evaluation_context: { status: 'VALID', reference: { viewport: [1911, 988] }, candidate: { viewport: [1911, 988] }, fields: [], mismatches: [], unverified: [] },
    observability: {
      textAlign: { evaluated: 10, reference_measured: 10, candidate_measured: 5, coverage: 0.5 },
      missing: [{ id: 'q0.2', tag: 'p', class: 'semantic', cause: 'pruner:display-none' }],
    },
    ...overrides,
  });

  assert.throws(
    () => feedbackFromReport(base({
      verdict: 'INVALID_EVALUATION_CONTEXT',
      evaluation_context: { status: 'INVALID_EVALUATION_CONTEXT', reference: { viewport: [1911, 988] }, candidate: { viewport: [1440, 900] }, fields: [], mismatches: ['viewport.width', 'viewport.height'], unverified: [] },
    })),
    /INVALID_EVALUATION_CONTEXT \(viewport.width, viewport.height\)/,
    'an invalid measurement context must never reach the LLM',
  );
  assert.throws(() => feedbackFromReport(base({ evaluation_context: undefined })), /MISSING_EVALUATION_CONTEXT/, 'pre-P0 reports are refused');

  const gated = feedbackFromReport(base({}));
  assert.deepEqual(gated.violations.map((item) => item.type), ['MISSING_SEMANTIC_NODE', 'TYPOGRAPHY_MISMATCH'],
    'unobserved channels (textAlign 50%, no H-pass) are dropped; FATAL sorts first');
  assert.deepEqual(violationTargetIds(gated), ['q0.2', 'q0.1'], 'only genuinely failing nodes are unlocked');
  assert.ok(gated.violations[0]!.message.includes('candidate: pruner:display-none'), 'the candidate-side cause is carried to the LLM');
  assert.ok(gated.summary?.includes('excluded=2'), 'the summary states how many symptoms were withheld');

  const observed = feedbackFromReport(base({
    kinematic_evaluation: { ...base({}).kinematic_evaluation, horizontal: { status: 'OBSERVED', stimulus_coverage: 1, score: 0, scrollers: [] } },
    observability: { textAlign: { evaluated: 10, reference_measured: 10, candidate_measured: 10, coverage: 1 }, missing: [] },
  }));
  assert.deepEqual(observed.violations.map((item) => item.type), ['MISSING_SEMANTIC_NODE', 'FROZEN_CONTAINER_F6', 'ALIGNMENT_INVERSION', 'TYPOGRAPHY_MISMATCH'],
    'once observed, alignment and F6 violations are forwarded');
  console.log('  ✓ Test 7: critique loop refuses invalid/pre-P0 reports and withholds unobserved-channel symptoms');
}

console.log('\n[test] All generator tests passed successfully!\n');
