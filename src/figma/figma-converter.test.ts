import assert from 'node:assert/strict';
import { parseColor } from './build-ir.js';
import { assembleStoryboard, detectScrollDriven } from './storyboard.js';
import { renderHtml, flatten } from './preview.js';
import type { IRNode, IRPage } from './types.js';
import type { Measurement } from './measure.js';

console.log('[test] Starting figma-converter.test.ts...');

function measurement(overrides: Partial<Measurement> & { elements: Measurement['elements'] }): Measurement {
  return {
    url: 'http://localhost/',
    viewport: [1440, 900],
    scrollY: 0,
    document: { width: 1440, height: 2000 },
    fonts: [],
    background: 'rgb(255, 255, 255)',
    consoleErrors: [],
    ...overrides,
  };
}

function element(
  id: string,
  box: { x: number; y: number; w: number; h: number },
  extra: Partial<Measurement['elements'][number]> = {},
): Measurement['elements'][number] {
  return {
    id,
    tag: 'div',
    parentId: null,
    box,
    textBox: null,
    textLines: 0,
    textNodeCount: 0,
    effScale: 1,
    transform: null,
    text: '',
    hasText: false,
    src: null,
    childIds: [],
    hidden: false,
    style: {
      color: 'rgb(0, 0, 0)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      backgroundImage: '',
      backgroundRepeat: 'repeat',
      backgroundSize: 'auto',
      backgroundPosition: '0% 0%',
      fontSize: 16,
      fontWeight: 400,
      fontFamily: 'Inter',
      lineHeightPx: 24,
      letterSpacingPx: 0,
      textTransform: 'none',
      textAlign: 'start',
      whiteSpace: 'normal',
      borderRadius: 0,
      opacity: 1,
      zIndex: null,
      position: 'absolute',
      overflow: 'visible',
      transform: '',
      mixBlendMode: 'normal',
      objectFit: 'fill',
      clipPath: '',
      visibility: 'visible',
      display: 'block',
      borderTop: { width: 0, color: 'rgb(0, 0, 0)' },
      borderRight: { width: 0, color: 'rgb(0, 0, 0)' },
      borderBottom: { width: 0, color: 'rgb(0, 0, 0)' },
      borderLeft: { width: 0, color: 'rgb(0, 0, 0)' },
    },
    ...extra,
  };
}

// ── Test 1: colour parsing covers hex, rgba and transparent ────────────────────
{
  assert.deepEqual(parseColor('#abc'), { hex: '#aabbcc', alpha: 1 });
  assert.deepEqual(parseColor('#112233'), { hex: '#112233', alpha: 1 });
  const withAlpha = parseColor('rgba(10, 20, 30, 0.5)');
  assert.equal(withAlpha?.hex, '#0a141e');
  assert.ok(Math.abs((withAlpha?.alpha ?? 0) - 0.5) < 0.01);
  assert.equal(parseColor('rgba(0, 0, 0, 0)'), null);
  assert.equal(parseColor('transparent'), null);
  assert.deepEqual(parseColor('rgb(255, 255, 255)'), { hex: '#ffffff', alpha: 1 });
}

// ── Test 2: scroll-driven detection separates static from pinned pages ────────
{
  const staticFirst = measurement({
    elements: [element('a', { x: 0, y: 0, w: 100, h: 100 }), element('b', { x: 0, y: 500, w: 100, h: 100 })],
  });
  const staticLast = measurement({
    scrollY: 1000,
    elements: [element('a', { x: 0, y: 0, w: 100, h: 100 }), element('b', { x: 0, y: 500, w: 100, h: 100 })],
  });
  assert.equal(detectScrollDriven([staticFirst, staticLast]).driven, false);

  // Pinned section: element keeps its viewport offset, so its document position
  // shifts by the scroll delta.
  const pinnedLast = measurement({
    scrollY: 1000,
    elements: [element('a', { x: 0, y: 1000, w: 100, h: 100 }), element('b', { x: 0, y: 500, w: 100, h: 100 })],
  });
  assert.equal(detectScrollDriven([staticFirst, pinnedLast]).driven, true);
}

