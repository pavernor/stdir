import type { Page } from 'playwright';
import type { RenderingParadigm } from './types.js';

const CONSENT_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  '#CybotCookiebotDialogBodyButtonAccept',
  '.cky-btn-accept',
  '#hs-eu-confirmation-button',
  '#axeptio_btn_acceptAll',
  '#accept-cookie-notification',
  '#cookie-accept',
  '.cookie-accept',
  '.js-cookie-consent-accept',
  '[data-testid="cookie-policy-manage-dialog-accept-button"]',
  '[data-testid="uc-accept-all-button"]',
  '[aria-label="Accept cookies"]',
  '[aria-label="Accept all"]',
  '#cookiescript_accept',
  '.cc-btn.cc-allow',
  '#didomi-notice-agree-button',
  '#truste-consent-button',
  '.osano-cm-accept-all',
  '.qc-cmp2-summary-buttons button[mode="primary"]',
];

const STRONG_CONSENT_SOURCE =
  '(accept all|accept cookies|accept and close|allow all|agree to all|agree and close|i agree|i accept|allow cookies|got it|i understand|setuju|terima semua|izinkan semua|mengerti|accepteer alles|alles accepteren|accepteren|alle akzeptieren|akzeptieren|tout accepter|accepter tout|aceptar todo|aceptar todas|accetta tutto|acetta tutto|todos los cookies|aceitar tudo|aceitar todos)';

const WEAK_CONSENT_SOURCE = '^(accept|agree|allow|ok|okay|close|dismiss|tutup|setuju|terima)$';


export async function dismissConsent(page: Page): Promise<{ label: string; reason: string } | null> {
  const result = await page.evaluate(
    ({ selectors, strongSource, weakSource }) => {
      const strong = new RegExp(strongSource, 'i');
      const weak = new RegExp(weakSource, 'i');
      const labelOf = (el: HTMLElement): string => {
        const input = el as HTMLInputElement;
        const raw = el.innerText || el.getAttribute('aria-label') || input.value || '';
        return String(raw).replace(/\s+/g, ' ').trim();
      };
      const isVisible = (el: HTMLElement): boolean => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        return parseFloat(cs.opacity) > 0.05;
      };
      const click = (el: HTMLElement, reason: string): { label: string; reason: string } => {
        el.click();
        return { label: labelOf(el).slice(0, 60) || el.tagName.toLowerCase(), reason };
      };
      const inConsentSurface = (el: HTMLElement): boolean => {
        if (
          el.closest(
            '[class*="cookie" i], [id*="cookie" i], [class*="consent" i], [id*="consent" i], [class*="gdpr" i], [id*="gdpr" i], [class*="cmp" i], [id*="cmp" i]',
          )
        ) {
          return true;
        }
        // STAGE115: `dialog` / `[role="dialog"]` generik (mis. lightbox cerita/galeri
        // `aria-label="Story"` dengan tombol `Close`) BUKAN banner consent kecuali
        // permukaan dialog itu sendiri membawa kata kunci cookie/consent/GDPR/privasi.
        const dlg = el.closest('dialog, [role="dialog"]') as HTMLElement | null;
        if (!dlg) return false;
        const meta = `${dlg.id} ${dlg.className?.toString?.() ?? ''} ${dlg.getAttribute('aria-label') ?? ''} ${(dlg.innerText || '').slice(0, 1200)}`;
        return /(cookie|consent|gdpr|privacy|persetujuan|privasi|cmp|onetrust|didomi|axeptio|cookiebot)/i.test(meta);
      };

      for (const selector of selectors) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el && isVisible(el)) return click(el, `selector:${selector}`);
      }

      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button, a, [role="button"], input[type="button"], input[type="submit"]',
        ),
      );

      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (strong.test(label) && inConsentSurface(el)) return click(el, 'strong-in-surface');
      }
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (strong.test(label)) return click(el, 'strong');
      }
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (weak.test(label) && inConsentSurface(el)) return click(el, 'weak-in-surface');
      }
      return null;
    },
    {
      selectors: CONSENT_SELECTORS,
      strongSource: STRONG_CONSENT_SOURCE,
      weakSource: WEAK_CONSENT_SOURCE,
    },
  );
  if (result) await page.waitForTimeout(600);
  return result;
}

