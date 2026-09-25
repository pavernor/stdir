/**
 * Media observation contract (Stage 1/2 diagnostics, read-only).
 *
 * One browser-side extraction used by:
 *   - scripts/media-evidence-live.mjs  (COLLINS live corroboration)
 *   - scripts/media-fixture-probe.mjs  (fixture ground-truth checks)
 *
 * Nothing here touches the pipeline (probe/DSL/compiler/evaluator).  The schema
 * is intentionally a superset of the compact sensor: it adds readyState /
 * networkState / error / paint-top information that the frozen trace cannot
 * carry.
 */

export const MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'SVG', 'PICTURE']);
export const MEDIA_CUSTOM = /player|viewer|model|video|carousel|slider|media/i;

/** Runs in the page. Returns a serializable snapshot of every visible node. */
export function observeMediaSnapshot() {
  // NOTE: page.evaluate serializes only this function — module-scope constants
  // such as MEDIA_TAGS are NOT available inside the page. Keep page-side sets
  // local or the custom-element branch throws and silently drops the host.
  const MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'SVG', 'PICTURE']);
  const round = (v) => Math.round(v * 100) / 100;
  const out = { nodes: [], viewport: [window.innerWidth, window.innerHeight], dpr: window.devicePixelRatio };

  function lightPath(el) {
    const parts = [];
    let cur = el;
    while (cur && cur.parentElement) {
      const parent = cur.parentElement;
      const idx = Array.prototype.indexOf.call(parent.children, cur);
      parts.unshift(`${cur.tagName.toLowerCase()}:${idx}`);
      cur = parent;
    }
    return parts.join('/');
  }

  function pathOf(el) {
    const root = el.getRootNode();
    if (root instanceof ShadowRoot) {
      const hostPath = pathOf(root.host);
      const parts = [];
      let cur = el;
      while (cur && cur.parentNode) {
        const parent = cur.parentNode;
        const idx = Array.prototype.indexOf.call(parent.children, cur);
        parts.unshift(`${cur.tagName.toLowerCase()}:${idx}`);
        if (parent === root) break;
        cur = parent;
      }
      return `${hostPath}>>${parts.join('/')}`;
    }
    return lightPath(el);
  }

  /** Deepest painted element at a viewport point, climbing open shadow roots. */
  function paintTop(x, y) {
    let root = document;
    let el = null;
    for (let depth = 0; depth < 12; depth += 1) {
      const hit = root.elementFromPoint(x, y);
      if (!hit) break;
      el = hit;
      if (hit.shadowRoot) {
        root = hit.shadowRoot;
        continue;
      }
      break;
    }
    return el ? { path: pathOf(el), tag: el.tagName.toLowerCase() } : null;
  }

  function describe(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    const root = el.getRootNode();
    const inShadow = root instanceof ShadowRoot;
    const node = {
      path: pathOf(el),
      tag: el.tagName.toLowerCase(),
      inShadow,
      shadowHostPath: inShadow ? pathOf(root.host) : null,
      rect: [round(r.left + window.scrollX), round(r.top + window.scrollY), round(r.width), round(r.height)],
      viewportRect: [round(r.left), round(r.top), round(r.width), round(r.height)],
      style: {
        position: cs.position,
        transform: cs.transform,
        opacity: Number(cs.opacity),
        clipPath: cs.clipPath,
        objectFit: cs.objectFit,
        backgroundColor: cs.backgroundColor,
        visibility: cs.visibility,
        overflow: cs.overflow,
        zIndex: cs.zIndex,
      },
    };
    if (el.id) node.domId = el.id;
    const cls = (el.getAttribute('class') || '').trim();
    if (cls) node.className = cls.slice(0, 200);

    // Media state (native or custom element attributes).
    if (el.tagName === 'VIDEO') {
      node.media = 'video';
      node.readyState = el.readyState;
      node.networkState = el.networkState;
      node.errorCode = el.error ? el.error.code : null;
      node.paused = el.paused;
      node.currentTime = round(el.currentTime);
      node.duration = Number.isFinite(el.duration) ? round(el.duration) : null;
      node.videoWidth = el.videoWidth;
      node.videoHeight = el.videoHeight;
      node.currentSrc = el.currentSrc || el.getAttribute('src') || '';
      node.posterAttr = el.getAttribute('poster') || '';
    } else if (el.tagName === 'IMG') {
      node.media = 'image';
      node.complete = el.complete;
      node.naturalWidth = el.naturalWidth;
      node.naturalHeight = el.naturalHeight;
      node.currentSrc = el.currentSrc || el.getAttribute('src') || '';
    } else if (MEDIA_TAGS.has(el.tagName)) {
      node.media = el.tagName.toLowerCase();
    } else if (el.tagName.includes('-')) {
      const hasShadow = Boolean(el.shadowRoot);
      const shadowHasMedia = hasShadow
        && Array.from(el.shadowRoot.querySelectorAll('*')).some((x) => MEDIA_TAGS.has(x.tagName));
      if (hasShadow && shadowHasMedia) node.media = 'custom-shadow-media';
      else if (hasShadow) node.media = 'custom-shadow';
    }

    // Paint-top evidence for media hosts.
    if (node.media && r.width > 0 && r.height > 0) {
      node.topAtCenter = paintTop(round(r.left + r.width / 2), round(r.top + r.height / 2));
      node.hasShadowRoot = Boolean(el.shadowRoot);
    }
    return node;
  }

  function visit(root) {
    for (const el of root.children) {
      try {
        const d = describe(el);
        if (d) out.nodes.push(d);
      } catch {
        /* detached or cross-origin node */
      }
      if (el.shadowRoot) visit(el.shadowRoot);
      visit(el);
    }
  }

  visit(document.documentElement);
  out.capturedAtMs = Math.round(performance.now() * 100) / 100;
  out.epochMs = Date.now();
  out.scrollX = round(window.scrollX);
  out.scrollY = round(window.scrollY);
  return out;
}

