import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildIR, parseBoxShadow, parseColor, parseLinearGradient } from './build-ir.js';
import { isSafeFigmaSvg, sniffFontExtension, sniffImageFormat } from './emit.js';
import { parseOpenTypeMeta, resolveFigmaFontName } from './font-meta.js';
import { buildUploadBatches } from './mcp-emit.js';
import { resolveFigmaShot } from './verify.js';
import { auditFigmaTree, parseFigmaFileKey, type FigmaNode } from './figma-api.js';
import { assembleStoryboard, detectScrollDriven } from './storyboard.js';
import { renderHtml, flatten } from './preview.js';
import type { IRPage } from './types.js';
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
    svgMarkup: null,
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

// ── Test 6: format sniffing ignores lying extensions ────────────────────────
{
  // raw-garonzi1925 ships 48 AVIF files named .jpg; raw-shopify-winter2026 ships
  // WebP named .png. Extension-based detection left them untouched and Figma's
  // createImage rejected every one, so the layers arrived empty.
  const avif = Buffer.concat([
    Buffer.from([0, 0, 0, 0x20]),
    Buffer.from('ftypavif', 'ascii'),
    Buffer.alloc(16),
  ]);
  assert.equal(sniffImageFormat(avif), 'avif');

  const webp = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from('WEBP', 'ascii'),
    Buffer.alloc(8),
  ]);
  assert.equal(sniffImageFormat(webp), 'webp');

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  assert.equal(sniffImageFormat(png), 'png');

  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
  assert.equal(sniffImageFormat(jpeg), 'jpeg');

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(sniffImageFormat(svg), 'svg');
}

// ── Test 7: a real build keeps the DOM parent (no lifting) and marks hidden ──
{
  // Two siblings where the later one is huge and covers the earlier one: lifting
  // would reorder them, which blanked a panel on raw-polpharmabiologics.
  const page = measurement({
    elements: [
      element('root', { x: 0, y: 0, w: 1440, h: 900 }),
      element('bg', { x: 0, y: 0, w: 1440, h: 900 }, { parentId: 'root' }),
      element('hidden', { x: 0, y: 0, w: 100, h: 100 }, { parentId: 'root', hidden: true }),
      element('label', { x: 10, y: 10, w: 80, h: 20 }, { parentId: 'root', text: 'Hi', hasText: true }),
    ],
  });
  (page.elements[3] as { textBox?: unknown }).textBox = { x: 10, y: 10, w: 80, h: 20, lines: 1 };
  const built = await buildIR(page, {
    assetRoots: [],
    assetsOutDir: path.join(os.tmpdir(), `stdir-figma-test-${Date.now()}`),
    title: 't',
    url: '',
  });
  const idx = built.nodes.findIndex((n) => n.id === 'root');
  const bg = built.nodes.find((n) => n.id === 'bg');
  const hidden = built.nodes.find((n) => n.id === 'hidden');
  assert.equal(bg?.parent, idx, 'the DOM parent is kept, not rewritten');
  assert.equal(hidden?.visible, false, 'hidden elements are marked invisible');
}

