import path from 'node:path';
import fs from 'fs-extra';
import type { Page } from 'playwright';
import { arriveAtScrollProgress, jumpToScrollProgress, readScrollOffset, WINDOW_OWNER, type ScrollDriverKind, type ScrollOwner } from './scroll-owner.js';
import type { RenderingParadigm } from './types.js';

export interface PreSweepResult {
  preserveSelectors: string[];
  revealedTextBySelector: Record<string, string>;
  /** Owner actually jumped. Container never falls through to window.scrollTo. */
  scrollDriver: ScrollDriverKind;
}

export interface CanvasLayerInfo {
  selector: string;
  rect: [number, number, number, number];
  position: string;
  zIndex: number | null;
  pointerEvents: string;
  stackRelationToMain: 'behind-main' | 'above-main' | 'inside-main' | 'no-main';
}

export interface WebglDomProxyInfo {
  selector: string;
  tag: string;
  rect: [number, number, number, number];
  visibility: string;
  attributes: Record<string, string>;
  src?: string;
}

export interface WebglShaderSnippet {
  kind: 'vertex' | 'fragment' | 'glsl';
  uniforms: string[];
  preview: string;
}

export interface WebglIntelligenceReport {
  renderingParadigm: RenderingParadigm;
  detectedLibraries: string[];
  canvases: CanvasLayerInfo[];
  domProxies: WebglDomProxyInfo[];
  discoveredAssetUrls: string[];
  shaders: WebglShaderSnippet[];
}

/**
 * Multi-scroll pre-sweep BEFORE `prune()` runs at `s = 0`.
 * Triggers ScrollTrigger `onEnter` callbacks, ScrambleText populations, lazy images,
 * and dynamic WebGL portals so elements that are empty/hidden at `s = 0` are retained
 * with their real settled text.
 */
