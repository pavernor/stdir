import path from 'node:path';
import fs from 'fs-extra';
import type { Page } from 'playwright';
import { arriveAtScrollProgress, jumpToScrollProgress, readScrollMax, readScrollOffset, WINDOW_OWNER, type ScrollDriverKind, type ScrollOwner } from './scroll-owner.js';
import type { RenderingParadigm } from './types.js';
import {
  classifyRenderingParadigm,
  mergeParadigmSignals,
  type RenderingParadigmSignals,
} from './consent-and-fonts.js';

export const WEBGL_ENGINE_LIBRARIES = new Set([
  'three',
  'postprocessing-godrays',
  'curtains',
  'babylon',
  'pixi',
  'ogl',
  'rive',
  'spline',
  'regl',
  'playcanvas',
]);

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
  paradigmEvidence?: RenderingParadigmSignals;
  /** STAGE129: hasil kanal deep WebGL (`--deep-webgl`) — disisipkan hanya bila tangkapan berhasil. */
  deep?: { paradigm: string; report: string };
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
  const defaultStops = [0.05, 0.1, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 0.8, 0.9, 1.0];
  let stops = steps ?? defaultStops;
  try {
    if (!steps) {
      const [maxScroll, vh] = await Promise.all([
        readScrollMax(page, owner).catch(() => 0),
        page.evaluate(() => Math.max(1, window.innerHeight)).catch(() => 900),
      ]);
      // STAGE128B: Pada halaman panjang (> 8 viewport, mis. 16.664px), 12 stop
      // menyisakan celah >1.200–2.300px antar stop sehingga seksi fade-in
      // selebar ≤1 viewport bisa terlewati dan salah ditandai `opacity-zero`.
      // Rapatkan stop adaptif maksimal ~1 viewport/stop (batas 32 stop).
      if (maxScroll > vh * 8) {
        const count = Math.min(32, Math.max(12, Math.ceil(maxScroll / Math.max(1, vh))));
        const raw: number[] = [0.05, 0.25, 0.5, 0.75, 1.0];
        for (let i = 1; i <= count; i += 1) raw.push(i / count);
        raw.sort((a, b) => a - b);
        const deduped: number[] = [];
        for (const p of raw) {
          if (deduped.length === 0 || p - deduped[deduped.length - 1]! >= 0.005) {
            deduped.push(Math.round(p * 10000) / 10000);
          }
        }
        if (deduped[deduped.length - 1] !== 1) deduped.push(1);
        stops = deduped;
      }
    }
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
        const tr = el.getBoundingClientRect();
        if (tr.width >= 8 && tr.height >= 8) {
          el.setAttribute('data-stdir-top-box', `${Math.round(tr.left)},${Math.round(tr.top)},${Math.round(tr.width)},${Math.round(tr.height)}`);
        }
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
        // STAGE128A: `<svg>` pembawa `<defs>` murni (tanpa primitif grafis di luar
        // `<defs>`) bukan bentuk terlipat yang perlu kotak reveal palsu — ia ditarik
        // langsung lewat referensi `url("#id")` di pruner.
        if (isSvgRoot && !el.querySelector('path, rect, circle, ellipse, line, polyline, polygon, text, image, use')) continue;
        if (!isSvgRoot && !painted(el)) continue;
        if (!hiddenByCollapse(el)) continue;
        el.setAttribute('data-stdir-collapsed', '1');
        const tr = el.getBoundingClientRect();
        if (tr.width >= 8 && tr.height >= 8) {
          el.setAttribute('data-stdir-top-box', `${Math.round(tr.left)},${Math.round(tr.top)},${Math.round(tr.width)},${Math.round(tr.height)}`);
        }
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
      // STAGE128B: Lacak keterlihatan lintas seluruh pre-sweep (`data-stdir-ever-visible`)
      // dan tandai akar subtree `opacity < 0.01` dengan `data-stdir-opacity-zero="1"`.
      // Evaluasi diulang di setiap stop gulir dan pasca-rewind agar simpul lazy-mount
      // (mis. slide karousel/logo non-aktif yang baru muncul di DOM tengah halaman
      // dengan `opacity: 0`) ikut tertangkap tanpa membuang elemen yang pernah tampil.
      document.documentElement.setAttribute('data-stdir-preswept', '1');
      const initOpCache = new Map<Element, number>();
      const initEffOpacity = (node: Element): number => {
        const cached = initOpCache.get(node);
        if (cached !== undefined) return cached;
        const parent = node.parentElement;
        const parentOp = parent && parent !== document.documentElement ? initEffOpacity(parent) : 1;
        if (parentOp < 0.01) {
          initOpCache.set(node, 0);
          return 0;
        }
        const v = parseFloat(getComputedStyle(node).opacity);
        const eff = Number.isFinite(v) ? parentOp * v : 0;
        initOpCache.set(node, eff);
        return eff;
      };
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (el.hasAttribute('data-node')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        if (initEffOpacity(el) >= 0.01) {
          el.setAttribute('data-stdir-ever-visible', '1');
        } else {
          const op = parseFloat(cs.opacity);
          if (Number.isFinite(op) && op < 0.01) {
            el.setAttribute('data-stdir-opacity-zero', '1');
          }
        }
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
      // STAGE128B: Pecah jeda dasar 160ms (90ms + 70ms) untuk mendeteksi smooth-scroll
      // (Lenis) yang masih meluncur atau elemen fade-in tertunda di viewport tanpa
      // menambah latensi pada halaman statis. Overlay permanen hanya ditunggu sekali.
      await page.evaluate(async (scrollOwner) => {
        const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
        const nextTwoFrames = () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const readPos = (): [number, number] => {
          let offset = window.scrollY;
          if (scrollOwner.driver === 'x-window') offset = window.scrollX;
          else if ((scrollOwner.driver === 'container' || scrollOwner.driver === 'x-container') && scrollOwner.selector) {
            const c = document.querySelector(scrollOwner.selector);
            if (c instanceof HTMLElement) offset = scrollOwner.driver === 'x-container' ? c.scrollLeft : c.scrollTop;
          }
          const mainTop = (document.querySelector('main') ?? document.body.firstElementChild ?? document.body).getBoundingClientRect().top;
          return [offset, mainTop];
        };
        const effOpOf = (node: Element): number => {
          let op = 1;
          for (let cur: Element | null = node; cur && cur !== document.documentElement; cur = cur.parentElement) {
            const v = parseFloat(getComputedStyle(cur).opacity);
            if (!Number.isFinite(v)) return 0;
            op *= v;
            if (op < 0.01) return 0;
          }
          return op;
        };
        const vw = window.innerWidth || 1440;
        const vh = window.innerHeight || 900;
        const findUncheckedZeroInView = (): Element[] => {
          const out: Element[] = [];
          for (const el of Array.from(document.querySelectorAll('[data-stdir-opacity-zero="1"]'))) {
            if (el.hasAttribute('data-stdir-ever-visible')) continue;
            const cs = getComputedStyle(el);
            if (cs.display === 'none') continue;
            const r = el.getBoundingClientRect();
            const inActiveBand =
              r.width >= 16 &&
              r.height >= 16 &&
              r.right > 0 &&
              r.left < vw &&
              ((r.top < vh * 0.85 && r.bottom > vh * 0.15) ||
                (cs.position === 'fixed' && r.bottom > 0 && r.top < vh));
            if (!inActiveBand) continue;
            const prevTopRaw = el.getAttribute('data-stdir-settled-top');
            if (prevTopRaw !== null) {
              const prevTopVal = Number(prevTopRaw);
              if (Number.isFinite(prevTopVal) && Math.abs(r.top - prevTopVal) <= 120) continue;
            }
            if (effOpOf(el) < 0.01) out.push(el);
          }
          return out;
        };
        const hasRunningOpacityAnim = (): boolean => {
          try {
            return document.getAnimations().some((anim) => {
              if (anim.playState !== 'running') return false;
              const timing = anim.effect?.getTiming?.();
              return timing && typeof timing.iterations === 'number' && Number.isFinite(timing.iterations) && timing.iterations <= 2;
            });
          } catch {
            return false;
          }
        };

        await sleep(90);
        const [off0, top0] = readPos();
        await sleep(70);
        await nextTwoFrames();
        let [prevOff, prevTop] = readPos();
        let moving = Math.abs(prevOff - off0) > 1 || Math.abs(prevTop - top0) > 1;
        const startExtra = performance.now();

        if (moving) {
          let stableStreak = 0;
          while (performance.now() - startExtra < 700) {
            await sleep(80);
            const [curOff, curTop] = readPos();
            if (Math.abs(curOff - prevOff) <= 1 && Math.abs(curTop - prevTop) <= 1) {
              stableStreak += 1;
              if (stableStreak >= 2) break;
            } else {
              stableStreak = 0;
            }
            prevOff = curOff;
            prevTop = curTop;
          }
        }

        const pendingZero = findUncheckedZeroInView();
        if (pendingZero.length > 0 || hasRunningOpacityAnim()) {
          const revealDeadline = performance.now() + 420;
          while (performance.now() < revealDeadline) {
            const stillZero = pendingZero.filter((el) => el.isConnected && effOpOf(el) < 0.01);
            if (stillZero.length === 0 && !hasRunningOpacityAnim()) break;
            await sleep(80);
          }
          for (const el of pendingZero) {
            if (el.isConnected && effOpOf(el) < 0.01) {
              el.setAttribute('data-stdir-settled-top', String(Math.round(el.getBoundingClientRect().top)));
            }
          }
        }
        await nextTwoFrames();
      }, owner);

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
        const opCache = new Map<Element, number>();
        const effectiveOpacityOf = (node: Element): number => {
          const cached = opCache.get(node);
          if (cached !== undefined) return cached;
          const parent = node.parentElement;
          const parentOp = parent && parent !== document.documentElement ? effectiveOpacityOf(parent) : 1;
          if (parentOp < 0.01) {
            opCache.set(node, 0);
            return 0;
          }
          const v = parseFloat(getComputedStyle(node).opacity);
          const eff = Number.isFinite(v) ? parentOp * v : 0;
          opCache.set(node, eff);
          return eff;
        };
        const resolveOwner = () => {
          if (owner.driver === 'container' || owner.driver === 'x-container') {
            const found = owner.selector ? document.querySelector(owner.selector) : null;
            return found instanceof HTMLElement ? found : null;
          }
          return null;
        };
        const ownerEl = resolveOwner();
        const offsetX = owner.driver === 'x-window'
          ? window.scrollX
          : owner.driver === 'x-container'
            ? (ownerEl?.scrollLeft ?? 0)
            : 0;
        const offsetY = owner.driver === 'x-window' || owner.driver === 'x-container'
          ? 0
          : ownerEl instanceof HTMLElement
            ? ownerEl.scrollTop
            : window.scrollY;
        const hiddenByCollapseNow = (node: Element, nodeRect: DOMRect): boolean => {
          if (nodeRect.width < 1 || nodeRect.height < 1) return true;
          for (let anc = node.parentElement; anc && anc !== document.body; anc = anc.parentElement) {
            const acs = getComputedStyle(anc);
            const clipsX = acs.overflowX === 'hidden' || acs.overflowX === 'clip';
            const clipsY = acs.overflowY === 'hidden' || acs.overflowY === 'clip';
            const scrollsX = acs.overflowX === 'auto' || acs.overflowX === 'scroll' || acs.overflowX === 'overlay';
            const scrollsY = acs.overflowY === 'auto' || acs.overflowY === 'scroll' || acs.overflowY === 'overlay';
            if (!clipsX && !clipsY) continue;
            const nr = anc.getBoundingClientRect();
            const outsideX = nodeRect.right <= nr.left + 1 || nodeRect.left >= nr.right - 1;
            const outsideY = nodeRect.bottom <= nr.top + 1 || nodeRect.top >= nr.bottom - 1;
            if ((outsideX && clipsX && !scrollsX) || (outsideY && clipsY && !scrollsY)) return true;
          }
          return false;
        };
        const fixedOrStickyKind = (node: Element): 'fixed' | 'sticky' | null => {
          for (let cur: Element | null = node; cur && cur !== document.body; cur = cur.parentElement) {
            const pos = getComputedStyle(cur).position;
            if (pos === 'fixed') return 'fixed';
            if (pos === 'sticky') return 'sticky';
          }
          return null;
        };
        const vwNow = window.innerWidth || 1440;
        const vhNow = window.innerHeight || 900;
        const found: Array<{ selector: string; text: string; isMediaOrProxy: boolean }> = [];
        // STAGE128B: Satu lintasan O(N) termemoisasi per stop — memperbarui status
        // `ever-visible`/`opacity-zero` sekaligus mengumpulkan media/teks reveal.
        for (const el of Array.from(document.querySelectorAll('body *'))) {
          if (el.hasAttribute('data-node')) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;
          const effOp = effectiveOpacityOf(el);
          if (effOp >= 0.01) {
            el.setAttribute('data-stdir-ever-visible', '1');
            if (el.hasAttribute('data-stdir-opacity-zero')) {
              el.removeAttribute('data-stdir-opacity-zero');
            }
          } else if (!el.hasAttribute('data-stdir-ever-visible')) {
            const ownOp = parseFloat(cs.opacity);
            if (Number.isFinite(ownOp) && ownOp < 0.01) {
              el.setAttribute('data-stdir-opacity-zero', '1');
            }
          }
          const tag = el.tagName.toLowerCase();
          const r = el.getBoundingClientRect();
          // STAGE128D: Elemen yang terbukti terlihat & tidak terklip di dalam
          // viewport pada salah satu stop gulir (mis. isi footer parallax
          // `translateY(-394px)` yang meluncur masuk di s=1.0 namun terklip oleh
          // `overflow:clip` saat rewind ke s=0) ditandai `data-stdir-ever-unclipped`
          // agar `isClippedAway` di s=0 tidak membuangnya saat prune.
          if (
            effOp >= 0.01 &&
            !el.hasAttribute('data-stdir-ever-unclipped') &&
            r.width >= 8 &&
            r.height >= 8 &&
            r.bottom > 0 &&
            r.top < vhNow &&
            r.right > 0 &&
            r.left < vwNow &&
            !hiddenByCollapseNow(el, r)
          ) {
            el.setAttribute('data-stdir-ever-unclipped', '1');
          }
          const explicitWebglProxy =
            tag === 'canvas' ||
            el.hasAttribute('data-ghost-image') ||
            el.hasAttribute('data-webgl') ||
            el.hasAttribute('data-sampler') ||
            el.hasAttribute('data-three');
          const visibleImg =
            tag === 'img' &&
            Boolean((el as HTMLImageElement).currentSrc || el.getAttribute('src')) &&
            effOp >= 0.01;
          const isProxy = explicitWebglProxy || visibleImg;
          if (isProxy && r.width >= 16 && r.height >= 16) {
            found.push({ selector: pathOf(el), text: '', isMediaOrProxy: true });
            continue;
          }
          if (el.children.length === 0 && r.width >= 8 && r.height >= 8 && effOp >= 0.01) {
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
          // STAGE128B + STAGE128C:
          // 1. Syaratkan `effOp >= 0.01` agar overlay `opacity:0` tidak bocor ke `data-stdir-reveal`.
          // 2. Untuk `wasCollapsed`, syaratkan `!hiddenByCollapseNow(el, r)` — elemen hover-swap
          //    (mis. tombol header) atau slide karousel tak-aktif yang tetap terklip di semua stop
          //    tidak boleh mendapat kotak `r.top + offsetY` palsu (+700..900px).
          // 3. Elemen di dalam leluhur `fixed`/`sticky`: jangan pernah menambahkan `offsetY`
          //    tengah-scroll ke koordinat s=0; gunakan `data-stdir-top-box` bila sudah berukuran
          //    di s=0 (atau `r.left/top` tanpa offset scroll untuk `fixed`).
          const wasCollapsed = el.getAttribute('data-stdir-collapsed') === '1';
          const wasHiddenTop = el.getAttribute('data-stdir-hidden-top') === '1' && cs.visibility === 'visible';
          if (
            (wasCollapsed || wasHiddenTop) &&
            !el.hasAttribute('data-stdir-reveal') &&
            r.width >= 8 &&
            r.height >= 8 &&
            effOp >= 0.01 &&
            (!wasCollapsed || !hiddenByCollapseNow(el, r))
          ) {
            const posKind = fixedOrStickyKind(el);
            const topBox = el.getAttribute('data-stdir-top-box');
            if ((posKind === 'fixed' || posKind === 'sticky') && topBox) {
              el.setAttribute('data-stdir-reveal', topBox);
            } else {
              const x = Math.round(r.left + (posKind === 'fixed' ? 0 : offsetX));
              const y = Math.round(r.top + (posKind === 'fixed' ? 0 : offsetY));
              el.setAttribute('data-stdir-reveal', `${x},${y},${Math.round(r.width)},${Math.round(r.height)}`);
            }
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
    await page.evaluate(() => {
      const opCache = new Map<Element, number>();
      const effectiveOpacityOf = (node: Element): number => {
        const cached = opCache.get(node);
        if (cached !== undefined) return cached;
        const parent = node.parentElement;
        const parentOp = parent && parent !== document.documentElement ? effectiveOpacityOf(parent) : 1;
        if (parentOp < 0.01) {
          opCache.set(node, 0);
          return 0;
        }
        const v = parseFloat(getComputedStyle(node).opacity);
        const eff = Number.isFinite(v) ? parentOp * v : 0;
        opCache.set(node, eff);
        return eff;
      };
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (el.hasAttribute('data-stdir-settled-top')) {
          el.removeAttribute('data-stdir-settled-top');
        }
        if (el.hasAttribute('data-node')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        if (effectiveOpacityOf(el) >= 0.01) {
          el.setAttribute('data-stdir-ever-visible', '1');
          if (el.hasAttribute('data-stdir-opacity-zero')) {
            el.removeAttribute('data-stdir-opacity-zero');
          }
        } else if (!el.hasAttribute('data-stdir-ever-visible')) {
          const ownOp = parseFloat(cs.opacity);
          if (Number.isFinite(ownOp) && ownOp < 0.01) {
            el.setAttribute('data-stdir-opacity-zero', '1');
          }
        }
      }
      return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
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
  paradigmSignals?: RenderingParadigmSignals | null,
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
      const r = el.getBoundingClientRect();
      const srcVal = tag === 'img' ? ((el as HTMLImageElement).currentSrc || el.getAttribute('src') || '') : '';
      const isBlurPlaceholder =
        /ImagePlaceholder/i.test(el.getAttribute('class') ?? '') ||
        /[?&]w=(?:16|32|48|64)\b/.test(srcVal);
      // STAGE128E: hanya `<img>` tersembunyi berukuran media nyata (≥ 32×32, bukan
      // ikon 0×0/11×11 atau thumbnail blur-up Next.js) yang dihitung kandidat proxy.
      const hiddenImg =
        tag === 'img' &&
        cs.visibility === 'hidden' &&
        Boolean(srcVal) &&
        r.width >= 32 &&
        r.height >= 32 &&
        !isBlurPlaceholder;
      if (!hasProxyAttr && !hiddenImg) continue;
      const attrs: Record<string, string> = {};
      for (const a of Array.from(el.attributes)) {
        if (a.name.startsWith('data-') || a.name === 'class') attrs[a.name] = a.value.slice(0, 120);
      }
      const src = srcVal || undefined;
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
      if (/BABYLON\.Engine|BabylonJS/.test(code)) detectedLibraries.add('babylon');
      if (/PIXI\.Application|PixiJS/.test(code)) detectedLibraries.add('pixi');
      if (/@rive-app|RiveCanvas|rive-wasm/.test(code)) detectedLibraries.add('rive');
      if (/@splinetool|spline-viewer/.test(code)) detectedLibraries.add('spline');
      if (/\bcreateREGL\b/.test(code)) detectedLibraries.add('regl');
      if (/\bpc\.Application\b/.test(code)) detectedLibraries.add('playcanvas');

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

  const explicitWebglProxyCount = domScan.domProxies.filter((proxy) =>
    Object.keys(proxy.attributes ?? {}).some((name) =>
      /^data-(ghost|webgl|sampler|curtains|three|shader)/i.test(name),
    ),
  ).length;
  const bundleWebglLibraryCount = [...detectedLibraries].filter((lib) => WEBGL_ENGINE_LIBRARIES.has(lib)).length;
  const refinedSignals = paradigmSignals
    ? mergeParadigmSignals(null, paradigmSignals, {
        bundleShaderCount: shaders.length,
        bundleWebglLibraryCount,
        explicitWebglProxyCount,
      })
    : null;
  const finalParadigm: RenderingParadigm = refinedSignals
    ? classifyRenderingParadigm(refinedSignals)
    : renderingParadigm;

  const report: WebglIntelligenceReport = {
    renderingParadigm: finalParadigm,
    detectedLibraries: [...detectedLibraries],
    canvases: domScan.canvases,
    domProxies: domScan.domProxies.slice(0, 64),
    discoveredAssetUrls: [...discoveredAssetUrls].slice(0, 120),
    shaders,
    ...(refinedSignals ? { paradigmEvidence: refinedSignals } : {}),
  };

  if (report.canvases.length > 0 || report.domProxies.length > 0 || report.shaders.length > 0) {
    await fs.writeJson(path.join(outDir, 'webgl-intelligence.json'), report, { spaces: 2 });
  }

  return report;
}
