import assert from 'node:assert/strict';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { buildSTDIR } from './build-stdir.js';
import { reconcileAndAuditSTDIR } from './invariants.js';
import type { STDIRNode, STDIRSpec } from './types.js';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function makeBaseSpec(children: STDIRNode[]): STDIRSpec {
  return {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#111111' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 64] },
      scaleRange: 4,
    },
    root: {
      id: 'root',
      kind: 'container',
      role: 'section',
      children,
    },
    kinetics: [],
    metadata: {
      title: 'Invariant Test',
      url: 'https://example.com/story/test',
      viewport: [1440, 900],
      totalScrollHeight: 3600,
      renderingParadigm: 'dom',
      layoutMode: 'measured',
      sampledAt: new Date(0).toISOString(),
      generatedBy: 'deterministic',
    },
  };
}

function makeBaseTrace(
  elements: CompactElement[],
  extraMeta: Partial<ProbeOutput['metadata']> = {},
): ProbeOutput {
  return {
    metadata: {
      slug: 'invariant-test',
      title: 'Invariant Test',
      url: 'https://example.com/story/test',
      viewport: [1440, 900],
      totalScrollHeight: 3600,
      scrollSteps: [0, 1350, 2700],
      denseScanCount: 3,
      keyframeCoverage: 1,
      elementCount: elements.length,
      rawDomNodeCount: elements.length,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      consentDismissed: null,
      userAgent: 'test',
      sampledAt: new Date(0).toISOString(),
      ...extraMeta,
    },
    legend: '',
    elements,
    screenshots: [],
  };
}

console.log('STAGE116 — Post-Build Invariants & Reconciliation Engine');

// ── I1: Transparent textFill renderability ──────────────────────────────────
test('I1 strips bare textFill="transparent" without textStroke or backgroundImage', () => {
  const spec = makeBaseSpec([
    {
      id: 'elem_bare',
      tag: 'h2',
      kind: 'leaf',
      role: 'text',
      content: 'HUMAN THINKING',
      visual: { color: '#111111', textFill: 'transparent' },
      children: [],
    },
    {
      id: 'elem_outline',
      tag: 'h2',
      kind: 'leaf',
      role: 'text',
      content: 'OUTLINE',
      visual: { textStroke: '1px #111111', textFill: 'transparent' },
      children: [],
    },
    {
      id: 'elem_gradient',
      tag: 'h2',
      kind: 'leaf',
      role: 'text',
      content: 'GRADIENT',
      visual: { backgroundImage: 'linear-gradient(90deg, #f00, #00f)', textFill: 'transparent' },
      children: [],
    },
  ]);

  const audit = reconcileAndAuditSTDIR(spec);
  assert.equal(spec.root.children[0]!.visual?.textFill, undefined);
  assert.equal(spec.root.children[1]!.visual?.textFill, 'transparent');
  assert.equal(spec.root.children[2]!.visual?.textFill, 'transparent');
  assert.equal(audit.repairs.length, 1);
  assert.equal(audit.repairs[0]!.code, 'I1_TEXT_FILL_RENDERABILITY');
  assert.equal(audit.repairs[0]!.nodeId, 'elem_bare');

  // Idempotency check
  const second = reconcileAndAuditSTDIR(spec);
  assert.equal(second.repairs.length, 0);
});