/**
 * Pindai aturan @font-face di CSSOM → peta URL binary ke {family, style,
 * weight}. Tanpa ini file italic ikut ter-bind sebagai 'normal' dan seluruh
 * teks tampil miring (ditemukan lewat audit piksel/vision pada fixture).
 */
export async function captureFontDescriptors(
  page: Page,
  userAgent: string,
): Promise<Map<string, { family?: string; style?: string; weight?: string }>> {
  const map = new Map<string, { family?: string; style?: string; weight?: string }>();
  // 1) Aturan inline/same-origin via CSSOM (best effort — cross-origin throws).
  const entries = await page
    .evaluate(() => {
      const out: Array<{ url: string; family: string; style: string; weight: string }> = [];
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList | null = null;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          if (!(rule instanceof CSSFontFaceRule)) continue;
          const family = rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
          const style = rule.style.getPropertyValue('font-style').trim() || 'normal';
          const weight = rule.style.getPropertyValue('font-weight').trim() || '400';
          const src = rule.style.getPropertyValue('src');
          for (const match of src.matchAll(/url\((["']?)([^"')]+)\1\)/gi)) {
            const url = match[2] ?? '';
            if (url) out.push({ url, family, style, weight });
          }
        }
      }
      return out;
    })
    .catch(() => []);
  for (const entry of entries) map.set(entry.url, { family: entry.family, style: entry.style, weight: entry.weight });

  // 2) Stylesheet lintas-origin (Google Fonts dll): cssRules diblokir di
  // browser, jadi ambil teks CSS-nya dari sisi Node dan parse @font-face.
  const hrefs = await page
    .evaluate(() =>
      Array.from(document.styleSheets)
        .map((sheet) => sheet.href)
        .filter((href): href is string => typeof href === 'string' && href.length > 0),
    )
    .catch(() => [] as string[]);
  for (const href of hrefs) {
    try {
      // UA penting: Google Fonts menyajikan blok woff2 hanya untuk UA browser
      // modern; fetch Node default mendapat fallback TTF (URL tak pernah match).
      const response = await fetch(href, {
        headers: { 'user-agent': userAgent },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) continue;
      const css = await response.text();
      for (const block of css.split('@font-face').slice(1)) {
        const body = block.slice(0, block.indexOf('}'));
        const family = /font-family:\s*([^;]+);/.exec(body)?.[1]?.replace(/["']/g, '').trim();
        const style = /font-style:\s*([^;]+);/.exec(body)?.[1]?.trim();
        const weight = /font-weight:\s*([^;]+);/.exec(body)?.[1]?.trim();
        const src = /src:\s*([^;]+);/.exec(body)?.[1] ?? '';
        for (const match of src.matchAll(/url\((["']?)([^"')]+)\1\)/gi)) {
          const url = match[2] ?? '';
          if (url && !map.has(url)) {
            map.set(url, {
              ...(family ? { family } : {}),
              ...(style ? { style } : {}),
              ...(weight ? { weight } : {}),
            });
          }
        }
      }
    } catch {
      /* descriptor stylesheet opsional — jangan gagalkan probe */
    }
  }
  return map;
}

/** Statistik piksel sebuah PNG (didekode di dalam halaman probe). */

/**
 * Klasifikasi paradigma render dari luas kanvas WebGL di viewport.
 *
 * STAGE127: MEMBACA registri konteks (`__probeCanvasContexts`, diisi patch
 * `getContext` di init script) — tidak memanggil `getContext` pada canvas aplikasi.
 * Versi lama (`canvas.getContext('webgl2') || …`) MEMBUAT konteks WebGL2 dengan
 * atribut probe pada setiap canvas yang belum diinisialisasi efek situs; renderer
 * situs lalu mewarisi konteks dengan atribut yang salah (terukur: 15 konteks dibuat
 * dalam satu loop sinkron 70 ms di contentarchitecture.dev; total 30 vs 15 tanpa
 * probe). Canvas yang belum punya konteks = belum WebGL (klasifikasi sama seperti
 * bila canvas itu belum ada di DOM).
 */
export interface RenderingParadigmSignals {
  /** Viewport-intersected coverage of visible WebGL / OffscreenCanvas elements (0..1). */
  webglViewportCoverage: number;
  /** Largest single visible WebGL canvas's viewport-intersected coverage (0..1). */
  maxCanvasViewportCoverage: number;
  /** Total visible WebGL canvas area relative to full document area (0..1). */
  webglDocumentCoverage: number;
  /** Fraction of 8×6 viewport grid points where a visible WebGL canvas is NOT covered by opaque non-ancestor DOM (0..1). */
  exposedWebglViewportCoverage: number;
  /** Max fraction of non-transparent pixels across readable visible WebGL canvases (0..1), or null if unreadable/offscreen. */
  maxCanvasPaintedRatio: number | null;
  /** Number of visible WebGL / OffscreenCanvas elements. */
  visibleWebglCanvasCount: number;
  /** True if any visible WebGL canvas sits above `<main>` (or dominates with no `<main>`). */
  hasAboveMainWebglCanvas: boolean;
  /** True if every visible WebGL canvas sits behind `<main>` with `pointer-events: none`. */
  allBehindMainPassive: boolean;
  /** Cumulative WebGL draw calls observed via init-script instrumentation. */
  webglDrawCalls: number;
  /** Cumulative WebGL shader links observed via init-script instrumentation. */
  webglShaderPrograms: number;
  /** OffscreenCanvas transfers to Web Workers observed via init-script instrumentation. */
  offscreenTransfers: number;
  /** Visible DOM text-bearing leaf elements (non-empty text >= 2 chars). */
  visibleDomTextCount: number;
  /** Visible DOM media elements (`<img>`/`<video>`/`<svg>` >= 24×24). */
  visibleDomMediaCount: number;
  /** Fraction of 8×6 viewport grid points covered by opaque painted non-canvas DOM surfaces (0..1). */
  opaqueDomViewportCoverage: number;
  /** Total document height measured in viewport heights (`docHeight / vh`). */
  documentViewports: number;
  /** Optional bundle shader count from `extractWebglAndBundleIntelligence`. */
  bundleShaderCount?: number;
  /** Optional WebGL engine count (three, curtains, babylon, pixi, ogl, rive, spline, etc.). */
  bundleWebglLibraryCount?: number;
  /** Optional explicit WebGL DOM proxy count (`data-ghost*`/`data-webgl`/`data-sampler`/etc.). */
  explicitWebglProxyCount?: number;
}

export interface RenderingParadigmEvidence {
  paradigm: RenderingParadigm;
  registryInstalled: boolean;
  signals: RenderingParadigmSignals;
}

/**
 * STAGE128E: Klasifikasi murni paradigma render (`dom` | `hybrid` | `webgl-canvas`)
 * berdasarkan sinyal gabungan kanvas tampak, aktivitas piksel/shader/draw WebGL,
 * serta cakupan & kekayaan DOM tampak.
 *
 * Membedakan:
 * - Kanvas WebGL kosong/tak-tergambar/tertutup DOM opak di belakang `<main>`
 *   (mis. iventions.com: 1 kanvas behind-main 0 shader 0 piksel non-transparan,
 *   2.511 node DOM) → `dom` (bukan `webgl-canvas`).
 * - Kanvas WebGL lokal/widget di dalam situs DOM panjang (mis. locomotive,
 *   rive.app dengan 11 kartu kecil) atau backdrop WebGL aktif di belakang DOM
 *   kaya multi-seksi → `hybrid`.
 * - Situs WebGL penuh (kanvas tunggal ≥ 85% viewport dengan DOM tipis/HUD,
 *   arsitektur DOM-proxy eksplisit seperti `data-ghost-image`, atau kanvas
 *   WebGL aktif terbuka mendominasi viewport) → `webgl-canvas`.
 */
export function classifyRenderingParadigm(s: RenderingParadigmSignals): RenderingParadigm {
  if (
    s.visibleWebglCanvasCount === 0 ||
    (s.webglViewportCoverage < 0.05 && s.webglDocumentCoverage < 0.05)
  ) {
    return 'dom';
  }

  const sparseDom =
    s.visibleDomTextCount < 8 &&
    s.visibleDomMediaCount < 4 &&
    s.opaqueDomViewportCoverage < 0.45;
  const richDom =
    s.visibleDomTextCount >= 15 ||
    (s.visibleDomTextCount >= 8 && s.documentViewports >= 2) ||
    s.visibleDomMediaCount >= 6;

  const hasPaintedPixels = s.maxCanvasPaintedRatio !== null && s.maxCanvasPaintedRatio >= 0.01;
  const confirmedBlank = s.maxCanvasPaintedRatio !== null && s.maxCanvasPaintedRatio < 0.005;
  const hasRuntimeActivity = s.offscreenTransfers > 0 || hasPaintedPixels;
  const hasBundleActivity =
    (s.bundleShaderCount ?? 0) > 0 ||
    (s.bundleWebglLibraryCount ?? 0) > 0 ||
    (s.explicitWebglProxyCount ?? 0) > 0;
  const hasDrawLoop = s.webglDrawCalls >= 3;
  const explicitProxies = s.explicitWebglProxyCount ?? 0;

  if (richDom) {
    // Kanvas WebGL kosong (0 piksel tercat) tanpa worker, tanpa shader/library WebGL,
    // dan tanpa proxy eksplisit di situs DOM kaya bukanlah render WebGL nyata.
    if (confirmedBlank && s.offscreenTransfers === 0 && !hasBundleActivity) {
      return 'dom';
    }
    // Kanvas pasif di belakang `<main>` yang hampir seluruhnya tertutup DOM opak
    // tanpa piksel tercat maupun proxy eksplisit juga tidak berkontribusi visual.
    if (
      s.allBehindMainPassive &&
      s.exposedWebglViewportCoverage < 0.1 &&
      explicitProxies === 0 &&
      !hasPaintedPixels &&
      s.offscreenTransfers === 0
    ) {
      return 'dom';
    }
    // Dekorasi WebGL kecil (< 15% viewport dan < 15% dokumen) pada situs DOM kaya.
    if (s.webglViewportCoverage < 0.15 && s.webglDocumentCoverage < 0.15 && explicitProxies === 0) {
      return 'dom';
    }
  }

  // Situs WebGL penuh membutuhkan panggung kanvas tunggal setara viewport penuh
  // (bukan penjumlahan banyak kartu kecil off-screen seperti rive.app).
  const hasFullViewportStage =
    s.maxCanvasViewportCoverage >= 0.85 || (s.webglViewportCoverage >= 0.9 && sparseDom);

  if (hasFullViewportStage) {
    // (a) Halaman kanvas murni / DOM tipis (termasuk Fixture 11 & situs 100vh WebGL).
    if (sparseDom) return 'webgl-canvas';
    // (b) Arsitektur WebGL + DOM proxy eksplisit (`data-ghost-image`, `data-webgl`, dll.).
    if (explicitProxies >= 2 && (hasRuntimeActivity || hasBundleActivity || hasDrawLoop)) {
      return 'webgl-canvas';
    }
    // (c) Kanvas WebGL aktif benar-benar terbuka dan mendominasi permukaan viewport.
    const multiSectionPassiveBackdrop =
      s.allBehindMainPassive &&
      !s.hasAboveMainWebglCanvas &&
      explicitProxies < 2 &&
      s.documentViewports >= 3 &&
      (s.visibleDomTextCount >= 30 || (s.visibleDomTextCount >= 20 && s.visibleDomMediaCount >= 6));
    if (
      !multiSectionPassiveBackdrop &&
      s.exposedWebglViewportCoverage >= 0.6 &&
      (s.hasAboveMainWebglCanvas || s.opaqueDomViewportCoverage < 0.45 || s.documentViewports <= 1.5) &&
      (hasRuntimeActivity || hasBundleActivity || hasDrawLoop)
    ) {
      return 'webgl-canvas';
    }
  }

  if (
    s.webglViewportCoverage >= 0.15 ||
    s.webglDocumentCoverage >= 0.08 ||
    (hasBundleActivity && s.visibleWebglCanvasCount > 0)
  ) {
    return 'hybrid';
  }
  return 'dom';
}

export function mergeParadigmSignals(
  initial: RenderingParadigmSignals | null,
  postSweep: RenderingParadigmSignals | null,
  bundle?: {
    bundleShaderCount?: number;
    bundleWebglLibraryCount?: number;
    explicitWebglProxyCount?: number;
  },
): RenderingParadigmSignals | null {
  const base = postSweep ?? initial;
  if (!base) return null;
  const maxNullable = (a: number | null, b: number | null): number | null => {
    if (a === null) return b;
    if (b === null) return a;
    return Math.max(a, b);
  };
  return {
    ...base,
    webglViewportCoverage: Math.max(initial?.webglViewportCoverage ?? 0, postSweep?.webglViewportCoverage ?? 0),
    maxCanvasViewportCoverage: Math.max(initial?.maxCanvasViewportCoverage ?? 0, postSweep?.maxCanvasViewportCoverage ?? 0),
    webglDocumentCoverage: Math.max(initial?.webglDocumentCoverage ?? 0, postSweep?.webglDocumentCoverage ?? 0),
    exposedWebglViewportCoverage: Math.max(initial?.exposedWebglViewportCoverage ?? 0, postSweep?.exposedWebglViewportCoverage ?? 0),
    maxCanvasPaintedRatio: maxNullable(initial?.maxCanvasPaintedRatio ?? null, postSweep?.maxCanvasPaintedRatio ?? null),
    visibleWebglCanvasCount: Math.max(initial?.visibleWebglCanvasCount ?? 0, postSweep?.visibleWebglCanvasCount ?? 0),
    hasAboveMainWebglCanvas: Boolean(initial?.hasAboveMainWebglCanvas || postSweep?.hasAboveMainWebglCanvas),
    allBehindMainPassive:
      initial && postSweep
        ? initial.allBehindMainPassive && postSweep.allBehindMainPassive
        : base.allBehindMainPassive,
    webglDrawCalls: Math.max(initial?.webglDrawCalls ?? 0, postSweep?.webglDrawCalls ?? 0),
    webglShaderPrograms: Math.max(initial?.webglShaderPrograms ?? 0, postSweep?.webglShaderPrograms ?? 0),
    offscreenTransfers: Math.max(initial?.offscreenTransfers ?? 0, postSweep?.offscreenTransfers ?? 0),
    visibleDomTextCount: Math.max(initial?.visibleDomTextCount ?? 0, postSweep?.visibleDomTextCount ?? 0),
    visibleDomMediaCount: Math.max(initial?.visibleDomMediaCount ?? 0, postSweep?.visibleDomMediaCount ?? 0),
    documentViewports: Math.max(initial?.documentViewports ?? 1, postSweep?.documentViewports ?? 1),
    ...(bundle?.bundleShaderCount !== undefined ? { bundleShaderCount: bundle.bundleShaderCount } : {}),
    ...(bundle?.bundleWebglLibraryCount !== undefined ? { bundleWebglLibraryCount: bundle.bundleWebglLibraryCount } : {}),
    ...(bundle?.explicitWebglProxyCount !== undefined ? { explicitWebglProxyCount: bundle.explicitWebglProxyCount } : {}),
  };
}

/**
 * Measure WebGL canvas coverage, painted-pixel/draw activity, stacking exposure,
 * and visible DOM richness without creating any new canvas context (STAGE127+128E).
 */
export async function detectRenderingParadigmWithEvidence(page: Page): Promise<RenderingParadigmEvidence> {
  await page.evaluate('globalThis.__name ||= (f) => f').catch(() => undefined);
  const measured = await page.evaluate(() => {
    const vw = Math.max(1, window.innerWidth || 1440);
    const vh = Math.max(1, window.innerHeight || 900);
    const viewportArea = vw * vh;
    const docH = Math.max(vh, document.documentElement.scrollHeight || vh, document.body?.scrollHeight || vh);
    const docArea = vw * docH;
    const known = (window as unknown as { __probeCanvasContexts?: WeakMap<HTMLCanvasElement, string> }).__probeCanvasContexts;
    const activity = (window as unknown as {
      __probeCanvasActivity?: WeakMap<HTMLCanvasElement, { draws: number; shaders: number; programs: number; offscreen?: boolean }>;
    }).__probeCanvasActivity;
    const workerInfo = (window as unknown as { __probeWorkerCanvas?: { offscreenTransfers?: number } }).__probeWorkerCanvas;

    const isVisiblyShown = (el: Element): boolean => {
      let op = 1;
      for (let cur: Element | null = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
        const cs = getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
        const v = Number.parseFloat(cs.opacity);
        if (!Number.isFinite(v)) return false;
        op *= v;
        if (op < 0.01) return false;
      }
      return true;
    };

    const parseAlpha = (color: string): number => {
      const raw = (color || '').trim();
      if (!raw || raw === 'transparent') return 0;
      const rgba = /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i.exec(raw);
      if (rgba) return Number.parseFloat(rgba[1]!) || 0;
      const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(raw);
      if (slash) {
        const n = Number.parseFloat(slash[1]!) || 0;
        return slash[2] === '%' ? n / 100 : n;
      }
      return 1;
    };

    const main = document.querySelector('main, [role="main"]');
    const mainZ = main ? Number.parseInt(getComputedStyle(main).zIndex, 10) : Number.NaN;

    const webglCanvases: Array<{
      el: HTMLCanvasElement;
      rect: DOMRect;
      relation: 'behind-main' | 'above-main' | 'inside-main' | 'no-main';
      passive: boolean;
    }> = [];
    let sumInViewportArea = 0;
    let maxCanvasVpRatio = 0;
    let sumDocArea = 0;
    let maxPaintedRatio: number | null = null;
    let anyUnreadable = false;
    let totalDraws = 0;
    let totalPrograms = 0;

    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const ctxType = known?.get(canvas) ?? '';
      const act = activity?.get(canvas);
      const isWebgl = /^webgl/.test(ctxType) || Boolean(act?.offscreen);
      if (!isWebgl) continue;
      if (!isVisiblyShown(canvas)) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;

      const ix0 = Math.max(0, rect.left);
      const iy0 = Math.max(0, rect.top);
      const ix1 = Math.min(vw, rect.right);
      const iy1 = Math.min(vh, rect.bottom);
      const inVpArea = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
      sumInViewportArea += inVpArea;
      const singleVpRatio = inVpArea / viewportArea;
      if (singleVpRatio > maxCanvasVpRatio) maxCanvasVpRatio = singleVpRatio;
      sumDocArea += rect.width * rect.height;

      if (act) {
        totalDraws += act.draws || 0;
        totalPrograms += act.programs || 0;
      }

      if (act?.offscreen) {
        anyUnreadable = true;
      } else {
        try {
          const probe = document.createElement('canvas');
          probe.width = 64;
          probe.height = 40;
          const g = probe.getContext('2d');
          if (g) {
            g.drawImage(canvas, 0, 0, 64, 40);
            const data = g.getImageData(0, 0, 64, 40).data;
            let painted = 0;
            for (let i = 0; i < data.length; i += 4) {
              if ((data[i + 3] ?? 0) > 2) painted += 1;
            }
            const ratio = painted / (64 * 40);
            maxPaintedRatio = maxPaintedRatio === null ? ratio : Math.max(maxPaintedRatio, ratio);
          }
        } catch {
          anyUnreadable = true;
        }
      }

      const cs = getComputedStyle(canvas);
      const host = canvas.parentElement ?? canvas;
      const hostCs = getComputedStyle(host);
      const ownZ = Number.parseInt(cs.zIndex, 10);
      const parentZ = Number.parseInt(hostCs.zIndex, 10);
      const effZ = Number.isFinite(ownZ) ? ownZ : Number.isFinite(parentZ) ? parentZ : null;
      let relation: 'behind-main' | 'above-main' | 'inside-main' | 'no-main' = 'no-main';
      if (main) {
        if (main.contains(canvas)) {
          relation = 'inside-main';
        } else {
          const zCmp = (effZ ?? 0) - (Number.isFinite(mainZ) ? mainZ : 0);
          if (zCmp < 0) relation = 'behind-main';
          else if (zCmp > 0) relation = 'above-main';
          else {
            const cmp = main.compareDocumentPosition(canvas);
            relation = (cmp & Node.DOCUMENT_POSITION_PRECEDING) !== 0 ? 'behind-main' : 'above-main';
          }
        }
      }
      const effPe = cs.pointerEvents !== 'auto' ? cs.pointerEvents : hostCs.pointerEvents;
      webglCanvases.push({ el: canvas, rect, relation, passive: effPe === 'none' });
    }

    // 8×6 viewport grid: measure opaque DOM coverage vs exposed WebGL canvas area.
    const cols = 8;
    const rows = 6;
    const totalPts = cols * rows;
    let opaqueDomPts = 0;
    let exposedWebglPts = 0;

    const isOpaqueDomSurface = (el: Element): boolean => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body' || tag === 'canvas') return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const op = Number.parseFloat(cs.opacity);
      if (!Number.isFinite(op) || op < 0.8) return false;
      if (tag === 'img' || tag === 'video') return true;
      if (parseAlpha(cs.backgroundColor) >= 0.85) return true;
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && /(?:url|gradient)\(/i.test(cs.backgroundImage)) {
        return true;
      }
      return false;
    };

    for (let ry = 0; ry < rows; ry += 1) {
      const py = Math.min(vh - 1, Math.max(1, Math.round(((ry + 0.5) / rows) * vh)));
      for (let cx = 0; cx < cols; cx += 1) {
        const px = Math.min(vw - 1, Math.max(1, Math.round(((cx + 0.5) / cols) * vw)));
        const stack = document.elementsFromPoint(px, py);
        const coveringCanvases = webglCanvases.filter(
          (c) => px >= c.rect.left && px <= c.rect.right && py >= c.rect.top && py <= c.rect.bottom,
        );
        let hasOpaqueDom = false;
        let occludedAllCanvases = coveringCanvases.length > 0;
        for (const el of stack) {
          const tag = el.tagName.toLowerCase();
          if (tag === 'body' || tag === 'html') break;
          if (tag === 'canvas' && coveringCanvases.some((c) => c.el === el)) {
            occludedAllCanvases = false;
            break;
          }
          if (isOpaqueDomSurface(el)) {
            const containsCanvas = coveringCanvases.some((c) => el.contains(c.el));
            if (!containsCanvas) {
              hasOpaqueDom = true;
              break;
            }
          }
        }
        if (hasOpaqueDom) opaqueDomPts += 1;
        if (coveringCanvases.length > 0) {
          // If an above-main canvas covers this point, opaque DOM behind it does not occlude it.
          const anyAbove = coveringCanvases.some((c) => c.relation === 'above-main');
          if (!hasOpaqueDom || anyAbove || !occludedAllCanvases) {
            exposedWebglPts += 1;
          }
        }
      }
    }

    // Count substantive visible DOM text leaves and DOM media across the document.
    let visibleDomTextCount = 0;
    let visibleDomMediaCount = 0;
    const skipTags = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas']);
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'img' || tag === 'video' || tag === 'svg') {
        if (tag === 'svg' && el.parentElement?.closest('svg')) continue;
        const r = el.getBoundingClientRect();
        if (r.width >= 24 && r.height >= 24 && isVisiblyShown(el)) {
          visibleDomMediaCount += 1;
        }
        continue;
      }
      if (skipTags.has(tag) || el.closest('svg')) continue;
      if (el.children.length > 0) continue;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text.length < 2) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 4 && r.height >= 4 && isVisiblyShown(el)) {
        visibleDomTextCount += 1;
      }
    }

    const round3 = (n: number) => Math.round(n * 1000) / 1000;
    const signals: RenderingParadigmSignals = {
      webglViewportCoverage: round3(Math.min(1, sumInViewportArea / viewportArea)),
      maxCanvasViewportCoverage: round3(Math.min(1, maxCanvasVpRatio)),
      webglDocumentCoverage: round3(Math.min(1, sumDocArea / docArea)),
      exposedWebglViewportCoverage: round3(exposedWebglPts / totalPts),
      maxCanvasPaintedRatio: maxPaintedRatio !== null ? round3(maxPaintedRatio) : anyUnreadable ? null : null,
      visibleWebglCanvasCount: webglCanvases.length,
      hasAboveMainWebglCanvas: webglCanvases.some((c) => c.relation === 'above-main'),
      allBehindMainPassive:
        webglCanvases.length > 0 && webglCanvases.every((c) => c.relation === 'behind-main' && c.passive),
      webglDrawCalls: totalDraws,
      webglShaderPrograms: totalPrograms,
      offscreenTransfers: workerInfo?.offscreenTransfers ?? 0,
      visibleDomTextCount,
      visibleDomMediaCount,
      opaqueDomViewportCoverage: round3(opaqueDomPts / totalPts),
      documentViewports: round3(docH / vh),
    };
    return { signals, registryInstalled: known !== undefined };
  });

  if (!measured.registryInstalled) {
    console.warn('[probe] rendering paradigm: canvas context registry missing (probe init script not installed) — assuming dom');
  }
  return {
    paradigm: classifyRenderingParadigm(measured.signals),
    registryInstalled: measured.registryInstalled,
    signals: measured.signals,
  };
}

export async function detectRenderingParadigm(page: Page): Promise<RenderingParadigm> {
  const { paradigm } = await detectRenderingParadigmWithEvidence(page);
  return paradigm;
}

/**
 * Interaction policy (Fase 4.7): klik satu kandidat kontrol carousel/tab yang
 * terlihat di viewport — daftar 2–8 saudara seinduk (pola tab-list klasik),
 * di luar nav/header/footer, bukan tautan (jangan menavigasi). Mengembalikan
 * deskriptor klik, atau null bila tak ada kandidat.
 */
export async function clickCarouselCandidate(page: Page): Promise<{ label: string } | null> {
  return page.evaluate(() => {
    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, [role="tab"], [role="button"], a[href^="#"], a:not([href])',
      ),
    ).filter((el) => {
      if (el.closest('nav, header, footer')) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return false;
      if (r.bottom < 80 || r.top > window.innerHeight - 80 || r.right < 8 || r.left > window.innerWidth - 8) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.pointerEvents !== 'none';
    });
    const groups = new Map<Element, HTMLElement[]>();
    for (const el of controls) {
      const key = el.parentElement ?? el;
      groups.set(key, [...(groups.get(key) ?? []), el]);
    }
    const ranked = [...groups.entries()]
      .filter(([, list]) => list.length >= 2 && list.length <= 8)
      .sort((a, b) => b[1].length - a[1].length);
    for (const [, list] of ranked) {
      const ordered = [...list].sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      );
      const target =
        ordered.find((el) => el.getAttribute('aria-selected') === 'false') ??
        ordered[Math.min(1, ordered.length - 1)]!;
      const label =
        (target.textContent ?? '').trim().slice(0, 40) ||
        target.getAttribute('aria-label')?.slice(0, 40) ||
        target.tagName.toLowerCase();
      target.click();
      return { label };
    }
    return null;
  });
}

