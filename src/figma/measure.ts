/**
 * Measure the exported ST-DIR app in a real browser.
 *
 * Why not reuse `trace.json` rects: a trace rect is captured at the scroll stop
 * where the element was first observed, so it disagrees with the final document
 * position for animated nodes (measured on `runs/raw-sondaven`: only 86.4% of
 * elements have `rect[1] === s * maxScroll + state.y`). The exported app renders the
 * complete page, so its layout boxes are the geometry the Figma file has to reproduce.
 *
 * The app is not a certified reference: every `runs/raw-*` export fails the strict
 * `verify2` contract, so app-vs-IR scores prove internal consistency, not fidelity to
 * the original site.
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';

export interface MeasuredStyle {
  color: string;
  backgroundColor: string;
  backgroundImage: string;
  backgroundRepeat: string;
  backgroundSize: string;
  backgroundPosition: string;
  fontSize: number;
  fontWeight: number;
  fontFamily: string;
  lineHeightPx: number;
  letterSpacingPx: number;
  textTransform: string;
  textAlign: string;
  whiteSpace: string;
  borderRadius: number;
  opacity: number;
  zIndex: number | null;
  position: string;
  overflow: string;
  transform: string;
  mixBlendMode: string;
  objectFit: string;
  clipPath: string;
  boxShadow?: string;
  visibility: string;
  display: string;
  borderTop: { width: number; color: string };
  borderRight: { width: number; color: string };
  borderBottom: { width: number; color: string };
  borderLeft: { width: number; color: string };
}

export interface MeasuredElement {
  id: string;
  tag: string;
  /** Nearest ancestor element that is also a measured ST-DIR node. */
  parentId: string | null;
  /** Rendered box in document coordinates (post-transform, as painted). */
  box: { x: number; y: number; w: number; h: number };
  /** Tight bounding box of this element's own text runs, document coordinates. */
  textBox: { x: number; y: number; w: number; h: number; lines: number } | null;
  /** Word count of the direct text, for line-box sanity checks. */
  textLines: number;
  textNodeCount: number;
  /** Product of ancestor transform scales; 1 when nothing is scaled. */
  effScale: number;
  /** Post-layout transform matrix (identity omitted). */
  transform: string | null;
  /** Direct text of this element, without descendants' text. */
  text: string;
  /** True when the element renders at least one text run. */
  hasText: boolean;
  /** Visually hidden in CSS (sr-only / 1px clipped box / clip:rect(0) / off-box text-indent). */
  visuallyHidden?: boolean;
  src: string | null;
  /** Active media URL for `<video>` (poster or `<source>`), `[data-canvas-frames]`, or `[data-media-host]`. */
  resolvedMediaSrc?: string | null;
  /** Serialised markup of an inline <svg>, so vector content is not lost. */
  svgMarkup: string | null;
  style: MeasuredStyle;
  /** Child element ids in DOM order, kept for media/vector decisions. */
  childIds: string[];
  /** Elements that carry no box (display:none). */
  hidden: boolean;
}