export async function preSweepScrollDom(
  page: Page,
  steps?: number[],
  owner: ScrollOwner = WINDOW_OWNER,
): Promise<PreSweepResult> {
  const stops = steps ?? [0.1, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 0.8, 1.0];
  try {
    await page.evaluate('globalThis.__name ||= (f) => f');
    await page.evaluate(() => {
      for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img'))) {
        if (img.loading === 'lazy') img.loading = 'eager';
      }
    });
    // Teks yang ada di DOM tetapi tak terlihat di s=0 (panel akordeon
    // height:0 / overflow:hidden). innerText mengosongkannya dan prune
    // membuang kotak 0×0, jadi scroll-reveal tidak pernah masuk trace.
    // Tandai daun itu; saat scroll membukanya, simpan kotak terbuka.
    await page.evaluate(() => {
      const hiddenByCollapse = (el: Element): boolean => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return true;
        for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
          const cs = getComputedStyle(node);
          const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
          const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
          // `auto|scroll|overlay` = viewport yang bisa di-scroll, bukan klip:
          // isi di luar tepinya dijangkau lewat scroll, bukan disembunyikan.
          // Tanpa pengecualian ini setiap daun di bawah lipatan scroll container
          // ditandai "terlipat" lalu diberi kotak dokumen palsu (data-stdir-reveal),
          // sehingga node seperti paragraf about two26 hilang dari trace.
          const scrollsX = cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay';
          const scrollsY = cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay';
          if (!clipsX && !clipsY) continue;
          const nr = node.getBoundingClientRect();
          const outsideX = r.right <= nr.left + 1 || r.left >= nr.right - 1;
          const outsideY = r.bottom <= nr.top + 1 || r.top >= nr.bottom - 1;
          if ((outsideX && clipsX && !scrollsX) || (outsideY && clipsY && !scrollsY)) return true;
        }
        return false;
      };
      let marked = 0;
      const isSvgNs = (el: Element): boolean => el.namespaceURI === 'http://www.w3.org/2000/svg';
      // Kuota daun ber-teks terlipat: 48. Kuota terpisah untuk akar svg
      // terlipat dan kontainer ber-paint/border terlipat: 24. Tanpa pemisahan
      // ini kuota lama (24) habis di <tspan> marquee hero (svg mengelola
      // geometri reveal-nya sendiri) sebelum menyentuh seksi bawah — ilustrasi
      // dan pill layanan two26 tidak pernah masuk trace (stop 0.75).
      const leafQuota = 48;
      const shapeQuota = 24;
      let shapeMarked = 0;
      const painted = (el: Element): boolean => {
        try {
          const cs = getComputedStyle(el);
          if (cs.borderWidth && parseFloat(cs.borderTopWidth) > 0) return true;
          const bg = cs.backgroundColor;
          return Boolean(bg) && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
        } catch {
          return false;
        }
      };
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (marked >= leafQuota) break;
        if (isSvgNs(el)) continue;
        if (el.children.length > 0) continue;
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text.length < 8 || text.length > 240) continue;
        if (!hiddenByCollapse(el)) continue;
        el.setAttribute('data-stdir-collapsed', '1');
        marked += 1;
      }
      // Bentuk terlipat: akar svg (ilustrasi celah kata yang melebar saat
      // scroll) dan kontainer ber-paint/border (pill ber-border). Konten di
      // dalamnya tetap ditandai lewat daunnya masing-masing.
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (shapeMarked >= shapeQuota) break;
        if (el.hasAttribute('data-stdir-collapsed')) continue;
        const tag = el.tagName.toLowerCase();
        const isSvgRoot = tag === 'svg';
        if (!isSvgRoot && (isSvgNs(el) || el.children.length === 0)) continue;
        if (!isSvgRoot && !painted(el)) continue;
        if (!hiddenByCollapse(el)) continue;
        el.setAttribute('data-stdir-collapsed', '1');
        shapeMarked += 1;
      }
      // STAGE115: teks yang `visibility: hidden` di s=0 (mis. seksi testimonial
      // jauh di bawah lipatan yang baru diset `visibility: visible` saat scroll
      // masuk viewport) ditandai `data-stdir-hidden-top="1"`. Selama pre-sweep,
      // hanya yang BENAR-BENAR berubah menjadi `visibility: visible` yang diberi
      // `data-stdir-reveal` (drawer yang tetap hidden sepanjang halaman tidak disentuh).
      const hiddenLeafQuota = 256;
      let hiddenMarked = 0;
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (hiddenMarked >= hiddenLeafQuota) break;
        if (isSvgNs(el) || el.hasAttribute('data-stdir-collapsed')) continue;
        if (el.children.length > 0) continue;
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text.length < 4 || text.length > 400) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility !== 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        el.setAttribute('data-stdir-hidden-top', '1');
        hiddenMarked += 1;
      }
    });

    const initialEmptyTextPaths = await page.evaluate(() => {
      const pathOf = (el: Element): string => {
        const parts: string[] = [];
        for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
          if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
            parts.unshift(`#${CSS.escape(node.id)}`);
            break;
          }
          const siblings = Array.from(node.parentElement?.children ?? []);
          parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
        }
        return parts.join(' > ');
      };
      const emptyPaths: string[] = [];
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (el.hasAttribute('data-node')) continue;
        if (el.children.length > 0) continue;
        const text = (el.textContent ?? '').trim();
        if (text.length === 0) emptyPaths.push(pathOf(el));
      }
      return emptyPaths;
    });

    const initialMainTop = await page.evaluate(
      () => (document.querySelector('main') ?? document.body.firstElementChild ?? document.body).getBoundingClientRect().top,
    );
    const emptyAtTop = new Set(initialEmptyTextPaths);
    const revealedTextBySelector: Record<string, string> = {};
    const preserveSet = new Set<string>();

    for (const progress of stops) {
      await jumpToScrollProgress(page, progress, owner);
      await page.waitForTimeout(160);
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );

      const stepFindings = await page.evaluate((owner) => {
        const pathOf = (el: Element): string => {
          const parts: string[] = [];
          for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
            if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
              parts.unshift(`#${CSS.escape(node.id)}`);
              break;
            }
            const siblings = Array.from(node.parentElement?.children ?? []);
            parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
          }
          return parts.join(' > ');
        };
        const found: Array<{ selector: string; text: string; isMediaOrProxy: boolean }> = [];
        for (const el of Array.from(document.querySelectorAll('body *'))) {
          if (el.hasAttribute('data-node')) continue;
          const tag = el.tagName.toLowerCase();
          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;
          const r = el.getBoundingClientRect();
          const isProxy =
            tag === 'canvas' ||
            el.hasAttribute('data-ghost-image') ||
            el.hasAttribute('data-webgl') ||
            el.hasAttribute('data-sampler') ||
            el.hasAttribute('data-three') ||
            (tag === 'img' && Boolean((el as HTMLImageElement).currentSrc || el.getAttribute('src')));
          if (isProxy && r.width >= 16 && r.height >= 16) {
            found.push({ selector: pathOf(el), text: '', isMediaOrProxy: true });
            continue;
          }
          if (el.children.length === 0 && r.width >= 8 && r.height >= 8) {
            const scramble = (el.getAttribute('data-scramble-text') ?? '').replace(/\s+/g, ' ').trim();
            const text = scramble || (el.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (text.length >= 2) {
              found.push({ selector: pathOf(el), text, isMediaOrProxy: false });
            }
          }
          // Panel/bentuk terlipat APA PUN (daun ber-teks, akar svg, kontainer
          // ber-paint) yang kini ter-render: rekam kotak dokumennya supaya
          // prune di s=0 masih punya geometri (ilustrasi celah kata + pill
          // ber-border layanan two26). Tanpa ini elemen hilang dari trace.
          const wasCollapsed = el.getAttribute('data-stdir-collapsed') === '1';
          const wasHiddenTop = el.getAttribute('data-stdir-hidden-top') === '1' && cs.visibility === 'visible';
          if ((wasCollapsed || wasHiddenTop) && !el.hasAttribute('data-stdir-reveal') && r.width >= 8 && r.height >= 8) {
            // Kotak DOKUMEN: koordinat viewport + offset gulir pemilik pada sumbu
            // masing-masing. Untuk pemilik vertikal `left` scroll-invarian; pada
            // pemilik sumbu-X (STAGE112B) `left` viewport bergeser sejauh offset —
            // tanpa koreksi ini label kolom yang baru ter-render saat pre-sweep
            // direkam di x viewport (garonzi1925: 1182 alih-alih 1565 → Δx −383).
            const resolveOwner = () => {
              if (owner.driver === 'container' || owner.driver === 'x-container') {
                const found = owner.selector ? document.querySelector(owner.selector) : null;
                return found instanceof HTMLElement ? found : null;
              }
              return null;
            };
            const offsetX = owner.driver === 'x-window'
              ? window.scrollX
              : owner.driver === 'x-container'
                ? (resolveOwner()?.scrollLeft ?? 0)
                : 0;
            const offsetY = owner.driver === 'x-window' || owner.driver === 'x-container'
              ? 0
              : resolveOwner() instanceof HTMLElement
                ? (resolveOwner() as HTMLElement).scrollTop
                : window.scrollY;
            const x = Math.round(r.left + offsetX);
            const y = Math.round(r.top + offsetY);
            el.setAttribute('data-stdir-reveal', `${x},${y},${Math.round(r.width)},${Math.round(r.height)}`);
            const revealText = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (revealText) el.setAttribute('data-stdir-reveal-text', revealText.slice(0, 240));
          }
        }
        return found;
      }, owner);

      for (const entry of stepFindings) {
        if (entry.isMediaOrProxy) {
          preserveSet.add(entry.selector);
        } else if (emptyAtTop.has(entry.selector) && entry.text.length >= 2) {
          preserveSet.add(entry.selector);
          // Prefer longest settled text across scroll stops (e.g., ScrambleText completion)
          const prev = revealedTextBySelector[entry.selector] ?? '';
          if (entry.text.length >= prev.length) {
            revealedTextBySelector[entry.selector] = entry.text;
          }
        }
      }
    }

    const settleDeadline = Date.now() + 2500;
    while (Date.now() < settleDeadline) {
      // STAGE126: kembali ke s=0 dengan protokol kedatangan (langkah ≤400px) — satu
      // lompatan 1.0 → 0 meninggalkan mesin keadaan scroll situs di fase basi,
      // dan rect prune (dibaca setelah ini) mengukur dunia basi tersebut.
      await arriveAtScrollProgress(page, 0, owner);
      const offset = await readScrollOffset(page, owner);
      const curTop = await page.evaluate(
        () => (document.querySelector('main') ?? document.body.firstElementChild ?? document.body).getBoundingClientRect().top,
      );
      if (Math.abs(offset) <= 2 && Math.abs(curTop - initialMainTop) <= 2) break;
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(250);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    return {
      preserveSelectors: [...preserveSet].slice(0, 48),
      revealedTextBySelector,
      scrollDriver: owner.driver,
    };
  } catch {
    return { preserveSelectors: [], revealedTextBySelector: {}, scrollDriver: owner.driver };
  }
}

