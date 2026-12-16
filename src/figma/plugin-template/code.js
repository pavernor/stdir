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

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.text();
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
    .replace(/\b(variable|vf|thin|extralight|ultralight|light|regular|normal|book|roman|medium|semibold|demibold|bold|extrabold|ultrabold|heavy|black|italic|oblique)\b/gi, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripFoundryPrefix(name) {
  return String(name || '').replace(/^pp\s+/i, '').trim();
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

    // 1. Exact OpenType name table match (from font binary nameID 16/17 or 1/2).
    if (font.figmaFamily) {
      pushCandidate(font.figmaFamily, font.figmaStyle || font.style, false);
      pushCandidate(font.figmaFamily, font.style, false);
      pushCandidate(font.figmaFamily, 'Regular', false);
    }

    // 2. Fuzzy/normalized match against installed/available Figma fonts.
    if (byNormFamily) {
      const familyProbes = [];
      const addProbe = (name, exactFigma) => {
        const key = normFont(name);
        if (key.length < 3) return;
        if (!familyProbes.some((p) => p.key === key)) {
          familyProbes.push({ key, exactFigma: Boolean(exactFigma) });
        }
      };
      if (font.figmaFamily) addProbe(font.figmaFamily, true);
      addProbe(font.family, false);
      if (font.figmaFamily) {
        const stripped = stripStyleTokens(font.figmaFamily);
        addProbe(stripped, false);
        addProbe(stripFoundryPrefix(stripped), false);
      }
      const strippedCss = stripStyleTokens(font.family);
      addProbe(strippedCss, false);
      addProbe(stripFoundryPrefix(strippedCss), false);

      for (const probe of familyProbes) {
        const entries = byNormFamily.get(probe.key);
        if (!entries || entries.length === 0) continue;
        const preferred = probe.exactFigma
          ? [font.figmaStyle, font.style, 'Regular']
          : [font.style, font.figmaStyle, 'Regular'];
        const picked = pickStyleFromFamily(entries, preferred, font.weight);
        if (picked) pushCandidate(picked.family, picked.style, false);
      }
    }

    // 3. Direct CSS family attempts (when listAvailableFontsAsync is unavailable).
    pushCandidate(font.family, font.style, false);
    pushCandidate(font.family, 'Regular', false);

    // 4. Final honest fallback to Inter.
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
        report.push('font ' + wanted + ' not installed — substituted ' + chosen.family + ' ' + chosen.style);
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
  const svgCache = new Map();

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

  async function svgMarkupFor(assetKey) {
    const asset = ir.assets[assetKey];
    if (!asset) {
      report.push('asset ' + assetKey + ' missing from ir.assets');
      return null;
    }
    if (!svgCache.has(assetKey)) {
      try {
        const text = await fetchText(ASSET_BASE + asset.file);
        svgCache.set(assetKey, text);
      } catch (err) {
        report.push('svg asset ' + asset.file + ': ' + err.message);
        svgCache.set(assetKey, null);
      }
    }
    return svgCache.get(assetKey) || null;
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
          // A substituted font is usually wider than the captured one, so the measured
          // box wraps a string that was single-line on the site. Measure the natural
          // width and widen the box (shifting x for centered/right-aligned labels);
          // keeping the wrap would clip against the fixed single-line height.
          textNode.textAutoResize = 'WIDTH_AND_HEIGHT';
          const natural = textNode.width;
          textNode.textAutoResize = 'NONE';
          if (natural > node.w + 0.5) {
            const delta = natural - node.w;
            textNode.resize(natural, Math.max(1, node.h));
            if (node.text.align === 'CENTER') adjustX = -delta / 2;
            else if (node.text.align === 'RIGHT') adjustX = -delta;
            report.push('layer ' + node.id + ': widened single-line text ' + Math.round(node.w) + ' -> ' + Math.round(natural) + 'px (font substitution)');
          }
        }
        textNode.fills = [solidPaint(node.text.color, node.text.opacity)];
        created = textNode;
      } else if (node.kind === 'image' && node.image) {
        const asset = ir.assets[node.image.asset];
        const isSvgAsset = Boolean(asset && (asset.kind === 'svg' || /\.svg$/i.test(asset.file)));
        const hasChildren = ir.nodes.some((other) => other.parent === i);
        if (isSvgAsset && typeof figma.createNodeFromSvg === 'function') {
          const markup = await svgMarkupFor(node.image.asset);
          if (markup) {
            try {
              const svgFrame = figma.createNodeFromSvg(markup);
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
            } catch (err) {
              report.push('layer ' + node.id + ': createNodeFromSvg failed (' + err.message + ')');
              const fallback = figma.createFrame();
              host.appendChild(fallback);
              fallback.resize(Math.max(1, node.w), Math.max(1, node.h));
              fallback.fills = [];
              created = fallback;
            }
          } else {
            const fallback = figma.createFrame();
            host.appendChild(fallback);
            fallback.resize(Math.max(1, node.w), Math.max(1, node.h));
            fallback.fills = [];
            created = fallback;
          }
        } else if (hasChildren) {
          // A Rectangle cannot hold children. If the IR still says this node has some
          // (a stale bundle, or a container misread as media), paint inside a frame so
          // the subtree is not lost.
          const frame = figma.createFrame();
          host.appendChild(frame);
          frame.resize(Math.max(1, node.w), Math.max(1, node.h));
          frame.clipsContent = Boolean(node.clipsContent);
          frame.fills = [];
          const fill = figma.createRectangle();
          frame.appendChild(fill);
          fill.resize(Math.max(1, node.w), Math.max(1, node.h));
          fill.x = 0;
          fill.y = 0;
          const image = await imagePaintFor(node.image.asset);
          fill.fills = image
            ? [{ type: 'IMAGE', scaleMode: node.image.scaleMode === 'FIT' ? 'FIT' : 'FILL', imageHash: image.hash }]
            : [];
          if (node.cornerRadius) fill.cornerRadius = node.cornerRadius;
          report.push('layer ' + node.id + ': image node has children; painted inside a frame');
          created = frame;
        } else {
          const rect = figma.createRectangle();
          host.appendChild(rect);
          rect.resize(Math.max(1, node.w), Math.max(1, node.h));
          const image = await imagePaintFor(node.image.asset);
          rect.fills = image
            ? [{ type: 'IMAGE', scaleMode: node.image.scaleMode === 'FIT' ? 'FIT' : 'FILL', imageHash: image.hash }]
            : [];
          if (node.cornerRadius) rect.cornerRadius = node.cornerRadius;
          created = rect;
        }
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
            } else if (fill.type === 'gradient-linear') {
              paints.push(gradientLinearPaint(fill));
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
      created.x = node.x - parentAbs.x + adjustX;
      created.y = node.y - parentAbs.y;
      if (node.opacity !== undefined) created.opacity = node.opacity;
      if (node.blendMode && BLEND_OK.has(node.blendMode)) created.blendMode = node.blendMode;
      if (node.effects && node.effects.length > 0 && 'effects' in created) {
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