// ── Test 8: text-with-backdrop wrapper keeps ::text nested inside wrapper ─────
{
  // Buttons/pills split into a wrapper frame (`btn`) and a synthetic text child
  // (`btn::text`). The post-emit parent resolution pass used to look up
  // `parentIndex.get('btn::text')`, miss it, and re-parent the text to `root`.
  const btn = element(
    'btn',
    { x: 100, y: 20, w: 120, h: 34 },
    {
      parentId: 'nav',
      text: 'Start for free',
      hasText: true,
      textBox: { x: 114, y: 27, w: 92, h: 17, lines: 1 },
    },
  );
  btn.style.backgroundColor = 'rgb(255, 255, 255)';
  btn.style.borderRadius = 33554400;
  btn.style.color = 'rgba(0, 0, 0, 0.5)';

  const page = measurement({
    elements: [
      element('root', { x: 0, y: 0, w: 1440, h: 900 }),
      element('nav', { x: 0, y: 0, w: 1440, h: 50 }, { parentId: 'root' }),
      btn,
    ],
  });
  const built = await buildIR(page, {
    assetRoots: [],
    assetsOutDir: path.join(os.tmpdir(), `stdir-figma-wrap-${Date.now()}`),
    title: 't',
    url: '',
  });
  const wrapperIdx = built.nodes.findIndex((n) => n.id === 'btn');
  const wrapper = built.nodes[wrapperIdx];
  const inner = built.nodes.find((n) => n.id === 'btn::text');
  assert.ok(wrapper && inner, 'button splits into wrapper frame and ::text node');
  assert.equal(wrapper!.kind, 'frame');
  assert.equal(wrapper!.cornerRadius, 17, 'pill radius clamps to half of wrapper box (34/2), not textBox');
  assert.equal(inner!.parent, wrapperIdx, '::text stays parented to wrapper frame, never root');
  assert.equal(inner!.fills, undefined, 'box fills live only on wrapper');
  assert.equal(inner!.cornerRadius, undefined, 'cornerRadius lives only on wrapper');
  assert.equal(inner!.text?.nowrap, true, 'single-line white-space:normal label records nowrap intent');
  assert.equal(inner!.text?.opacity, 0.5, 'text alpha is preserved on IRText');

  const html = renderHtml(built);
  assert.ok(html.includes('color:color-mix(in srgb, #000000 50%, transparent)'), 'preview honours text opacity');
}

// ── Test 9: visuallyHidden (sr-only) hides text; multiline stays wrapping ─────
{
  const srOnly = element(
    'sr',
    { x: 0, y: 0, w: 1, h: 14 },
    {
      parentId: 'root',
      text: 'Screen reader title',
      hasText: true,
      visuallyHidden: true,
      textBox: { x: 0, y: 0, w: 200, h: 14, lines: 1 },
    },
  );
  const multi = element(
    'multi',
    { x: 20, y: 40, w: 200, h: 48 },
    {
      parentId: 'root',
      text: 'Two lines of body copy',
      hasText: true,
      textBox: { x: 20, y: 40, w: 190, h: 48, lines: 2 },
    },
  );
  const built = await buildIR(
    measurement({
      elements: [element('root', { x: 0, y: 0, w: 1440, h: 900 }), srOnly, multi],
    }),
    {
      assetRoots: [],
      assetsOutDir: path.join(os.tmpdir(), `stdir-figma-sr-${Date.now()}`),
      title: 't',
      url: '',
    },
  );
  const srNode = built.nodes.find((n) => n.id === 'sr');
  const multiNode = built.nodes.find((n) => n.id === 'multi');
  assert.equal(srNode?.visible, false, 'visuallyHidden sr-only node stays hidden');
  assert.equal(srNode?.text, undefined, 'visuallyHidden node does not emit visible text');
  assert.equal(multiNode?.text?.nowrap, undefined, 'multi-line text does not force nowrap');
}

// ── Test 10: SFNT header sniffing distinguishes .otf (CFF) from .ttf ──────────
{
  assert.equal(sniffFontExtension(Buffer.from('OTTO\x00\x0c\x00\x00', 'ascii')), '.otf');
  assert.equal(sniffFontExtension(Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x10])), '.ttf');
  assert.equal(sniffFontExtension(Buffer.from('true\x00\x0c\x00\x00', 'ascii')), '.ttf');
}

