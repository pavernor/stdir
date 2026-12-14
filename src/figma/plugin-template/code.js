// ST-DIR → Figma importer (plugin main thread).
//
// Reads ir.json + assets from a local static server (declared in
// networkAccess.devAllowedDomains), builds the layer tree, and reports honestly
// what failed. The UI iframe drives progress.
const ORIGIN = '__STDIR_ORIGIN__';
const IR_URL = ORIGIN + '/ir.json';
const ASSET_BASE = ORIGIN + '/plugin/assets/';

figma.showUI(__html__, { width: 420, height: 340, themeColors: true });

figma.ui.onmessage = async (msg) => {
  if (msg.type === 'import') {
    await runImport();
  } else if (msg.type === 'close') {
    figma.closePlugin('Imported');
  } else if (msg.type === 'cancel') {
    figma.closePlugin('Cancelled');
  }
};

function post(type, payload) {
  figma.ui.postMessage(Object.assign({ type }, payload || {}));
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.json();
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return new Uint8Array(await res.arrayBuffer());
}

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

const BLEND_OK = new Set([
  'NORMAL', 'DARKEN', 'MULTIPLY', 'LINEAR_BURN', 'COLOR_BURN', 'LIGHTEN', 'SCREEN',
  'LINEAR_DODGE', 'COLOR_DODGE', 'OVERLAY', 'SOFT_LIGHT', 'HARD_LIGHT', 'DIFFERENCE',
  'EXCLUSION', 'HUE', 'SATURATION', 'COLOR', 'LUMINOSITY',
]);

async function loadFonts(fonts, report) {
  const loaded = new Map();
  for (const font of fonts) {
    const candidates = [
      { family: font.family, style: font.style },
      { family: font.family, style: 'Regular' },
      { family: 'Inter', style: font.style },
      { family: 'Inter', style: 'Regular' },
    ];
    let chosen = null;
    for (const candidate of candidates) {
      try {
        await figma.loadFontAsync(candidate);
        chosen = candidate;
        break;
      } catch (err) {
        // next candidate
      }
    }
    if (chosen) {
      loaded.set(font.family + '::' + font.style, chosen);
      if (chosen.family !== font.family) {
        report.push('font "' + font.family + ' ' + font.style + '" not installed — substituted ' + chosen.family + ' ' + chosen.style);
      }
    } else {
      report.push('font "' + font.family + ' ' + font.style + '" could not be loaded');
    }
  }
  return loaded;
}

