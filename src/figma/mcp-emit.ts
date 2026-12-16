/**
 * Hybrid Figma MCP bundle emitter (`upload_assets` + `use_figma` + `get_screenshot`).
 *
 * Complements (does not replace) the local development plugin:
 *  - Local plugin (`plugin/`): required when custom fonts must be loaded from the
 *    designer's OS via Figma Desktop / Font Helper, or for very large files.
 *  - Hybrid MCP (`mcp/`): emits batched `upload_assets` plans (deduplicated rasters
 *    only; clean SVGs inline directly via `figma.createNodeFromSvg`) and per-panel
 *    `use_figma` scripts that return `frameId` so `get_screenshot` can verify the
 *    result through Figma's own rasteriser.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import type { IRAsset, IRFont, IRNode, IRPage } from './types.js';

const MAX_BATCH_FILES = 8;
const MAX_BATCH_BYTES = 4 * 1024 * 1024;

export interface UploadItem {
  file: string;
  absPath: string;
  relPath: string;
  bytes: number;
  width: number;
  height: number;
  sha256?: string;
  assetKeys: string[];
}

export interface UploadBatch {
  batch: number;
  fileCount: number;
  totalBytes: number;
  items: UploadItem[];
}

export interface McpPanelPlan {
  panel: number;
  name: string;
  script: string;
  nodeCount: number;
  rasterFiles: string[];
  svgAssets: string[];
  x: number;
  width: number;
  height: number;
}

export interface McpBundleSummary {
  dir: string;
  panels: number;
  uploadBatches: number;
  uniqueRasterFiles: number;
  nativeSvgVectors: number;
  totalRasterBytes: number;
}

export interface McpBundleOptions {
  outDir: string;
  ir: IRPage;
  assetsDir: string;
}

/** Groups unique raster assets into size- and count-bounded `upload_assets` batches. */
export function buildUploadBatches(ir: IRPage, assetsDir: string, mcpDir: string): UploadBatch[] {
  const byFile = new Map<string, UploadItem>();
  for (const [assetKey, asset] of Object.entries(ir.assets)) {
    const isSvg = asset.kind === 'svg' || /\.svg$/i.test(asset.file);
    if (isSvg) continue;
    const existing = byFile.get(asset.file);
    if (existing) {
      existing.assetKeys.push(assetKey);
      continue;
    }
    const absPath = path.resolve(assetsDir, asset.file);
    byFile.set(asset.file, {
      file: asset.file,
      absPath,
      relPath: path.relative(mcpDir, absPath),
      bytes: asset.bytes,
      width: asset.width,
      height: asset.height,
      ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
      assetKeys: [assetKey],
    });
  }

  const items = [...byFile.values()].sort((a, b) => b.bytes - a.bytes);
  const batches: UploadBatch[] = [];
  let cur: UploadItem[] = [];
  let curBytes = 0;

  for (const item of items) {
    const exceeds = cur.length > 0 && (cur.length >= MAX_BATCH_FILES || curBytes + item.bytes > MAX_BATCH_BYTES);
    if (exceeds) {
      batches.push({ batch: batches.length, fileCount: cur.length, totalBytes: curBytes, items: cur });
      cur = [];
      curBytes = 0;
    }
    cur.push(item);
    curBytes += item.bytes;
  }
  if (cur.length > 0) {
    batches.push({ batch: batches.length, fileCount: cur.length, totalBytes: curBytes, items: cur });
  }
  return batches;
}

interface PanelSlice {
  panel: number;
  name: string;
  x: number;
  width: number;
  height: number;
  background: string;
  nodes: IRNode[];
  fonts: IRFont[];
  assetFileByKey: Record<string, string>;
  svgByKey: Record<string, string>;
}