// ── Test 11: pure-TS OpenType name + fvar parser resolves Figma font names ────
{
  // Build a minimal valid SFNT buffer with `name` (UTF-16BE Windows English)
  // and `fvar` (wght + cnct axes, 3 named instances) to exercise both static and
  // variable resolution without relying on external font fixtures.
  const utf16be = (s: string): Buffer => {
    const out = Buffer.alloc(s.length * 2);
    for (let i = 0; i < s.length; i += 1) out.writeUInt16BE(s.charCodeAt(i), i * 2);
    return out;
  };
  const makeNameTable = (entries: Array<[number, string]>): Buffer => {
    const encoded = entries.map(([id, s]) => ({ id, buf: utf16be(s) }));
    const headerLen = 6 + encoded.length * 12;
    const strLen = encoded.reduce((a, e) => a + e.buf.length, 0);
    const tbl = Buffer.alloc(headerLen + strLen);
    tbl.writeUInt16BE(0, 0); // format
    tbl.writeUInt16BE(encoded.length, 2);
    tbl.writeUInt16BE(headerLen, 4);
    let cursor = 0;
    encoded.forEach((e, i) => {
      const r = 6 + i * 12;
      tbl.writeUInt16BE(3, r); // Windows
      tbl.writeUInt16BE(1, r + 2); // Unicode BMP
      tbl.writeUInt16BE(0x0409, r + 4); // en-US
      tbl.writeUInt16BE(e.id, r + 6);
      tbl.writeUInt16BE(e.buf.length, r + 8);
      tbl.writeUInt16BE(cursor, r + 10);
      e.buf.copy(tbl, headerLen + cursor);
      cursor += e.buf.length;
    });
    return tbl;
  };
  const makeSfnt = (sfntTag: Buffer, tables: Array<[string, Buffer]>): Buffer => {
    const dirLen = 12 + tables.length * 16;
    const total = dirLen + tables.reduce((a, [, b]) => a + b.length, 0);
    const out = Buffer.alloc(total);
    sfntTag.copy(out, 0);
    out.writeUInt16BE(tables.length, 4);
    let off = dirLen;
    tables.forEach(([tag, body], i) => {
      const e = 12 + i * 16;
      out.write(tag, e, 4, 'ascii');
      out.writeUInt32BE(off, e + 8);
      out.writeUInt32BE(body.length, e + 12);
      body.copy(out, off);
      off += body.length;
    });
    return out;
  };

  // Static OTF with typographic family/subfamily (nameID 16/17) overriding 1/2.
  const staticOtf = makeSfnt(Buffer.from('OTTO', 'ascii'), [
    [
      'name',
      makeNameTable([
        [1, 'Season Sans Medium'],
        [2, 'Regular'],
        [6, 'SeasonSans-Medium'],
        [16, 'Season Sans'],
        [17, 'Medium'],
      ]),
    ],
  ]);
  const staticMeta = parseOpenTypeMeta(staticOtf);
  assert.ok(staticMeta, 'parses static OTF');
  assert.equal(staticMeta!.format, 'otf');
  assert.equal(staticMeta!.variable, false);
  assert.deepEqual(resolveFigmaFontName(staticMeta!, 500), { family: 'Season Sans', style: 'Medium' });
  assert.equal(staticMeta!.postScriptName, 'SeasonSans-Medium');

  // Variable TTF with two axes (wght + cnct); prefers default cnct=500 over InkTrap=1.
  const fvar = Buffer.alloc(16 + 2 * 20 + 3 * (4 + 2 * 4));
  fvar.writeUInt16BE(1, 0); // major
  fvar.writeUInt16BE(16, 4); // axesArrayOffset
  fvar.writeUInt16BE(2, 8); // axisCount
  fvar.writeUInt16BE(20, 10); // axisSize
  fvar.writeUInt16BE(3, 12); // instanceCount
  fvar.writeUInt16BE(12, 14); // instanceSize
  // Axis 0: wght 100..900 default 400
  fvar.write('wght', 16, 4, 'ascii');
  fvar.writeInt32BE(100 * 65536, 20);
  fvar.writeInt32BE(400 * 65536, 24);
  fvar.writeInt32BE(900 * 65536, 28);
  // Axis 1: cnct 1..1000 default 500
  fvar.write('cnct', 36, 4, 'ascii');
  fvar.writeInt32BE(1 * 65536, 40);
  fvar.writeInt32BE(500 * 65536, 44);
  fvar.writeInt32BE(1000 * 65536, 48);
  // Instances at offset 56: (256=Medium InkTrap, wght=500, cnct=1), (257=Medium, wght=500, cnct=500), (258=Bold, wght=700, cnct=500)
  const insts: Array<[number, number, number]> = [
    [256, 500, 1],
    [257, 500, 500],
    [258, 700, 500],
  ];
  insts.forEach(([nameId, wght, cnct], idx) => {
    const o = 56 + idx * 12;
    fvar.writeUInt16BE(nameId, o);
    fvar.writeInt32BE(wght * 65536, o + 4);
    fvar.writeInt32BE(cnct * 65536, o + 8);
  });
  const varTtf = makeSfnt(Buffer.from([0x00, 0x01, 0x00, 0x00]), [
    [
      'name',
      makeNameTable([
        [1, 'Zimula Black'],
        [2, 'Regular'],
        [16, 'Zimula Variable'],
        [17, 'Black'],
        [256, 'Medium InkTrap'],
        [257, 'Medium'],
        [258, 'Bold'],
      ]),
    ],
    ['fvar', fvar],
  ]);
  const varMeta = parseOpenTypeMeta(varTtf);
  assert.ok(varMeta, 'parses variable TTF');
  assert.equal(varMeta!.format, 'ttf');
  assert.equal(varMeta!.variable, true);
  assert.deepEqual(resolveFigmaFontName(varMeta!, 500), { family: 'Zimula Variable', style: 'Medium' });
  assert.deepEqual(resolveFigmaFontName(varMeta!, 700), { family: 'Zimula Variable', style: 'Bold' });
}

