/**
 * IR → HTML preview.
 *
 * The Figma plugin cannot run headless, so the IR is rendered by an HTML renderer
 * that follows the same mapping rules the plugin uses, and that is the point: if
 * this nested DOM matches the exported app render, the IR carries the layout.
 *
 * Mapping contract (must stay in sync with `plugin-template/code.js`):
 *   - IR coordinates are document-absolute; the plugin subtracts the parent
 *     origin because Figma layers are parent-relative. This renderer does exactly
 *     the same subtraction against a nested DOM tree, so parent `clipsContent`
 *     and stacking order behave like Figma frames instead of being flattened away.
 *   - text is a fixed-size box with the measured font metrics
 *   - image nodes are object-fit fills; background images paint on the frame
 *
 * It does not prove Figma's own rasteriser agrees (fonts, resampling, blend
 * modes); that needs the desktop app and the report says so.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import type { IRPage, IRNode } from './types.js';
import { serveDir } from './measure.js';

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Depth-first ordering, parents before children (the IR is already ordered, this is a guard). */
export function flatten(ir: IRPage): Array<{ node: IRNode; index: number; depth: number }> {
  const children = new Map<number | null, number[]>();
  ir.nodes.forEach((node, index) => {
    const list = children.get(node.parent) ?? [];
    list.push(index);
    children.set(node.parent, list);
  });
  const out: Array<{ node: IRNode; index: number; depth: number }> = [];
  const walk = (parent: number | null, depth: number): void => {
    for (const index of children.get(parent) ?? []) {
      const node = ir.nodes[index]!;
      out.push({ node, index, depth });
      walk(index, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function nodeStyle(node: IRNode, ir: IRPage, parentOrigin: { x: number; y: number }): string {
  const style: string[] = [
    'position:absolute',
    `left:${round(node.x - parentOrigin.x)}px`,
    `top:${round(node.y - parentOrigin.y)}px`,
    `width:${node.w}px`,
    `height:${node.h}px`,
  ];
  if (node.opacity !== undefined) style.push(`opacity:${node.opacity}`);
  if (node.blendMode) {
    const css = node.blendMode.toLowerCase().replace(/_/g, '-');
    if (css !== 'pass-through') style.push(`mix-blend-mode:${css}`);
  }
  if (node.clipsContent) style.push('overflow:hidden');
  if (node.cornerRadius) style.push(`border-radius:${node.cornerRadius}px`);

  const fills = node.fills ?? [];
  const solid = [...fills].reverse().find((f) => f.type === 'solid');
  if (solid && solid.type === 'solid') {
    const alpha = solid.opacity ?? 1;
    style.push(
      alpha < 1
        ? `background-color:color-mix(in srgb, ${solid.color} ${Math.round(alpha * 100)}%, transparent)`
        : `background-color:${solid.color}`,
    );
  }
  const imageFill = fills.find((f) => f.type === 'image');
  const gradFill = fills.find((f) => f.type === 'gradient-linear');
  if (imageFill && imageFill.type === 'image') {
    const asset = ir.assets[imageFill.asset];
    if (asset) {
      style.push(`background-image:url('/plugin/assets/${asset.file}')`);
      style.push(`background-size:${imageFill.scaleMode === 'FIT' ? 'contain' : 'cover'}`);
      style.push('background-repeat:no-repeat');
      style.push('background-position:center');
    }
  } else if (gradFill && gradFill.type === 'gradient-linear') {
    const stops = gradFill.stops
      .map((s) => {
        const col =
          s.opacity !== undefined && s.opacity < 1
            ? `color-mix(in srgb, ${s.color} ${Math.round(s.opacity * 100)}%, transparent)`
            : s.color;
        return `${col} ${Math.round(s.position * 10000) / 100}%`;
      })
      .join(', ');
    style.push(`background-image:linear-gradient(${gradFill.angleDeg}deg, ${stops})`);
  }
  if (node.strokes && node.strokes.length > 0) {
    const stroke = node.strokes[0]!;
    style.push('box-sizing:border-box');
    if (stroke.sides) {
      style.push('border-style:solid');
      style.push(`border-color:${stroke.color}`);
      style.push(`border-top-width:${stroke.sides.top ?? 0}px`);
      style.push(`border-right-width:${stroke.sides.right ?? 0}px`);
      style.push(`border-bottom-width:${stroke.sides.bottom ?? 0}px`);
      style.push(`border-left-width:${stroke.sides.left ?? 0}px`);
    } else {
      style.push(`border:${stroke.weight}px solid ${stroke.color}`);
    }
  }
  if (node.effects && node.effects.length > 0) {
    const shadows = node.effects
      .map((e) => {
        const col =
          e.opacity < 1
            ? `color-mix(in srgb, ${e.color} ${Math.round(e.opacity * 100)}%, transparent)`
            : e.color;
        return `${e.type === 'INNER_SHADOW' ? 'inset ' : ''}${e.offsetX}px ${e.offsetY}px ${e.radius}px ${e.spread}px ${col}`;
      })
      .join(', ');
    style.push(`box-shadow:${shadows}`);
  }

  if (node.kind === 'text' && node.text) {
    const t = node.text;
    const weight = /black/i.test(t.fontStyle)
      ? 900
      : /extra.*bold/i.test(t.fontStyle)
        ? 800
        : /bold/i.test(t.fontStyle)
          ? 700
          : /semi.*bold/i.test(t.fontStyle)
            ? 600
            : /medium/i.test(t.fontStyle)
              ? 500
              : /light/i.test(t.fontStyle)
                ? 300
                : 400;
    style.push(`font-family:'${esc(t.fontFamily)}',sans-serif`);
    style.push(`font-size:${t.fontSize}px`);
    style.push(`font-weight:${weight}`);
    style.push(`line-height:${t.lineHeightPx}px`);
    style.push(`letter-spacing:${t.letterSpacingPx}px`);
    style.push(
      t.opacity !== undefined && t.opacity < 1
        ? `color:color-mix(in srgb, ${t.color} ${Math.round(t.opacity * 100)}%, transparent)`
        : `color:${t.color}`,
    );
    style.push(`text-align:${t.align.toLowerCase()}`);
    style.push(t.nowrap ? 'white-space:pre' : 'white-space:pre-wrap');
    if (t.textCase === 'UPPER') style.push('text-transform:uppercase');
    if (t.textCase === 'LOWER') style.push('text-transform:lowercase');
    if (t.textCase === 'TITLE') style.push('text-transform:capitalize');
    return style.join(';');
  }

  if (node.kind === 'image' && node.image) {
    const asset = ir.assets[node.image.asset];
    if (asset) {
      style.push(`background-image:url('/plugin/assets/${asset.file}')`);
      style.push(`background-size:${node.image.scaleMode === 'FIT' ? 'contain' : 'cover'}`);
      style.push('background-repeat:no-repeat');
      style.push('background-position:center');
    }
  }
  return style.join(';');
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export function renderHtml(ir: IRPage): string {
  const fonts = ir.fonts
    .map((font) => {
      const family = esc(font.family);
      const file = font.file ? esc(font.file) : null;
      if (!file) return '';
      const format = file.endsWith('.otf') ? 'opentype' : file.endsWith('.ttf') ? 'truetype' : 'woff2';
      return `@font-face{font-family:'${family}';src:url('/plugin/fonts/${file}') format('${format}');font-weight:${font.weight};font-display:block;}`;
    })
    .filter(Boolean)
    .join('\n');

  const children = new Map<number | null, number[]>();
  ir.nodes.forEach((node, index) => {
    const list = children.get(node.parent) ?? [];
    list.push(index);
    children.set(node.parent, list);
  });

  const emit = (index: number, parentOrigin: { x: number; y: number }): string => {
    const node = ir.nodes[index]!;
    if (node.visible === false) return '';
    const style = nodeStyle(node, ir, parentOrigin);
    const inner = node.kind === 'text' && node.text ? esc(node.text.characters) : '';
    const kids = (children.get(index) ?? [])
      .map((child) => emit(child, { x: node.x, y: node.y }))
      .join('');
    return `<div data-ir="${esc(node.id)}" data-kind="${node.kind}" style="${style}">${inner}${kids}</div>`;
  };

  const roots = (children.get(null) ?? []).map((index) => emit(index, { x: 0, y: 0 })).join('');

  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
${fonts}
html,body{margin:0;padding:0;background:${ir.page.background};}
#page{position:relative;width:${ir.page.width}px;height:${ir.page.height}px;}
</style></head>
<body><div id="page">${roots}</div></body></html>`;
}

export interface PreviewResult {
  htmlPath: string;
  screenshots: Array<{ scrollY: number; path: string }>;
  documentHeight: number;
}

/** Renders the IR and captures viewport stops, for comparison with the app render. */
export async function renderPreview(options: {
  outDir: string;
  ir: IRPage;
  viewport: [number, number];
  stops: number[];
  browser?: Awaited<ReturnType<typeof chromium.launch>>;
}): Promise<PreviewResult> {
  const { outDir, ir, viewport, stops } = options;
  const htmlPath = path.join(outDir, 'preview.html');
  await fs.writeFile(htmlPath, renderHtml(ir));
  const server = await serveDir(outDir);
  const browser = options.browser ?? (await chromium.launch({ headless: true }));
  const page = await browser.newPage({ viewport: { width: viewport[0], height: viewport[1] } });
  const shotsDir = path.join(outDir, 'preview');
  await fs.mkdir(shotsDir, { recursive: true });
  const screenshots: Array<{ scrollY: number; path: string }> = [];
  try {
    await page.goto(server.url.replace(/\/$/, '') + '/preview.html', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    const docHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    for (const stop of stops) {
      const target = Math.round(stop * Math.max(0, docHeight - viewport[1]));
      await page.evaluate((y) => window.scrollTo(0, y), target);
      await page.waitForTimeout(250);
      const file = path.join(shotsDir, `stop_${stop.toFixed(2)}.png`);
      await page.screenshot({ path: file });
      screenshots.push({ scrollY: target, path: file });
    }
    return { htmlPath, screenshots, documentHeight: docHeight };
  } finally {
    await page.close();
    if (!options.browser) await browser.close();
    await server.close();
  }
}