/** Slices a storyboard or single-page IR into independent per-panel payloads. */
async function slicePanels(ir: IRPage, assetsDir: string): Promise<PanelSlice[]> {
  const isStoryboard = ir.meta.mode === 'storyboard' && Boolean(ir.panels && ir.panels.length > 0);
  const rawSlices: Array<{
    panel: number;
    name: string;
    x: number;
    width: number;
    height: number;
    background: string;
    indices: number[];
  }> = [];

  if (isStoryboard && ir.panels) {
    for (const p of ir.panels) {
      const wrapperIdx = ir.nodes.findIndex((n) => n.id === `panel_${p.index}`);
      const wrapper = wrapperIdx >= 0 ? ir.nodes[wrapperIdx] : null;
      const indices: number[] = [];
      ir.nodes.forEach((n, idx) => {
        if (idx === wrapperIdx) return;
        if (n.panel === p.index) indices.push(idx);
      });
      rawSlices.push({
        panel: p.index,
        name: wrapper?.name ?? `Panel ${p.index + 1} · ${p.name}`,
        x: wrapper?.x ?? 0,
        width: wrapper?.w ?? ir.page.width,
        height: wrapper?.h ?? p.height,
        background:
          (wrapper?.fills?.find((f) => f.type === 'solid') as { color?: string } | undefined)?.color ??
          ir.page.background,
        indices,
      });
    }
  } else {
    rawSlices.push({
      panel: 0,
      name: `ST-DIR · ${ir.meta.title || 'page'}`,
      x: 0,
      width: ir.page.width,
      height: ir.page.height,
      background: ir.page.background,
      indices: ir.nodes.map((_, idx) => idx),
    });
  }

  const slices: PanelSlice[] = [];
  for (const raw of rawSlices) {
    const remap = new Map<number, number>();
    raw.indices.forEach((oldIdx, newIdx) => remap.set(oldIdx, newIdx));

    const nodes: IRNode[] = raw.indices.map((oldIdx) => {
      const src = ir.nodes[oldIdx]!;
      const mappedParent = src.parent === null ? null : (remap.get(src.parent) ?? null);
      return {
        ...src,
        parent: mappedParent,
        // Express coordinates relative to this panel's origin (0, 0).
        x: Math.round((src.x - raw.x) * 100) / 100,
      };
    });

    const fontKeys = new Set<string>();
    const assetKeys = new Set<string>();
    for (const node of nodes) {
      if (node.kind === 'text' && node.text) {
        fontKeys.add(`${node.text.fontFamily}::${node.text.fontStyle}`);
      }
      if (node.image) assetKeys.add(node.image.asset);
      for (const fill of node.fills ?? []) {
        if (fill.type === 'image') assetKeys.add(fill.asset);
      }
    }

    const fonts = ir.fonts.filter((f) => fontKeys.has(`${f.family}::${f.style}`));
    const assetFileByKey: Record<string, string> = {};
    const svgByKey: Record<string, string> = {};
    for (const key of assetKeys) {
      const asset: IRAsset | undefined = ir.assets[key];
      if (!asset) continue;
      if (asset.kind === 'svg' || /\.svg$/i.test(asset.file)) {
        const text = await fs.readFile(path.join(assetsDir, asset.file), 'utf8').catch(() => null);
        if (text) svgByKey[key] = text;
      } else {
        assetFileByKey[key] = asset.file;
      }
    }

    slices.push({
      panel: raw.panel,
      name: raw.name,
      x: raw.x,
      width: raw.width,
      height: raw.height,
      background: raw.background,
      nodes,
      fonts,
      assetFileByKey,
      svgByKey,
    });
  }
  return slices;
}