// ── I2: Hidden canvas integrity ─────────────────────────────────────────────
test('I2 restores visibility="hidden" on hid=1 canvas with zero visible states', () => {
  const trace = makeBaseTrace([
    {
      id: 'elem_hidden_canvas',
      tag: 'canvas',
      d: 1,
      role: 'media',
      rect: [0, 0, 1440, 900],
      hid: 1,
      states: [{ s: 0, y: 0, v: 0 }, { s: 1, y: 0, v: 0 }],
    },
    {
      id: 'elem_visible_canvas',
      tag: 'canvas',
      d: 1,
      role: 'media',
      rect: [0, 0, 1440, 900],
      hid: 1,
      states: [{ s: 0, y: 0, v: 0 }, { s: 0.5, y: 0, v: 1 }],
    },
    {
      id: 'elem_interactive_canvas',
      tag: 'canvas',
      d: 1,
      role: 'media',
      rect: [0, 0, 1440, 900],
      hid: 1,
      states: [{ s: 0, y: 0, v: 0 }],
    },
  ]);

  const spec = makeBaseSpec([
    { id: 'elem_hidden_canvas', tag: 'canvas', kind: 'leaf', role: 'media', visual: {}, children: [] },
    { id: 'elem_visible_canvas', tag: 'canvas', kind: 'leaf', role: 'media', visual: {}, children: [] },
    { id: 'elem_interactive_canvas', tag: 'canvas', kind: 'leaf', role: 'media', visual: {}, children: [] },
  ]);
  spec.interactions = [
    {
      id: 'int_1',
      scopeId: 'root',
      initial: 'closed',
      states: {
        closed: { elem_interactive_canvas: { style: { visibility: 'hidden' }, attributes: {} } },
        open: { elem_interactive_canvas: { style: { visibility: 'visible' }, attributes: {} } },
      },
      transitions: [{ controlId: 'elem_interactive_canvas', from: 'closed', to: 'open', frames: [] }],
    },
  ];

  const audit = reconcileAndAuditSTDIR(spec, trace);
  assert.equal(spec.root.children[0]!.visual?.visibility, 'hidden');
  assert.equal(spec.root.children[1]!.visual?.visibility, undefined);
  assert.equal(spec.root.children[2]!.visual?.visibility, undefined);
  assert.equal(audit.repairs.length, 1);
  assert.equal(audit.repairs[0]!.code, 'I2_HIDDEN_CANVAS_INTEGRITY');
  assert.equal(audit.repairs[0]!.nodeId, 'elem_hidden_canvas');

  // Idempotency
  assert.equal(reconcileAndAuditSTDIR(spec, trace).repairs.length, 0);
});