// ── Test 12: media sniffing (mp4/webm), SVG safety, inline SVG write & upload batching ─
{
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom', 'ascii'), Buffer.alloc(8)]);
  assert.equal(sniffImageFormat(mp4), 'mp4');
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(12)]);
  assert.equal(sniffImageFormat(webm), 'webm');

  assert.equal(isSafeFigmaSvg('<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="#fff"/></svg>').safe, true);
  assert.equal(isSafeFigmaSvg('<svg viewBox="0 0 24 24"><filter id="f"></filter></svg>').safe, false);
  assert.equal(isSafeFigmaSvg('<svg viewBox="0 0 24 24"><rect class="stroke-current"/></svg>').safe, false);
  assert.equal(isSafeFigmaSvg(`<svg viewBox="0 0 10 10">${'a'.repeat(130 * 1024)}</svg>`).safe, false);

  // Inline <svg> with currentColor is actually written to disk with resolved hex color,
  // while 1x1 tracking GIF data URLs are skipped.
  const outDir = path.join(os.tmpdir(), `stdir-figma-svg-${Date.now()}`);
  const trackerGif =
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const iconEl = element(
    'icon',
    { x: 12, y: 16, w: 18, h: 18 },
    {
      tag: 'svg',
      parentId: 'root',
      svgMarkup: '<svg viewBox="0 0 18 18"><path fill="currentColor" d="M0 0h18v18H0z"/></svg>',
    },
  );
  iconEl.style.color = 'rgb(255, 255, 255)';
  const trackerEl = element('pixel', { x: 0, y: 0, w: 1, h: 1 }, { tag: 'img', parentId: 'root', src: trackerGif });

  const built = await buildIR(
    measurement({ elements: [element('root', { x: 0, y: 0, w: 1440, h: 900 }), iconEl, trackerEl] }),
    { assetRoots: [], assetsOutDir: outDir, title: 'svg-test', url: '' },
  );
  const writtenSvg = await fs.readFile(path.join(outDir, 'icon__inline.svg'), 'utf8');
  assert.ok(writtenSvg.includes('fill="#ffffff"'), 'currentColor is resolved to measured CSS hex on disk');
  assert.ok(writtenSvg.includes('xmlns="http://www.w3.org/2000/svg"'), 'xmlns injected for standalone SVG');
  assert.equal(Object.keys(built.assets).length, 1, '1x1 tracking pixel GIF is skipped from assets');

  // Upload batching skips native SVGs, deduplicates shared raster files, and respects batch caps.
  const batchIr = {
    assets: {
      v1: { file: 'logo.svg', bytes: 1200, width: 24, height: 24, source: 'a', kind: 'svg' },
      r1: { file: 'hero.jpg', bytes: 2_500_000, width: 1440, height: 900, source: 'b', kind: 'raster', sha256: 'aaa' },
      r1dup: { file: 'hero.jpg', bytes: 2_500_000, width: 1440, height: 900, source: 'c', kind: 'raster', sha256: 'aaa' },
      r2: { file: 'card.jpg', bytes: 2_500_000, width: 800, height: 600, source: 'd', kind: 'raster', sha256: 'bbb' },
    },
  } as unknown as IRPage;
  const batches = buildUploadBatches(batchIr, '/tmp/assets', '/tmp/mcp');
  assert.equal(batches.length, 2, '5 MB of rasters splits into two <= 4 MB upload_assets batches');
  assert.equal(
    batches.reduce((n, b) => n + b.fileCount, 0),
    2,
    'native SVG excluded and duplicate hero.jpg collapsed to 1 upload item',
  );
  const heroItem = batches.flatMap((b) => b.items).find((i) => i.file === 'hero.jpg');
  assert.deepEqual(heroItem?.assetKeys.sort(), ['r1', 'r1dup']);
}