/** Generates a self-contained Figma Plugin API script suitable for `use_figma`. */
export function renderUseFigmaScript(ir: IRPage, slice: PanelSlice): string {
  const payload = {
    pageName: ir.page.name || 'ST-DIR reconstruction',
    panel: slice.panel,
    frameName: slice.name,
    frameX: slice.x,
    width: slice.width,
    height: slice.height,
    background: slice.background,
    fonts: slice.fonts,
    assetFileByKey: slice.assetFileByKey,
    svgByKey: slice.svgByKey,
    nodes: slice.nodes,
  };

  return `// ST-DIR → Figma MCP (use_figma) script — ${slice.name}
//
// 1. Upload raster assets listed in upload-plan.json via Figma MCP \`upload_assets\`.
// 2. Replace \`__STDIR_ASSET_HASHES__\` (or inject \`ASSET_HASHES\`) with the returned
//    \`{ "<filename-or-assetKey>": "<imageHash>" }\` map, then run via \`use_figma\`.
// 3. Pass the returned \`frameId\` to \`get_screenshot\` to verify Figma's real render.
return (async () => {
  const ASSET_HASHES = Object.assign(
    {},
    typeof __STDIR_ASSET_HASHES__ !== 'undefined' ? __STDIR_ASSET_HASHES__ : {},
  );
  const PAYLOAD = ${JSON.stringify(payload)};

  function hexToRgb(hex) {
    const h = (hex || '#000000').replace('#', '');
    return {
      r: parseInt(h.slice(0, 2), 16) / 255,
      g: parseInt(h.slice(2, 4), 16) / 255,
      b: parseInt(h.slice(4, 6), 16) / 255,
    };
  }

  function solidPaint(color, opacity, blendMode) {
    const paint = { type: 'SOLID', color: hexToRgb(color) };
    if (typeof opacity === 'number' && opacity < 1) paint.opacity = opacity;
    if (blendMode) paint.blendMode = blendMode;
    return paint;
  }

  function gradientLinearPaint(fill) {
    const rad = ((fill.angleDeg === undefined ? 180 : fill.angleDeg) * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    const span = Math.abs(dx) + Math.abs(dy) || 1;
    const a = dx / span;
    const b = dy / span;
    const tx = 0.5 - 0.5 * a - 0.5 * b;
    const c = -dy / span;
    const d = dx / span;
    const ty = 0.5 - 0.5 * c - 0.5 * d;
    const paint = {
      type: 'GRADIENT_LINEAR',
      gradientTransform: [[a, b, tx], [c, d, ty]],
      gradientStops: (fill.stops || []).map((s) => {
        const rgb = hexToRgb(s.color);
        return {
          position: Math.max(0, Math.min(1, s.position)),
          color: { r: rgb.r, g: rgb.g, b: rgb.b, a: typeof s.opacity === 'number' ? s.opacity : 1 },
        };
      }),
    };
    if (fill.blendMode && BLEND_OK.has(fill.blendMode)) paint.blendMode = fill.blendMode;
    return paint;
  }

  function figmaEffects(effects) {
    return (effects || []).map((e) => {
      const rgb = hexToRgb(e.color);
      return {
        type: e.type === 'INNER_SHADOW' ? 'INNER_SHADOW' : 'DROP_SHADOW',
        color: { r: rgb.r, g: rgb.g, b: rgb.b, a: typeof e.opacity === 'number' ? e.opacity : 1 },
        offset: { x: e.offsetX || 0, y: e.offsetY || 0 },
        radius: Math.max(0, e.radius || 0),
        spread: e.spread || 0,
        visible: true,
        blendMode: 'NORMAL',
      };
    });
  }

  const BLEND_OK = new Set([
    'NORMAL', 'DARKEN', 'MULTIPLY', 'LINEAR_BURN', 'COLOR_BURN', 'LIGHTEN', 'SCREEN',
    'LINEAR_DODGE', 'COLOR_DODGE', 'OVERLAY', 'SOFT_LIGHT', 'HARD_LIGHT', 'DIFFERENCE',
    'EXCLUSION', 'HUE', 'SATURATION', 'COLOR', 'LUMINOSITY',
  ]);

  function normFont(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function stripStyleTokens(name) {
    return String(name || '')
      .replace(/\\b(variable|vf|thin|extralight|ultralight|light|regular|normal|book|roman|medium|semibold|demibold|bold|extrabold|ultrabold|heavy|black|italic|oblique)\\b/gi, ' ')
      .replace(/[-_]+/g, ' ')
      .replace(/\\s+/g, ' ')
      .trim();
  }

  function stripFoundryPrefix(name) {
    return String(name || '').replace(/^pp\\s+/i, '').trim();
  }

  function weightOfStyle(style) {
    const s = normFont(style);
    if (/thin|hairline/.test(s)) return 100;
    if (/extralight|ultralight/.test(s)) return 200;
    if (/light/.test(s)) return 300;
    if (/semibold|demibold/.test(s)) return 600;
    if (/extrabold|ultrabold|heavy/.test(s)) return 800;
    if (/black|ultra/.test(s)) return 900;
    if (/bold/.test(s)) return 700;
    if (/medium/.test(s)) return 500;
    return 400;
  }

  function pickStyleFromFamily(entries, preferredStyles, targetWeight) {
    for (const wanted of preferredStyles) {
      if (!wanted) continue;
      const nw = normFont(wanted);
      const hit = entries.find((e) => normFont(e.style) === nw);
      if (hit) return hit;
    }
    const wantItalic = preferredStyles.some((s) => /italic|oblique/i.test(String(s || '')));
    let best = null;
    let bestScore = Infinity;
    for (const entry of entries) {
      const isItalic = /italic|oblique/i.test(entry.style);
      const diff = Math.abs(weightOfStyle(entry.style) - (targetWeight || 400)) + (isItalic !== wantItalic ? 500 : 0);
      if (diff < bestScore) {
        bestScore = diff;
        best = entry;
      }
    }
    return best || entries[0] || null;
  }

  async function loadFonts(fonts, report) {
    const loaded = new Map();
    let byNormFamily = null;
    if (typeof figma.listAvailableFontsAsync === 'function') {
      try {
        const available = await figma.listAvailableFontsAsync();
        byNormFamily = new Map();
        for (const item of available || []) {
          const fn = item && item.fontName;
          if (!fn || !fn.family) continue;
          const key = normFont(fn.family);
          if (!byNormFamily.has(key)) byNormFamily.set(key, []);
          byNormFamily.get(key).push({ family: fn.family, style: fn.style });
        }
      } catch (err) {
        byNormFamily = null;
      }
    }
    for (const font of fonts) {
      const candidates = [];
      const seen = new Set();
      const pushCandidate = (family, style, isFallback) => {
        if (!family || !style) return;
        const key = family + '::' + style;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({ family, style, isFallback: Boolean(isFallback) });
      };
      if (font.figmaFamily) {
        pushCandidate(font.figmaFamily, font.figmaStyle || font.style, false);
        pushCandidate(font.figmaFamily, font.style, false);
        pushCandidate(font.figmaFamily, 'Regular', false);
      }
      if (byNormFamily) {
        const probes = [];
        const addProbe = (name, exactFigma) => {
          const key = normFont(name);
          if (key.length < 3) return;
          if (!probes.some((p) => p.key === key)) probes.push({ key, exactFigma: Boolean(exactFigma) });
        };
        if (font.figmaFamily) addProbe(font.figmaFamily, true);
        addProbe(font.family, false);
        if (font.figmaFamily) {
          const s = stripStyleTokens(font.figmaFamily);
          addProbe(s, false);
          addProbe(stripFoundryPrefix(s), false);
        }
        const sc = stripStyleTokens(font.family);
        addProbe(sc, false);
        addProbe(stripFoundryPrefix(sc), false);
        for (const probe of probes) {
          const entries = byNormFamily.get(probe.key);
          if (!entries || entries.length === 0) continue;
          const pref = probe.exactFigma ? [font.figmaStyle, font.style, 'Regular'] : [font.style, font.figmaStyle, 'Regular'];
          const picked = pickStyleFromFamily(entries, pref, font.weight);
          if (picked) pushCandidate(picked.family, picked.style, false);
        }
      }
      pushCandidate(font.family, font.style, false);
      pushCandidate(font.family, 'Regular', false);
      pushCandidate('Inter', font.style, true);
      pushCandidate('Inter', 'Regular', true);

      let chosen = null;
      for (const candidate of candidates) {
        try {
          await figma.loadFontAsync({ family: candidate.family, style: candidate.style });
          chosen = candidate;
          break;
        } catch (err) {
          // next candidate
        }
      }
      if (chosen) {
        loaded.set(font.family + '::' + font.style, { family: chosen.family, style: chosen.style });
        if (chosen.isFallback) {
          const wanted = font.figmaFamily && font.figmaFamily !== font.family
            ? '"' + font.figmaFamily + ' ' + (font.figmaStyle || font.style) + '" (CSS "' + font.family + '")'
            : '"' + font.family + ' ' + font.style + '"';
          report.push('font ' + wanted + ' not available — substituted ' + chosen.family + ' ' + chosen.style);
        }
      } else {
        report.push('font "' + font.family + ' ' + font.style + '" could not be loaded');
      }
    }
    return loaded;
  }

  const report = [];
  const missingHashes = [];
  const fonts = await loadFonts(PAYLOAD.fonts || [], report);

  let page = figma.root.children.find((p) => p.name === PAYLOAD.pageName);
  if (!page) {
    page = figma.createPage();
    page.name = PAYLOAD.pageName;
  }
  await figma.setCurrentPageAsync(page);

  const rootFrame = figma.createFrame();
  rootFrame.name = PAYLOAD.frameName;
  rootFrame.resize(Math.max(1, PAYLOAD.width), Math.max(1, PAYLOAD.height));
  rootFrame.x = PAYLOAD.frameX || 0;
  rootFrame.y = 0;
  rootFrame.fills = [solidPaint(PAYLOAD.background || '#ffffff')];
  rootFrame.clipsContent = true;
  page.appendChild(rootFrame);

  function hashFor(assetKey) {
    const file = PAYLOAD.assetFileByKey[assetKey];
    const hash = ASSET_HASHES[assetKey] || (file ? ASSET_HASHES[file] : null);
    if (!hash) {
      const label = file || assetKey;
      if (missingHashes.indexOf(label) < 0) missingHashes.push(label);
      return null;
    }
    return hash;
  }

  const absPos = [];
  const made = new Array(PAYLOAD.nodes.length).fill(null);
  let placed = 0;
  let vectorCount = 0;
  let imageCount = 0;
  let textCount = 0;

  for (let i = 0; i < PAYLOAD.nodes.length; i += 1) {
    const node = PAYLOAD.nodes[i];
    try {
      const parentIndex = node.parent === null ? -1 : node.parent;
      const host = (parentIndex >= 0 ? made[parentIndex] : null) || rootFrame;
      const parentAbs = parentIndex < 0 ? { x: 0, y: 0 } : absPos[parentIndex] || { x: 0, y: 0 };

      let created = null;
      let adjustX = 0;

      if (node.kind === 'text' && node.text) {
        const textNode = figma.createText();
        host.appendChild(textNode);
        const font = fonts.get(node.text.fontFamily + '::' + node.text.fontStyle) || fonts.get(node.text.fontFamily + '::Regular');
        if (font) textNode.fontName = font;
        textNode.characters = node.text.characters;
        textNode.fontSize = node.text.fontSize;
        textNode.lineHeight = { unit: 'PIXELS', value: node.text.lineHeightPx };
        textNode.letterSpacing = { unit: 'PIXELS', value: node.text.letterSpacingPx };
        if (node.text.textCase) textNode.textCase = node.text.textCase;
        textNode.textAlignHorizontal = node.text.align;
        textNode.textAutoResize = 'NONE';
        textNode.resize(Math.max(1, node.w), Math.max(1, node.h));
        if (node.text.nowrap) {
          textNode.textAutoResize = 'WIDTH_AND_HEIGHT';
          const natural = textNode.width;
          textNode.textAutoResize = 'NONE';
          if (natural > node.w + 0.5) {
            const delta = natural - node.w;
            textNode.resize(natural, Math.max(1, node.h));
            if (node.text.align === 'CENTER') adjustX = -delta / 2;
            else if (node.text.align === 'RIGHT') adjustX = -delta;
            report.push('layer ' + node.id + ': widened single-line text ' + Math.round(node.w) + ' -> ' + Math.round(natural) + 'px');
          }
        }
        textNode.fills = [solidPaint(node.text.color, node.text.opacity)];
        created = textNode;
        textCount += 1;
      } else if (node.kind === 'image' && node.image) {
        const svgMarkup = PAYLOAD.svgByKey[node.image.asset];
        const hasChildren = PAYLOAD.nodes.some((other) => other.parent === i);
        if (svgMarkup && typeof figma.createNodeFromSvg === 'function') {
          const svgFrame = figma.createNodeFromSvg(svgMarkup);
          const targetW = Math.max(1, node.w);
          const targetH = Math.max(1, node.h);
          const sw = svgFrame.width || targetW;
          const sh = svgFrame.height || targetH;
          if (node.image.scaleMode === 'FIT' && Math.abs(sw / sh - targetW / targetH) > 0.05) {
            const wrapper = figma.createFrame();
            host.appendChild(wrapper);
            wrapper.resize(targetW, targetH);
            wrapper.fills = [];
            wrapper.clipsContent = Boolean(node.clipsContent);
            const scale = Math.min(targetW / sw, targetH / sh);
            const fw = Math.max(1, sw * scale);
            const fh = Math.max(1, sh * scale);
            svgFrame.resize(fw, fh);
            svgFrame.x = (targetW - fw) / 2;
            svgFrame.y = (targetH - fh) / 2;
            wrapper.appendChild(svgFrame);
            if (node.cornerRadius) wrapper.cornerRadius = node.cornerRadius;
            created = wrapper;
          } else {
            host.appendChild(svgFrame);
            svgFrame.resize(targetW, targetH);
            if (node.cornerRadius) svgFrame.cornerRadius = node.cornerRadius;
            created = svgFrame;
          }
          vectorCount += 1;
        } else if (hasChildren) {
          const frame = figma.createFrame();
          host.appendChild(frame);
          frame.resize(Math.max(1, node.w), Math.max(1, node.h));
          frame.clipsContent = Boolean(node.clipsContent);
          frame.fills = [];
          const fill = figma.createRectangle();
          frame.appendChild(fill);
          fill.resize(Math.max(1, node.w), Math.max(1, node.h));
          const hash = hashFor(node.image.asset);
          fill.fills = hash ? [{ type: 'IMAGE', scaleMode: node.image.scaleMode === 'FIT' ? 'FIT' : 'FILL', imageHash: hash }] : [];
          if (node.cornerRadius) fill.cornerRadius = node.cornerRadius;
          created = frame;
          imageCount += 1;
        } else {
          const rect = figma.createRectangle();
          host.appendChild(rect);
          rect.resize(Math.max(1, node.w), Math.max(1, node.h));
          const hash = hashFor(node.image.asset);
          rect.fills = hash ? [{ type: 'IMAGE', scaleMode: node.image.scaleMode === 'FIT' ? 'FIT' : 'FILL', imageHash: hash }] : [];
          if (node.cornerRadius) rect.cornerRadius = node.cornerRadius;
          created = rect;
          imageCount += 1;
        }
      } else {
        const isRect = node.kind === 'rect';
        const shape = isRect ? figma.createRectangle() : figma.createFrame();
        host.appendChild(shape);
        shape.resize(Math.max(1, node.w), Math.max(1, node.h));
        if (!isRect) shape.clipsContent = Boolean(node.clipsContent);
        shape.fills = [];
        if (node.fills && node.fills.length > 0) {
          const paints = [];
          for (const fill of node.fills) {
            if (fill.type === 'solid') {
              paints.push(solidPaint(fill.color, fill.opacity, fill.blendMode));
            } else if (fill.type === 'gradient-linear') {
              paints.push(gradientLinearPaint(fill));
            } else {
              const hash = hashFor(fill.asset);
              if (hash) paints.push({ type: 'IMAGE', scaleMode: fill.scaleMode || 'FILL', imageHash: hash });
            }
          }
          shape.fills = paints;
        }
        if (node.strokes && node.strokes.length > 0) {
          const stroke = node.strokes[0];
          shape.strokes = [solidPaint(stroke.color)];
          shape.strokeWeight = Math.max(0.01, stroke.weight);
          if (!isRect) {
            shape.strokeAlign = 'INSIDE';
            if (stroke.sides) {
              shape.strokeTopWeight = Math.max(0, stroke.sides.top || 0);
              shape.strokeRightWeight = Math.max(0, stroke.sides.right || 0);
              shape.strokeBottomWeight = Math.max(0, stroke.sides.bottom || 0);
              shape.strokeLeftWeight = Math.max(0, stroke.sides.left || 0);
            }
          }
        }
        if (node.cornerRadius) shape.cornerRadius = node.cornerRadius;
        created = shape;
      }

      created.name = node.name;
      created.x = node.x - parentAbs.x + adjustX;
      created.y = node.y - parentAbs.y;
      if (node.opacity !== undefined) created.opacity = node.opacity;
      if (node.blendMode && BLEND_OK.has(node.blendMode)) created.blendMode = node.blendMode;
      if (node.effects && node.effects.length > 0) {
        created.effects = figmaEffects(node.effects);
      }
      created.visible = node.visible !== false;

      made[i] = created;
      absPos[i] = { x: node.x, y: node.y };
      placed += 1;
    } catch (err) {
      report.push('layer ' + node.id + ' (' + node.kind + '): ' + err.message);
    }
  }

  return {
    ok: true,
    panel: PAYLOAD.panel,
    frameId: rootFrame.id,
    frameName: rootFrame.name,
    layers: placed,
    total: PAYLOAD.nodes.length,
    vectors: vectorCount,
    images: imageCount,
    texts: textCount,
    missingHashes,
    warnings: report,
  };
})();
`;
}

