/**
 * Runs the generated `plugin/code.js` against a stub of the Figma Plugin API.
 *
 * Why: the plugin is the actual write path into a design file, and Figma cannot be
 * executed headless. Everything else about the converter can be measured in a
 * browser, but the plugin only exists as JavaScript until a human runs it — so this
 * harness executes that exact file in a VM with a recording `figma` stub and asserts
 * what it built. It does not prove Figma renders the result the same way; it does
 * prove the plugin runs, places every layer, and does not throw.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import type { IRPage } from './types.js';
import { writeMcpBundle } from './mcp-emit.js';

console.log('[test] Starting figma-plugin.test.ts...');

const PLUGIN_DIR = path.join(import.meta.dirname, 'plugin-template');
const CODE = readFileSync(path.join(PLUGIN_DIR, 'code.js'), 'utf8');

interface StubNode {
  id: string;
  type: string;
  name: string;
  svgSource?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fills: Array<Record<string, unknown>>;
  strokes: Array<Record<string, unknown>>;
  effects: Array<Record<string, unknown>>;
  visible: boolean;
  opacity: number;
  characters?: string;
  fontSize?: number;
  fontName?: { family: string; style: string };
  lineHeight?: { unit: string; value: number };
  letterSpacing?: { unit: string; value: number };
  textCase?: string;
  textAlignHorizontal?: string;
  textAutoResize?: string;
  clipsContent?: boolean;
  cornerRadius?: number;
  strokeWeight?: number;
  strokeAlign?: string;
  blendMode?: string;
  children: StubNode[];
  resize(w: number, h: number): void;
  appendChild(child: StubNode): StubNode;
}

function makeStub(availableFonts?: Array<{ family: string; style: string }>) {
  const created: StubNode[] = [];
  const messages: Array<Record<string, unknown>> = [];
  const loadedFonts: Array<{ family: string; style: string }> = [];
  const pages: Array<{ name: string; children: StubNode[] }> = [];
  const installedSet = availableFonts
    ? new Set(availableFonts.map((f) => `${f.family}::${f.style}`))
    : null;

  let nextId = 1;
  const node = (type: string): StubNode => {
    let autoResize: string | undefined;
    const n: StubNode = {
      id: `1:${nextId++}`,
      type,
      name: '',
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      fills: [],
      strokes: [],
      effects: [],
      visible: true,
      opacity: 1,
      children: [],
      get textAutoResize() {
        return autoResize;
      },
      set textAutoResize(mode: string | undefined) {
        autoResize = mode;
        // Simulate Figma expanding width to natural single-line advance when
        // switched to WIDTH_AND_HEIGHT (used by the nowrap substitution guard).
        if (type === 'TEXT' && mode === 'WIDTH_AND_HEIGHT' && n.characters) {
          const natural = Math.ceil(n.characters.length * (n.fontSize ?? 14) * 0.6);
          if (natural > n.width) n.width = natural;
        }
      },
      resize(w: number, h: number) {
        n.width = w;
        n.height = h;
      },
      appendChild(child: StubNode) {
        // Figma only allows children on frames/pages/groups. Allowing appendChild on
        // RECTANGLE/TEXT is what let a real crash (a container reparented under a
        // Rectangle) pass the earlier version of this harness.
        if (n.type !== 'FRAME') {
          throw new TypeError(`${n.type} nodes cannot have children (appendChild is not a function)`);
        }
        n.children.push(child);
        return child;
      },
    };
    created.push(n);
    return n;
  };

  const currentPage = {
    name: 'Page 1',
    children: [] as StubNode[],
    appendChild(child: StubNode) {
      currentPage.children.push(child);
      return child;
    },
  };
  pages.push(currentPage as unknown as { name: string; children: StubNode[] });

  const figma = {
    showUI: () => undefined,
    ui: {
      onmessage: null as null | ((msg: Record<string, unknown>) => Promise<void>),
      postMessage: (msg: Record<string, unknown>) => messages.push(msg),
    },
    root: { children: pages as unknown as StubNode[] },
    currentPage,
    setCurrentPageAsync: async (page: { name: string }) => {
      void page;
    },
    createPage: () => {
      const page = {
        name: 'Page 1',
        children: [] as StubNode[],
        appendChild(child: StubNode) {
          page.children.push(child);
          return child;
        },
      };
      pages.push(page as unknown as { name: string; children: StubNode[] });
      return page;
    },
    createFrame: () => node('FRAME'),
    createRectangle: () => node('RECTANGLE'),
    createText: () => node('TEXT'),
    createNodeFromSvg: (markup: string) => {
      if (!/<svg[\s>]/i.test(markup)) throw new Error('Invalid SVG');
      const f = node('FRAME');
      f.svgSource = markup;
      const w = /width=["']([\d.]+)/.exec(markup);
      const h = /height=["']([\d.]+)/.exec(markup);
      f.width = w ? Number(w[1]) : 24;
      f.height = h ? Number(h[1]) : 24;
      return f;
    },
    createImage: (bytes: Uint8Array) => {
      // Figma rejects anything that is not PNG/JPEG/GIF, including SVG and WebP.
      const b = Buffer.from(bytes);
      const isPng = b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG';
      const isJpeg = b[0] === 0xff && b[1] === 0xd8;
      const isGif = b.toString('ascii', 0, 3) === 'GIF';
      if (!isPng && !isJpeg && !isGif) {
        throw new Error('Image type is unsupported');
      }
      return { hash: `hash_${bytes.byteLength}` };
    },
    listAvailableFontsAsync: async () =>
      (availableFonts ?? [
        { family: 'Inter', style: 'Regular' },
        { family: 'Inter', style: 'Medium' },
        { family: 'Inter', style: 'Bold' },
      ]).map((fontName) => ({ fontName })),
    loadFontAsync: async (font: { family: string; style: string }) => {
      if (installedSet) {
        if (!installedSet.has(`${font.family}::${font.style}`)) throw new Error('font not available');
      } else if (font.family !== 'Inter') {
        // Default stub simulates a machine that has Inter only: exercises the substitution path.
        throw new Error('font not available');
      }
      loadedFonts.push(font);
    },
    viewport: { scrollAndZoomIntoView: () => undefined },
  };

  // The plugin refetches nothing beyond ir.json + assets.
  const files = new Map<string, string | Uint8Array>();
  const fetchStub = async (url: string) => {
    const key = String(url).replace(/^https?:\/\/[^/]+/, '');
    const body = files.get(key);
    if (body === undefined) {
      return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
    }
    if (typeof body === 'string') {
      return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body), arrayBuffer: async () => new TextEncoder().encode(body).buffer };
    }
    return {
      ok: true,
      status: 200,
      text: async () => new TextDecoder().decode(body),
      json: async () => JSON.parse(new TextDecoder().decode(body)),
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  };

  return { figma, messages, created, loadedFonts, files, fetchStub, pages };
}

function ir(overrides: Partial<IRPage> = {}): IRPage {
  return {
    version: 'stdir-figma/0.1',
    meta: {
      title: 'Harness',
      url: 'https://example.test/',
      viewport: [1440, 900],
      documentHeight: 900,
      geometrySource: 'measured-render',
      measuredNodes: 5,
      totalNodes: 5,
      generatedAt: '2026-01-01T00:00:00.000Z',
    },
    page: { name: 'ST-DIR reconstruction', width: 1440, height: 900, background: '#ffffff' },
    fonts: [{ family: 'Kapten', style: 'Regular', weight: 400 }],
    assets: { 'img_a.png': { file: 'img_a.png', bytes: 4, width: 10, height: 10, source: 'x' } },
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 1440, h: 900, fills: [{ type: 'solid', color: '#101010' }] },
      { id: 'txt', parent: 0, kind: 'text', name: 'txt', x: 100, y: 200, w: 300, h: 40, text: { characters: 'Hello', fontFamily: 'Kapten', fontStyle: 'Regular', fontSize: 32, lineHeightPx: 40, letterSpacingPx: 1, align: 'LEFT', color: '#ff0000', width: 300, height: 40 } },
      { id: 'pic', parent: 0, kind: 'image', name: 'pic', x: 10, y: 20, w: 200, h: 100, image: { asset: 'img_a.png', scaleMode: 'FILL' } },
      { id: 'box', parent: 0, kind: 'frame', name: 'box', x: 50, y: 60, w: 120, h: 80, clipsContent: true, cornerRadius: 8, strokes: [{ color: '#00ff00', weight: 2 }] },
      { id: 'hidden', parent: 0, kind: 'rect', name: 'hidden', x: 0, y: 0, w: 5, h: 5, visible: false },
    ],
    stats: { frames: 2, texts: 1, images: 1, svgs: 0, rects: 1, hidden: 1, annotated: 0 },
    ...overrides,
  };
}

async function runPlugin(
  irDoc: IRPage,
  availableFonts?: Array<{ family: string; style: string }>,
  extraFiles?: Record<string, string | Uint8Array>,
) {
  const stub = makeStub(availableFonts);
  stub.files.set('/ir.json', JSON.stringify(irDoc));
  // A real 1x1 PNG: the strict createImage stub validates magic bytes.
  const PNG_1X1 = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  stub.files.set('/plugin/assets/img_a.png', PNG_1X1);
  if (extraFiles) {
    for (const [k, v] of Object.entries(extraFiles)) stub.files.set(k, v);
  }

  // emit.ts substitutes the dev-server origin before writing the plugin; mirror that
  // here so the harness executes the same bytes a designer would load.
  const code = CODE.replaceAll('__STDIR_ORIGIN__', 'http://localhost:4177');
  const context = vm.createContext({
    figma: stub.figma,
    fetch: stub.fetchStub,
    __html__: '<html></html>',
    console,
    setTimeout,
    Uint8Array,
    TextDecoder,
    TextEncoder,
    ArrayBuffer,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Object,
    Error,
  });
  new vm.Script(code, { filename: 'plugin/code.js' }).runInContext(context);
  assert.ok(stub.figma.ui.onmessage, 'plugin registers a ui.onmessage handler');
  await stub.figma.ui.onmessage!({ type: 'import' });
  return stub;
}

// ── Test 1: every layer is created, named and positioned relative to its parent ──
{
  const stub = await runPlugin(ir());
  const done = stub.messages.find((m) => m.type === 'done');
  assert.ok(done, 'plugin reports completion');
  assert.equal(done!.total, 5, 'all IR nodes are attempted');

  const frames = stub.created.filter((n) => n.type === 'FRAME');
  const rects = stub.created.filter((n) => n.type === 'RECTANGLE');
  const texts = stub.created.filter((n) => n.type === 'TEXT');

  // Frames: root, the `box` frame, plus empty structural layers (a `rect` node with
  // no paint is created as a frame so it can still hold children).
  assert.equal(frames.length, 3, 'root + box + one structural frame');
  assert.equal(rects.length, 2, 'image and the hidden rect become rectangles');
  assert.equal(texts.length, 1, 'one text node');

  const root = frames[0]!;
  assert.equal(root.width, 1440);
  assert.equal(root.height, 900);
  assert.equal(root.fills[0]?.type, 'SOLID');

  const text = texts[0]!;
  assert.equal(text.characters, 'Hello');
  assert.equal(text.fontSize, 32);
  // Objects built inside the VM have a different prototype realm, so compare values.
  assert.equal(text.lineHeight?.unit, 'PIXELS');
  assert.equal(text.lineHeight?.value, 40);
  assert.equal(text.letterSpacing?.unit, 'PIXELS');
  assert.equal(text.letterSpacing?.value, 1);
  assert.equal(text.textAutoResize, 'NONE');
  // Parent-relative: the text sits at (100, 200) inside a root at (0, 0).
  assert.equal(text.x, 100);
  assert.equal(text.y, 200);
  assert.equal(text.visible, true);

  const hidden = rects.find((r) => r.name === 'hidden');
  assert.equal(hidden?.visible, false, 'hidden node stays hidden');

  const box = frames.find((f) => f.name === 'box');
  assert.equal(box?.clipsContent, true);
  assert.equal(box?.cornerRadius, 8);
  assert.equal(box?.strokes[0]?.type, 'SOLID');
  assert.equal(box?.strokeAlign, 'INSIDE');
}

// ── Test 2: a missing font is substituted and reported, never silently kept ─────
{
  const stub = await runPlugin(ir());
  const done = stub.messages.find((m) => m.type === 'done');
  const report = (done!.report as string[]) ?? [];
  assert.ok(
    report.some((line) => line.includes('Kapten') && line.includes('substituted')),
    `font substitution is reported, got: ${JSON.stringify(report)}`,
  );
  assert.ok(stub.loadedFonts.some((f) => f.family === 'Inter'), 'falls back to Inter');
}

// ── Test 3: a missing asset is reported instead of throwing ────────────────────
{
  const doc = ir();
  doc.assets = {}; // asset declared on the node but absent from the bundle
  const stub = await runPlugin(doc);
  const done = stub.messages.find((m) => m.type === 'done');
  const report = (done!.report as string[]) ?? [];
  assert.ok(
    report.some((line) => line.includes('img_a.png') && line.includes('missing')),
    `missing asset is reported, got: ${JSON.stringify(report)}`,
  );
  assert.ok(done, 'import still completes');
}

// ── Test 4: a node with a dangling parent is attached to the page frame ────────
{
  const doc = ir();
  doc.nodes = [
    { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 100, h: 100 },
    { id: 'orphan', parent: 99, kind: 'rect', name: 'orphan', x: 10, y: 10, w: 5, h: 5 },
  ];
  const stub = await runPlugin(doc);
  const done = stub.messages.find((m) => m.type === 'done');
  const report = (done!.report as string[]) ?? [];
  assert.ok(
    report.some((line) => line.includes('orphan') && line.includes('parent missing')),
    `dangling parent is reported, got: ${JSON.stringify(report)}`,
  );
}

// ── Test 4b: an image node with children must not crash (Rectangle node) ─────
{
  // raw-sondaven had elem_117 (a div with 5 children) turned into kind:'image';
  // the plugin built a Rectangle and every child appendChild threw. The IR builder
  // now refuses to turn a node with children into an image, and the plugin must
  // also never do it even if a stale IR says so.
  const doc = ir();
  doc.assets = {};
  doc.nodes = [
    { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 100, h: 100 },
    { id: 'host', parent: 0, kind: 'image', name: 'host', x: 0, y: 0, w: 50, h: 50, image: { asset: 'missing.png', scaleMode: 'FILL' } },
    { id: 'child', parent: 1, kind: 'rect', name: 'child', x: 5, y: 5, w: 10, h: 10 },
  ];
  const stub = await runPlugin(doc);
  const done = stub.messages.find((m) => m.type === 'done');
  assert.ok(done, 'import completes even with a hostile IR');
  const report = (done!.report as string[]) ?? [];
  // The child must not fail: either the host stayed a frame or the child was
  // re-attached. A thrown appendChild would surface here.
  assert.ok(
    !report.some((line) => line.includes('child') && line.includes('cannot have children')),
    `no child-attachment crash expected, got: ${JSON.stringify(report)}`,
  );
}

// ── Test 5: the plugin file is self-contained and mentions no forbidden APIs ───
{
  assert.ok(!/createImageAsync/.test(CODE), 'createImageAsync is unsupported by the MCP surface and must not be used');
  assert.ok(!/loadAllPagesAsync/.test(CODE), 'loadAllPagesAsync is forbidden');
  assert.ok(!/figma\.currentPage\s*=/.test(CODE), 'page switching must use setCurrentPageAsync');
  assert.ok(CODE.includes('__STDIR_ORIGIN__'), 'origin placeholder is present for emit.ts to replace');
}

// ── Test 6: nowrap widening compensates x for CENTER/RIGHT and keeps text opacity ─
{
  const doc = ir({
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 500, h: 200 },
      // 10 chars × 20px × 0.6 = 120px natural width vs 100px measured -> delta = +20px.
      { id: 'left', parent: 0, kind: 'text', name: 'left', x: 100, y: 10, w: 100, h: 24, text: { characters: '0123456789', fontFamily: 'Inter', fontStyle: 'Regular', fontSize: 20, lineHeightPx: 24, letterSpacingPx: 0, align: 'LEFT', color: '#ffffff', opacity: 0.4, width: 100, height: 24, nowrap: true } },
      { id: 'center', parent: 0, kind: 'text', name: 'center', x: 100, y: 50, w: 100, h: 24, text: { characters: '0123456789', fontFamily: 'Inter', fontStyle: 'Regular', fontSize: 20, lineHeightPx: 24, letterSpacingPx: 0, align: 'CENTER', color: '#ffffff', width: 100, height: 24, nowrap: true } },
      { id: 'right', parent: 0, kind: 'text', name: 'right', x: 100, y: 90, w: 100, h: 24, text: { characters: '0123456789', fontFamily: 'Inter', fontStyle: 'Regular', fontSize: 20, lineHeightPx: 24, letterSpacingPx: 0, align: 'RIGHT', color: '#ffffff', width: 100, height: 24, nowrap: true } },
    ],
  });
  const stub = await runPlugin(doc);
  const left = stub.created.find((n) => n.name === 'left')!;
  const center = stub.created.find((n) => n.name === 'center')!;
  const right = stub.created.find((n) => n.name === 'right')!;
  assert.equal(left.width, 120);
  assert.equal(left.x, 100, 'LEFT-aligned widened box keeps left edge anchored');
  assert.equal(left.fills[0]?.opacity, 0.4, 'text opacity propagates to Figma fill paint');
  assert.equal(center.width, 120);
  assert.equal(center.x, 90, 'CENTER-aligned widened box grows symmetrically (-delta/2)');
  assert.equal(right.width, 120);
  assert.equal(right.x, 80, 'RIGHT-aligned widened box keeps right edge anchored (-delta)');
}

// ── Test 7: OpenType figmaFamily + listAvailableFontsAsync fuzzy resolution ────
{
  const installed = [
    { family: 'PP Neue Montreal SemiBold', style: 'Regular' },
    { family: 'Season Sans', style: 'Medium' },
    { family: 'Inter', style: 'Regular' },
    { family: 'Inter', style: 'Medium' },
  ];
  const doc = ir({
    fonts: [
      // Exact OpenType match (CSS NeueMontreal Bold -> installed PP Neue Montreal SemiBold Regular)
      { family: 'NeueMontreal', style: 'Bold', weight: 700, figmaFamily: 'PP Neue Montreal SemiBold', figmaStyle: 'Regular' },
      // Fuzzy match without figmaFamily (CSS Seasonsans -> installed Season Sans)
      { family: 'Seasonsans', style: 'Medium', weight: 500 },
      // Variable font falling back to built-in Inter with exact weight style (Medium)
      { family: 'Inter-Variable', style: 'Medium', weight: 500, figmaFamily: 'Inter Variable', figmaStyle: 'Medium', variable: true },
      // Genuinely missing font: must substitute Inter and report both OpenType and CSS names
      { family: 'HWCigars', style: 'Regular', weight: 400, figmaFamily: 'HW Cigars', figmaStyle: 'Regular' },
    ],
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 500, h: 200 },
      { id: 't1', parent: 0, kind: 'text', name: 't1', x: 10, y: 10, w: 100, h: 20, text: { characters: 'A', fontFamily: 'NeueMontreal', fontStyle: 'Bold', fontSize: 16, lineHeightPx: 20, letterSpacingPx: 0, align: 'LEFT', color: '#000000', width: 100, height: 20 } },
      { id: 't2', parent: 0, kind: 'text', name: 't2', x: 10, y: 40, w: 100, h: 20, text: { characters: 'B', fontFamily: 'Seasonsans', fontStyle: 'Medium', fontSize: 16, lineHeightPx: 20, letterSpacingPx: 0, align: 'LEFT', color: '#000000', width: 100, height: 20 } },
      { id: 't3', parent: 0, kind: 'text', name: 't3', x: 10, y: 70, w: 100, h: 20, text: { characters: 'C', fontFamily: 'Inter-Variable', fontStyle: 'Medium', fontSize: 16, lineHeightPx: 20, letterSpacingPx: 0, align: 'LEFT', color: '#000000', width: 100, height: 20 } },
      { id: 't4', parent: 0, kind: 'text', name: 't4', x: 10, y: 100, w: 100, h: 20, text: { characters: 'D', fontFamily: 'HWCigars', fontStyle: 'Regular', fontSize: 16, lineHeightPx: 20, letterSpacingPx: 0, align: 'LEFT', color: '#000000', width: 100, height: 20 } },
    ],
  });
  const stub = await runPlugin(doc, installed);
  const byName = new Map(stub.created.map((n) => [n.name, n]));
  // Objects built inside the VM have a different Object.prototype realm; copy to host objects.
  const fontOf = (id: string) => ({ family: byName.get(id)?.fontName?.family, style: byName.get(id)?.fontName?.style });
  assert.deepEqual(fontOf('t1'), { family: 'PP Neue Montreal SemiBold', style: 'Regular' });
  assert.deepEqual(fontOf('t2'), { family: 'Season Sans', style: 'Medium' });
  assert.deepEqual(fontOf('t3'), { family: 'Inter', style: 'Medium' });
  assert.deepEqual(fontOf('t4'), { family: 'Inter', style: 'Regular' });

  const done = stub.messages.find((m) => m.type === 'done');
  const report = (done!.report as string[]) ?? [];
  assert.equal(report.length, 1, `only truly missing HWCigars should report substitution, got: ${JSON.stringify(report)}`);
  assert.ok(report[0]!.includes('HW Cigars') && report[0]!.includes('HWCigars'), 'report names both OpenType and CSS family');
}

// ── Test 8: plugin imports native SVG assets via figma.createNodeFromSvg ───────
{
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><path d="M0 0h18v18H0z" fill="#fff"/></svg>';
  const doc = ir({
    assets: {
      'logo.svg': { file: 'logo.svg', bytes: svg.length, width: 18, height: 18, source: 'inline', kind: 'svg' },
    },
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 400, h: 200 },
      { id: 'logo', parent: 0, kind: 'image', name: 'logo', x: 12, y: 16, w: 36, h: 36, image: { asset: 'logo.svg', scaleMode: 'FIT' } },
    ],
  });
  const stub = await runPlugin(doc, undefined, { '/plugin/assets/logo.svg': svg });
  const logoNode = stub.created.find((n) => n.name === 'logo');
  assert.ok(logoNode, 'native SVG node is created');
  assert.equal(logoNode!.type, 'FRAME', 'createNodeFromSvg produces a vector frame, not a raster rectangle');
  assert.ok(logoNode!.svgSource?.includes('<path'), 'SVG markup passed to createNodeFromSvg');
  assert.equal(logoNode!.width, 36);
  assert.equal(logoNode!.height, 36);
}

// ── Test 9: hybrid MCP emitter generates valid use_figma scripts & upload plan ─
{
  const tmpOut = path.join(os.tmpdir(), `stdir-mcp-test-${Date.now()}`);
  const assetsDir = path.join(tmpOut, 'plugin', 'assets');
  await fs.mkdir(assetsDir, { recursive: true });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" fill="#fff"/></svg>';
  await fs.writeFile(path.join(assetsDir, 'badge.svg'), svg, 'utf8');
  await fs.writeFile(path.join(assetsDir, 'hero.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));

  const doc = ir({
    fonts: [{ family: 'Inter', style: 'Regular', weight: 400 }],
    assets: {
      'badge.svg': { file: 'badge.svg', bytes: svg.length, width: 20, height: 20, source: 'inline', kind: 'svg', sha256: 'svg1' },
      'hero.jpg': { file: 'hero.jpg', bytes: 6, width: 1440, height: 900, source: 'hero', kind: 'raster', sha256: 'jpg1' },
    },
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 1440, h: 900 },
      { id: 'hero', parent: 0, kind: 'image', name: 'hero', x: 0, y: 0, w: 1440, h: 900, image: { asset: 'hero.jpg', scaleMode: 'FILL' } },
      { id: 'badge', parent: 0, kind: 'image', name: 'badge', x: 20, y: 20, w: 20, h: 20, image: { asset: 'badge.svg', scaleMode: 'FIT' } },
      { id: 'title', parent: 0, kind: 'text', name: 'title', x: 50, y: 20, w: 120, h: 24, text: { characters: 'MCP OK', fontFamily: 'Inter', fontStyle: 'Regular', fontSize: 16, lineHeightPx: 24, letterSpacingPx: 0, align: 'LEFT', color: '#ffffff', width: 120, height: 24, nowrap: true } },
    ],
  });

  const summary = await writeMcpBundle({ outDir: tmpOut, ir: doc, assetsDir });
  assert.equal(summary.panels, 1);
  assert.equal(summary.uniqueRasterFiles, 1, 'only hero.jpg goes into upload_assets; badge.svg is inlined');
  assert.equal(summary.nativeSvgVectors, 1);

  const script = await fs.readFile(path.join(tmpOut, 'mcp', 'panel-0.use_figma.js'), 'utf8');
  assert.ok(!/createImageAsync/.test(script), 'use_figma script must never call createImageAsync');
  assert.ok(!/loadAllPagesAsync/.test(script), 'use_figma script must never call loadAllPagesAsync');
  assert.ok(!/figma\.currentPage\s*=/.test(script), 'use_figma script must use setCurrentPageAsync');

  const stub = makeStub([{ family: 'Inter', style: 'Regular' }]);
  const wrapped = `(async () => { ${script} })()`;
  const context = vm.createContext({
    figma: stub.figma,
    __STDIR_ASSET_HASHES__: { 'hero.jpg': 'hash_uploaded_hero' },
    console,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Object,
    Error,
  });
  const result = (await new vm.Script(wrapped, { filename: 'mcp/panel-0.use_figma.js' }).runInContext(context)) as {
    ok: boolean;
    frameId: string;
    layers: number;
    vectors: number;
    images: number;
    texts: number;
    missingHashes: string[];
  };
  assert.equal(result.ok, true);
  assert.ok(result.frameId, 'returns frameId for immediate get_screenshot verification');
  assert.equal(result.layers, 4);
  assert.equal(result.vectors, 1, 'badge.svg created as native vector');
  assert.equal(result.images, 1, 'hero.jpg placed via upload_assets hash');
  assert.equal(result.texts, 1);
  assert.equal(result.missingHashes.length, 0);
  const heroNode = stub.created.find((n) => n.name === 'hero');
  assert.equal(heroNode?.fills[0]?.imageHash, 'hash_uploaded_hero');
}

// ── Test 10: gradient-linear fills and drop/inner shadow effects in plugin & MCP ─
{
  const doc = ir({
    fonts: [{ family: 'Inter', style: 'Regular', weight: 400 }],
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 500, h: 400 },
      {
        id: 'card',
        parent: 0,
        kind: 'frame',
        name: 'card',
        x: 20,
        y: 20,
        w: 300,
        h: 200,
        fills: [
          {
            type: 'gradient-linear',
            angleDeg: 180,
            stops: [
              { position: 0, color: '#033030' },
              { position: 1, color: '#548b94', opacity: 0.8 },
            ],
          },
        ],
        effects: [
          { type: 'DROP_SHADOW', color: '#000000', opacity: 0.2, offsetX: 0, offsetY: 6, radius: 12, spread: 0 },
          { type: 'INNER_SHADOW', color: '#ffffff', opacity: 0.5, offsetX: 0, offsetY: 0, radius: 0, spread: 1 },
        ],
      },
    ],
  });
  const stub = await runPlugin(doc, [{ family: 'Inter', style: 'Regular' }]);
  const card = stub.created.find((n) => n.name === 'card')!;
  assert.equal(card.fills[0]?.type, 'GRADIENT_LINEAR');
  const stops = card.fills[0]?.gradientStops as Array<{ position: number; color: { a: number } }>;
  assert.equal(stops.length, 2);
  assert.equal(stops[1]?.color.a, 0.8);
  assert.equal(card.effects.length, 2);
  assert.equal(card.effects[0]?.type, 'DROP_SHADOW');
  assert.equal(card.effects[1]?.type, 'INNER_SHADOW');
}

console.log('[test] figma-plugin.test.ts passed');