/** Convenience wrapper: page.evaluate + provenance envelope. */
export async function snapshotMedia(page) {
  const snapshot = await page.evaluate(observeMediaSnapshot);
  return { url: page.url(), takenAt: new Date().toISOString(), ...snapshot };
}

/** Wait until every video with a source reaches HAVE_CURRENT_DATA (or timeout). */
export async function waitMediaReady(page, timeoutMs) {
  const predicate = (timeout) => new Promise((resolve) => {
    const started = performance.now();
    const check = () => {
      const videos = [];
      const visit = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.tagName === 'VIDEO') videos.push(el);
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      };
      visit(document);
      const withSource = videos.filter((v) => Boolean(v.currentSrc || v.getAttribute('src') || v.querySelector('source')));
      const allReady = withSource.length > 0 && withSource.every((v) => v.readyState >= 2 || v.error);
      if (allReady) return resolve({ ready: true, videos: withSource.length, elapsedMs: Math.round(performance.now() - started) });
      if (performance.now() - started > timeout) {
        return resolve({ ready: false, videos: withSource.length, elapsedMs: Math.round(performance.now() - started) });
      }
      setTimeout(check, 100);
    };
    check();
  });
  return page.evaluate(predicate, timeoutMs);
}

/** Primary media hosts = media nodes outside shadow roots. Internals stay internal. */
export function classifyMedia(snapshot) {
  const primary = [];
  const internal = [];
  for (const node of snapshot.nodes) {
    if (!node.media) continue;
    if (node.inShadow) internal.push(node);
    else primary.push(node);
  }
  return { primary, internal };
}

/** Rect offset [dx, dy, dw, dh] of `child` relative to `host`. */
export function rectOffset(hostRect, childRect) {
  return [
    Math.round((childRect[0] - hostRect[0]) * 100) / 100,
    Math.round((childRect[1] - hostRect[1]) * 100) / 100,
    Math.round((childRect[2] - hostRect[2]) * 100) / 100,
    Math.round((childRect[3] - hostRect[3]) * 100) / 100,
  ];
}

/** IoU over rects; used to bind a live observation to a frozen-trace box. */
export function rectIoU(a, b) {
  const xOverlap = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const yOverlap = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const intersection = xOverlap * yOverlap;
  const union = a[2] * a[3] + b[2] * b[3] - intersection;
  return union > 0 ? intersection / union : 0;
}