async function runImport() {
  const started = Date.now();
  const report = [];
  const imageCache = new Map();

  let ir;
  try {
    ir = await fetchJson(IR_URL);
  } catch (err) {
    post('error', { message: 'Cannot read ir.json from ' + ORIGIN + '. Is the local server running? ' + err.message });
    return;
  }

  post('progress', { phase: 'fonts', done: 0, total: ir.nodes.length, message: 'Loading fonts' });
  const fonts = await loadFonts(ir.fonts || [], report);

  const pageName = (ir.page && ir.page.name) || 'ST-DIR reconstruction';
  let page = figma.root.children.find((p) => p.name === pageName);
  if (!page) {
    page = figma.createPage();
    page.name = pageName;
  }
  await figma.setCurrentPageAsync(page);

  const rootFrame = figma.createFrame();
  rootFrame.name = 'ST-DIR · ' + ((ir.meta && ir.meta.title) || 'page');
  rootFrame.resize(Math.max(1, ir.page.width), Math.max(1, ir.page.height));
  rootFrame.x = 0;
  rootFrame.y = 0;
  rootFrame.fills = [solidPaint(ir.page.background || '#ffffff')];
  rootFrame.clipsContent = false;
  page.appendChild(rootFrame);

  // Absolute document position of every placed node, so children can be placed
  // relative to their parent without reading absoluteTransform mid-build.
  const absPos = [{ x: 0, y: 0 }];
  const made = new Array(ir.nodes.length).fill(null);
  const indexOf = new Map();
  ir.nodes.forEach((node, index) => indexOf.set(node.id, index));

  async function imagePaintFor(assetKey) {
    const asset = ir.assets[assetKey];
    if (!asset) {
      report.push('asset ' + assetKey + ' missing from ir.assets');
      return null;
    }
    if (!imageCache.has(assetKey)) {
      try {
        const bytes = await fetchBytes(ASSET_BASE + asset.file);
        imageCache.set(assetKey, figma.createImage(bytes));
      } catch (err) {
        report.push('asset ' + asset.file + ': ' + err.message);
        imageCache.set(assetKey, null);
      }
    }
    const image = imageCache.get(assetKey);
    return image ? image : null;
  }

  let placed = 0;
  for (let i = 0; i < ir.nodes.length; i += 1) {
    const node = ir.nodes[i];
    if (i % 20 === 0) {
      post('progress', { phase: 'build', done: i, total: ir.nodes.length, message: 'Placing ' + node.kind + ' · ' + node.id });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    try {
      const parentIndex = node.parent === null ? -1 : node.parent;
      const parent = parentIndex < 0 ? rootFrame : made[parentIndex];
      if (!parent) {
        report.push('layer ' + node.id + ': parent missing, attached to the page frame');
      }
      const host = parent || rootFrame;
      const parentAbs = parentIndex < 0 ? { x: 0, y: 0 } : absPos[parentIndex] || { x: 0, y: 0 };

      let created = null;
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
        textNode.fills = [solidPaint(node.text.color)];
        created = textNode;
      } else if (node.kind === 'image' && node.image) {
        const rect = figma.createRectangle();
        host.appendChild(rect);
        rect.resize(Math.max(1, node.w), Math.max(1, node.h));
        const image = await imagePaintFor(node.image.asset);
        rect.fills = image
          ? [{ type: 'IMAGE', scaleMode: node.image.scaleMode === 'FIT' ? 'FIT' : 'FILL', imageHash: image.hash }]
          : [];
        if (node.cornerRadius) rect.cornerRadius = node.cornerRadius;
        created = rect;
      } else {
        // A `rect` node is a painted box with nothing inside: a rectangle is the
        // faithful primitive, and it keeps the layer count honest.
        const isRect = node.kind === 'rect';
        const shape = isRect ? figma.createRectangle() : figma.createFrame();
        host.appendChild(shape);
        shape.resize(Math.max(1, node.w), Math.max(1, node.h));
        if (!isRect) {
          shape.clipsContent = Boolean(node.clipsContent);
        }
        // Start from no paint: Figma's default rectangle fill is opaque grey, which
        // would show up on every structural layer that carries no paint.
        shape.fills = [];
        if (node.fills && node.fills.length > 0) {
          const paints = [];
          for (const fill of node.fills) {
            if (fill.type === 'solid') {
              paints.push(solidPaint(fill.color, fill.opacity, fill.blendMode));
            } else {
              const image = await imagePaintFor(fill.asset);
              if (image) paints.push({ type: 'IMAGE', scaleMode: fill.scaleMode || 'FILL', imageHash: image.hash });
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
      created.x = node.x - parentAbs.x;
      created.y = node.y - parentAbs.y;
      if (node.opacity !== undefined) created.opacity = node.opacity;
      if (node.blendMode && BLEND_OK.has(node.blendMode)) created.blendMode = node.blendMode;
      created.visible = node.visible !== false;

      made[i] = created;
      absPos[i] = { x: node.x, y: node.y };
      placed += 1;
    } catch (err) {
      report.push('layer ' + node.id + ' (' + node.kind + '): ' + err.message);
    }
  }

  figma.viewport.scrollAndZoomIntoView([rootFrame]);
  post('done', {
    layers: placed,
    total: ir.nodes.length,
    assets: Object.keys(ir.assets || {}).length,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    report: report.slice(0, 60),
    reportTotal: report.length,
  });
}