// ── I3: Fixed element s = 0 pose consistency ────────────────────────────────
test('I3 catches and repairs double-applied static translate on fixed root nodes', () => {
  const trace = makeBaseTrace([
    {
      id: 'elem_double',
      tag: 'div',
      d: 1,
      role: 'container',
      rect: [4, 20, 48, 48],
      style: { pos: 'fixed' },
      states: [{ s: 0, y: 20, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, 4, 20)' }],
    },
    {
      id: 'elem_already_pre',
      tag: 'div',
      d: 1,
      role: 'container',
      rect: [4, 20, 48, 48],
      style: { pos: 'fixed' },
      states: [{ s: 0, y: 20, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, 4, 20)' }],
    },
  ]);

  const spec = makeBaseSpec([
    {
      id: 'elem_double',
      tag: 'div',
      kind: 'container',
      role: 'section',
      layout: { position: 'fixed', inset: 'top-[20px] left-[4px]' },
      visual: { transform: 'matrix(1, 0, 0, 1, 4, 20)' },
      children: [],
    },
    {
      id: 'elem_already_pre',
      tag: 'div',
      kind: 'container',
      role: 'section',
      layout: { position: 'fixed', inset: 'top-[0px] left-[0px]' },
      visual: { transform: 'matrix(1, 0, 0, 1, 4, 20)' },
      children: [],
    },
  ]);

  const audit = reconcileAndAuditSTDIR(spec, trace);
  assert.equal(spec.root.children[0]!.layout?.inset, 'top-[0px] left-[0px]');
  assert.equal(spec.root.children[1]!.layout?.inset, 'top-[0px] left-[0px]');
  assert.equal(audit.repairs.length, 1);
  assert.equal(audit.repairs[0]!.code, 'I3_FIXED_S0_POSE_CONSISTENCY');
  assert.equal(audit.repairs[0]!.nodeId, 'elem_double');

  // Idempotency
  assert.equal(reconcileAndAuditSTDIR(spec, trace).repairs.length, 0);
});

test('I3 respects explicit measuredInset="post-transform" opt-out', () => {
  const trace = makeBaseTrace([
    {
      id: 'elem_optout',
      tag: 'div',
      d: 1,
      role: 'container',
      rect: [4, 20, 48, 48],
      style: { pos: 'fixed' },
      states: [{ s: 0, y: 20, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, 4, 20)' }],
    },
  ]);
  const spec = makeBaseSpec([
    {
      id: 'elem_optout',
      tag: 'div',
      kind: 'container',
      role: 'section',
      layout: { position: 'fixed', inset: 'top-[20px] left-[4px]' },
      visual: { transform: 'matrix(1, 0, 0, 1, 4, 20)' },
      children: [],
    },
  ]);
  const audit = reconcileAndAuditSTDIR(spec, trace, { measuredInset: 'post-transform' });
  assert.equal(spec.root.children[0]!.layout?.inset, 'top-[20px] left-[4px]');
  assert.equal(audit.repairs.length, 0);
});

// ── I4: Authoritative settledGeometry reconciliation for timeTracks ─────────
test('I4 drops one-shot timeTrack contradicting settledGeometry while keeping scroll track', () => {
  const trace = makeBaseTrace(
    [
      { id: 'elem_nav', tag: 'header', d: 1, role: 'container', rect: [0, 0, 1440, 76], states: [] },
      { id: 'elem_hero', tag: 'div', d: 1, role: 'container', rect: [0, 100, 1440, 400], states: [] },
    ],
    {
      settledGeometry: [
        { progress: 0, scrollY: 0, boxes: { elem_nav: { layout: [0, 0, 1440, 76], rendered: [0, 0, 1440, 76] }, elem_hero: { layout: [0, 100, 1440, 400], rendered: [0, 100, 1440, 400] } } },
        { progress: 0.25, scrollY: 675, boxes: { elem_nav: { layout: [0, 0, 1440, 76], rendered: [0, -76, 1440, 76] }, elem_hero: { layout: [0, 100, 1440, 400], rendered: [0, 100, 1440, 400] } } },
        { progress: 0.5, scrollY: 1350, boxes: { elem_nav: { layout: [0, 0, 1440, 76], rendered: [0, 0, 1440, 76] }, elem_hero: { layout: [0, 100, 1440, 400], rendered: [0, 100, 1440, 400] } } },
      ],
    },
  );
  const spec = makeBaseSpec([
    { id: 'elem_nav', tag: 'header', kind: 'container', role: 'section', children: [] },
    { id: 'elem_hero', tag: 'div', kind: 'container', role: 'section', children: [] },
  ]);
  spec.kinetics = [
    {
      id: 'tl_elem_nav',
      triggerId: 'elem_nav',
      start: 'top top',
      end: 'bottom top',
      scrub: true,
      tracks: [
        {
          targetId: 'elem_nav',
          property: 'translateY',
          pivots: [
            { progress: 0, value: 0 },
            { progress: 0.25, value: -76 },
            { progress: 0.5, value: 0 },
          ],
        },
      ],
    },
    {
      id: 'tl_elem_hero',
      triggerId: 'elem_hero',
      start: 'top top',
      end: 'bottom top',
      scrub: true,
      tracks: [
        {
          targetId: 'elem_hero',
          property: 'translateY',
          pivots: [
            { progress: 0, value: 40 },
            { progress: 0.25, value: 0 },
          ],
        },
      ],
    },
  ];
  spec.timeTracks = [
    {
      targetId: 'elem_nav',
      property: 'translateY',
      from: 0,
      to: -76,
      durationMs: 300,
      delayMs: 0,
      trigger: { kind: 'scroll', progress: 0.2 },
    },
    {
      targetId: 'elem_hero',
      property: 'translateY',
      from: 40,
      to: 0,
      durationMs: 400,
      delayMs: 0,
      trigger: { kind: 'scroll', progress: 0.1 },
    },
  ];

  const audit = reconcileAndAuditSTDIR(spec, trace);
  assert.equal(spec.timeTracks?.length, 1);
  assert.equal(spec.timeTracks?.[0]!.targetId, 'elem_hero');
  assert.equal(audit.repairs.length, 1);
  assert.equal(audit.repairs[0]!.code, 'I4_SETTLED_TIME_TRACK_CONFLICT');
  assert.equal(audit.repairs[0]!.nodeId, 'elem_nav');

  // Idempotency
  assert.equal(reconcileAndAuditSTDIR(spec, trace).repairs.length, 0);
});

test('I4b drops scroll timeTrack when pre-trigger settledGeometry already moved away from from', () => {
  const trace = makeBaseTrace(
    [
      { id: 'elem_header', tag: 'header', d: 1, role: 'container', rect: [0, 0, 1440, 72], style: { pos: 'fixed' }, states: [] },
    ],
    {
      settledGeometry: [
        { progress: 0, scrollY: 0, boxes: { elem_header: { layout: [0, 0, 1440, 72], rendered: [0, 0, 1440, 72] } } },
        { progress: 0.25, scrollY: 675, boxes: { elem_header: { layout: [0, 0, 1440, 72], rendered: [0, -72, 1440, 72] } } },
        { progress: 0.5, scrollY: 1350, boxes: { elem_header: { layout: [0, 0, 1440, 72], rendered: [0, -72, 1440, 72] } } },
        { progress: 1, scrollY: 2700, boxes: { elem_header: { layout: [0, 0, 1440, 72], rendered: [0, -72, 1440, 72] } } },
      ],
    },
  );
  const spec = makeBaseSpec([
    { id: 'elem_header', tag: 'header', kind: 'container', role: 'section', layout: { position: 'fixed', inset: 'top-[0px] left-[0px]' }, children: [] },
  ]);
  spec.kinetics = [
    {
      id: 'tl_elem_header',
      triggerId: 'elem_header',
      start: 'top top',
      end: 'bottom top',
      scrub: true,
      tracks: [
        { targetId: 'elem_header', property: 'translateY', pivots: [{ progress: 0, value: 0 }, { progress: 0.25, value: -72 }] },
      ],
    },
  ];
  spec.timeTracks = [
    {
      targetId: 'elem_header',
      property: 'translateY',
      from: -1.35,
      to: -72,
      durationMs: 300,
      delayMs: 0,
      trigger: { kind: 'scroll', progress: 0.5 },
    },
  ];
  const audit = reconcileAndAuditSTDIR(spec, trace);
  assert.equal(spec.timeTracks, undefined, 'pre-trigger contradicting timeTrack dropped so scroll track owns s=0.25');
  assert.equal(audit.repairs.length, 1);
  assert.equal(audit.repairs[0]!.code, 'I4_SETTLED_TIME_TRACK_CONFLICT');
  assert.equal(reconcileAndAuditSTDIR(spec, trace).repairs.length, 0);
});

test('I4c drops phantom scroll timeTracks on stationary nodes while keeping genuine scroll slide-ins', () => {
  const trace = makeBaseTrace(
    [
      { id: 'elem_nav', tag: 'nav', d: 1, role: 'container', rect: [0, 0, 1440, 140], style: { pos: 'fixed' }, states: [] },
      { id: 'elem_title', tag: 'div', d: 1, role: 'container', rect: [201, 167, 405, 158], states: [] },
      { id: 'elem_slide', tag: 'div', d: 1, role: 'container', rect: [100, 1240, 400, 200], states: [] },
    ],
    {
      settledGeometry: [
        {
          progress: 0,
          scrollY: 0,
          boxes: {
            elem_nav: { layout: [0, 0, 1440, 140], rendered: [0, 0, 1440, 140] },
            elem_title: { layout: [0, 0, 405, 158], rendered: [201, 167, 405, 158] },
            elem_slide: { layout: [0, 0, 400, 200], rendered: [100, 1240, 400, 200] },
          },
        },
        {
          progress: 0.5,
          scrollY: 1000,
          boxes: {
            elem_nav: { layout: [0, 0, 1440, 140], rendered: [0, 0, 1440, 140] },
            elem_title: { layout: [0, 0, 405, 158], rendered: [201, -833, 405, 158] },
            // Genuine -40px slide-in: docY drops 1240 -> 1200 (rendered 200 + scrollY 1000 = 1200)
            elem_slide: { layout: [0, 0, 400, 200], rendered: [100, 200, 400, 200] },
          },
        },
        {
          progress: 1,
          scrollY: 2000,
          boxes: {
            elem_nav: { layout: [0, 0, 1440, 140], rendered: [0, 0, 1440, 140] },
            elem_title: { layout: [0, 0, 405, 158], rendered: [201, -1833, 405, 158] },
            elem_slide: { layout: [0, 0, 400, 200], rendered: [100, -800, 400, 200] },
          },
        },
      ],
    },
  );
  const spec = makeBaseSpec([
    { id: 'elem_nav', tag: 'nav', kind: 'container', role: 'section', layout: { position: 'fixed', inset: 'top-[0px] left-[0px]' }, children: [] },
    { id: 'elem_title', tag: 'div', kind: 'container', role: 'section', layout: { position: 'absolute', inset: 'left-[201px] top-[167px]' }, children: [] },
    { id: 'elem_slide', tag: 'div', kind: 'container', role: 'section', layout: { position: 'absolute', inset: 'left-[100px] top-[1200px]' }, children: [] },
  ]);
  spec.timeTracks = [
    { targetId: 'elem_nav', property: 'translateY', from: -0.5, to: -140.2, durationMs: 300, delayMs: 0, trigger: { kind: 'scroll', progress: 0.5 } },
    { targetId: 'elem_title', property: 'translateX', from: 47.79, to: 0, durationMs: 400, delayMs: 0, trigger: { kind: 'scroll', progress: 0.5 } },
    { targetId: 'elem_slide', property: 'translateY', from: 40, to: 0, durationMs: 400, delayMs: 0, trigger: { kind: 'scroll', progress: 0.5 } },
  ];
  const audit = reconcileAndAuditSTDIR(spec, trace);
  assert.equal(spec.timeTracks?.length, 1, 'phantom stationary timeTracks dropped; genuine slide-in kept');
  assert.equal(spec.timeTracks?.[0]!.targetId, 'elem_slide');
  assert.equal(audit.repairs.length, 2);
  assert.equal(reconcileAndAuditSTDIR(spec, trace).repairs.length, 0);
});

// ── I5: Bare relative media URL audit ───────────────────────────────────────
test('I5 flags bare relative media URLs while accepting root-relative, absolute, and data URLs', () => {
  const spec = makeBaseSpec([
    {
      id: 'elem_rel',
      tag: 'img',
      kind: 'leaf',
      role: 'media',
      visual: {
        src: 'media/t/mco-02.jpg',
        poster: 'posters/p1.png',
        backgroundImage: 'url("images/bg.webp")',
        canvasFrames: [{ progress: 0, src: 'frames/c0.png' }],
      },
      children: [],
    },
    {
      id: 'elem_ok',
      tag: 'img',
      kind: 'leaf',
      role: 'media',
      visual: {
        src: '/assets/media/abc123_mco-02.jpg',
        poster: 'https://cdn.example.com/p.jpg',
        backgroundImage: 'linear-gradient(90deg, #000, #fff), url(/assets/media/bg.webp)',
        canvasFrames: [{ progress: 0, src: 'data:image/png;base64,AAAA' }],
      },
      children: [],
    },
  ]);

  const audit = reconcileAndAuditSTDIR(spec);
  assert.equal(audit.warnings.length, 4);
  assert.ok(audit.warnings.every((w) => w.code === 'I5_RELATIVE_MEDIA_URL' && w.nodeId === 'elem_rel'));
});

// ── I6: Structural telemetry (duplicateTextNodes & lockedCompensationTracks) ─
test('I6 reports duplicateTextNodes and lockedCompensationTracks in audit', () => {
  const spec = makeBaseSpec([
    {
      id: 'elem_dup_host',
      tag: 'h1',
      kind: 'container',
      role: 'text',
      content: 'LUME',
      children: [
        { id: 'elem_c1', tag: 'span', kind: 'leaf', role: 'text', content: 'LU', children: [] },
        { id: 'elem_c2', tag: 'span', kind: 'leaf', role: 'text', content: 'ME', children: [] },
      ],
    },
    {
      id: 'elem_fixed_comp',
      tag: 'header',
      kind: 'container',
      role: 'section',
      layout: { position: 'fixed', inset: 'top-[0px] left-[0px]' },
      children: [],
    },
  ]);
  spec.kinetics = [
    {
      id: 'tl_fixed_comp',
      triggerId: 'elem_fixed_comp',
      start: 'top top',
      end: 'bottom top',
      scrub: true,
      tracks: [
        {
          targetId: 'elem_fixed_comp',
          property: 'translateY',
          pivots: [
            { progress: 0, value: 0 },
            { progress: 1, value: 2700 },
          ],
        },
      ],
    },
  ];
  const audit = reconcileAndAuditSTDIR(spec);
  assert.deepEqual(audit.duplicateTextNodes, ['elem_dup_host']);
  assert.equal(audit.lockedCompensationTracks.length, 1);
  assert.ok(audit.lockedCompensationTracks[0]!.startsWith('elem_fixed_comp'));
});

// ── I7: Interaction control clickability & z-order (STAGE121) ───────────────
test('I7 strips pointerEvents="none" and elevates low z-order on interaction controls & stacking ancestors', () => {
  const spec = makeBaseSpec([
    {
      id: 'elem_btn_group',
      tag: 'div',
      kind: 'container',
      role: 'section',
      layout: { position: 'absolute', zIndex: 1 },
      children: [
        {
          id: 'elem_radio_ctrl',
          tag: 'input',
          kind: 'leaf',
          role: 'button',
          layout: { position: 'absolute' },
          visual: { opacity: 0, pointerEvents: 'none' },
          children: [],
        },
      ],
    },
    {
      id: 'elem_inert_overlay',
      tag: 'div',
      kind: 'leaf',
      role: 'card',
      layout: { position: 'absolute', zIndex: 10 },
      visual: { opacity: 0, pointerEvents: 'none' },
      children: [],
    },
  ]);
  spec.interactions = [
    {
      id: 'auto-0',
      scopeId: 'elem_btn_group',
      initial: 's0',
      states: {
        s0: { elem_radio_ctrl: { style: { opacity: '0' }, attributes: {} } },
        s1: { elem_radio_ctrl: { style: { opacity: '0' }, attributes: { 'aria-selected': 'true' } } },
      },
      transitions: [{ controlId: 'elem_radio_ctrl', from: 's0', to: 's1', frames: [] }],
    },
  ];

  const audit = reconcileAndAuditSTDIR(spec);
  const group = spec.root.children[0]!;
  const ctrl = group.children[0]!;
  const inert = spec.root.children[1]!;
  assert.equal(ctrl.visual?.pointerEvents, undefined, 'registered interaction control must be clickable');
  assert.equal(ctrl.layout?.zIndex, 20, 'registered interaction control elevated above synthetic z-[10] siblings');
  assert.equal(group.layout?.zIndex, 20, 'low-z stacking ancestor of control elevated above synthetic z-[10] siblings');
  assert.equal(inert.visual?.pointerEvents, 'none', 'inert non-control overlay keeps pointerEvents="none"');
  assert.equal(inert.layout?.zIndex, 10, 'inert sibling zIndex untouched');
  assert.equal(audit.repairs.length, 3);
  assert.ok(audit.repairs.every((r) => r.code === 'I7_INTERACTION_CONTROL_CLICKABILITY'));

  // Idempotency
  assert.equal(reconcileAndAuditSTDIR(spec).repairs.length, 0);
});

// ── Integration: buildSTDIR attaches report.invariants cleanly ──────────────
test('buildSTDIR integrates reconcileAndAuditSTDIR and attaches report.invariants', () => {
  const trace = makeBaseTrace([
    {
      id: 'elem_0',
      tag: 'body',
      d: 0,
      role: 'container',
      rect: [0, 0, 1440, 3600],
      style: { bg: '#ffffff', c: '#111111' },
      states: [],
    },
    {
      id: 'elem_1',
      p: 'elem_0',
      tag: 'h1',
      d: 1,
      role: 'heading',
      text: 'Clean Heading',
      rect: [100, 120, 600, 80],
      style: { fs: 64, fw: 700, c: '#111111', ff: 'Inter' },
      states: [],
    },
  ]);

  const { report } = buildSTDIR(trace);
  assert.ok(report.invariants, 'report.invariants must be populated');
  assert.deepEqual(report.invariants.repairs, []);
  assert.deepEqual(report.invariants.warnings, []);
  assert.deepEqual(report.invariants.duplicateTextNodes, []);
  assert.deepEqual(report.invariants.lockedCompensationTracks, []);
});

console.log(`\nPASS: ${passed} invariant tests`);
