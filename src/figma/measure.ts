/**
 * Measure the exported ST-DIR app in a real browser.
 *
 * Why not reuse `trace.json` rects: a trace rect is captured at the scroll stop
 * where the element was first observed, so it disagrees with the final document
 * position for animated nodes (measured on `runs/raw-sondaven`: only 86.4% of
 * elements have `rect[1] === s * maxScroll + state.y`). The exported app is the
 * artifact that already passed rendering, so its layout boxes are the geometry
 * the Figma file has to reproduce.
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
  src: string | null;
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
    const rawPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    let filePath = path.join(absRoot, rawPath);
    if (!filePath.startsWith(absRoot)) {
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
  const directText = (el) => {
    let out = '';
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += child.textContent;
    }
    return out.replace(/\\s+/g, ' ').trim();
  };
  // Accumulated ancestor scale: a box measured with getBoundingClientRect is
  // post-transform, but computed font-size is pre-transform. Without this
  // factor, text inside a scaled wrapper lands at the wrong visual size.
  const effScaleOf = (el) => {
    let s = 1, cur = el;
    while (cur && cur !== document.documentElement) {
      const t = getComputedStyle(cur).transform;
      if (t && t !== 'none') {
        const m = /matrix\\(([^)]+)\\)/.exec(t);
        if (m) {
          const p = m[1].split(',').map(Number);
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
    els.push({
      id: idOf(el),
      tag: el.tagName.toLowerCase(),
      parentId: nearestNodeAncestor(el),
      box,
      textBox: text.length > 0 ? textBoxOf(el, scrollY) : null,
      textLines: text.length > 0 ? text.split(/\\s+/).length : 0,
      textNodeCount: textNodes.length,
      effScale,
      transform: t,
      text,
      hasText: text.length > 0,
      src: el.getAttribute('src') || (el.tagName.toLowerCase() === 'svg' ? 'inline-svg' : null),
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
  const body = getComputedStyle(document.body);
  return {
    elements: els,
    document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
    fonts: Array.from(document.fonts).map((f) => ({ family: f.family, weight: f.weight, style: f.style, status: f.status })),
    background: body.backgroundColor,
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
    await page.waitForTimeout(settleMs);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);
    if (options.scrollTo !== undefined && options.scrollTo > 0) {
      await page.evaluate((y) => window.scrollTo(0, y), options.scrollTo);
      // Scroll-driven pages converge over ~1s; waiting the full second keeps the
      // measurement on the settled state instead of a mid-flight pose.
      await page.waitForTimeout(1200);
    }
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