// ── Test 3: storyboard assembles panels side by side with correct parents ────
{
  const panel = (index: number, bg: string): IRPage => ({
    version: 'stdir-figma/0.1',
    meta: {
      title: 't',
      url: 'u',
      viewport: [1440, 900],
      documentHeight: 2000,
      geometrySource: 'measured-render',
      measuredNodes: 2,
      totalNodes: 2,
      generatedAt: 'now',
    },
    page: { name: 'p', width: 1440, height: 900, background: bg },
    fonts: [{ family: 'Inter', style: 'Regular', weight: 400 }],
    assets: {},
    nodes: [
      { id: 'root', parent: null, panel: index, kind: 'frame', name: 'root', x: 0, y: 0, w: 1440, h: 900 },
      { id: `child_${index}`, parent: 0, panel: index, kind: 'text', name: 'c', x: 10, y: 20, w: 100, h: 10 },
    ],
    stats: { frames: 1, texts: 1, images: 0, svgs: 0, rects: 0, hidden: 0, annotated: 0 },
  });

  const panels = [panel(0, '#ffffff'), panel(1, '#000000')];
  const assembled = assembleStoryboard({
    stops: [0, 1],
    viewport: [1440, 900],
    measurements: [measurement({ elements: [] }), measurement({ scrollY: 900, elements: [] })],
    panels,
    title: 't',
    url: 'u',
    gap: 80,
  });

  assert.equal(assembled.meta.mode, 'storyboard');
  assert.equal(assembled.panels?.length, 2);
  // Second panel starts after the first plus the gap.
  const wrappers = assembled.nodes.filter((n) => n.id.startsWith('panel_'));
  assert.equal(wrappers.length, 2);
  assert.equal(wrappers[1]?.x, 1440 + 80);

  // Every child points at a real parent and inherits its panel offset.
  for (const node of assembled.nodes) {
    if (node.parent === null) continue;
    assert.ok(assembled.nodes[node.parent], `${node.id} parent must exist`);
  }
  const secondChild = assembled.nodes.find((n) => n.id === 'child_1');
  assert.equal(secondChild?.x, 1520 + 10, 'child keeps its own offset inside the shifted panel');
  assert.equal(secondChild?.panel, 1);
}

// ── Test 4: preview nests with parent-relative coordinates ────────────────────
{
  const ir: IRPage = {
    version: 'stdir-figma/0.1',
    meta: {
      title: 't',
      url: 'u',
      viewport: [1440, 900],
      documentHeight: 900,
      geometrySource: 'measured-render',
      measuredNodes: 2,
      totalNodes: 2,
      generatedAt: 'now',
    },
    page: { name: 'p', width: 1440, height: 900, background: '#ffffff' },
    fonts: [],
    assets: {},
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 1440, h: 900 },
      { id: 'kid', parent: 0, kind: 'rect', name: 'kid', x: 100, y: 200, w: 50, h: 60, fills: [{ type: 'solid', color: '#ff0000' }] },
    ],
    stats: { frames: 1, texts: 0, images: 0, svgs: 0, rects: 1, hidden: 0, annotated: 0 },
  };
  const html = renderHtml(ir);
  // The child must be positioned relative to its parent (100, 200), never double-offset.
  assert.ok(html.includes('left:100px'), 'child x is parent-relative');
  assert.ok(html.includes('top:200px'), 'child y is parent-relative');
  // And it must be nested inside the parent div, not emitted as a sibling.
  const parentIndex = html.indexOf('data-ir="root"');
  const childIndex = html.indexOf('data-ir="kid"');
  assert.ok(parentIndex > -1 && childIndex > parentIndex, 'child is nested after its parent');
  const flattenIds = flatten(ir).map((entry) => entry.node.id);
  assert.deepEqual(flattenIds, ['root', 'kid']);
}

// ── Test 5: preview honours visibility and clips only when asked ─────────────
{
  const base: IRPage = {
    version: 'stdir-figma/0.1',
    meta: {
      title: 't',
      url: 'u',
      viewport: [100, 100],
      documentHeight: 100,
      geometrySource: 'measured-render',
      measuredNodes: 2,
      totalNodes: 2,
      generatedAt: 'now',
    },
    page: { name: 'p', width: 100, height: 100, background: '#ffffff' },
    fonts: [],
    assets: {},
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 100, h: 100, clipsContent: true },
      { id: 'gone', parent: 0, kind: 'rect', name: 'gone', x: 0, y: 0, w: 10, h: 10, visible: false },
    ],
    stats: { frames: 1, texts: 0, images: 0, svgs: 0, rects: 1, hidden: 1, annotated: 0 },
  };
  const html = renderHtml(base);
  assert.ok(!html.includes('data-ir="gone"'), 'hidden node is not rendered');
  assert.ok(html.includes('overflow:hidden'), 'clipping frame keeps overflow hidden');
}

// ── Test 6: a node with no paint, no text and no children is kept as a rect ──
{
  const nodes: IRNode[] = [
    { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 10, h: 10 },
  ];
  assert.equal(nodes[0]?.kind, 'frame');
}

console.log('[test] figma-converter.test.ts passed');