// ── Test 13: CSS linear-gradient, box-shadow, slot z-index propagation & figma shots ─
{
  const g1 = parseLinearGradient('linear-gradient(rgb(230, 239, 239), rgb(240, 248, 250) 35%, rgb(255, 255, 255) 50%)');
  assert.ok(g1);
  assert.equal(g1!.angleDeg, 180);
  assert.equal(g1!.stops.length, 3);
  assert.deepEqual(g1!.stops[0], { position: 0, color: '#e6efef' });
  assert.deepEqual(g1!.stops[1], { position: 0.35, color: '#f0f8fa' });
  assert.deepEqual(g1!.stops[2], { position: 0.5, color: '#ffffff' });

  const g2 = parseLinearGradient('linear-gradient(to right, rgba(0, 0, 0, 0.5), #ffffff)');
  assert.equal(g2?.angleDeg, 90);
  assert.equal(g2?.stops[0]?.opacity, 0.5);
  assert.equal(g2?.stops[1]?.position, 1);

  const shadows = parseBoxShadow(
    'rgba(0, 0, 0, 0.15) 0px 4px 16px 0px, rgba(255, 255, 255, 0.5) 0px 0px 0px 1px inset',
  );
  assert.equal(shadows.length, 2);
  assert.equal(shadows[0]?.type, 'DROP_SHADOW');
  assert.equal(shadows[0]?.offsetY, 4);
  assert.equal(shadows[0]?.radius, 16);
  assert.equal(shadows[0]?.opacity, 0.15);
  assert.equal(shadows[1]?.type, 'INNER_SHADOW');
  assert.equal(shadows[1]?.spread, 1);

  // Transparent pass-through slot wrapper (zIndex: null) hosting a sticky zIndex: 3
  // child must sort AFTER a sibling section with zIndex: 2 (Polpharma panel 1 bug).
  const slot = element('slot', { x: 0, y: 0, w: 1425, h: 12000 }, { parentId: 'root' });
  const sticky = element('sticky', { x: 0, y: 0, w: 1425, h: 900 }, { parentId: 'slot' });
  sticky.style.zIndex = 3;
  const section = element('section', { x: 0, y: 0, w: 1425, h: 900 }, { parentId: 'root' });
  section.style.zIndex = 2;
  section.style.backgroundImage = 'linear-gradient(rgb(3, 48, 48), rgb(84, 139, 148))';
  section.style.boxShadow = 'rgba(0, 0, 0, 0.1) 0px 6px 12px 0px';

  const built = await buildIR(
    measurement({ elements: [element('root', { x: 0, y: 0, w: 1440, h: 900 }), slot, sticky, section] }),
    { assetRoots: [], assetsOutDir: path.join(os.tmpdir(), `stdir-figma-z-${Date.now()}`), title: 'z', url: '' },
  );
  const slotPos = built.nodes.findIndex((n) => n.id === 'slot');
  const secPos = built.nodes.findIndex((n) => n.id === 'section');
  assert.ok(slotPos > secPos, 'pass-through slot carrying z=3 child sorts above z=2 sibling');
  const secNode = built.nodes[secPos]!;
  assert.equal(secNode.fills?.[0]?.type, 'gradient-linear');
  assert.equal(secNode.effects?.[0]?.type, 'DROP_SHADOW');

  const html = renderHtml(built);
  assert.ok(html.includes('linear-gradient(180deg, #033030 0%, #548b94 100%)'), 'preview renders gradient-linear');
  assert.ok(html.includes('box-shadow:0px 6px 12px 0px'), 'preview renders drop shadow');

  // resolveFigmaShot matches standard panel_N / pN / single-file paths.
  const shotDir = path.join(os.tmpdir(), `stdir-figma-shots-${Date.now()}`);
  await fs.mkdir(shotDir, { recursive: true });
  const p0 = path.join(shotDir, 'panel_0.png');
  const p1 = path.join(shotDir, 'p1.png');
  await fs.writeFile(p0, 'x');
  await fs.writeFile(p1, 'y');
  assert.equal(await resolveFigmaShot(shotDir, 0), p0);
  assert.equal(await resolveFigmaShot(shotDir, 1), p1);
  assert.equal(await resolveFigmaShot(p0, 0), p0);
  assert.equal(await resolveFigmaShot(p0, 1), null);
}