export async function hideConsentResidue(page: Page): Promise<number> {
  return page.evaluate(() => {
    let hidden = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      // STAGE115: jangan pernah menyembunyikan kontainer gulir utama aplikasi
      // (mis. <section id="matrix" style="position:fixed; overflow:auto; scrollHeight:4160">
      // yang kebetulan memiliki tautan "Privacy" di footer-nya) atau <main>.
      if (el.tagName === 'MAIN') continue;
      if (el.scrollHeight > window.innerHeight * 1.35 && /(auto|scroll|overlay)/.test(cs.overflowY)) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      const viewportArea = window.innerWidth * window.innerHeight;
      const text = (el.innerText || '').slice(0, 4000).toLowerCase();
      const consentText = /(cookie|consent|privacy|gdpr|persetujuan|kebijakan privasi|here are our cookies|review your cookies)/.test(text);
      if (!consentText) continue;
      const z = Number.parseInt(cs.zIndex, 10);
      const explicitConsentPhrase = /(cookie|consent|gdpr|persetujuan|here are our cookies|review your cookies|continuing to use|agree to (?:our|the) (?:privacy|terms|cookie))/.test(text);
      const consentMarked =
        el.getAttribute('role') === 'dialog' ||
        el.tagName === 'DIALOG' ||
        /(cookie|consent|gdpr|cmp|privacy-banner|onetrust|didomi|axeptio|cookiebot)/i.test(
          `${el.id} ${el.className?.toString?.() ?? ''} ${el.getAttribute('aria-label') ?? ''}`,
        );
      // STAGE115: overlay besar hanya dianggap residu consent bila membawa frasa
      // persetujuan eksplisit atau atribut dialog/consent (bukan kata "privacy"
      // tunggal di dalam shell halaman penuh).
      const bigOverlay =
        area >= viewportArea * 0.35 &&
        (!Number.isFinite(z) || z >= 50) &&
        (explicitConsentPhrase || consentMarked);
      // Dialog consent modern (axeptio) sering KECIL: fixed + teks cookie +
      // punya tombol. Tanpa kelas ini dialog ikut ter-bake ke trace dan
      // menjadi overlay statis di halaman rekonstruksi.
      // STAGE114 Wave 4: dialog consent Webflow/kustom kerap memakai <a> (bukan
      // <button>) dengan frasa persetujuan eksplisit ("continuing to use", "agree to",
      // "cookie", "consent", "gdpr"); syarat frasa persetujuan melindungi navbar/footer
      // biasa yang hanya membawa tautan "Privacy Policy".
      const smallDialog = area >= viewportArea * 0.04 && area <= viewportArea * 0.9 &&
        (
          ((explicitConsentPhrase || consentMarked) && el.querySelector('button, [role="button"]') !== null) ||
          /here are our cookies/i.test(text) ||
          (explicitConsentPhrase && el.querySelector('a') !== null)
        );
      if (!bigOverlay && !smallDialog) continue;
      el.style.setProperty('display', 'none', 'important');
      hidden += 1;
    }
    return hidden;
  });
}