const ASSET_PATH_RE = /(?:https?:\/\/[^\s"'`)<>]+|\/(?:images|img|media|textures|models|assets|_next\/static\/media)\/[^\s"'`)<>]+?)\.(?:png|jpe?g|webp|avif|gif|svg|mp4|webm|glb|gltf)(?:\?[^\s"'`)<>]*)?/gi;
const SHADER_BLOCK_RE = /((?:varying|uniform|attribute)\s+(?:highp\s+|mediump\s+|lowp\s+)?(?:float|vec[234]|mat[234]|sampler2D)[\s\S]{40,2600}?gl_(?:Position|FragColor)\s*=[\s\S]{5,600}?;[\s\S]{0,160}?\})/g;

/**
 * Extracts `<canvas>` stacking topology, WebGL DOM proxies, referenced GPU texture/model URLs,
 * and GLSL shader snippets from loaded same-origin bundles when hybrid/WebGL rendering is present.
 */
export async function extractWebglAndBundleIntelligence(
  page: Page,
  outDir: string,
  renderingParadigm: RenderingParadigm = 'webgl-canvas',
): Promise<WebglIntelligenceReport> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  const origin = (() => {
    try {
      return new URL(page.url()).origin;
    } catch {
      return '';
    }
  })();

  const domScan = await page.evaluate(() => {
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
          parts.unshift(`#${CSS.escape(node.id)}`);
          break;
        }
        const siblings = Array.from(node.parentElement?.children ?? []);
        parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
      }
      return parts.join(' > ');
    };

    const main = document.querySelector('main, [role="main"]');
    const mainZ = main ? Number.parseInt(getComputedStyle(main).zIndex, 10) : Number.NaN;

    const canvases: CanvasLayerInfo[] = Array.from(document.querySelectorAll('canvas')).map((canvas) => {
      const cs = getComputedStyle(canvas);
      const host = canvas.parentElement ?? canvas;
      const hostCs = getComputedStyle(host);
      const r = canvas.getBoundingClientRect();
      const ownZ = Number.parseInt(cs.zIndex, 10);
      const parentZ = Number.parseInt(hostCs.zIndex, 10);
      const effectiveZ = Number.isFinite(ownZ) ? ownZ : Number.isFinite(parentZ) ? parentZ : null;
      const effPos = cs.position !== 'static' ? cs.position : hostCs.position;

      let stackRelationToMain: CanvasLayerInfo['stackRelationToMain'] = 'no-main';
      if (main) {
        if (main.contains(canvas)) {
          stackRelationToMain = 'inside-main';
        } else {
          const zCmp = (effectiveZ ?? 0) - (Number.isFinite(mainZ) ? mainZ : 0);
          if (zCmp < 0) stackRelationToMain = 'behind-main';
          else if (zCmp > 0) stackRelationToMain = 'above-main';
          else {
            const cmp = main.compareDocumentPosition(canvas);
            stackRelationToMain = (cmp & Node.DOCUMENT_POSITION_PRECEDING) !== 0 ? 'behind-main' : 'above-main';
          }
        }
      }

      return {
        selector: pathOf(canvas),
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        position: effPos,
        zIndex: effectiveZ,
        pointerEvents: cs.pointerEvents !== 'auto' ? cs.pointerEvents : hostCs.pointerEvents,
        stackRelationToMain,
      };
    });

    const domProxies: WebglDomProxyInfo[] = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const tag = el.tagName.toLowerCase();
      const cs = getComputedStyle(el);
      const hasProxyAttr = Array.from(el.attributes).some((a) =>
        /^data-(ghost|webgl|sampler|curtains|three|shader)/i.test(a.name),
      );
      const hiddenImg = tag === 'img' && cs.visibility === 'hidden' && Boolean((el as HTMLImageElement).currentSrc || el.getAttribute('src'));
      if (!hasProxyAttr && !hiddenImg) continue;
      const r = el.getBoundingClientRect();
      const attrs: Record<string, string> = {};
      for (const a of Array.from(el.attributes)) {
        if (a.name.startsWith('data-') || a.name === 'class') attrs[a.name] = a.value.slice(0, 120);
      }
      const src = tag === 'img' ? ((el as HTMLImageElement).currentSrc || el.getAttribute('src') || undefined) : undefined;
      domProxies.push({
        selector: pathOf(el),
        tag,
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        visibility: cs.visibility,
        attributes: attrs,
        ...(src ? { src } : {}),
      });
    }

    const scriptUrls = Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'))
      .map((s) => s.src)
      .filter(Boolean);

    return { canvases, domProxies, scriptUrls };
  });

  const detectedLibraries = new Set<string>();
  const discoveredAssetUrls = new Set<string>();
  const shaders: WebglShaderSnippet[] = [];

  for (const proxy of domScan.domProxies) {
    if (proxy.src) discoveredAssetUrls.add(proxy.src);
  }

  // Only inspect JS bundles when canvases or WebGL proxies exist (zero overhead on pure static DOM fixtures)
  if (origin && (renderingParadigm !== 'dom' || domScan.canvases.length > 0 || domScan.domProxies.length > 0)) {
    const sameOriginScripts = domScan.scriptUrls
      .filter((u) => u.startsWith(origin))
      .slice(0, 10);

    const texts = await page.evaluate(async (urls: string[]) => {
      const out: string[] = [];
      let totalBytes = 0;
      for (const u of urls) {
        if (totalBytes > 6_000_000) break;
        try {
          const res = await fetch(u, { credentials: 'same-origin' });
          if (!res.ok) continue;
          const text = await res.text();
          totalBytes += text.length;
          out.push(text);
        } catch {
          /* ignore failed script fetch */
        }
      }
      return out;
    }, sameOriginScripts).catch(() => [] as string[]);

    for (const code of texts) {
      if (/THREE\.WebGLRenderer|WebGLRenderTarget|PerspectiveCamera/.test(code)) detectedLibraries.add('three');
      if (/ScrollTrigger/.test(code)) detectedLibraries.add('ScrollTrigger');
      if (/ScrollSmoother/.test(code)) detectedLibraries.add('ScrollSmoother');
      if (/ScrambleTextPlugin/.test(code)) detectedLibraries.add('ScrambleTextPlugin');
      if (/GodRays|EffectComposer/.test(code)) detectedLibraries.add('postprocessing-godrays');
      if (/\bLenis\b|lenis/.test(code)) detectedLibraries.add('lenis');
      if (/Curtains\b/.test(code)) detectedLibraries.add('curtains');

      for (const match of code.matchAll(ASSET_PATH_RE)) {
        const raw = match[0];
        if (!raw || raw.includes('${') || raw.length > 240) continue;
        const resolved = raw.startsWith('http') ? raw : `${origin}${raw.startsWith('/') ? '' : '/'}${raw}`;
        discoveredAssetUrls.add(resolved);
      }

      if (shaders.length < 16) {
        for (const match of code.matchAll(SHADER_BLOCK_RE)) {
          if (shaders.length >= 16) break;
          const snippet = (match[1] ?? '').trim();
          if (!snippet) continue;
          const kind: WebglShaderSnippet['kind'] = snippet.includes('gl_Position')
            ? 'vertex'
            : snippet.includes('gl_FragColor')
              ? 'fragment'
              : 'glsl';
          const uniforms = Array.from(snippet.matchAll(/uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?\w+\s+(\w+)/g))
            .map((m) => m[1]!)
            .filter(Boolean);
          if (!shaders.some((s) => s.preview === snippet.slice(0, 600))) {
            shaders.push({
              kind,
              uniforms: [...new Set(uniforms)],
              preview: snippet.slice(0, 1200),
            });
          }
        }
      }
    }
  }

  const report: WebglIntelligenceReport = {
    renderingParadigm,
    detectedLibraries: [...detectedLibraries],
    canvases: domScan.canvases,
    domProxies: domScan.domProxies.slice(0, 64),
    discoveredAssetUrls: [...discoveredAssetUrls].slice(0, 120),
    shaders,
  };

  if (report.canvases.length > 0 || report.domProxies.length > 0 || report.shaders.length > 0) {
    await fs.writeJson(path.join(outDir, 'webgl-intelligence.json'), report, { spaces: 2 });
  }

  return report;
}