// ── Test 14: Figma REST URL key parser and live-tree audit vs IR ──────────────
{
  assert.equal(
    parseFigmaFileKey('https://www.figma.com/design/DIv8F69PqQwm9ezCkjhgyI/ST-DIR-test?node-id=5-8'),
    'DIv8F69PqQwm9ezCkjhgyI',
  );
  assert.equal(parseFigmaFileKey('DIv8F69PqQwm9ezCkjhgyI'), 'DIv8F69PqQwm9ezCkjhgyI');

  const sampleIr: IRPage = {
    version: 'stdir-figma/0.1',
    meta: {
      title: 'Shopify',
      url: 'https://shopify.com/',
      viewport: [1440, 900],
      documentHeight: 900,
      geometrySource: 'measured-render',
      measuredNodes: 2,
      totalNodes: 2,
      generatedAt: 'now',
    },
    page: { name: 'p', width: 1440, height: 900, background: '#000000' },
    fonts: [{ family: 'NeueMontreal', style: 'Bold', weight: 700, figmaFamily: 'PP Neue Montreal SemiBold', figmaStyle: 'Regular' }],
    assets: {},
    nodes: [
      { id: 'root', parent: null, kind: 'frame', name: 'root', x: 0, y: 0, w: 1440, h: 900 },
      {
        id: 'elem_5',
        parent: 0,
        kind: 'text',
        name: 'elem_5 · Winter ’26',
        x: 12,
        y: 12,
        w: 66,
        h: 19,
        text: {
          characters: 'Winter ’26',
          fontFamily: 'NeueMontreal',
          fontStyle: 'Bold',
          fontSize: 14,
          lineHeightPx: 19,
          letterSpacingPx: 0,
          align: 'LEFT',
          color: '#ffffff',
          width: 66,
          height: 19,
          nowrap: true,
        },
      },
    ],
    stats: { frames: 1, texts: 1, images: 0, svgs: 0, rects: 0, hidden: 0, annotated: 0 },
  };
  const figmaTree: FigmaNode = {
    id: '5:8',
    name: 'ST-DIR panel 0 (full)',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 2800, width: 1440, height: 900 },
    children: [
      {
        id: '5:9',
        name: 'elem_5 · Winter ’26',
        type: 'TEXT',
        characters: 'Winter ’26',
        absoluteBoundingBox: { x: 12, y: 2812, width: 66, height: 38 }, // wrapped 2 lines!
        style: { fontFamily: 'Inter', fontWeight: 700, fontSize: 14 },
      },
      {
        id: '5:10',
        name: 'hero',
        type: 'RECTANGLE',
        fills: [{ type: 'IMAGE', imageRef: 'hash123' }],
      },
    ],
  };
  const report = auditFigmaTree(figmaTree, sampleIr, 0);
  assert.equal(report.counts.totalNodes, 3);
  assert.equal(report.counts.imageFills, 1);
  assert.equal(report.fonts.matchedExpected, 0);
  assert.equal(report.fonts.substitutedToInter, 1);
  assert.equal(report.textAudit.unexpectedWraps.length, 1, 'detects 38px wrapped 1-line text in Figma');
  assert.equal(report.textAudit.allChecked[0]?.dh, 19);
}

console.log('[test] figma-converter.test.ts passed');
