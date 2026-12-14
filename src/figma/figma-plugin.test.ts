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
import path from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import type { IRPage } from './types.js';
import { renderHtml } from './preview.js';
import { assembleStoryboard, detectScrollDriven } from './storyboard.js';
import { measureExport } from './measure.js';

console.log('[test] Starting figma-plugin.test.ts...');

const PLUGIN_DIR = path.join(import.meta.dirname, 'plugin-template');
const CODE = readFileSync(path.join(PLUGIN_DIR, 'code.js'), 'utf8');

interface StubNode {
  type: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fills: Array<Record<string, unknown>>;
  strokes: Array<Record<string, unknown>>;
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

function makeStub() {
  const created: StubNode[] = [];
  const messages: Array<Record<string, unknown>> = [];
  const loadedFonts: Array<{ family: string; style: string }> = [];
  const pages: Array<{ name: string; children: StubNode[] }> = [];

  const node = (type: string): StubNode => {
    const n: StubNode = {
      type,
      name: '',
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      fills: [],
      strokes: [],
      visible: true,
      opacity: 1,
      children: [],
      resize(w: number, h: number) {
        n.width = w;
        n.height = h;
      },
      appendChild(child: StubNode) {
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
    createImage: (bytes: Uint8Array) => ({ hash: `hash_${bytes.byteLength}` }),
    loadFontAsync: async (font: { family: string; style: string }) => {
      // Simulate a machine that has Inter only: exercises the substitution path.
      if (font.family !== 'Inter') throw new Error('font not available');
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
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
    }
    if (typeof body === 'string') {
      return { ok: true, status: 200, json: async () => JSON.parse(body), arrayBuffer: async () => new TextEncoder().encode(body).buffer };
    }
    return {
      ok: true,
      status: 200,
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

async function runPlugin(irDoc: IRPage) {
  const stub = makeStub();
  stub.files.set('/ir.json', JSON.stringify(irDoc));
  stub.files.set('/plugin/assets/img_a.png', new Uint8Array([137, 80, 78, 71]));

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

// ── Test 5: the plugin file is self-contained and mentions no forbidden APIs ───
{
  assert.ok(!/createImageAsync/.test(CODE), 'createImageAsync is unsupported by the MCP surface and must not be used');
  assert.ok(!/loadAllPagesAsync/.test(CODE), 'loadAllPagesAsync is forbidden');
  assert.ok(!/figma\.currentPage\s*=/.test(CODE), 'page switching must use setCurrentPageAsync');
  assert.ok(CODE.includes('__STDIR_ORIGIN__'), 'origin placeholder is present for emit.ts to replace');
}

console.log('[test] figma-plugin.test.ts passed');