/** Writes the hybrid MCP bundle (`<out>/mcp/`) alongside `<out>/plugin/`. */
export async function writeMcpBundle(options: McpBundleOptions): Promise<McpBundleSummary> {
  const mcpDir = path.join(options.outDir, 'mcp');
  await fs.mkdir(mcpDir, { recursive: true });

  const uploadBatches = buildUploadBatches(options.ir, options.assetsDir, mcpDir);
  const slices = await slicePanels(options.ir, options.assetsDir);
  const panelPlans: McpPanelPlan[] = [];

  for (const slice of slices) {
    const scriptName = `panel-${slice.panel}.use_figma.js`;
    const scriptBody = renderUseFigmaScript(options.ir, slice);
    await fs.writeFile(path.join(mcpDir, scriptName), scriptBody, 'utf8');
    panelPlans.push({
      panel: slice.panel,
      name: slice.name,
      script: scriptName,
      nodeCount: slice.nodes.length,
      rasterFiles: [...new Set(Object.values(slice.assetFileByKey))],
      svgAssets: Object.keys(slice.svgByKey),
      x: slice.x,
      width: slice.width,
      height: slice.height,
    });
  }

  const nativeSvgVectors = Object.values(options.ir.assets).filter(
    (a) => a.kind === 'svg' || /\.svg$/i.test(a.file),
  ).length;
  const uniqueRasterFiles = uploadBatches.reduce((sum, b) => sum + b.fileCount, 0);
  const totalRasterBytes = uploadBatches.reduce((sum, b) => sum + b.totalBytes, 0);

  await fs.writeFile(path.join(mcpDir, 'upload-plan.json'), JSON.stringify({ batches: uploadBatches }, null, 2));

  const manifest = {
    version: 'stdir-figma-mcp/0.1',
    title: options.ir.meta.title,
    url: options.ir.meta.url,
    mode: options.ir.meta.mode ?? 'single',
    pageName: options.ir.page.name,
    assetSummary: {
      totalAssets: Object.keys(options.ir.assets).length,
      uniqueRasterFiles,
      nativeSvgVectors,
      totalRasterBytes,
      uploadBatches: uploadBatches.length,
    },
    fonts: options.ir.fonts,
    fontCaveat:
      'Figma MCP cloud runtimes (use_figma) only see Figma built-in fonts and Organization/Enterprise shared fonts — not local OS fonts. Use the local plugin in ../plugin/ when custom local .ttf/.otf fonts are required.',
    uploadPlan: 'upload-plan.json',
    panels: panelPlans,
  };
  await fs.writeFile(path.join(mcpDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const readme = [
    `# Figma Hybrid MCP Bundle — ${options.ir.meta.title || 'ST-DIR export'}`,
    '',
    `Emitted alongside \`../plugin/\` so you can import panels via Figma's official MCP (\`upload_assets\` + \`use_figma\`) and verify them through Figma's own rasteriser (\`get_screenshot\`).`,
    '',
    '## Assets',
    '',
    `- Unique raster files to upload: **${uniqueRasterFiles}** (~${Math.round(totalRasterBytes / 1024)} KB across **${uploadBatches.length}** batch(es) in \`upload-plan.json\`)`,
    `- Native editable SVG vectors (inlined via \`figma.createNodeFromSvg\`, no upload needed): **${nativeSvgVectors}**`,
    '',
    '## Execution order',
    '',
    '1. **Upload rasters (`upload_assets`)**: For each batch in `upload-plan.json`, call `upload_assets` with the listed `absPath` files and collect the `{ "<file>": "<imageHash>" }` map.',
    '2. **Build each panel (`use_figma`)**: For each entry in `manifest.json` → `panels`, inject the collected hash map as `__STDIR_ASSET_HASHES__` and execute `panel-<N>.use_figma.js`. Each script returns `{ frameId, layers, vectors, images, texts, missingHashes, warnings }`.',
    '3. **Verify through Figma rasteriser (`get_screenshot`)**: Call `get_screenshot(fileKey, nodeId: frameId)`, save the PNGs as `panel_0.png`..`panel_N.png` into a directory, and score them against the exported app:',
    '   ```bash',
    '   npx tsx src/figma/verify.ts --ir ../ir.json --app <app-dir> --figma-shots <shots-dir>',
    '   ```',
    '',
    '## Honest trade-off: MCP vs Local Plugin',
    '',
    '- **Custom local fonts**: Figma MCP (`use_figma`) runs in Figma cloud and cannot load local `.ttf`/`.otf` files from your machine (only built-in + Org/Enterprise shared fonts). For exact custom typography, install `../plugin/fonts/*.{ttf,otf}` locally and run `../plugin/manifest.json` in Figma Desktop.',
    '- **Why use this MCP bundle**: Zero plugin installation, native SVG vectors via `createNodeFromSvg`, chunked per-panel execution, and real Figma rasteriser verification via `get_screenshot`.',
    '',
  ].join('\n');
  await fs.writeFile(path.join(mcpDir, 'README.md'), readme, 'utf8');

  return {
    dir: mcpDir,
    panels: panelPlans.length,
    uploadBatches: uploadBatches.length,
    uniqueRasterFiles,
    nativeSvgVectors,
    totalRasterBytes,
  };
}