export interface Measurement {
  url: string;
  viewport: [number, number];
  /** Scroll offset the boxes were measured at (document coordinates). */
  scrollY: number;
  document: { width: number; height: number };
  fonts: Array<{ family: string; weight: string; style: string; status: string }>;
  background: string;
  elements: MeasuredElement[];
  consoleErrors: string[];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export async function serveDir(root: string): Promise<{ url: string; close: () => Promise<void> }> {
  const absRoot = path.resolve(root);
  const server = http.createServer((req, res) => {
    let rawPath: string;
    try {
      rawPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    let filePath = path.resolve(absRoot, `.${path.posix.normalize(rawPath)}`);
    // A bare prefix check accepts `/root-evil` for root `/root`.
    if (filePath !== absRoot && !filePath.startsWith(absRoot + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    void (async () => {
      try {
        let stat = await fs.stat(filePath).catch(() => null);
        if (stat?.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
          stat = await fs.stat(filePath).catch(() => null);
        }
        if (!stat?.isFile()) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200, {
          'content-type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
          'content-length': stat.size,
          'cache-control': 'no-store',
        });
        createReadStream(filePath).pipe(res);
      } catch {
        res.writeHead(500).end('error');
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/** Collects layout boxes from pre-transform offsets so animated nodes keep a stable position. */
const COLLECT = `(() => {
  const nodes = Array.from(document.querySelectorAll('[data-node]'));
  const idOf = (el) => el.getAttribute('data-node');
  const px = (v) => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };
  const nearestNodeAncestor = (el) => {
    let cur = el.parentElement;
    while (cur) {
      const id = cur.getAttribute('data-node');
      if (id) return id;
      cur = cur.parentElement;
    }
    return null;
  };
  // Tight box of the element's own text runs. Used as the TEXT node box so the
  // measured wrapping width and alignment carry over exactly.
  const textBoxOf = (el, scrollY) => {
    const range = document.createRange();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, lines = 0;
    for (const child of el.childNodes) {
      if (child.nodeType !== Node.TEXT_NODE) continue;
      if (!child.textContent || !child.textContent.trim()) continue;
      range.selectNodeContents(child);
      for (const r of range.getClientRects()) {
        if (r.width <= 0 || r.height <= 0) continue;
        minX = Math.min(minX, r.left);
        minY = Math.min(minY, r.top);
        maxX = Math.max(maxX, r.right);
        maxY = Math.max(maxY, r.bottom);
        lines += 1;
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY + scrollY, w: maxX - minX, h: maxY - minY, lines };
  };
  // Rendered box at the measured scroll position, converted to document space.
  // Using the rendered rect (not the offsetParent chain) keeps the position the
  // browser actually paints for scroll-driven transforms; offset chains break on
  // fixed/sticky hosts and on transformed ancestors.
  const docBox = (el, scrollY) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height };
  };
  // Direct text runs, joined the way the browser lays them out: adjacent text nodes
  // and <br> must keep their word boundary, otherwise "made for" + "life." becomes
  // "made forlife." (observed on raw-floema and raw-garonzi1925).
  const NON_TEXT_TAGS = new Set(['STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE']);
  const directText = (el) => {
    // A <style> body is CSS, not page copy. It leaked into the file as a giant text
    // layer on raw-polpharmabiologics (".glow-btn { cursor: pointer; ... }").
    if (NON_TEXT_TAGS.has(el.tagName)) return '';
    let out = '';
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += child.textContent;
      else if (child.nodeName === 'BR') out += '\\n';
    }
    return out
      .replace(/\\u00a0/g, ' ')
      .replace(/[ \\t]*\\n[ \\t]*/g, '\\n')
      .replace(/[ \\t]{2,}/g, ' ')
      .trim();
  };
  // CSS-based visually-hidden (sr-only) detection. Never uses elementsFromPoint:
  // that returns empty for every element outside the viewport (wiping all below-fold
  // text in single mode) and skips every pointer-events:none heading (e.g. Shopify
  // elem_29 "Sidekick").
  const isVisuallyHidden = (el, cs, tb) => {
    const clip = (cs.clip || '').replace(/\\s+/g, '');
    if (
      clip === 'rect(0px,0px,0px,0px)' ||
      clip === 'rect(0px0px0px0px)' ||
      clip === 'rect(1px,1px,1px,1px)' ||
      clip === 'rect(1px1px1px1px)'
    ) {
      return true;
    }
    const cp = (cs.clipPath || '').replace(/\\s+/g, '');
    if (cp === 'inset(50%)' || cp === 'inset(100%)' || cp === 'polygon(0px0px,0px0px,0px0px)') {
      return true;
    }
    const r = el.getBoundingClientRect();
    const clipsX = cs.overflow === 'hidden' || cs.overflow === 'clip' || cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    const clipsY = cs.overflow === 'hidden' || cs.overflow === 'clip' || cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    if (clipsX && clipsY && r.width <= 1.5 && r.height <= 1.5) return true;
    if (clipsX && r.width <= 2 && tb && tb.w > 8) return true;
    if (clipsY && r.height <= 2 && tb && tb.h > 8) return true;
    const indent = px(cs.textIndent);
    if (clipsX && Math.abs(indent) > 500) return true;
    return false;
  };
  // Accumulated ancestor scale: a box measured with getBoundingClientRect is
  // post-transform, but computed font-size is pre-transform. Without this
  // factor, text inside a scaled wrapper lands at the wrong visual size.
  const effScaleOf = (el) => {
    let s = 1, cur = el;
    while (cur && cur !== document.documentElement) {
      const t = getComputedStyle(cur).transform;
      if (t && t !== 'none') {
        // GSAP and 3D stages emit matrix3d(...). Reading only matrix(...) silently
        // treated those as unscaled, so text inside a scaled 3D wrapper kept its
        // pre-transform font size.
        const m3 = /matrix3d\\(([^)]+)\\)/.exec(t);
        const m2 = /matrix\\(([^)]+)\\)/.exec(t);
        if (m3) {
          const p = m3[1].split(',').map(Number);
          const sx = Math.hypot(p[0], p[1], p[2]);
          const sy = Math.hypot(p[4], p[5], p[6]);
          const sz = Math.hypot(p[8], p[9], p[10]);
          const pick = [sx, sy, sz].filter((v) => Number.isFinite(v) && v > 0);
          if (pick.length > 0) s *= Math.max(...pick);
        } else if (m2) {
          const p = m2[1].split(',').map(Number);
          const sx = Math.hypot(p[0], p[1]);
          const sy = Math.hypot(p[2], p[3]);
          if (Number.isFinite(sx) && sx > 0) s *= sx;
          else if (Number.isFinite(sy) && sy > 0) s *= sy;
        }
      }
      cur = cur.parentElement;
    }
    return s;
  };
  // Resolve the actually painted media URL for composite hosts (<video>,
  // [data-canvas-frames="true"], [data-media-host="true"]) so storyboard panels
  // capture the exact frame active at this scroll stop instead of a stale fallback.
  const activeMediaSrc = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'video') {
      const poster = el.getAttribute('poster');
      if (poster) return poster;
      const direct = el.getAttribute('src');
      if (direct) return direct;
      const source = el.querySelector('source[src]');
      return source ? source.getAttribute('src') : null;
    }
    if (el.getAttribute('data-canvas-frames') === 'true') {
      let bestSrc = null;
      let bestOpacity = 0.05;
      for (const img of el.querySelectorAll('img[data-canvas-frame]')) {
        const op = Number.parseFloat(getComputedStyle(img).opacity);
        const s = img.getAttribute('src');
        if (s && Number.isFinite(op) && op > bestOpacity) {
          bestOpacity = op;
          bestSrc = s;
        }
      }
      return bestSrc;
    }
    if (el.getAttribute('data-media-host') === 'true') {
      const posterImg = el.querySelector('img[data-media-poster], img[data-media-fallback]');
      if (posterImg) {
        const s = posterImg.getAttribute('src');
        if (s) return s;
      }
      const vid = el.querySelector('video[data-media-content], video');
      if (vid) {
        const poster = vid.getAttribute('poster');
        if (poster) return poster;
        const direct = vid.getAttribute('src');
        if (direct) return direct;
        const source = vid.querySelector('source[src]');
        if (source) return source.getAttribute('src');
      }
    }
    return null;
  };
  const els = [];
  const scrollY = window.scrollY;
  for (const el of nodes) {
    const cs = getComputedStyle(el);
    const hidden = cs.display === 'none' || cs.visibility === 'hidden';
    const t = cs.transform && cs.transform !== 'none' ? cs.transform : null;
    const box = docBox(el, scrollY);
    const effScale = effScaleOf(el);
    const textNodes = Array.from(el.childNodes).filter(
      (c) => c.nodeType === Node.TEXT_NODE && c.textContent && c.textContent.trim(),
    );
    const text = directText(el);
    const textBox = text.length > 0 ? textBoxOf(el, scrollY) : null;
    els.push({
      id: idOf(el),
      tag: el.tagName.toLowerCase(),
      parentId: nearestNodeAncestor(el),
      box,
      textBox,
      textLines: text.length > 0 ? text.split(/\\s+/).length : 0,
      textNodeCount: textNodes.length,
      effScale,
      transform: t,
      text,
      hasText: text.length > 0,
      visuallyHidden: text.length > 0 ? isVisuallyHidden(el, cs, textBox) : false,
      src: el.getAttribute('src'),
      resolvedMediaSrc: activeMediaSrc(el),
      svgMarkup: el.tagName.toLowerCase() === 'svg' ? el.outerHTML : null,
      style: {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        backgroundImage: cs.backgroundImage === 'none' ? '' : cs.backgroundImage,
        backgroundRepeat: cs.backgroundRepeat,
        backgroundSize: cs.backgroundSize,
        backgroundPosition: cs.backgroundPosition,
        fontSize: px(cs.fontSize),
        fontWeight: Number.parseInt(cs.fontWeight, 10) || 400,
        fontFamily: (cs.fontFamily || '').split(',')[0].replace(/["']/g, '').trim(),
        lineHeightPx: cs.lineHeight === 'normal' ? px(cs.fontSize) * 1.2 : px(cs.lineHeight),
        letterSpacingPx: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing),
        textTransform: cs.textTransform,
        textAlign: cs.textAlign,
        whiteSpace: cs.whiteSpace,
        borderRadius: px(cs.borderTopLeftRadius),
        opacity: Number.parseFloat(cs.opacity),
        zIndex: cs.zIndex === 'auto' ? null : Number.parseInt(cs.zIndex, 10),
        position: cs.position,
        overflow: cs.overflow,
        transform: cs.transform === 'none' ? '' : cs.transform,
        mixBlendMode: cs.mixBlendMode,
        objectFit: cs.objectFit,
        clipPath: cs.clipPath === 'none' ? '' : cs.clipPath,
        boxShadow: cs.boxShadow === 'none' ? '' : cs.boxShadow,
        visibility: cs.visibility,
        display: cs.display,
        borderTop: { width: px(cs.borderTopWidth), color: cs.borderTopColor },
        borderRight: { width: px(cs.borderRightWidth), color: cs.borderRightColor },
        borderBottom: { width: px(cs.borderBottomWidth), color: cs.borderBottomColor },
        borderLeft: { width: px(cs.borderLeftWidth), color: cs.borderLeftColor },
      },
      childIds: Array.from(el.children).map((c) => c.getAttribute('data-node')).filter(Boolean),
      hidden,
    });
  }
  const rootHost = document.querySelector('[data-stdir-root="true"]');
  const pickBg = (el) => {
    if (!el) return '';
    const c = getComputedStyle(el).backgroundColor;
    return c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent' ? c : '';
  };
  const background =
    pickBg(rootHost) || pickBg(document.body) || pickBg(document.documentElement) || 'rgb(255, 255, 255)';
  return {
    elements: els,
    document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
    fonts: Array.from(document.fonts).map((f) => ({ family: f.family, weight: f.weight, style: f.style, status: f.status })),
    background,
  };
})()`;

export interface MeasureOptions {
  /** Directory of the built export (contains index.html). */
  distDir: string;
  viewport?: [number, number];
  /** Extra settle time after load for fonts and scroll-driven initial states. */
  settleMs?: number;
  browser?: Browser;
  /**
   * Scroll offset to measure at, in CSS pixels. Use a specific stop for pages
   * whose layout is scroll-driven: a pinned section stack only has one visible
   * arrangement per scroll position, so a single rest state cannot represent it.
   */
  scrollTo?: number;
  /**
   * Offsets to visit in order before measuring `scrollTo`. Scroll-driven state
   * (odometer digits, pinned progress) depends on scroll history, so a direct jump
   * and a walk through the stops produce different pixels. Both sides of a
   * comparison must use the same path.
   */
  arrivalPath?: number[];
  /** Upper bound for waiting on a stable render before measuring anyway. */
  settleCapMs?: number;
}

/**
 * Waits until the rendered state stops changing.
 *
 * Signature = position + size + opacity for every `[data-node]`. Three consecutive
 * identical samples mean the page has stopped moving, which is what "settled" has to
 * mean for a measured snapshot. A fixed timeout cannot express this: animation
 * duration varies per site (raw-garonzi1925 needs >3.7s).
 */
export async function waitForSettled(
  page: Page,
  capMs: number,
  minWaitMs = 2000,
): Promise<{ stable: boolean; waitedMs: number }> {
  const started = Date.now();
  let previous = '';
  let identical = 0;
  // Entrance animations pause mid-flight (raw-garonzi1925 holds 0.022 for several
  // hundred ms before jumping to 1.0), so a short identical streak is not stability.
  // Require a minimum wait plus a sustained unchanged window.
  const requiredSamples = 6;
  while (Date.now() - started < capMs) {
    await page.waitForTimeout(140);
    const signature = await page.evaluate(() => {
      const parts: string[] = [];
      for (const el of document.querySelectorAll('[data-node]')) {
        const r = el.getBoundingClientRect();
        parts.push(
          `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}@${getComputedStyle(el).opacity}`,
        );
      }
      return parts.join('|');
    });
    if (signature === previous) {
      identical += 1;
      if (identical >= requiredSamples && Date.now() - started >= minWaitMs) {
        return { stable: true, waitedMs: Date.now() - started };
      }
    } else {
      identical = 0;
      previous = signature;
    }
  }
  return { stable: false, waitedMs: Date.now() - started };
}

export async function measureExport(options: MeasureOptions): Promise<Measurement> {
  const viewport = options.viewport ?? [1440, 900];
  const settleMs = options.settleMs ?? 2500;
  const server = await serveDir(options.distDir);
  const ownBrowser = !options.browser;
  const browser = options.browser ?? (await chromium.launch({ headless: true }));
  const page: Page = await browser.newPage({ viewport: { width: viewport[0], height: viewport[1] } });
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err).slice(0, 300)}`));
  try {
    await page.goto(server.url, { waitUntil: 'load' });
    // Fonts change text metrics, so measurement must wait for them exactly as the
    // capture side does; otherwise the same offset yields different text boxes.
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(settleMs);
    // Arrival protocol must match `captureAtOffsets` exactly, including "do not
    // visit 0 first": scroll-driven counters record their phase from the scroll
    // history, and an extra dwell at the top made the measurement show a different
    // odometer value than the reference capture of the same offset.
    const target = options.scrollTo ?? 0;
    const path = options.arrivalPath;
    if (path && path.length > 0) {
      for (const stop of path) {
        await page.evaluate((y) => window.scrollTo(0, y), stop);
        await waitForSettled(page, 6000, 300);
      }
    }
    await page.evaluate((y) => window.scrollTo(0, y), target);
    // A fixed delay is not a settle protocol. Measured on raw-garonzi1925: the
    // entrance animation still sits at opacity 0.022 after 3.7s and only reaches 1.0
    // later, so every timeout guess captured a faded page. Wait for the rendered
    // state itself to stop changing instead.
    await waitForSettled(page, options.settleCapMs ?? 15000);
    const raw = (await page.evaluate(COLLECT)) as Omit<Measurement, 'url' | 'consoleErrors'>;
    return {
      url: server.url,
      viewport,
      scrollY: options.scrollTo ?? 0,
      document: raw.document,
      fonts: raw.fonts,
      background: raw.background,
      elements: raw.elements,
      consoleErrors,
    };
  } finally {
    await page.close();
    if (ownBrowser) await browser.close();
    await server.close();
  }
}
