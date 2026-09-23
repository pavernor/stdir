import assert from 'node:assert/strict';
import { synthesizeEnvelope, mergeSpecs, normalizeSTDIR } from './generator.js';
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

console.log('\n[test] All generator tests passed successfully!\n');
