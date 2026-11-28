import path from 'node:path';
import fs from 'fs-extra';
import { chromium, type Browser, type Page } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { installSomOverlay } from './som-overlay.js';
import {
  calibrateScrollDriver,
  captureSettledFrames,
  captureSettledGeometry,
  describeHttpFailure,
  installScrollSampler,
  parseMatrixNumbers,
  sampleHorizontalPass,
  sampleScrollStates,
  waitForSplashPreloader,
  waitForViewportImages,
} from './scroll-sampler.js';
import { captureAssets } from './assets.js';
import { captureEarlyTime, captureScrollTime, registerEarlyTime } from './early-time.js';
import { nodeBindings, preservedSelectors, recordInteractions } from './interactions.js';
import { prepareDiscovery, recordDiscovered, stampOpenBoxes, type DiscoveryPlan } from './discovery.js';
import type { InteractionRecording, TimeObservation } from './behavior-types.js';
import { captureEnvironment, waitForMeasurementProtocol } from './protocol.js';
import {
  decomposeMatrix3D,
  inverse,
  isPureTranslation,
  parseMatrix2D,
  requiresAxisDecomposition,
  withOrigin,
} from './matrix.js';
import { extractWebglAndBundleIntelligence, preSweepScrollDom } from './webgl-intelligence.js';
import { jumpToScrollProgress, ownerFromEvidence, readScrollMax, readScrollOffset, WINDOW_OWNER, type ScrollOwner } from './scroll-owner.js';
import { attachPinProgress } from './pin-progress.js';
import { validateProbeTrace } from './trace-contract.js';
import { captureBandFrames, freezePage, freezeVideosOnPage, INSTALL_DETERMINISM_SCRIPT, pumpFrames, pumpUntilSynthetic, syntheticTargetMs, unfreezePage, VIDEO_FREEZE_SEC } from './determinism.js';
import type {
  BrowserPrunedElement,
  CompactElement,
  CompactScrollState,
  CompactStyle,
  CssPosition,
  DenseScrollSample,
  ProbeConfig,
  ProbeOutput,
  ProbeRunResult,
  RenderingParadigm,
  ScrollState,
} from './types.js';

export const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
export const DEFAULT_STEPS = [0, 0.25, 0.5, 0.75, 1];
export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EPS_OPACITY = 0.08;
const PIN_SCROLL_DELTA = 40;
const FLOW_DEVIATION_PX = 16;
const MAX_TEXT_LENGTH = 120;
const LM_THRESHOLD_PX = 4;

const TRACE_LEGEND =
  'rect=[x,y,w,h] viewport px at s=0 | style: fs=font-size px, fw=font-weight (omitted when 400), ' +
  'c=color hex, bg=background hex (omitted when transparent), br=border-radius px (omitted when 0), ' +
  'ls=letter-spacing px (omitted when normal/0), tt=text-transform upper|lower|cap (omitted when none) | ' +
  'p=nearest retained parent id (omitted for roots), d=DOM depth (body=0, omitted when 0) | ' +
  'states=extracted scroll keyframes: s=scroll progress, y=viewport Y px, v=1 visible, o=opacity (omitted when 1), ' +
  't=CSS transform matrix (omitted when none), p=1 pinned (fixed/sticky/scroll-locked, omitted when false), ' +
  'pp=pin-local progress 0–1 (omitted outside a verified stick phase ≥80px; not a claim), ' +
  'pin=[y0,y1,s0,s1] verified stick phases (scroll px + maxScroll fraction; does not replace pvc), ' +
  'lm=[dx,dy] px local-motion residual vs retained parent (motion from wrappers pruned out of the AST; ' +
  'singular-parent fallback is pure translation; omitted when <4px), ' +
  'hid=1 style-hidden (visibility:hidden/display:none) at every sampled state, ' +
  'agg=1 text is a reveal aggregate of the subtree (not the element\'s own copy) | ' +
  'keyframes whose only change follows normal document flow are omitted';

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

const activeBrowsers = new Set<Browser>();

export async function closeAllBrowsers(): Promise<void> {
  await Promise.allSettled([...activeBrowsers].map((browser) => browser.close()));
  activeBrowsers.clear();
}

export function slugifyUrl(url: string): string {
  const fallback = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'target';
  try {
    const parsed = new URL(url);
    return fallback(`${parsed.hostname}${parsed.pathname}`);
  } catch {
    return fallback(url);
  }
}

const VALID_GPU_ANGLE_BACKENDS = new Set(['gl-egl', 'vulkan', 'gl', 'd3d11', 'metal', 'swiftshader']);

/** Resolusi argumen ANGLE WebGL opt-in (CLI `--gpu-angle` atau env `STDIR_GPU_ANGLE`).
 *  Bila kosong / 'default' / 'auto' → `[]` (perilaku bawaan CI & non-GPU tetap utuh). */
export function resolveGpuAngleArgs(explicit?: string | null, envOverride?: string): string[] {
  const raw = (explicit ?? envOverride ?? process.env.STDIR_GPU_ANGLE ?? '').trim().toLowerCase();
  if (!raw || raw === 'default' || raw === 'auto') return [];
  if (!VALID_GPU_ANGLE_BACKENDS.has(raw)) {
    throw new Error(`Invalid gpuAngle "${raw}" (supported: ${[...VALID_GPU_ANGLE_BACKENDS].join(', ')})`);
  }
  return raw === 'vulkan'
    ? ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan']
    : ['--use-gl=angle', `--use-angle=${raw}`];
}

export function createConfig(partial: Partial<ProbeConfig> & { url: string }): ProbeConfig {
  const steps =
    partial.steps && partial.steps.length > 0
      ? [...new Set(partial.steps)].filter((step) => step >= 0 && step <= 1).sort((a, b) => a - b)
      : [...DEFAULT_STEPS];
  return {
    url: partial.url,
    outDir: partial.outDir ?? path.join('runs', slugifyUrl(partial.url)),
    viewport: partial.viewport ?? { ...DEFAULT_VIEWPORT },
    steps: steps.length > 0 ? steps : [...DEFAULT_STEPS],
    settleMs: partial.settleMs ?? 300,
    warmupMs: partial.warmupMs ?? 1000,
    mediaTimeoutMs: partial.mediaTimeoutMs ?? 8000,
    timeoutMs: partial.timeoutMs ?? 45000,
    maxElements: partial.maxElements ?? 40,
    maxTextLength: partial.maxTextLength ?? MAX_TEXT_LENGTH,
    denseScan: partial.denseScan ?? true,
    denseStepPx: partial.denseStepPx ?? 675,
    denseAdaptive: partial.denseAdaptive ?? true,
    timeWindowMs: partial.timeWindowMs ?? 0,
    timeRuns: partial.timeRuns ?? 1,
    interactionPlans: partial.interactionPlans,
    interactionDiscovery: partial.interactionDiscovery ?? false,
    denseSettleMs: partial.denseSettleMs ?? 50,
    minDenseSamples: partial.minDenseSamples ?? 8,
    maxDenseSamples: partial.maxDenseSamples ?? 200, // STAGE74: dinaikkan dari 60 (S3 degenerasi); 200 ≈ halaman 50k px @ 250px
    maxKeyframes: partial.maxKeyframes ?? 3,
    captureScreenshots: partial.captureScreenshots ?? true,
    headless: partial.headless ?? true,
    channel: partial.channel ?? null,
    gpuAngle: partial.gpuAngle ?? null,
    deviceScaleFactor: partial.deviceScaleFactor ?? 1,
    dismissCookies: partial.dismissCookies ?? true,
    userAgent: partial.userAgent ?? DEFAULT_USER_AGENT,
    locale: partial.locale ?? 'en-US',
    colorScheme: partial.colorScheme ?? 'light',
    reducedMotion: partial.reducedMotion ?? 'no-preference',
    showScrollbars: partial.showScrollbars ?? false,
    hpass: partial.hpass ?? false,
    hStepPx: partial.hStepPx ?? 25,
    exportDense: partial.exportDense ?? false,
  };
}

async function dismissConsent(page: Page): Promise<{ label: string; reason: string } | null> {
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
async function captureFontDescriptors(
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
export interface PngPixelStats {
  /** Rata-rata luma (0–255). */
  mean: number;
  /** Simpangan baku luma (0–255) — ≈0 berarti gambar polos. */
  std: number;
  /** Rata-rata alfa (0–1) — ≈0 berarti seluruhnya transparan. */
  alphaMean: number;
}

/**
 * STAGE113 — statistik piksel sebuah PNG tanpa dekoder Node: berkas dimuat
 * sebagai data-URL di halaman dan dibaca lewat OffscreenCanvas. Mengembalikan
 * null bila dekode gagal (penjaga membiarkan berkas apa adanya).
 */
export async function pngStatsInPage(page: Page, png: Buffer): Promise<PngPixelStats | null> {
  try {
    return await page.evaluate(async (dataUrl: string) => {
      const blob = await (await fetch(dataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let sum = 0;
      let sum2 = 0;
      let alpha = 0;
      const count = bitmap.width * bitmap.height;
      for (let i = 0; i < data.length; i += 4) {
        const luma = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
        sum += luma;
        sum2 += luma * luma;
        alpha += data[i + 3]!;
      }
      const mean = sum / Math.max(1, count);
      return {
        mean,
        std: Math.sqrt(Math.max(0, sum2 / Math.max(1, count) - mean * mean)),
        alphaMean: alpha / (Math.max(1, count) * 255),
      };
    }, `data:image/png;base64,${png.toString('base64')}`);
  } catch {
    return null;
  }
}

/** Luma polos (std < 2) atau nyaris transparan — tanda scene kanvas belum dirender. */
export const CANVAS_UNIFORM_STD = 2;
export const CANVAS_TRANSPARENT_ALPHA = 0.02;

export function isCanvasFrameUnrendered(stats: PngPixelStats | null): boolean {
  return !stats || stats.std < CANVAS_UNIFORM_STD || stats.alphaMean < CANVAS_TRANSPARENT_ALPHA;
}

export interface CanvasSettleResult {
  settled: boolean;
  waitedMs: number;
  /** Keadaan terakhir masih polos/transparan (batas waktu habis sebelum scene muncul). */
  unrendered: boolean;
  /** STAGE114 (B4/B5): true bila target tidak memotong viewport saat pre-check — langsung settled tanpa settle loop. */
  offscreen?: boolean;
}

/**
 * STAGE114 (B4): pre-check geometri — apakah kotak elemen memotong viewport sama sekali?
 * Dipakai sebelum `waitForCanvasSettle` dan sebelum tangkapan frame per-stop, sehingga
 * target di luar layar langsung `settled` tanpa menghabiskan deadline 6 dtk.
 */
export async function canvasIntersectsViewport(
  page: Page,
  selector: string,
  viewport: { width: number; height: number },
  marginPx = 20,
): Promise<boolean> {
  return page
    .evaluate(
      ({ sel, vw, vh, margin }) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 16 || r.height < 16) return false;
        return r.right > margin && r.bottom > margin && r.left < vw - margin && r.top < vh - margin;
      },
      { sel: selector, vw: viewport.width, vh: viewport.height, margin: marginPx },
    )
    .catch(() => false);
}

/**
 * Ambang perubahan scene pada statistik luma tangkapan tengah (satuan 0–255).
 * Micro-animasi ambien (partikel, kelipan bintang) mengubah byte tiap frame
 * tetapi menggeser mean/std < 1; pergantian scene menggesernya ≫ 1 (polos
 * hitam → painting). Kesetaraan byte terbukti terlalu ketat: scene dengan
 * ambien tak pernah "diam" (terukur: shopify-winter2026 `changing@13s`).
 */
export const CANVAS_SCENE_LUMA_DELTA = 1.5;

export function isCanvasSceneChange(a: PngPixelStats | null, b: PngPixelStats | null): boolean {
  if (!a || !b) return true;
  return Math.abs(a.mean - b.mean) > CANVAS_SCENE_LUMA_DELTA || Math.abs(a.std - b.std) > CANVAS_SCENE_LUMA_DELTA;
}

/**
 * STAGE113 — tunggu konten kanvas berhenti berubah SEBELUM dibekukan.
 *
 * Scene WebGL lazily-loaded baru muncul beberapa detik setelah lompatan scroll
 * (terukur live di shopify-winter2026: +0,6 dtk polos/hitam, +5 dtk scene
 * lengkap; RAF 3–4/dtk di headless). Frame per-stop yang dibekukan lebih awal
 * merekam keadaan pra-render. Ukurannya compositors, bukan drawing buffer
 * (`preserveDrawingBuffer:false` mengosongkan buffer setelah present):
 * tangkapan kecil di tengah kotak kanvas; dua poll berturut tanpa pergantian
 * scene ( statistik luma mean/std stabil, lihat isCanvasSceneChange ) dan tidak
 * polos = diam. Halaman dengan animasi kanvas tak berujung memakai
 * seluruh batas waktu lalu dilanjutkan apa adanya (tidak menggantung probe).
 */
const SCREENSHOT_TIMEOUT_MS = 60_000;

export async function waitForCanvasSettle(
  page: Page,
  selector: string,
  viewport: { width: number; height: number },
  options: { deadlineMs?: number; pollMs?: number; minStable?: number } = {},
): Promise<CanvasSettleResult> {
  const deadlineMs = options.deadlineMs ?? 6000;
  const pollMs = options.pollMs ?? 350;
  const minStable = options.minStable ?? 2;
  // STAGE114 (B4/B5): pre-check — di luar viewport langsung settled (tanpa settle loop).
  if (!(await canvasIntersectsViewport(page, selector, viewport))) {
    return { settled: true, waitedMs: 0, unrendered: false, offscreen: true };
  }
  const t0 = Date.now();
  const sampleTimeoutMs = Math.max(15_000, Math.min(SCREENSHOT_TIMEOUT_MS, deadlineMs * 4));
  const sample = async (): Promise<{ png: Buffer; stats: PngPixelStats | null } | null> => {
    const box = await page
      .evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }, selector)
      .catch(() => null);
    if (!box || box.w < 16 || box.h < 16) return null;
    const cw = Math.max(16, Math.min(240, Math.round(box.w / 4)));
    const ch = Math.max(16, Math.min(150, Math.round(box.h / 4)));
    const cx = Math.min(viewport.width - cw, Math.max(0, Math.round(box.x + box.w / 2 - cw / 2)));
    const cy = Math.min(viewport.height - ch, Math.max(0, Math.round(box.y + box.h / 2 - ch / 2)));
    // STAGE114 Wave 4: isolasi timeout/galat screenshot pada waitForCanvasSettle agar
    // target kanvas tidak jatuh ke catch luar tanpa log (context default timeout = 15s).
    try {
      const png = await page.screenshot({
        clip: { x: cx, y: cy, width: cw, height: ch },
        animations: 'allow',
        timeout: sampleTimeoutMs,
      });
      return { png, stats: await pngStatsInPage(page, png) };
    } catch {
      return null;
    }
  };
  let prev = await sample();
  let stable = 0;
  // STAGE114 (B5): deadline ditegakkan PER-POLL — setiap iterasi paling lama memakan
  // sisa deadline; loop berhenti begitu melewati deadline (dulu satu poll bisa memakan
  // 2–3 dtk sehingga deadline 6 dtk melar menjadi 25–35 dtk pada halaman jank).
  while (true) {
    const pollStart = Date.now();
    if (pollStart - t0 >= deadlineMs) break;
    await page.waitForTimeout(Math.min(pollMs, Math.max(0, deadlineMs - (pollStart - t0))));
    const next = await sample();
    if (Date.now() - t0 >= deadlineMs && stable < minStable) break;
    const unrendered = !next || isCanvasFrameUnrendered(next.stats);
    if (next && prev && !unrendered && !isCanvasSceneChange(next.stats, prev.stats)) stable += 1;
    else stable = 0;
    prev = next;
    if (stable >= minStable) return { settled: true, waitedMs: Date.now() - t0, unrendered: false };
  }
  return {
    settled: false,
    waitedMs: Date.now() - t0,
    unrendered: !prev || isCanvasFrameUnrendered(prev.stats),
  };
}

/**
 * Screenshot per-elemen untuk konten dinamis: canvas dilukis ulang sebagai
 * <img> statis; video tanpa poster mendapat thumbnail frame awal. Dilewati
 * bila elemen terlalu kecil / di luar viewport (fixed overlay dsb).
 */

/**
 * Bekukan semua video di halaman: pause + seek ke waktu tetap (0.5 dtk) dan
 * tunggu event `seeked` (maks 1.5 dtk/video). Video autoplay-loop yang HIDUP
 * membuat framenya tak deterministik antara lengan referensi dan tangkapan
 * poster — dibekukan, keduanya melihat bingkai yang sama (dimensi waktu).
 */

export async function snapshotDynamicMedia(
  page: Page,
  config: { outDir: string; viewport: { width: number; height: number }; denseScan?: boolean; steps?: number[] },
  pruned: import('./types.js').BrowserPrunedElement[],
  owner: ScrollOwner = WINDOW_OWNER,
  settled?: {
    settledOffsets?: Array<{ progress: number; offsetY: number }>;
    /** STAGE115: opsi lengan bersih untuk menyinkronkan fase jam sintetis s=0
     *  pada kanvas WebGL beranimasi waktu kontinu (`baseSettle = changing`). */
    cleanBaseArm?: {
      url: string;
      timeoutMs: number;
      readyAfterNavMs: number;
      scrollRange?: number;
      prepare?: (arm: Page) => Promise<void>;
      beforeFreeze?: (arm: Page) => Promise<void>;
    };
  },
): Promise<void> {
  const mediaDir = path.join(config.outDir, 'assets', 'media');
  await fs.ensureDir(mediaDir);
  const viewport = config.viewport;
  // STAGE114 (B5): anggaran wall-clock per target — cukup longgar agar kanvas terlihat di
  // band aktif tidak terpotong (sondaven elem_379/148/163), tetapi satu target macet tidak
  // menghabiskan puluhan menit. Default 120 dtk per target.
  const perTargetBudgetMs = 120_000;
  const phaseT0 = Date.now();
  const perTargetMs: Record<string, number> = {};

  // 1) Tandai target di halaman: kanvas, video, dan kontainer counter/odometer.
  // Counter = animasi hitung berbasis WAKTU (tak punya padanan scrub); snapshot
  // statis pada state settle adalah representasi paling jujur.
  const rasterIds = new Set(pruned.filter((item) => item.svgRaster).map((item) => item.id));
  // STAGE97: kontainer dense showcase yang ter-evict budget (denseRaster) ikut
  // ditandai untuk direkam sebagai snapshot raster statis (kind 'dense').
  const denseIds = new Set(pruned.filter((item) => item.denseRaster).map((item) => item.id));
  // STAGE112A: svg ber-varian tema tersembunyi-CSS direkam seperti svgRaster —
  // markup statis hanya membawa keadaan s=0, frame per stop membawa varian lain.
  const themedIds = new Set(pruned.filter((item) => item.svgThemed).map((item) => item.id));
  const targets = await page.evaluate(({ rasterIdList, denseIdList, themedIdList }: { rasterIdList: string[]; denseIdList: string[]; themedIdList: string[] }) => {
    const rasterIds = new Set(rasterIdList);
    const denseIdSet = new Set(denseIdList);
    const themedIdSet = new Set(themedIdList);
    const bridge = window.__PROBE__;
    const out: Array<{
      key: string;
      kind: 'canvas' | 'video' | 'counter' | 'svg' | 'dense';
      id: string;
      x: number;
      y: number;
      w: number;
      h: number;
    }> = [];
    if (!bridge) return out;
    const mark = (el: Element, kind: 'canvas' | 'video' | 'counter' | 'svg' | 'dense', index: number, id: string): void => {
      el.setAttribute('data-probe-shot', `${kind}-${index}`);
      const r = el.getBoundingClientRect();
      out.push({
        key: `${kind}-${index}`,
        kind,
        id,
        x: Math.round(r.x + window.scrollX),
        y: Math.round(r.y + window.scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
    };
    let canvasIndex = 0;
    for (let i = 0; i < bridge.elements.length && canvasIndex < 16; i += 1) {
      const el = bridge.elements[i];
      if (!el || !el.isConnected || el.tagName.toLowerCase() !== 'canvas') continue;
      const id = bridge.elementIds[i] ?? '';
      if (id) {
        mark(el, 'canvas', canvasIndex, id);
        canvasIndex += 1;
      }
    }
    // Svg besar (markup melampaui batas 8KB): direkam sebagai snapshot raster
    // — chart d3/scrollytelling (pudding elem_148) tidak punya kanal markup.
    let svgIndex = 0;
    for (let i = 0; i < bridge.elements.length && svgIndex < 6; i += 1) {
      const el = bridge.elements[i];
      if (!el || !el.isConnected || el.tagName.toLowerCase() !== 'svg') continue;
      const id = bridge.elementIds[i] ?? '';
      if (!id || !(rasterIds.has(id) || themedIdSet.has(id))) continue;
      mark(el, 'svg', svgIndex, id);
      svgIndex += 1;
    }
    // STAGE97: kontainer denseRaster (budget-evicted) — maks 6, sama dengan
    // batas svgRaster; direkam sebagai SATU shot statis (lihat cabang 'dense').
    let denseIndex = 0;
    for (let i = 0; i < bridge.elements.length && denseIndex < 6; i += 1) {
      const el = bridge.elements[i];
      if (!el || !el.isConnected) continue;
      const id = bridge.elementIds[i] ?? '';
      if (!id || !denseIdSet.has(id)) continue;
      mark(el, 'dense', denseIndex, id);
      denseIndex += 1;
    }
    // STAGE112A: batas penandaan video dinaikkan (8 → 24). Sebelumnya video
    // ke-9+ dari trace tidak pernah mendapat poster bingkai-beku (bukti:
    // cuberto elem_246/252/258 tanpa poster & tanpa canvasFrames → kotak
    // kosong offline). Pita multi-fase (frame per stop) tetap hanya untuk 8
    // pertama agar waktu probe terkurung; sisanya minimal 1 poster fallback.
    let videoIndex = 0;
    for (let i = 0; i < bridge.elements.length && videoIndex < 24; i += 1) {
      const el = bridge.elements[i];
      if (!el || !el.isConnected || el.tagName.toLowerCase() !== 'video') continue;
      const id = bridge.elementIds[i] ?? '';
      if (id) {
        mark(el, 'video', videoIndex, id);
        videoIndex += 1;
      }
    }
    let counterIndex = 0;
    const seenHosts = new Set<string>();
    const counterNodes = Array.from(
      document.querySelectorAll<HTMLElement>('[class*="odometer"], [class*="stat_number"], [class*="counter"]'),
    );
    for (const el of counterNodes) {
      if (counterIndex >= 3) break;
      if (!/\d/.test(el.textContent ?? '')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 60) continue;
      // Roll live (strip lebar-0 ber-transform di dalam) direkonstruksi sebagai
      // track translateY — snapshot statis justru membekukan animasinya.
      let hasRoll = false;
      try {
        hasRoll = Array.from(el.querySelectorAll('span')).some((span) => {
          const cs = getComputedStyle(span);
          const sr = span.getBoundingClientRect();
          return cs.transform !== 'none' && sr.width <= 2 && sr.height >= 100;
        });
      } catch {
        hasRoll = false;
      }
      if (hasRoll) continue;
      let ancestor: Element | null = el;
      let host: string | null = null;
      while (ancestor && ancestor !== document.body) {
        const index = bridge.elements.indexOf(ancestor as HTMLElement);
        if (index >= 0) {
          host = bridge.elementIds[index] ?? null;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (!host || seenHosts.has(host)) continue;
      seenHosts.add(host);
      mark(el, 'counter', counterIndex, host);
      counterIndex += 1;
    }
    return out;
  }, { rasterIdList: Array.from(rasterIds), denseIdList: Array.from(denseIds), themedIdList: Array.from(themedIds) });

  if (targets.length === 0) return;
  const byId = new Map(pruned.map((item) => [item.id, item]));

  // Overlay fixed/top-layer (dialog cookie, widget chat) lolos dari warisan
  // `visibility:hidden` dan tetap masuk komposit. Sembunyikan paksa selama
  // snapshot, kecuali bila di dalamnya ada target yang justru mau direkam.
  await page
    .evaluate(() => {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const isDialog = el.tagName.toLowerCase() === 'dialog';
        if (!isDialog && getComputedStyle(el).position !== 'fixed') continue;
        if (el.hasAttribute('data-probe-shot') || el.querySelector('[data-probe-shot]')) continue;
        el.dataset.probeHidden = el.style.display;
        el.style.display = 'none';
      }
    })
    .catch(() => undefined);

  // STAGE113: `canvas.toDataURL()` pada WebGL `preserveDrawingBuffer:false` SETELAH
  // present mengembalikan buffer KOSONG — PNG transparan 1440×900 ≈ 28 KB, jadi
  // gerbang ukuran 10 KB lamanya menerimanya sebagai frame sah (tertutup selama
  // ini karena loop render halaman utama mati setelah freeze pertama → buffer
  // basi terakhir masih terbaca). Output transparan kini dianggap gagal (0)
  // dan jalur screenshot compositors yang dipakai.
  const directBytesIfPainted = async (outPath: string): Promise<number> => {
    try {
      const buf = await fs.readFile(outPath);
      if (buf.length < 1_000) return 0;
      const stats = await pngStatsInPage(page, buf);
      // STAGE114 (B4): kanvas 2D polos (std ≈ 0) memang sah (kotak warna solid), tidak
      // boleh ditolak sebagai "kosong" — hanya alfa hilang (transparan penuh) yang bukti
      // buffer kosong.
      if (stats && stats.alphaMean < CANVAS_TRANSPARENT_ALPHA) {
        await fs.unlink(outPath).catch(() => undefined);
        return 0;
      }
      return buf.length;
    } catch {
      return 0;
    }
  };
  // STAGE114 (B4): `crop` opsional — bila diberikan, data-URL kanvas dipotong sesuai crop
  // (relatif kotak elemen) sebelum disimpan, sehingga raster yang terekam memang potongan
  // viewport, bukan buffer penuh yang diregangkan nanti.
  const tryWriteCanvasDataUrl = async (sel: string, outPath: string, crop?: { x: number; y: number; width: number; height: number }): Promise<number> => {
    try {
      const dataUrl = await page.evaluate((args: { s: string; crop?: { x: number; y: number; width: number; height: number } }) => {
        const el = document.querySelector(args.s);
        if (!(el instanceof HTMLCanvasElement)) return null;
        if (!args.crop) return el.toDataURL('image/png');
        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.round(args.crop.width));
        off.height = Math.max(1, Math.round(args.crop.height));
        const octx = off.getContext('2d');
        if (!octx) return null;
        octx.drawImage(el, args.crop.x, args.crop.y, args.crop.width, args.crop.height, 0, 0, off.width, off.height);
        return off.toDataURL('image/png');
      }, { s: sel, crop });
      if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) return 0;
      const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
      if (buf.length < 1_000) return 0;
      await fs.writeFile(outPath, buf);
      return directBytesIfPainted(outPath);
    } catch {
      return 0;
    }
  };

  // STAGE112A — jaminan "≥1 visual" untuk setiap <video> ter-trace yang tidak
  // punya canvasFrames: frame per stop settle (irisan viewport) direkam lewat
  // jalur yang sama dengan multi-fase, dan frame pertama yang sah menjadi
  // poster bila jalur dasar gagal/melewati video itu (tak muat utuh di
  // viewport, screenshot gagal, atau di luar pita 8 pertama).
  const VIDEO_FULL_BAND = 8;
  const videoBandIndex = (key: string): number => Number.parseInt(key.slice('video-'.length), 10) || 0;
  const pendingVideoPosters: Array<{ target: (typeof targets)[number]; safeKey: string; item: (typeof pruned)[number] }> = [];
  const captureVideoStopFrames = async (
    target: (typeof targets)[number],
    safeKey: string,
    item: (typeof pruned)[number],
    fallbackPoster: boolean,
  ): Promise<Array<{ progress: number; path: string; size: number }>> => {
    const selector = `[data-probe-shot="${target.key}"]`;
    const vframes: Array<{ progress: number; path: string; size: number }> = [];
    const stopByKey = new Map((settled?.settledOffsets ?? []).map((s) => [s.progress, s.offsetY]));
    for (const step of config.steps ?? []) {
      const offsetPx = stopByKey.get(step) ?? 0;
      if (offsetPx === undefined) continue;
      const maxScroll = await readScrollMax(page, owner);
      await jumpToScrollProgress(page, Math.min(1, offsetPx / maxScroll), owner);
      // STAGE114 (B4): pre-check geometri video per stop — bila kotak video tidak
      // memotong viewport pada stop ini, lewati SEGERA (tanpa dua freeze + tunggu + tangkap).
      const vPre = await page.evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || !el.isConnected) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }, selector).catch(() => null);
      if (
        !vPre || vPre.width < 40 || vPre.height < 40 ||
        vPre.y + vPre.height <= 20 || vPre.y >= viewport.height - 20 ||
        vPre.x + vPre.width <= 20 || vPre.x >= viewport.width - 20
      ) continue;
      await freezeVideosOnPage(page, VIDEO_FREEZE_SEC);
      await page.waitForTimeout(450);
      await freezeVideosOnPage(page, VIDEO_FREEZE_SEC);
      await page.waitForTimeout(150);
      const vBox = await page.evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }, selector);
      if (!vBox || vBox.width < 40 || vBox.height < 40) continue;
      // Viewport-intersection guard: clamping off-screen negative y to 0 captures
      // unrelated sections at the top of the viewport instead of the target video.
      // STAGE114 (B4): pre-check geometri sama seperti kanvas — bila tidak memotong
      // viewport sama sekali, stop dilewati SEGERA (tanpa freeze/tunggu/tangkap).
      if (vBox.y + vBox.height <= 20 || vBox.y >= viewport.height - 20 || vBox.x + vBox.width <= 20 || vBox.x >= viewport.width - 20) continue;
      const vx1 = Math.max(0, Math.round(vBox.x));
      const vy1 = Math.max(0, Math.round(vBox.y));
      const vx2 = Math.min(viewport.width, Math.round(vBox.x + vBox.width));
      const vy2 = Math.min(viewport.height, Math.round(vBox.y + vBox.height));
      const vClip = { x: vx1, y: vy1, width: vx2 - vx1, height: vy2 - vy1 };
      if (vClip.width < 40 || vClip.height < Math.max(40, Math.round(vBox.height * 0.5))) continue;
      const stepName = `video-${safeKey}-s${String(Math.round(step * 100)).padStart(3, '0')}.png`;
      const stepPath = path.join(mediaDir, stepName);
      if (fallbackPoster) {
        // Paritas dengan poster jalur dasar: ISOLASI VISIBILITAS (hanya target
        // yang terlihat) agar overlay di atas video (label/tombol) tidak ikut
        // terpanggang ke poster. Frame multi-fase tetap komposit seperti lama.
        await page.evaluate((sel: string) => {
          const w = window as unknown as { __probeBg?: { html: string; body: string } };
          if (!w.__probeBg) w.__probeBg = { html: document.documentElement.style.background, body: document.body.style.background };
          document.documentElement.style.visibility = 'hidden';
          document.documentElement.style.background = 'transparent';
          document.body.style.background = 'transparent';
          const el = document.querySelector<HTMLElement>(sel);
          if (el) el.style.visibility = 'visible';
        }, selector);
        await page.waitForTimeout(160);
      }
      try {
        await page.screenshot({ clip: vClip, path: stepPath, omitBackground: true, animations: 'allow', timeout: SCREENSHOT_TIMEOUT_MS });
      } finally {
        if (fallbackPoster) {
          await page.evaluate((sel: string) => {
            const w = window as unknown as { __probeBg?: { html: string; body: string } };
            document.documentElement.style.visibility = '';
            if (w.__probeBg) {
              document.documentElement.style.background = w.__probeBg.html;
              document.body.style.background = w.__probeBg.body;
              delete w.__probeBg;
            }
            const el = document.querySelector<HTMLElement>(sel);
            if (el) el.style.visibility = '';
          }, selector).catch(() => undefined);
        }
      }
      const st = await fs.stat(stepPath).catch(() => null);
      if (st && st.size > 2_000) {
        // Stop kanonik §12: piksel scroll aktual (bukan fraksi) —
        // fraksi × maxScroll-runtime meleset saat dokumen bermutasi.
        vframes.push({ progress: offsetPx, path: `assets/media/${stepName}`, size: st.size });
        // Fallback poster: frame sah pertama = poster (hanya bila belum ada).
        if (fallbackPoster && !item.poster) item.poster = `assets/media/${stepName}`;
      }
    }
    return vframes;
  };

  for (const target of targets) {
    const targetT0 = Date.now();
    const selector = `[data-probe-shot="${target.key}"]`;
    try {
      if (target.kind === 'dense') {
        // STAGE97: satu snapshot raster statis untuk kontainer dense showcase
        // yang ter-evict budget. Kunci determinisme ×2: scroll ke viewport →
        // tunggu gambar siap → pump jam sintetis + freezePage (animasi/hover/
        // kursor liar tidak masuk raster) → screenshot → unfreezePage di
        // finally → scroll kembali ke 0 agar arm berikutnya deterministik.
        await page.evaluate((sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (el) el.scrollIntoView({ block: 'center', inline: 'center' });
        }, selector);
        await waitForViewportImages(page, 5000);
        await pumpUntilSynthetic(page, syntheticTargetMs(0));
        await freezePage(page);
        const denseFrames: Array<{ progress: number; path: string; size: number }> = [];
        try {
          const box = await page.evaluate((sel: string) => {
            const el = document.querySelector<HTMLElement>(sel);
            if (!el || !el.isConnected) return null;
            const b = el.getBoundingClientRect();
            return { x: b.x, y: b.y, width: b.width, height: b.height };
          }, selector);
          if (box && box.width >= 100 && box.height >= 60) {
            // Clip di-clamp ke viewport (kontainer boleh meluber sampai
            // 1.15×vw / 1.2×vh sesuai kontrak — bagian luar viewport tidak
            // terlihat pada stop mana pun juga).
            const x1 = Math.max(0, Math.round(box.x));
            const y1 = Math.max(0, Math.round(box.y));
            const x2 = Math.min(viewport.width, Math.round(box.x + box.width));
            const y2 = Math.min(viewport.height, Math.round(box.y + box.height));
            const clip = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
            if (clip.width >= 100 && clip.height >= 60) {
              const name = `${target.key}.png`; // dense-<idx>.png
              const shotPath = path.join(mediaDir, name);
              await page.screenshot({ clip, path: shotPath, omitBackground: true, animations: 'allow', timeout: SCREENSHOT_TIMEOUT_MS });
              const st = await fs.stat(shotPath).catch(() => null);
              if (st && st.size > 2_000) {
                const item = byId.get(target.id);
                if (item) {
                  item.shot = `assets/media/${name}`;
                  denseFrames.push({ progress: 0, path: `assets/media/${name}`, size: st.size });
                }
              }
            }
          }
        } finally {
          await unfreezePage(page);
        }
        // STAGE109: bila konten showcase berubah fase antar stop (showcase interaktif,
        // mis. clerk), rekam juga frame per stop dengan jalur waypoint progresif + freeze
        // yang sama seperti cabang svg/canvas (STAGE99) → canvasFrames bila benar-benar
        // berubah (gate 512 byte sama, tidak diubah).
        if (
          config.denseScan &&
          (config.steps?.length ?? 0) >= 2 &&
          settled?.settledOffsets &&
          settled.settledOffsets.length >= 2
        ) {
          const denseStops = settled.settledOffsets.map((st) => ({ progress: st.progress, offsetY: st.offsetY }));
          for (const stop of denseStops) {
            if (stop.progress <= 0) continue; // frame 0 sudah ada
            const maxScroll = await readScrollMax(page, owner);
            const fraction = Math.min(1, (stop.offsetY ?? stop.progress * maxScroll) / maxScroll);
            const targetDist = fraction * maxScroll;
            const vh = viewport.height;
            const waypoints =
              targetDist > vh * 3
                ? (() => {
                    const nSteps = Math.min(12, Math.max(3, Math.ceil(targetDist / (vh * 2.5))));
                    return Array.from({ length: nSteps - 1 }, (_, i) => ((i + 1) / nSteps) * fraction);
                  })()
                : [0.35 * fraction, 0.7 * fraction];
            await jumpToScrollProgress(page, 0, owner);
            await page.waitForTimeout(260);
            for (const wp of waypoints) {
              await jumpToScrollProgress(page, wp, owner);
              await page.waitForTimeout(180);
            }
            await jumpToScrollProgress(page, fraction, owner);
            await page.waitForTimeout(500);
            await waitForViewportImages(page, 5000);
            await pumpUntilSynthetic(page, syntheticTargetMs(stop.progress));
            await pumpFrames(page, 60);
            await freezePage(page);
            try {
              const stepBox = await page.evaluate((sel: string) => {
                const el = document.querySelector<HTMLElement>(sel);
                if (!el || !el.isConnected) return null;
                const b = el.getBoundingClientRect();
                return { x: b.x, y: b.y, width: b.width, height: b.height };
              }, selector);
              if (!stepBox || stepBox.width < 100 || stepBox.height < 60) continue;
              if (stepBox.y + stepBox.height <= 20 || stepBox.y >= viewport.height - 20) continue;
              const sx1 = Math.max(0, Math.round(stepBox.x));
              const sy1 = Math.max(0, Math.round(stepBox.y));
              const sx2 = Math.min(viewport.width, Math.round(stepBox.x + stepBox.width));
              const sy2 = Math.min(viewport.height, Math.round(stepBox.y + stepBox.height));
              const stepClip = { x: sx1, y: sy1, width: sx2 - sx1, height: sy2 - sy1 };
              if (stepClip.width < 100 || stepClip.height < 60) continue;
              const stepPx = Math.round(stop.offsetY ?? stop.progress * maxScroll);
              const stepName = `${target.key}-s${stepPx}.png`;
              const stepPath = path.join(mediaDir, stepName);
              await page.screenshot({ clip: stepClip, path: stepPath, omitBackground: true, animations: 'allow', timeout: SCREENSHOT_TIMEOUT_MS });
              const st = await fs.stat(stepPath).catch(() => null);
              if (st && st.size > 2_000) {
                denseFrames.push({ progress: stepPx, path: `assets/media/${stepName}`, size: st.size });
              }
            } finally {
              await unfreezePage(page);
            }
            await jumpToScrollProgress(page, 0, owner).catch(() => undefined);
          }
          const sizes = denseFrames.map((f) => f.size);
          if (denseFrames.length >= 2 && Math.max(...sizes) - Math.min(...sizes) > 512) {
            const item = byId.get(target.id);
            if (item) item.canvasFrames = denseFrames.map(({ progress, path: fp }) => ({ progress, path: fp }));
          }
        }
        await jumpToScrollProgress(page, 0, owner).catch(() => undefined);
        continue;
      }
      if ((target.kind === 'canvas' && target.y < viewport.height * 1.5) || target.kind === 'svg') {
        // Svg pinned scrollytelling terakhir diposisikan pada pose ujung scan
        // (slide-out) — kembali ke s=0 lalu scrollIntoView menempatkannya di
        // fase masuk-pin yang netral.
        await jumpToScrollProgress(page, 0, owner);
        await page.waitForTimeout(260);
      }
      if (target.kind === 'video') {
        // Poster video = bingkai beku pada waktu tetap — sama dengan yang
        // dilihat lengan referensi (kontrak videoFreeze).
        await freezeVideosOnPage(page, VIDEO_FREEZE_SEC);
      }
      // STAGE114A (A2): `rect` bisa di-reassign oleh blok kanvas di bawah (kotak fase
      // beku setelah pump); deklarasi pakai let.
      let rect = await page.evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || !el.isConnected) return null;
        const cs = getComputedStyle(el);
        const hostCs = el.parentElement ? getComputedStyle(el.parentElement) : cs;
        // STAGE114 (B4): kanvas berinduk sticky (atau sticky-lain) di-scrollIntoView
        // TERHADAP SCROLLPORT-nya — scrollIntoView default bisa memilih scrollport luar
        // (window) sehingga elemen tetap di luar viewport pada halaman sticky-panjang
        // (sondaven elem_163/elem_495: induk sticky, clip check gagal total).
        if (cs.position !== 'fixed' && cs.position !== 'sticky' && hostCs.position !== 'fixed' && hostCs.position !== 'sticky') {
          el.scrollIntoView({ block: 'center', inline: 'center' });
        } else if (hostCs.position === 'sticky' || hostCs.position === 'fixed') {
          const scroller = (() => {
            let cursor: HTMLElement | null = el.parentElement;
            while (cursor && cursor !== document.body) {
              const s = getComputedStyle(cursor);
              if (/(auto|scroll|overlay)/.test(`${s.overflowY} ${s.overflowX}`)) return cursor;
              cursor = cursor.parentElement;
            }
            return null;
          })();
          if (scroller) {
            const targetRect = el.getBoundingClientRect();
            const scrollerRect = scroller.getBoundingClientRect();
            scroller.scrollTop += targetRect.top - (scrollerRect.top + scroller.clientHeight / 2 - targetRect.height / 2);
          } else {
            el.scrollIntoView({ block: 'center', inline: 'center' });
          }
        }
        const box = el.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }, selector);
      // STAGE112A: logo/ikon SVG ber-markup >8KB (tanpa kanal markup) boleh
      // lebih pendek dari 40px pada satu sumbu — ambang raster svg 16px per
      // sisi. Wordmark 176×28 polpharmabiologics elem_4 dan 113×27 14islands
      // elem_5 sebelumnya ditolak di sini → tanpa markup DAN tanpa raster
      // (placeholder transparan 1×1 di kandidat).
      const minSide = target.kind === 'svg' ? 16 : 40;
      if (!rect || rect.width < minSide || rect.height < minSide) continue;
      // Kanvas WebGL: front-buffer sering kosong setelah scan panjang —
      // goyangan scroll memicu render ulang sebelum isolasi.
      let baseCanvasNeedsCleanArm = false;
      if (target.kind === 'canvas') {
        await page.evaluate((sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (el) {
            const cs = getComputedStyle(el);
            const hostCs = el.parentElement ? getComputedStyle(el.parentElement) : cs;
            if (cs.position !== 'fixed' && cs.position !== 'sticky' && hostCs.position !== 'fixed' && hostCs.position !== 'sticky') {
              el.scrollIntoView({ block: 'center', inline: 'center' });
            } else if (hostCs.position === 'sticky' || hostCs.position === 'fixed') {
              // STAGE114 (B4): induk sticky/fixed → scrollIntoView terhadap scrollport
              // terdekat (bukan window) agar elemen benar-benar masuk viewport.
              const scroller = (() => {
                let cursor: HTMLElement | null = el.parentElement;
                while (cursor && cursor !== document.body) {
                  const s = getComputedStyle(cursor);
                  if (/(auto|scroll|overlay)/.test(`${s.overflowY} ${s.overflowX}`)) return cursor;
                  cursor = cursor.parentElement;
                }
                return null;
              })();
              if (scroller) {
                const targetRect = el.getBoundingClientRect();
                const scrollerRect = scroller.getBoundingClientRect();
                scroller.scrollTop += targetRect.top - (scrollerRect.top + scroller.clientHeight / 2 - targetRect.height / 2);
              } else {
                el.scrollIntoView({ block: 'center', inline: 'center' });
              }
            }
          }
          window.scrollBy(0, 24);
          window.scrollBy(0, -24);
        }, selector);
        // STAGE114A (A2): snapshot DASAR memakai protokol yang sama dengan frame
        // per-stop — pump jam sintetis ke target stop + freeze, baru ukur kotak dan
        // tangkap. Sebelumnya: goyangan scroll + waitForCanvasSettle (deadline) tanpa
        // pump — pada halaman dengan entrance berbasis waktu, frame stop-0 direkam
        // pada fase yang berbeda dari frame stop lain (sondaven svg-svg-1: 718×77
        // setengah terungkap vs s000 824×88 utuh, keduanya ber-progress 0).
        await pumpUntilSynthetic(page, syntheticTargetMs(0));
        await pumpFrames(page, 60);
        // STAGE113: scene lazily-loaded baru muncul beberapa detik setelah kembali
        // ke s=0 — tunggu konten kanvas berhenti berubah (dan tidak polos) sebelum
        // snapshot dasar; lihat waitForCanvasSettle.
        const baseSettle = await waitForCanvasSettle(page, selector, viewport);
        if (!baseSettle.settled) {
          baseCanvasNeedsCleanArm =
            !baseSettle.unrendered ||
            (rect.width >= viewport.width * 0.5 && rect.height >= viewport.height * 0.5);
          console.log(`[probe] canvas settle: base shot not settled (${baseSettle.unrendered ? 'unrendered' : 'changing'}@${baseSettle.waitedMs}ms)`);
        }
      }
      // STAGE114A (A2): setelah pump+freeze, re-ukur kotak SETELAH fase beku agar clip
      // konsisten dengan frame; lalu beku persis seperti lengan referensi.
      if (target.kind === 'canvas') {
        await freezePage(page);
        const frozenRect = await page.evaluate((sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (!el || !el.isConnected) return null;
          const b = el.getBoundingClientRect();
          return { x: b.x, y: b.y, width: b.width, height: b.height };
        }, selector).catch(() => null);
        await unfreezePage(page);
        if (frozenRect && frozenRect.width >= 40 && frozenRect.height >= 40) {
          rect.x = frozenRect.x;
          rect.y = frozenRect.y;
          rect.width = frozenRect.width;
          rect.height = frozenRect.height;
        }
      }
      // Counter butuh waktu animasi hitung selesai (state settle).
      await page.waitForTimeout(target.kind === 'counter' ? 2200 : target.kind === 'canvas' ? 650 : 450);
      // STAGE114 (B4): kanvas lebih tinggi/lebar dari viewport direkam TERPOTONG viewport,
      // dengan crop offset relatif kotak elemen disimpan apa adanya (tidak diregangkan).
      const elemBox = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      const clip = {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.min(viewport.width, Math.round(rect.x + rect.width)) - Math.max(0, Math.round(rect.x)),
        height: Math.min(viewport.height, Math.round(rect.y + rect.height)) - Math.max(0, Math.round(rect.y)),
      };
      if (clip.width <= 0 || clip.height <= 0) continue;
      // Offset potongan relatif terhadap kotak elemen penuh (untuk render presisi di kandidat).
      const cropOffset = {
        x: clip.x - rect.x,
        y: clip.y - rect.y,
        width: clip.width,
        height: clip.height,
        elemWidth: rect.width,
        elemHeight: rect.height,
      };
      void elemBox;
      // STAGE114 (B4): clip sudah di-clamp ke viewport pada deklarasi di atas; baris ini
      // tinggal sebagai jaring pengaman absolut (jangan tangkap apa pun yang meluber).
      if (clip.x + clip.width > viewport.width + 1 || clip.y + clip.height > viewport.height + 1) continue;
      const safeKey = target.key.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const name = `${target.kind}-${safeKey}.png`;
      const shotPath = path.join(mediaDir, name);
      // STAGE115: kanvas WebGL beranimasi waktu kontinu pada s=0 (`changing`)
      // berputar terus sepanjang fase probe (~190 dtk pada main page), sehingga
      // fasenya berbeda jauh dari `step_0.0.png` yang dibekukan pada muatan segar
      // di `syntheticTargetMs(0)`. Bila `cleanBaseArm` tersedia, tangkap shot s=0
      // terisolasi di lengan segar berprotokol jam sintetis identik (tetap beku!).
      let cleanArmCaptured = false;
      if (target.kind === 'canvas' && baseCanvasNeedsCleanArm && settled?.cleanBaseArm) {
        const armCfg = settled.cleanBaseArm;
        const arm = await page.context().newPage().catch(() => null);
        if (arm) {
          try {
            const navStart = Date.now();
            await arm.goto(armCfg.url, { waitUntil: 'domcontentloaded', timeout: armCfg.timeoutMs });
            await arm.waitForLoadState('load').catch(() => undefined);
            await arm.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
            await arm.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
            if (armCfg.prepare) await armCfg.prepare(arm);
            await arm.waitForTimeout(Math.max(0, armCfg.readyAfterNavMs + 1000 - (Date.now() - navStart)));
            await waitForSplashPreloader(arm, 6000, armCfg.scrollRange);
            await waitForViewportImages(arm, 5000);
            await arm.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
            await arm.waitForTimeout(350);
            await waitForSplashPreloader(arm, 4000, armCfg.scrollRange);
            await pumpUntilSynthetic(arm, syntheticTargetMs(0));
            if (armCfg.beforeFreeze) await armCfg.beforeFreeze(arm);
            await freezeVideosOnPage(arm, VIDEO_FREEZE_SEC);
            await freezePage(arm);
            const armClip = await arm.evaluate((want: { x: number; y: number; w: number; h: number; vw: number; vh: number }) => {
              const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas'));
              let best: HTMLCanvasElement | null = null;
              let bestErr = Infinity;
              for (const c of canvases) {
                const r = c.getBoundingClientRect();
                if (r.width < 40 || r.height < 40) continue;
                const err =
                  Math.abs(r.x - want.x) +
                  Math.abs(r.y - want.y) +
                  Math.abs(r.width - want.w) +
                  Math.abs(r.height - want.h);
                if (err < bestErr) {
                  bestErr = err;
                  best = c;
                }
              }
              if (!best || bestErr > 80) return null;
              const r = best.getBoundingClientRect();
              const x1 = Math.max(0, Math.round(r.x));
              const y1 = Math.max(0, Math.round(r.y));
              const x2 = Math.min(want.vw, Math.round(r.x + r.width));
              const y2 = Math.min(want.vh, Math.round(r.y + r.height));
              if (x2 - x1 < 40 || y2 - y1 < 40) return null;
              document.documentElement.style.visibility = 'hidden';
              document.documentElement.style.background = 'transparent';
              document.body.style.background = 'transparent';
              best.style.visibility = 'visible';
              return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
            }, { x: rect.x, y: rect.y, w: rect.width, h: rect.height, vw: viewport.width, vh: viewport.height });
            if (armClip) {
              await arm.screenshot({ clip: armClip, path: shotPath, omitBackground: true, animations: 'allow', timeout: 60_000 });
              const st = await fs.stat(shotPath).catch(() => null);
              if (st && st.size >= 10_000) {
                cleanArmCaptured = true;
                console.log(`[probe] canvas clean-arm s=0: ${target.key} captured phase-locked (${st.size}B)`);
              }
            }
          } catch {
            /* fallback ke tangkapan halaman utama bila lengan bersih gagal */
          } finally {
            await arm.close().catch(() => undefined);
          }
        }
      }
      const directBytes = cleanArmCaptured
        ? 10_000
        : target.kind === 'canvas'
          ? await tryWriteCanvasDataUrl(selector, shotPath, cropOffset.width < rect.width - 1 || cropOffset.height < rect.height - 1 ? cropOffset : undefined)
          : 0;
      if (directBytes < 10_000) {
        // ISOLASI VISIBILITAS: sembunyikan seluruh dokumen, tampilkan hanya
        // target. Tanpa ini snapshot menangkap komposit (video + heading +
        // dialog cookie) dan menempelkannya kembali sebagai layer ganda.
        // Latar kanvas (background body yang dipromosikan) tetap dicat walau
        // visibility:hidden — dinetralkan agar PNG snapshot benar-benar alfa.
        await page.evaluate((sel: string) => {
          const w = window as unknown as { __probeBg?: { html: string; body: string } };
          if (!w.__probeBg) {
            w.__probeBg = { html: document.documentElement.style.background, body: document.body.style.background };
          }
          document.documentElement.style.visibility = 'hidden';
          document.documentElement.style.background = 'transparent';
          document.body.style.background = 'transparent';
          const el = document.querySelector<HTMLElement>(sel);
          if (el) {
            // STAGE114 (B4): kanvas TIDAK boleh disembunyikan (visibility akan membuat
            // kanvas 2D/WebGL tidak tergambar pada snapshot terisolasi) — cukup pastikan
            // elemen terlihat dan latar dokumen transparan.
            el.style.visibility = 'visible';
          }
        }, selector);
        await page.waitForTimeout(160);
        await page.screenshot({ clip, path: shotPath, omitBackground: true, animations: 'allow', timeout: 60_000 });
        // Kanvas kosong (buffer basi) → PNG nyaris transparan & kecil: retry
        // sekali dengan goyangan lebih besar.
        if (target.kind === 'canvas' && (await fs.stat(shotPath)).size < 12_000) {
          try {
            await page.evaluate((sel: string) => {
              const el = document.querySelector<HTMLElement>(sel);
              el?.scrollIntoView({ block: 'center', inline: 'center' });
              window.scrollBy(0, 120);
              window.scrollBy(0, -120);
            }, selector);
            await page.waitForTimeout(900);
            const rebound = await page.evaluate((sel: string) => {
              const el = document.querySelector<HTMLElement>(sel);
              if (!el) return null;
              const box = el.getBoundingClientRect();
              return { x: box.x, y: box.y, width: box.width, height: box.height };
            }, selector);
            if (rebound && rebound.width >= 40 && rebound.height >= 40) {
              // STAGE114 Wave 4: clamp clip retry ke batas viewport dan isolasi error retry
              // agar timeout/gagal retry tidak menjatuhkan target & loop canvasFrames per-stop.
              const rx1 = Math.max(0, Math.round(rebound.x));
              const ry1 = Math.max(0, Math.round(rebound.y));
              const rx2 = Math.min(viewport.width, Math.round(rebound.x + rebound.width));
              const ry2 = Math.min(viewport.height, Math.round(rebound.y + rebound.height));
              const rClip = { x: rx1, y: ry1, width: rx2 - rx1, height: ry2 - ry1 };
              if (rClip.width >= 40 && rClip.height >= 40) {
                await page.screenshot({
                  clip: rClip,
                  path: shotPath,
                  omitBackground: true,
                  animations: 'allow',
                  timeout: 60_000,
                });
                rect.x = rebound.x;
                rect.y = rebound.y;
                rect.width = rebound.width;
                rect.height = rebound.height;
                cropOffset.x = rClip.x - rebound.x;
                cropOffset.y = rClip.y - rebound.y;
                cropOffset.width = rClip.width;
                cropOffset.height = rClip.height;
                cropOffset.elemWidth = rebound.width;
                cropOffset.elemHeight = rebound.height;
              }
            }
          } catch {
            /* gagal retry tidak boleh membatalkan shot awal maupun loop canvasFrames */
          }
        }
        await page.evaluate((sel: string) => {
          const w = window as unknown as { __probeBg?: { html: string; body: string } };
          document.documentElement.style.visibility = '';
          if (w.__probeBg) {
            document.documentElement.style.background = w.__probeBg.html;
            document.body.style.background = w.__probeBg.body;
            delete w.__probeBg;
          }
          const el = document.querySelector<HTMLElement>(sel);
          if (el) el.style.visibility = '';
        }, selector);
      }

      const item = byId.get(target.id);
      if (!item) continue;
      if (target.kind === 'video') {
        // Snapshot lokal berbingkai-beku = poster KANONIK (videoFreeze) —
        // poster atribut remote (image.mux.com) tidak dapat dirender offline
        // dan framenya tidak deterministik.
        item.poster = `assets/media/${name}`;
        // Multi-phase band frames (videoFreeze): video/hero-band yang isinya
        // berganti per scroll (slideshow cuberto grid↔showreel) direkam
        // sebagaimana tampilnya per stop referensi → kandidat meng-crossfade
        // antar frame deterministik (runtime data-canvas-frame).
        // STAGE112A: pita multi-fase tetap terkurung ke 8 video pertama.
        if (
          config.denseScan &&
          (config.steps?.length ?? 0) >= 2 &&
          settled?.settledOffsets && settled.settledOffsets.length >= 2 &&
          videoBandIndex(target.key) < VIDEO_FULL_BAND
        ) {
          const vframes = await captureVideoStopFrames(target, safeKey, item, false);
          const vsizes = vframes.map((f) => f.size);
          if (vframes.length >= 2 && Math.max(...vsizes) - Math.min(...vsizes) > 512) {
            item.canvasFrames = vframes.map(({ progress, path: framePath }) => ({ progress, path: framePath }));
          }
        }
      } else if (target.kind === 'canvas' || target.kind === 'svg') {
        item.shot = `assets/media/${name}`;
        // STAGE114 (B4): bila potongan terpotong viewport, catat crop relatif kotak elemen.
        if (cropOffset.width < rect.width - 1 || cropOffset.height < rect.height - 1) {
          item.shotCrop = { x: Math.round(cropOffset.x * 10) / 10, y: Math.round(cropOffset.y * 10) / 10, width: cropOffset.width, height: cropOffset.height, elemWidth: Math.round(rect.width), elemHeight: Math.round(rect.height) };
        }
        // Multi-phase capture untuk kanvas hybrid/WebGL DAN chart svg
        // scrollytelling (chart d3 berubah lintas scroll — pudding elem_148):
        // satu PNG di s=0 membekukan adegan lintas scroll.
        // STAGE112B: pita svg kecil (16–40px pada satu sumbu — logo/ikon) kini
        // juga mendapat frame per stop (ambang minimal sama dengan raster statis
        // `minSide`). Wordmark ber-`currentColor` berganti tema bersama nav
        // (gelap→terang): raster s=0 saja membekukan warna yang salah di stop
        // lain (polpharmabiologics elem_4: logo putih di atas pil terang).
        const bandMin = target.kind === 'svg' ? 16 : 40;
        if (
          config.denseScan &&
          (config.steps?.length ?? 0) >= 2 &&
          ((target.kind === 'svg' && clip.width >= bandMin && clip.height >= bandMin) ||
            (target.kind === 'canvas' && clip.width >= viewport.width * 0.5 && clip.height >= viewport.height * 0.5))
        ) {
          // Stop svg = offset px lengan settle (actualY) — posisi fisik yang
          // PERSIS sama dengan frame referensi; fraksi generik meleset ratusan
          // px (pudding stop 0.25: referensi 8167px vs fraksi 8563px — batas
          // chapter ada di dalam jendela itu).
          const svgStops: Array<{ progress: number; offsetY: number | null }> =
            settled?.settledOffsets && settled.settledOffsets.length > 0
              ? settled.settledOffsets.map((stop) => ({ progress: stop.progress, offsetY: stop.offsetY }))
              : (config.steps ?? []).map((s) => ({ progress: s, offsetY: null }));
          const frames: Array<{ progress: number; path: string; size: number; variant?: boolean; crop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number } }> = [];
          // STAGE113: catatan settle kanvas per stop (lihat waitForCanvasSettle).
          const canvasSettleNotes: string[] = [];
          const baseStat = await fs.stat(shotPath).catch(() => null);
          const baseStats = baseStat && baseStat.size > 0 && target.kind === 'canvas'
            ? await pngStatsInPage(page, await fs.readFile(shotPath)).catch(() => null)
            : null;
          const baseTransparent = Boolean(baseStats && baseStats.alphaMean < CANVAS_TRANSPARENT_ALPHA);
          if (baseStat && baseStat.size > 0 && !baseTransparent) {
            frames.push({ progress: 0, path: `assets/media/${name}`, size: baseStat.size, ...(item.shotCrop ? { crop: item.shotCrop } : {}) });
          }
          // STAGE112A: svg ber-varian tema — tanda tangan visibilitas (urutan
          // computed display:none seluruh simpul di dalam svg) dibaca pada keadaan
          // s=0 dan pada tiap stop. Perubahannya adalah bukti SEMANTIK bahwa fase
          // varian berganti (tema gelap→terang), yang tidak selalu terlihat dari
          // ukuran byte: dua varian ber-geometri sama bisa beda < 512 byte.
          const themedSvg = target.kind === 'svg' && themedIds.has(target.id);
          // STAGE112B: tanda tangan CAT untuk pita kecil — computed fill/stroke
          // seluruh simpul grafis + color akar. Dua raster glyph berbentuk sama
          // bisa berbeda < 512 byte, sehingga perubahan warna (tema nav) hanya
          // terbukti secara semantik. Pita ≥40px mempertahankan perilaku lama.
          const smallSvg = target.kind === 'svg' && (clip.width < 40 || clip.height < 40);
          const paintSignature = (): Promise<string> =>
            page
              .evaluate((sel: string) => {
                const el = document.querySelector(sel);
                if (!el) return '';
                return [el, ...Array.from(el.querySelectorAll('*'))]
                  .map((node) => {
                    const s = getComputedStyle(node);
                    return `${s.display === 'none' ? '1' : '0'}${s.fill}|${s.stroke}|${s.color}`;
                  })
                  .join(';');
              }, selector)
              .catch(() => '');
          const basePaint = smallSvg ? await paintSignature() : '';
          const hiddenSignature = (): Promise<string> =>
            page
              .evaluate((sel: string) => {
                const el = document.querySelector(sel);
                if (!el) return '';
                return Array.from(el.querySelectorAll('*'))
                  .map((node) => (getComputedStyle(node).display === 'none' ? '1' : '0'))
                  .join('');
              }, selector)
              .catch(() => '');
          const baseSignature = themedSvg ? await hiddenSignature() : '';
          for (const stop of svgStops) {
            // STAGE99 (kontrak beku docs/STAGE99_PROGRESSIVE_SVG_FRAMES.md): frame
            // multi-phase WAJIB diambil lewat trajektori waypoint progresif (sama
            // dengan captureSettledFrames) lalu dibekukan dengan urutan yang sama
            // dengan lengan referensi. Teleportasi buta 0 → offsetY membuat scrollama
            // tidak terpicu sehingga fase chart tidak berubah (pudding elem_252:
            // frame 0.75 hanya beda 52 byte → dibuang gate 512 byte di bawah).
            const step = stop.offsetY !== null ? stop.offsetY : stop.progress;
            // STAGE114A (A2): stop-0 (offsetY === 0) dilewati di loop frame — basis sudah
            // direkam dengan protokol pump+freeze yang sama di atas.
            if (step <= 0) continue;
            // STAGE112B: rentang efektif pemilik (sumbu-X untuk halaman horizontal).
            const readMax = () => readScrollMax(page, owner);
            const maxScroll = await readMax();
            // (a) waypoint progresif 0 → stop dalam mode 'free' + realign bila
            // scrollHeight tumbuh saat waypoint (sama dengan scroll-sampler L1154–1208).
            const fraction = Math.min(1, (stop.offsetY ?? step * maxScroll) / maxScroll);
            const targetDist = fraction * maxScroll;
            const vh = viewport.height;
            const waypoints =
              targetDist > vh * 3
                ? (() => {
                    const nSteps = Math.min(12, Math.max(3, Math.ceil(targetDist / (vh * 2.5))));
                    return Array.from({ length: nSteps - 1 }, (_, i) => ((i + 1) / nSteps) * fraction);
                  })()
                : [0.35 * fraction, 0.7 * fraction];
            await jumpToScrollProgress(page, 0, owner);
            await page.waitForTimeout(260);
            for (const wp of waypoints) {
              await jumpToScrollProgress(page, wp, owner);
              await page.waitForTimeout(180);
            }
            await jumpToScrollProgress(page, fraction, owner);
            await page.waitForTimeout(500);
            const maxAfterWp = await readMax();
            const fraction2 = Math.min(1, (stop.offsetY ?? stop.progress * maxAfterWp) / maxAfterWp);
            if (Math.abs(fraction2 * maxAfterWp - targetDist) > 20) {
              await jumpToScrollProgress(page, fraction2, owner);
              await page.waitForTimeout(500);
            }
            // (b) tunggu transisi scrollama/D3 tuntas sebelum beku. pumpUntilSynthetic
            // bisa 0 iterasi di halaman main sweep yang sudah berumur > target —
            // pumpFrames(60) memastikan transisi finite benar-benar selesai.
            await page.waitForTimeout(500);
            await waitForViewportImages(page, 5000);
            await pumpUntilSynthetic(page, syntheticTargetMs(stop.progress));
            await pumpFrames(page, 60);
            // STAGE114 (B4): pre-check geometri per stop — kanvas di luar viewport dilewati
            // SEBELUM waitForCanvasSettle (hemat deadline 6 dtk per stop).
            if (target.kind === 'canvas' && !(await canvasIntersectsViewport(page, selector, viewport))) continue;
            // STAGE113: scene WebGL lazily-loaded — tunggu konten kanvas berhenti
            // berubah (dan tidak polos) sebelum dibekukan; lihat waitForCanvasSettle.
            if (target.kind === 'canvas') {
              const canvasSettle = await waitForCanvasSettle(page, selector, viewport);
              if (!canvasSettle.settled) {
                canvasSettleNotes.push(`${stop.progress}:${canvasSettle.unrendered ? 'unrendered' : 'changing'}@${canvasSettle.waitedMs}ms`);
              }
            }
            // (c) beku persis seperti lengan referensi (scroll-sampler.ts L1232–1239).
            await freezeVideosOnPage(page, VIDEO_FREEZE_SEC);
            await freezePage(page);
            const stopSignature = themedSvg ? await hiddenSignature() : '';
            const stopPaint = smallSvg ? await paintSignature() : '';
            try {
            // (d) ukur kotak & screenshot terisolasi PADA fase beku (jangan settle-probe
            // prev.equals(cur) sebelum freezePage — SVG dengan marquee infinite tidak
            // akan pernah konvergen).
            const stepBox = await page.evaluate((sel: string) => {
              const el = document.querySelector<HTMLElement>(sel);
              if (!el) return null;
              const b = el.getBoundingClientRect();
              return { x: b.x, y: b.y, width: b.width, height: b.height };
            }, selector);
            if (!stepBox || stepBox.width < bandMin || stepBox.height < bandMin) continue;
            if (stepBox.y + stepBox.height <= 20 || stepBox.y >= viewport.height - 20 || stepBox.x + stepBox.width <= 20 || stepBox.x >= viewport.width - 20) continue;
            const sx1 = Math.max(0, Math.round(stepBox.x));
            const sy1 = Math.max(0, Math.round(stepBox.y));
            const sx2 = Math.min(viewport.width, Math.round(stepBox.x + stepBox.width));
            const sy2 = Math.min(viewport.height, Math.round(stepBox.y + stepBox.height));
            const stepClip = { x: sx1, y: sy1, width: sx2 - sx1, height: sy2 - sy1 };
            if (stepClip.width < bandMin || stepClip.height < Math.max(bandMin, Math.round(stepBox.height * 0.5))) continue;
            const stepName = `${target.kind}-${safeKey}-s${String(Math.round(step * 100)).padStart(3, '0')}.png`;
            const stepShotPath = path.join(mediaDir, stepName);
            const stepCrop = (stepClip.width < stepBox.width - 1 || stepClip.height < stepBox.height - 1)
              ? { x: Math.round((stepClip.x - stepBox.x) * 10) / 10, y: Math.round((stepClip.y - stepBox.y) * 10) / 10, width: stepClip.width, height: stepClip.height, elemWidth: Math.round(stepBox.width), elemHeight: Math.round(stepBox.height) }
              : undefined;
            const stepDirectBytes = target.kind === 'canvas'
              ? await tryWriteCanvasDataUrl(selector, stepShotPath, stepCrop)
              : 0;
            if (stepDirectBytes < 10_000) {
              await page.evaluate((sel: string) => {
                const w = window as unknown as { __probeBg?: { html: string; body: string } };
                w.__probeBg = { html: document.documentElement.style.background, body: document.body.style.background };
                document.documentElement.style.visibility = 'hidden';
                document.documentElement.style.background = 'transparent';
                document.body.style.background = 'transparent';
                const el = document.querySelector<HTMLElement>(sel);
                if (el) el.style.visibility = 'visible';
              }, selector);
              await page.waitForTimeout(100);
              await page.screenshot({ clip: stepClip, path: stepShotPath, omitBackground: true, animations: 'allow', timeout: 60_000 });
              await page.evaluate((sel: string) => {
                const w = window as unknown as { __probeBg?: { html: string; body: string } };
                document.documentElement.style.visibility = '';
                if (w.__probeBg) {
                  document.documentElement.style.background = w.__probeBg.html;
                  document.body.style.background = w.__probeBg.body;
                  delete w.__probeBg;
                }
                const el = document.querySelector<HTMLElement>(sel);
                if (el) el.style.visibility = '';
              }, selector);
            }
            const st = await fs.stat(stepShotPath).catch(() => null);
            // STAGE113: frame kanvas yang seluruhnya transparan = buffer kosong
            // (`toDataURL` setelah present pada preserveDrawingBuffer:false, atau
            // tangkapan terisolasi tanpa konten) — bukan bukti fase; jangan diikat.
            const stepStats = st && st.size > 2_000 && target.kind === 'canvas'
              ? await pngStatsInPage(page, await fs.readFile(stepShotPath))
              : null;
            if (st && st.size > 2_000 && !(stepStats && stepStats.alphaMean < CANVAS_TRANSPARENT_ALPHA)) {
              frames.push({
                progress: step,
                path: `assets/media/${stepName}`,
                size: st.size,
                ...(stepCrop ? { crop: stepCrop } : {}),
                ...(themedSvg || smallSvg
                  ? {
                      variant:
                        (themedSvg && Boolean(stopSignature && baseSignature && stopSignature !== baseSignature)) ||
                        (smallSvg && Boolean(stopPaint && basePaint && stopPaint !== basePaint)),
                    }
                  : {}),
              });
            }
            } finally {
              // (e) unfreeze sebelum stop berikutnya agar mode kembali 'free'.
              await unfreezePage(page);
            }
          }
          if (canvasSettleNotes.length > 0) {
            console.log(`[probe] canvas settle: ${canvasSettleNotes.length} stop(s) not settled (${canvasSettleNotes.join(', ')})`);
          }
          // STAGE114A (A2): frame stop-0 duplikat dengan basis dibuang — basis sudah
          // direkam via protokol pump+freeze yang sama; bila nilainya identik, yang
          // ter-pump (basis) yang dipakai. Frame stop-0 hasil loop (offsetY=0 yang
          // tidak pernah di-skip) tidak ikut.
          const deduped = frames.filter((frame, index) => !(frame.progress === 0 && index > 0));
          // STAGE114 Wave 4: bila shot dasar kanvas kosong/transparan (buffer WebGL
          // belum tergambar saat teleportasi scrollIntoView) namun loop waypoint per-stop
          // menghasilkan frame tercat yang sah, promosikan frame sah pertama sebagai shot
          // kanonik (beserta shotCrop-nya) agar kanvas tidak tersimpan sebagai PNG kosong.
          if (target.kind === 'canvas' && baseTransparent && deduped.length >= 1) {
            item.shot = deduped[0]!.path;
            if (deduped[0]!.crop) item.shotCrop = deduped[0]!.crop;
          }
          // Hanya simpan canvasFrames bila kanvas benar-benar berubah lintas scroll.
          // Gate byte 512 TIDAK diubah; svg ber-varian tema boleh lolos lewat bukti
          // semantik (computed display simpul grafis berganti antar stop).
          const sizes = deduped.map((f) => f.size);
          if (deduped.length >= 2 && (Math.max(...sizes) - Math.min(...sizes) > 512 || deduped.some((f) => f.variant))) {
            item.canvasFrames = deduped.map(({ progress, path: framePath, crop }) => ({
              progress,
              path: framePath,
              ...(crop ? { crop } : {}),
            }));
          }
        }
      } else {
        item.shots = [...(item.shots ?? []), { x: target.x, y: target.y, w: target.w, h: target.h, path: `assets/media/${name}` }];
      }
    } catch {
      /* satu snapshot gagal tidak boleh menggagalkan probe */
      await page
        .evaluate((sel: string) => {
          const w = window as unknown as { __probeBg?: { html: string; body: string } };
          document.documentElement.style.visibility = '';
          if (w.__probeBg) {
            document.documentElement.style.background = w.__probeBg.html;
            document.body.style.background = w.__probeBg.body;
            delete w.__probeBg;
          }
          const el = document.querySelector<HTMLElement>(sel);
          if (el) el.style.visibility = '';
        }, selector)
        .catch(() => undefined);
    } finally {
      // STAGE114 (B5): anggaran wall-clock per target — bila habis, target berikutnya
      // tetap jalan, target ini berhenti di sini (dicatat di telemetri).
      perTargetMs[target.key] = Date.now() - targetT0;
      if (Date.now() - targetT0 > perTargetBudgetMs) {
        console.log(`[probe] snapshotDynamicMedia: target ${target.key} melewati anggaran ${(perTargetBudgetMs / 1000).toFixed(0)}s (${((Date.now() - targetT0) / 1000).toFixed(1)}s) — berhenti lebih awal`);
      }
      // STAGE112A: video yang berakhir tanpa poster (jalur dasar melewatkannya
      // lewat `continue` — mis. tak muat utuh di viewport — atau gagal) →
      // antre fallback per stop setelah loop utama. `finally` agar jalur
      // `continue` di dalam try pun tercatat.
      if (target.kind === 'video') {
        const pendingItem = byId.get(target.id);
        if (pendingItem && !pendingItem.poster) {
          pendingVideoPosters.push({ target, safeKey: target.key.replace(/[^a-zA-Z0-9._-]+/g, '_'), item: pendingItem });
        }
      }
    }
  }

  // STAGE112A: fallback poster video — dijalankan SEBELUM atribut data-probe-shot
  // dibersihkan dan overlay fixed disembunyikan (kondisi sama dengan loop utama).
  for (const pending of pendingVideoPosters) {
    try {
      const frames = await captureVideoStopFrames(pending.target, pending.safeKey, pending.item, true);
      const sizes = frames.map((f) => f.size);
      if (frames.length >= 2 && Math.max(...sizes) - Math.min(...sizes) > 512) {
        pending.item.canvasFrames = frames.map(({ progress, path: framePath }) => ({ progress, path: framePath }));
      }
    } catch {
      /* fallback gagal → video tetap tanpa poster (dilaporkan apa adanya) */
    }
  }

  await page
    .evaluate(() => {
      document.documentElement.style.visibility = '';
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-probe-shot]'))) {
        el.style.visibility = '';
        el.removeAttribute('data-probe-shot');
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-probe-hidden]'))) {
        el.style.display = el.dataset.probeHidden ?? '';
        delete el.dataset.probeHidden;
      }
    })
    .catch(() => undefined);
  await jumpToScrollProgress(page, 0, owner).catch(() => undefined);
  // STAGE114 (B5): telemetri — durasi per target + total fase snapshotDynamicMedia.
  const perTargetSorted = Object.entries(perTargetMs).sort((a, b) => b[1] - a[1]);
  const totalMs = Date.now() - phaseT0;
  console.log(
    `[probe] snapshotDynamicMedia: targets=${targets.length} total=${totalMs}ms` +
    (perTargetSorted.length
      ? ` | terbesar: ${perTargetSorted.slice(0, 8).map(([k, ms]) => `${k}=${(ms / 1000).toFixed(1)}s`).join(' ')}`
      : ''),
  );
}

async function detectRenderingParadigm(page: Page): Promise<RenderingParadigm> {
  return page.evaluate(() => {
    const viewportArea = window.innerWidth * window.innerHeight;
    let webglArea = 0;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      let isWebGL = false;
      try {
        isWebGL = Boolean(
          canvas.getContext('webgl2') ||
            canvas.getContext('webgl') ||
            canvas.getContext('experimental-webgl'),
        );
      } catch {
        isWebGL = false;
      }
      if (isWebGL) webglArea += rect.width * rect.height;
    }
    const ratio = viewportArea === 0 ? 0 : Math.min(1, webglArea / viewportArea);
    if (ratio < 0.2) return 'dom';
    if (ratio >= 0.9) return 'webgl-canvas';
    return 'hybrid';
  });
}

/**
 * Interaction policy (Fase 4.7): klik satu kandidat kontrol carousel/tab yang
 * terlihat di viewport — daftar 2–8 saudara seinduk (pola tab-list klasik),
 * di luar nav/header/footer, bukan tautan (jangan menavigasi). Mengembalikan
 * deskriptor klik, atau null bila tak ada kandidat.
 */
async function clickCarouselCandidate(page: Page): Promise<{ label: string } | null> {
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

function isActiveState(state: ScrollState): boolean {
  return state.isVisible || state.opacity < 0.99 || state.transformMatrix !== null || state.isPinned;
}

function computeLocalMotionResidual(
  samples: DenseScrollSample[],
  childId: string,
  parentId: string,
): Map<number, [number, number]> | null {
  const residuals = new Map<number, [number, number]>();
  let baselineIndex = -1;
  let baselineLocal: [number, number] | null = null;

  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const child = sample?.states[childId];
    const parent = sample?.states[parentId];
    if (!sample || !child || !parent) continue;

    const delta: [number, number] = [
      child.viewportX - parent.viewportX,
      child.viewportY - parent.viewportY,
    ];
    const parentMatrix = parseMatrix2D(parent.transformMatrix);
    let local: [number, number];

    if (parentMatrix && !isPureTranslation(parentMatrix)) {
      const originX = parent.width / 2;
      const originY = parent.height / 2;
      const originAdjusted = withOrigin(parentMatrix, originX, originY);
      const inverseMatrix = inverse(originAdjusted);
      if (!inverseMatrix) {
        local = delta;
      } else {
        const dx = delta[0] - originX;
        const dy = delta[1] - originY;
        local = [inverseMatrix.a * dx + inverseMatrix.c * dy, inverseMatrix.b * dx + inverseMatrix.d * dy];
      }
    } else {
      local = delta;
    }

    if (baselineIndex === -1) {
      baselineIndex = index;
      baselineLocal = local;
      continue;
    }

    const own = parseMatrix2D(child.transformMatrix);
    const ownBaselineState = samples[baselineIndex]?.states[childId];
    const ownBaseline = parseMatrix2D(ownBaselineState?.transformMatrix ?? null);
    const ownDeltaX = (own?.e ?? 0) - (ownBaseline?.e ?? 0);
    const ownDeltaY = (own?.f ?? 0) - (ownBaseline?.f ?? 0);
    const base = baselineLocal ?? [0, 0];
    residuals.set(index, [
      local[0] - base[0] - ownDeltaX,
      local[1] - base[1] - ownDeltaY,
    ]);
  }
  return residuals.size > 0 ? residuals : null;
}

export function matrixChanged(previous: string | null, current: string | null): boolean {
  if (previous === current) return false;
  if (!previous || !current) return true;
  const numbersPrevious = parseMatrixNumbers(previous);
  const numbersCurrent = parseMatrixNumbers(current);
  if (numbersPrevious.length !== numbersCurrent.length || numbersPrevious.length === 0) return true;
  const count = numbersPrevious.length;
  for (let index = 0; index < count; index += 1) {
    const before = numbersPrevious[index] ?? 0;
    const after = numbersCurrent[index] ?? 0;
    const isTranslation =
      count === 6
        ? index === 4 || index === 5
        : count === 16
          ? index === 12 || index === 13 || index === 14
          : false;
    const tolerance = isTranslation ? 1 : 0.005;
    if (Math.abs(after - before) > tolerance) return true;
  }
  return false;
}

function significance(previous: ScrollState, current: ScrollState, scrollDelta: number): number {
  const flowDeviation = Math.abs(current.viewportY - previous.viewportY + scrollDelta);
  return (
    Math.abs(current.opacity - previous.opacity) * 120 +
    Math.min(240, flowDeviation) +
    (matrixChanged(previous.transformMatrix, current.transformMatrix) ? 70 : 0) +
    (current.isPinned !== previous.isPinned ? 90 : 0) +
    (current.isVisible !== previous.isVisible ? 40 : 0) +
    (current.color !== previous.color ? 300 : 0) +
    (current.bgColor !== previous.bgColor ? 300 : 0)
  );
}

function decimateKeyframes(
  raw: Array<ScrollState | null>,
  samples: DenseScrollSample[],
  kept: number[],
  maxKeyframes: number,
): number[] {
  if (kept.length <= maxKeyframes) return kept;
  const first = kept[0];
  const last = kept[kept.length - 1];
  if (first === undefined || last === undefined) return kept;
  const middle = kept.slice(1, -1).map((index, position) => {
    const previousIndex = kept[position] ?? first;
    const current = raw[index];
    const previous = raw[previousIndex];
    const scrollDelta = Math.abs(
      (samples[index]?.actualY ?? 0) - (samples[previousIndex]?.actualY ?? 0),
    );
    const score = current && previous ? significance(previous, current, scrollDelta) : 0;
    return { index, score };
  });
  middle.sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = new Set<number>([first, last]);
  // STAGE114 (B2): lindungi keyframe TERAKHIR sebelum setiap perubahan signifikan
  // (plateau dipertahankan): tanpa ini, plateau panjang (nav tersembunyi −76 px dari
  // s=0,39 sampai 0,99) runtuh oleh cap 80 dan track menjadi ramp linear
  // (sondaven elem_2: −62/−31 vs −76 pada kotak settle).
  const protectedIndexes = plateauBoundaryIndexes(raw, kept, samples);
  for (const index of protectedIndexes) {
    if (chosen.size >= maxKeyframes) break;
    chosen.add(index);
  }
  for (const entry of middle) {
    if (chosen.size >= maxKeyframes) break;
    chosen.add(entry.index);
  }
  return [...chosen].sort((a, b) => a - b);
}

/**
 * STAGE114 (B2): indeks keyframe UJUNG plateau — keyframe terakhir dari setiap run
 * nilai konstan (visibilitas/opasitas/pin/transform/warna sama) yang diikuti perubahan
 * signifikan. Posisi viewport sengaja diabaikan: saat scroll semua elemen mengalir
 * (viewportY berubah sesuai delta scroll) tanpa mengubah nilai fase. Run panjang 1
 * tidak dilindungi agar kurva halus/linear tidak rusak.
 */
export function plateauBoundaryIndexes(raw: Array<ScrollState | null>, kept: number[], samples?: DenseScrollSample[]): number[] {
  const sameValue = (a: ScrollState, b: ScrollState, indexA?: number, indexB?: number): boolean => {
    if (
      a.isVisible !== b.isVisible ||
      Math.abs(a.opacity - b.opacity) > EPS_OPACITY ||
      a.isPinned !== b.isPinned ||
      a.transformMatrix !== b.transformMatrix ||
      a.color !== b.color ||
      a.bgColor !== b.bgColor
    ) return false;
    // Posisi viewport saat scroll = flow wajar; bandingkan deviasi flow seperti `significance`.
    if (indexA !== undefined && indexB !== undefined) {
      const scrollDelta = Math.abs((samples?.[indexB]?.actualY ?? 0) - (samples?.[indexA]?.actualY ?? 0));
      if (Math.abs(b.viewportY - a.viewportY + scrollDelta) > FLOW_DEVIATION_PX) return false;
    }
    return true;
  };
  // Run = maximal sequence of sameValue. Yang dilindungi = keyframe TERAKHIR dari run
  // dengan panjang ≥ 2, KECUALI run pertama (runStart === 0): itu awal data (bukan
  // plateau bermakna — bisa jadi nilai awal sebelum ada perubahan apa pun).
  const out: number[] = [];
  let runStart = 0;
  for (let position = 1; position <= kept.length; position += 1) {
    const prev = raw[kept[position - 1]!];
    const current = position < kept.length ? raw[kept[position]!] : null;
    const same = Boolean(prev && current && sameValue(prev, current, kept[position - 1], kept[position]));
    if (!same) {
      if (position - runStart >= 2 && prev && runStart > 0 && position < kept.length) out.push(kept[position - 1]!);
      runStart = position;
    }
  }
  return out;
}

/** Translasi-Y dari matriks transform (px); 0 bila tak ada/ tak terbaca. */
function ownTyOf(matrix: string | null): number {
  if (!matrix) return 0;
  const nums = parseMatrixNumbers(matrix);
  if (nums.length === 6) return nums[5] ?? 0;
  if (nums.length === 16) return nums[13] ?? 0;
  return 0;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const round1 = (v: number): number => Math.round(v * 10) / 10;

export const PIN_ANCHOR_EPS_PX = 2;      // kestabilan jangkar lintas lompatan
export const FLOW_CONTRA_MIN_PX = 8;     // gerak bermakna melawan klaim anchor
export const FLOW_CONTRA_RATIO = 0.5;    // …dan sebanding scroll (≈ ikut dokumen)

export interface AnchorEvidenceSpans {
  /**
   * Interval scroll-px [y0, y1] dengan anchoring TERVERIFIKASI perilaku (frame
   *  jangkar stabil melintasi lompatan scroll ≥ PIN_SCROLL_DELTA, kedua sampel
   *  terlihat), + RENTANG POSISI JANGKAR [anchorMin, anchorMax] (px) atas
   *  sampel-sampel span itu — dihitung terhadap ACUAN BERSAMA (koordinat
   *  viewport), bukan selisih ujung. Kontrak §12: drift neto |akhir − awal|
   *  menyembunyikan gerak pergi–kembali (100→220→100: neto 0, simpangan 120)
   *  dan dua span datar di posisi berbeda; rentang min–maks menangkap keduanya.
   *  KOORDINAT KANONIK = piksel scroll aktual (actualY) — bukan progress
   *  ternormalisasi (bridge referensi memakai y/docHeight, probe memakai
   *  y/maxScroll; keduanya TIDAK sama dan tidak boleh dibandingkan langsung).
   */
  pvc: Array<[number, number, number, number]>;
  /** Interval scroll-px dengan bukti BERTENTANGAN: posisi jangkar bergeser ≥
   *  max(FLOW_CONTRA_MIN_PX, FLOW_CONTRA_RATIO×Δscroll) — konsisten ikut
   *  dokumen. Konsumsi WAJIB memeriksa ini (kontrak temporal §10). */
  pfc: Array<[number, number]>;
  /**
   * Kontrak §13 (audit v2 — penutupan celah dead-zone): span observasi PENUH —
   * SEMUA interval berurutan yang terukur (kedua sampel terlihat) APA PUN
   * besarnya pergeseran, dengan rentang posisi jangkarnya. Pergeseran 2–60px
   * pada lompatan 121px tidak masuk pvc/pfc tetapi TEREKAM di sini. Konsumen
   * menghitung deviasi acuan-bersama dari pvo (seluruh sampel terukur dalam
   * jendela) — coverage pvc = dukungan verifikasi, TIDAK boleh menyembunyikan
   * pergeseran yang sudah terukur.
   */
  pvo: Array<[number, number, number, number]>;
}

function mergeSpans(spans: Array<[number, number]>): Array<[number, number]> {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [sorted[0]!];
  for (const [start, end] of sorted.slice(1)) {
    const last = out[out.length - 1]!;
    if (start <= last[1] + 1e-6) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Gabungkan interval terverifikasi dalam koordinat scroll-px, mempertahankan
 *  RENTANG POSISI JANGKAR (min–maks) per span terhadap acuan bersama.
 *  Kontrak §12: simpangan sepanjang jendela, bukan selisih ujung. */
function mergeVerified(
  spans: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }>,
): Array<[number, number, number, number]> {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.y0 - b.y0);
  const out: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [sorted[0]!];
  for (const span of sorted.slice(1)) {
    const last = out[out.length - 1]!;
    if (span.y0 <= last.y1 + 1e-6) {
      last.y1 = Math.max(last.y1, span.y1);
      last.anchorMin = Math.min(last.anchorMin, span.anchorMin);
      last.anchorMax = Math.max(last.anchorMax, span.anchorMax);
    } else {
      out.push({ ...span });
    }
  }
  return out.map((sp) => [round1(sp.y0), round1(sp.y1), round1(sp.anchorMin), round1(sp.anchorMax)]);
}

/** Bukti anchoring dari seri MENTAH (pra-decimation): verifikasi perilaku
 *  per interval + interval bertentangan. Frame JANGKAR (viewportY −
 *  translasi-sendiri) — konsisten dengan kanal anchor-flow, sehingga
 *  animasi entrance pada elemen fixed tidak memutus verifikasi.
 *  Semua interval dalam PIKSEL SCROLL AKTUAL (kontrak §12 — koordinat
 *  kanonik lintas produsen). */
function anchorEvidenceSpans(id: string, samples: DenseScrollSample[]): AnchorEvidenceSpans {
  const verified: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [];
  const contradicted: Array<[number, number]> = [];
  const observed: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [];
  const anchorY = (st: ScrollState): number => st.viewportY - ownTyOf(st.transformMatrix);
  for (let index = 1; index < samples.length; index += 1) {
    const current = samples[index]?.states[id];
    const previous = samples[index - 1]?.states[id];
    if (!current || !previous) continue;
    const scrollDelta = Math.abs((samples[index]?.actualY ?? 0) - (samples[index - 1]?.actualY ?? 0));
    if (scrollDelta < PIN_SCROLL_DELTA) continue;
    if (!current.isVisible || !previous.isVisible) continue;
    const y0 = samples[index - 1]!.actualY;
    const y1 = samples[index]!.actualY;
    const a0 = anchorY(previous);
    const a1 = anchorY(current);
    const delta = Math.abs(a1 - a0);
    // pvo (kontrak §13): SEMUA interval terukur — termasuk dead-zone predikat.
    observed.push({ y0, y1, anchorMin: Math.min(a0, a1), anchorMax: Math.max(a0, a1) });
    if (delta <= PIN_ANCHOR_EPS_PX) {
      verified.push({ y0, y1, anchorMin: Math.min(a0, a1), anchorMax: Math.max(a0, a1) });
    } else if (delta >= Math.max(FLOW_CONTRA_MIN_PX, FLOW_CONTRA_RATIO * scrollDelta)) {
      contradicted.push([y0, y1]);
    }
  }
  return { pvc: mergeVerified(verified), pfc: mergeSpans(contradicted), pvo: mergeVerified(observed) };
}

function buildKeyframeStates(
  id: string,
  parentRef: string | null,
  samples: DenseScrollSample[],
  maxKeyframes: number,
  options: {
    initialRect?: { width: number; height: number };
    initialColor?: string;
    initialBg?: string;
    initialPos?: string;
    mediaHost?: boolean;
  } = {},
): { states: CompactScrollState[]; evidence: AnchorEvidenceSpans; hiddenThroughout: boolean } {
  const raw = samples.map((sample) => sample.states[id] ?? null);
  // STAGE112B: tersembunyi GAYA pada SEMUA sampel yang mengamati elemen ini
  // (≥ 8 sampel = benar-benar disapu; pengamatan singkat — slide carousel
  // 3 sampel — bukan bukti "tersembunyi sepanjang halaman").
  // `v=0` saja tidak cukup: elemen di luar viewport juga v=0.
  const observedStates = raw.filter((state): state is ScrollState => state !== null);
  const hiddenThroughout =
    observedStates.length >= 8 && observedStates.every((state) => state.styleHidden === true);
  // STAGE115: elemen yang berubah `visibility: hidden ↔ visible` selama scroll
  // (mis. reveal-footer yang hidden di s=0..0.95 lalu visible di s=1) memiliki
  // opasitas visual efektif 0 saat `styleHidden === true`, sehingga tidak bocor
  // sebagai target oklusi atau lapis tampak sebelum terungkap.
  if (
    !hiddenThroughout &&
    observedStates.some((state) => state.styleHidden === true) &&
    observedStates.some((state) => state.styleHidden === false)
  ) {
    for (let i = 0; i < raw.length; i += 1) {
      const st = raw[i];
      if (st && st.styleHidden && st.opacity > 0) {
        raw[i] = { ...st, opacity: 0 };
      }
    }
  }
  const residuals = parentRef ? computeLocalMotionResidual(samples, id, parentRef) : null;
  const evidence = anchorEvidenceSpans(id, samples);
  const anchorY = (st: ScrollState): number => st.viewportY - ownTyOf(st.transformMatrix);
  const needsAx = raw.some((st) => st !== null && requiresAxisDecomposition(st.transformMatrix));

  for (let index = 1; index < raw.length; index += 1) {
    const current = raw[index];
    const previous = raw[index - 1];
    if (!current || !previous) continue;
    const scrollDelta = Math.abs(
      (samples[index]?.actualY ?? 0) - (samples[index - 1]?.actualY ?? 0),
    );
    if (
      current.isVisible &&
      previous.isVisible &&
      scrollDelta >= PIN_SCROLL_DELTA &&
      // FRAME JANGKAR (bukan visual): konsisten dengan kanal — animasi
      // entrance pada fixed tidak memutus verifikasi; fixed-di-dalam-leluhur
      // ber-transform tetap TIDAK terverifikasi (jangkarnya ikut dokumen).
      Math.abs(anchorY(current) - anchorY(previous)) <= PIN_ANCHOR_EPS_PX
    ) {
      current.isPinned = true;
      current.isPinVerified = true; // kontrak A: verifikasi perilaku (interval ada di evidence.pvc)
    }
  }

  const kept: number[] = [];
  let lastIndex = -1;
  for (let index = 0; index < raw.length; index += 1) {
    const state = raw[index];
    if (!state) continue;
    if (lastIndex === -1) {
      if (isActiveState(state)) {
        kept.push(index);
        lastIndex = index;
      }
      continue;
    }
    const previous = raw[lastIndex];
    if (!previous) continue;
    const scrollDelta = Math.abs(
      (samples[index]?.actualY ?? 0) - (samples[lastIndex]?.actualY ?? 0),
    );
    const flowDeviation = Math.abs(state.viewportY - previous.viewportY + scrollDelta);
    const becameActive = isActiveState(state) !== isActiveState(previous);
    const colorChanged = !options.mediaHost && state.color !== previous.color;
    const bgChanged = state.bgColor !== previous.bgColor;
    const sizeChanged =
      Math.abs(state.width - previous.width) > 2 ||
      Math.abs(state.height - previous.height) > 2;
    const posChanged = Boolean(state.position && previous.position && state.position !== previous.position);
    const changedWhileActive =
      isActiveState(state) &&
      (Math.abs(state.opacity - previous.opacity) > EPS_OPACITY ||
        matrixChanged(previous.transformMatrix, state.transformMatrix) ||
        state.isPinned !== previous.isPinned ||
        flowDeviation > FLOW_DEVIATION_PX ||
        colorChanged ||
        bgChanged ||
        sizeChanged ||
        posChanged);
    // STAGE113: transisi opacity 0↔1 yang BERULANG pada elemen yang tidak pernah
    // benar-benar hilang (v=1 di sebagian besar sampel, e.g. crossfade/hover yang
    // tercatat saat sweep cepat) adalah artefak sampling — bukan fase scroll.
    // Tanpa ini builder menjadi timeline scrub opacity berkedip (0,25→1→0,5→…)
    // dan kandidat menampilkan gambar yang di sumber sedang tersembunyi
    // (terukur: shopify-winter2026 elem_338/341/537/566, 8 timeline). Deteksi
    // umum: elemen dengan ≥2 transisi 0↔1 DAN mayoritas sampel terlihat.
    const opacityFlicker =
      state.opacity !== previous.opacity &&
      (state.opacity < 0.05 || previous.opacity < 0.05) &&
      raw.filter((entry) => entry && entry.isVisible).length > raw.filter((entry) => entry !== null).length / 2;
    if (becameActive || (changedWhileActive && !opacityFlicker)) {
      kept.push(index);
      lastIndex = index;
    }
  }

  const selected = decimateKeyframes(raw, samples, kept, Math.max(2, maxKeyframes));
  let prevCol = options.initialColor;
  let prevBg = options.initialBg;
  let prevPos = options.initialPos ?? 'static';
  const states = selected.flatMap((index) => {
    const state = raw[index];
    if (!state) return [];
    const compact: CompactScrollState = {
      s: state.scrollProgress,
      y: state.viewportY,
      v: state.isVisible ? 1 : 0,
    };
    if (state.opacity !== 1) compact.o = state.opacity;
    if (state.transformMatrix) {
      compact.t = state.transformMatrix;
      if (needsAx) {
        const ax = decomposeMatrix3D(state.transformMatrix);
        if (ax) compact.ax = ax;
      }
    }
    if (state.clipPath) compact.clip = state.clipPath;
    if (state.isPinned) compact.p = 1;
    if (state.isPinVerified) compact.pv = 1; // kontrak A: bukti perilaku (rentang penuh ada di evidence.pvc)
    if (!options.mediaHost && state.color) {
      const col = compactColor(state.color);
      if (col && col !== prevCol) {
        compact.col = col;
        prevCol = col;
      }
    }
    if (state.bgColor) {
      const bg = compactColor(state.bgColor);
      if (bg && bg !== prevBg) {
        compact.bg = bg;
        prevBg = bg;
      }
    }
    if (
      options.initialRect &&
      state.width > 0 &&
      state.height > 0 &&
      (Math.abs(state.width - options.initialRect.width) > 1.5 ||
        Math.abs(state.height - options.initialRect.height) > 1.5)
    ) {
      compact.sz = [state.width, state.height];
    }
    if (state.position && state.position !== prevPos) {
      compact.ps = state.position as CssPosition | 'static';
      prevPos = state.position;
    }
    const residual = residuals?.get(index);
    if (residual && (Math.abs(residual[0]) > LM_THRESHOLD_PX || Math.abs(residual[1]) > LM_THRESHOLD_PX)) {
      compact.lm = [
        Math.round(residual[0] * 10) / 10,
        Math.round(residual[1] * 10) / 10,
      ];
    }
    return [compact];
  });
  return { states, evidence, hiddenThroughout };
}

function pxToNumber(value: string): number | undefined {
  const match = /^(-?[\d.]+)px$/.exec(value.trim());
  if (!match) return undefined;
  const parsed = Number.parseFloat(match[1] ?? '');
  return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : undefined;
}

/** Varian presisi 3 desimal untuk metrik teks kumulatif per karakter (STAGE112B). */
function pxPrecise(value: string): number | undefined {
  const match = /^(-?[\d.]+)px$/.exec((value ?? '').trim());
  if (!match) return undefined;
  const parsed = Number.parseFloat(match[1] ?? '');
  return Number.isFinite(parsed) ? Math.round(parsed * 1000) / 1000 : undefined;
}

function compactColor(value: string): string | undefined {
  if (
    !value ||
    value === 'transparent' ||
    value === 'rgba(0,0,0,0)' ||
    value === 'rgba(0, 0, 0, 0)' ||
    /\/\s*0(?:\.0+)?\s*\)$/.test(value)
  ) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^okl(?:ab|ch)\(/i.test(trimmed)) {
    return trimmed.replace(/^(okl(?:ab|ch))\(([^)]+)\)$/i, (_, fn: string, inner: string) => {
      if (inner.includes(' ')) return `${fn}(${inner.replace(/\s+/g, ' ').trim()})`;
      const spaced = inner
        .replace(/(\.\d+)(?=-|[01]\.)/g, '$1 ')
        .replace(/(\d)(?=-)/g, '$1 ');
      return `${fn}(${spaced})`;
    });
  }
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(trimmed);
  if (!match) return trimmed === 'none' ? undefined : trimmed;
  const alpha = match[4] === undefined ? 1 : Number.parseFloat(match[4]);
  if (!Number.isFinite(alpha) || alpha === 0) return undefined;
  const hex = `#${[match[1], match[2], match[3]]
    .map((channel) => Number.parseInt(channel ?? '0', 10).toString(16).padStart(2, '0'))
    .join('')}`;
  if (alpha >= 1) return hex;
  return `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
}

export function toCompactElement(
  item: BrowserPrunedElement,
  samples: DenseScrollSample[],
  maxKeyframes: number,
  dominantFontFamily: string,
): CompactElement {
  const style: CompactStyle = {};
  // STAGE112B: metrik teks yang MENUMPUK per karakter (font-size, letter-spacing,
  // word-spacing) direkam 3 desimal. Pembulatan 0,1px `pxToNumber` cukup untuk
  // kotak, tetapi pada baris monospace 25 karakter yang di sumber sudah tepat di
  // tepi lebarnya, selisih 0,037px/karakter (−0.437 → −0.4) mematahkan baris
  // (garonzi1925 elem_37/118/138: Δh +14px = satu baris ekstra).
  const fontSize = pxPrecise(item.styles.fontSize);
  const fontWeight = Number.parseInt(item.styles.fontWeight, 10);
  const borderRadius = pxToNumber(item.styles.borderRadius);
  const mediaHost = item.semanticRole === 'media' ||
    ['img', 'video', 'picture', 'svg', 'canvas', 'model-viewer', 'mux-player', 'mux-video'].includes(item.tagName.toLowerCase());
  // `color` is inherited on media/SVG hosts and does not prove a painted
  // pixel.  In particular, COLLINS arrow SVGs inherit the page ink while
  // their painted fill is transparent.
  const color = mediaHost ? undefined : compactColor(item.styles.color);
  const background = compactColor(item.styles.bg);
  const family = item.styles.fontFamily;
  if (fontSize !== undefined) style.fs = fontSize;
  if (Number.isFinite(fontWeight) && fontWeight !== 400) style.fw = fontWeight;
  if (color) style.c = color;
  if (background) style.bg = background;
  if (borderRadius !== undefined && borderRadius > 0) style.br = borderRadius;
  // Aksen garis (border-left/top solid): tanpa ini rule editorial & hairline
  // pemisah seksi hilang di halaman generated.
  const borderSide = (
    width: string, borderStyle: string, color: string,
  ): { w: number; c?: string; dash?: 'dashed' | 'dotted' } | undefined => {
    const w = pxToNumber(width);
    // solid = default preflight. dashed/dotted are the footer rules APC draws
    // and the old gate dropped (`borderStyle !== 'solid'` → undefined).
    if (w === undefined || w <= 0) return undefined;
    if (borderStyle !== 'solid' && borderStyle !== 'dashed' && borderStyle !== 'dotted') return undefined;
    const c = compactColor(color);
    return { w, c, ...(borderStyle === 'solid' ? {} : { dash: borderStyle }) };
  };
  const bl = borderSide(item.styles.borderLeftWidth, item.styles.borderLeftStyle, item.styles.borderLeftColor);
  if (bl) {
    style.blw = bl.w;
    if (bl.c) style.blc = bl.c;
    if (bl.dash) style.blds = bl.dash;
  }
  const bt = borderSide(item.styles.borderTopWidth, item.styles.borderTopStyle, item.styles.borderTopColor);
  if (bt) {
    style.btw = bt.w;
    if (bt.c) style.btc = bt.c;
    if (bt.dash) style.btds = bt.dash;
  }
  const br = borderSide(item.styles.borderRightWidth ?? '', item.styles.borderRightStyle ?? '', item.styles.borderRightColor ?? '');
  if (br) { style.brw = br.w; if (br.c) style.brc = br.c; if (br.dash) style.brds = br.dash; }
  const bb = borderSide(item.styles.borderBottomWidth ?? '', item.styles.borderBottomStyle ?? '', item.styles.borderBottomColor ?? '');
  if (bb) { style.bbw = bb.w; if (bb.c) style.bbc = bb.c; if (bb.dash) style.bbds = bb.dash; }
  if (item.styles.verticalAlign) style.va = item.styles.verticalAlign;
  if (item.styles.fontKerning) style.fk = item.styles.fontKerning;
  if (item.styles.fontFeatureSettings) style.ffs = item.styles.fontFeatureSettings;
  if (item.styles.marginTop) style.mt = item.styles.marginTop;
  if (item.styles.marginBottom) style.mb = item.styles.marginBottom;
  if (item.styles.marginLeft) style.ml = item.styles.marginLeft;
  if (item.styles.marginRight) style.mr = item.styles.marginRight;
  if (item.styles.paddingTop) style.pt = item.styles.paddingTop;
  if (item.styles.paddingBottom) style.pb = item.styles.paddingBottom;
  if (item.styles.paddingLeft) style.pl = item.styles.paddingLeft;
  if (item.styles.paddingRight) style.pr = item.styles.paddingRight;
  const measuredLineHeight = pxPrecise(item.styles.lineHeight ?? '');
  if (measuredLineHeight && fontSize) style.lh = Math.round((measuredLineHeight / fontSize) * 10000) / 10000;
  else if (item.styles.lineHeight === 'normal') style.lh = 'normal';
  if (item.styles.backgroundImage && item.styles.backgroundImage !== 'none') {
    style.bgs = item.styles.backgroundSize;
    style.bgp = item.styles.backgroundPosition;
    style.bgr = item.styles.backgroundRepeat;
  }
  // background-image: gradient (vessel/backdrop) DAN url() (foto hero CSS)
  // sama-sama direkam; builder melokalkan url() ke aset tertangkap bila ada.
  // Cap panjang untuk menjaga budget token.
  const backgroundImage = (item.styles.backgroundImage ?? '').trim();
  if (backgroundImage && backgroundImage !== 'none' && /(gradient|url)\(/i.test(backgroundImage)) {
    style.bgi = backgroundImage.replace(/\s+/g, ' ').slice(0, 400);
  }
  // Clipping konten (figure overflow:hidden) — tanpa ini anak yang lebih besar
  // dari induknya bocor keluar batas (vessel tumpah ke seksi berikutnya).
  const overflow = (item.styles.overflow ?? '').toLowerCase();
  if (/\b(hidden|clip)\b/.test(overflow)) style.ov = overflow.includes('clip') ? 'clip' : 'hidden';
  // Radius elips/persen (vessel) tidak selamat lewat konversi px; simpan string
  // mentahnya agar bentuknya ikut terekonstruksi.
  const rawRadius = (item.styles.borderRadius ?? '').trim();
  if (rawRadius && rawRadius !== '0px') style.brs = rawRadius.replace(/\s+/g, ' ').slice(0, 120);
  if (family && family !== dominantFontFamily && family !== 'sans-serif' && family !== 'serif' && family !== 'monospace') {
    style.ff = family;
  }
  // Fase 4.6: typographic tracking/transform fidelity for glyph-box parity.
  const letterSpacing = pxPrecise(item.styles.letterSpacing);
  if (letterSpacing !== undefined && letterSpacing !== 0) {
    style.ls = letterSpacing;
  }
  const transform = item.styles.textTransform;
  if (transform === 'uppercase') style.tt = 'upper';
  else if (transform === 'lowercase') style.tt = 'lower';
  else if (transform === 'capitalize') style.tt = 'cap';
  // Fidelity pembungkusan teks: variasi font variabel & properti wrap memengaruhi
  // lebar glyph dan titik putus baris; tanpanya teks membungkus berbeda.
  const fontVariation = (item.styles.fontVariation ?? '').trim();
  if (fontVariation && fontVariation !== 'normal') style.fvs = fontVariation.slice(0, 200);
  const wordSpacing = pxPrecise(item.styles.wordSpacing);
  if (wordSpacing !== undefined && wordSpacing !== 0) style.wsp = wordSpacing;
  const whiteSpace = (item.styles.whiteSpace ?? '').trim();
  if (whiteSpace && whiteSpace !== 'normal') style.wspace = whiteSpace.slice(0, 20);
  const overflowWrap = (item.styles.overflowWrap ?? '').trim();
  if (overflowWrap && overflowWrap !== 'normal') style.ow = overflowWrap.slice(0, 20);
  const hyphens = (item.styles.hyphens ?? '').trim();
  if (hyphens && hyphens !== 'manual' && hyphens !== 'none') style.hy = hyphens.slice(0, 10);
  const textWrap = (item.styles.textWrap ?? '').trim();
  if (textWrap && textWrap !== 'wrap') style.tw = textWrap.slice(0, 20);
  // Teks outline (marquee moremedia): stroke + fill transparan — tanpa ini
  // glyph digambar solid dan warna tampak salah.
  const strokeWidth = pxToNumber(item.styles.textStrokeWidth);
  if (strokeWidth !== undefined && strokeWidth > 0) {
    style.tsw = Math.round(strokeWidth * 100) / 100;
    const strokeColor = compactColor(item.styles.textStrokeColor);
    if (strokeColor) style.tsc = strokeColor;
  }
  const fillColor = (item.styles.textFillColor ?? '').trim();
  if (/^rgba\(0,\s*0,\s*0,\s*0\)$/.test(fillColor) || fillColor === 'transparent') style.tfc = 'transparent';

  // Kontrak A + Komposit & Stacking Context (z-index, glass backdrop-filter, blur, mix-blend-mode, pointer-events):
  const pos = (item.styles.position ?? '').trim();
  if (pos === 'fixed' || pos === 'sticky' || pos === 'absolute' || pos === 'relative') {
    style.pos = pos;
  }
  const ziRaw = (item.styles.zIndex ?? '').trim();
  if (ziRaw && ziRaw !== 'auto') {
    const zi = Number.parseInt(ziRaw, 10);
    if (Number.isFinite(zi)) style.zi = zi;
  }
  const flt = (item.styles.filter ?? '').trim();
  if (flt && flt !== 'none') style.flt = flt.slice(0, 200);
  const bflt = (item.styles.backdropFilter ?? '').trim();
  if (bflt && bflt !== 'none') style.bflt = bflt.slice(0, 200);
  const mbm = (item.styles.mixBlendMode ?? '').trim();
  if (mbm && mbm !== 'normal') style.mbm = mbm;
  if (item.styles.pointerEvents === 'none') style.pe = 'none';
  const persp = (item.styles.perspective ?? '').trim();
  if (persp && persp !== 'none') style.persp = persp;
  if (item.styles.transformStyle === 'preserve-3d') style.tstyle = 'preserve-3d';
  const bsh = (item.styles.boxShadow ?? '').trim();
  if (bsh && bsh !== 'none') style.bsh = bsh.slice(0, 240);
  const tsh = (item.styles.textShadow ?? '').trim();
  if (tsh && tsh !== 'none') style.tsh = tsh.slice(0, 240);
  if (item.tagName === 'img' || item.tagName === 'video' || item.tagName === 'picture' || item.tagName === 'canvas') {
    const ofit = (item.styles.objectFit ?? '').trim();
    if (ofit === 'cover' || ofit === 'contain' || ofit === 'none' || ofit === 'scale-down') style.of = ofit;
    const opos = (item.styles.objectPosition ?? '').trim();
    if (opos && opos !== '50% 50%') style.op = opos.slice(0, 64);
  }

  const compact: CompactElement = {
    id: item.id,
    tag: item.tagName,
    role: item.semanticRole,
    rect: [item.rect.x, item.rect.y, item.rect.width, item.rect.height],
    states: [],
    ...(item.paint ? { paint: item.paint } : {}),
    ...(item.inline ? { inline: item.inline } : {}),
  };
  // Kontrak A §10 (semantik temporal): bukti anchoring sebagai RENTANG, bukan
  // titik — pvc = interval terverifikasi perilaku (frame jangkar stabil
  // lintas lompatan), pfc = interval bukti bertentangan (ikut dokumen).
  {
    const built = buildKeyframeStates(item.id, item.parentRef, samples, maxKeyframes, {
      initialRect: item.rect,
      initialColor: color,
      initialBg: background,
      initialPos: pos || 'static',
      mediaHost,
    });
    compact.states = built.states;
    if (built.hiddenThroughout) compact.hid = 1;
    if (item.textAgg) compact.agg = 1;
    if (item.mask) compact.mask = item.mask;
    const pin = attachPinProgress(compact.states, samples, built.evidence.pvc);
    if (pin) compact.pin = pin;
    if (built.evidence.pvc.length > 0) compact.pvc = built.evidence.pvc;
    if (built.evidence.pfc.length > 0) compact.pfc = built.evidence.pfc;
    if (built.evidence.pvo.length > 0) compact.pvo = built.evidence.pvo;
  }
  // P1: text-align terukur untuk SETIAP simpul (nilai computed mentah;
  // normalisasi start/end → left/right dilakukan evaluator).
  if (item.styles.textAlign) compact.ta = item.styles.textAlign;
  if (item.text) compact.text = item.text;
  if (item.runs && item.runs.length > 0) compact.runs = item.runs;
  if (item.src) compact.src = item.src;
  if (item.link) compact.link = item.link;
  if (item.poster) compact.poster = item.poster;
  if (item.svg) compact.svg = item.svg;
  if (item.shot) compact.shot = item.shot;
  if (item.denseRaster) compact.denseRaster = 1;
  if (item.canvasFrames && item.canvasFrames.length > 0) compact.canvasFrames = item.canvasFrames;
  if (item.shots && item.shots.length > 0) compact.shots = item.shots;
  if (Object.keys(style).length > 0) compact.style = style;
  if (item.parentRef) compact.p = item.parentRef;
  if (item.domDepth > 0) compact.d = item.domDepth;
  if (item.cb) compact.cb = item.cb;
  if (item.sc) compact.sc = item.sc;
  if (item.scrollOffset) compact.scrollOffset = item.scrollOffset;
  // Tahap 6.1: mode render kanonik vs legacy diamati dari marker DOM —
  // kandidat kanonik membawa data-media-host/poster/content/fallback.
  if (item.mediaFlags?.host) compact.mh = 1;
  if (item.mediaFlags?.poster) compact.mp = 1;
  if (item.mediaFlags?.content) compact.mc = 1;
  if (item.mediaFlags?.fallback) compact.mf = 1;
  // Tahap 7.4: readiness per-media ikut terekam di arm kandidat.
  if (item.mediaReady?.readyState !== undefined) compact.vr = item.mediaReady.readyState;
  if (item.mediaReady?.networkState !== undefined) compact.vn = item.mediaReady.networkState;
  if (item.mediaReady?.complete !== undefined) compact.ic = item.mediaReady.complete ? 1 : 0;
  return compact;
}

function estimateTokens(output: ProbeOutput): number {
  const payload = `${output.legend}${JSON.stringify(output.elements)}`;
  return Math.round(Buffer.byteLength(payload, 'utf8') / 4);
}

export async function runProbe(config: ProbeConfig): Promise<ProbeRunResult> {
  const screenshotsDirAbs = path.join(config.outDir, 'screenshots');
  await fs.ensureDir(screenshotsDirAbs);

  // Playwright menambahkan --hide-scrollbars secara default pada headless;
  // referensi dengan gutter scrollbar (innerWidth > clientWidth) hanya bisa
  // direproduksi bila flag itu dilepas (P0: lebar layout harus identik).
  const angleArgs = resolveGpuAngleArgs(config.gpuAngle);
  if (angleArgs.length > 0) {
    console.log(`[probe] gpu-angle: ${angleArgs.join(' ')}`);
  }
  const gpuArgs = ['--disable-dev-shm-usage', '--enable-webgl', '--ignore-gpu-blocklist', ...angleArgs];
  const browser = await chromium.launch({
    headless: config.headless,
    channel: config.channel ?? undefined,
    args: config.showScrollbars ? gpuArgs : ['--hide-scrollbars', ...gpuArgs],
    ...(config.showScrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}),
  });
  activeBrowsers.add(browser);

  try {
    const context = await browser.newContext({
      viewport: config.viewport,
      deviceScaleFactor: config.deviceScaleFactor,
      userAgent: config.userAgent,
      locale: config.locale,
      reducedMotion: config.reducedMotion,
      colorScheme: config.colorScheme,
    });
    context.setDefaultTimeout(15000);
    await context.addInitScript({
      content: [
        'globalThis.__name = globalThis.__name || ((fn) => fn);',
        '(() => {',
        '  const orig = HTMLCanvasElement.prototype.getContext;',
        '  HTMLCanvasElement.prototype.getContext = function (type, attrs) {',
        '    if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {',
        '      attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });',
        '    }',
        '    return orig.call(this, type, attrs);',
        '  };',
        '})();',
        // STAGE114A: deteksi render WebGL via Web Worker (OffscreenCanvas) — bukti
        // untuk klasifikasi `worker-canvas` pada lengan referensi. Murni observasi;
        // tidak mengubah perilaku halaman.
        '(() => {',
        '  const S = (globalThis.__probeWorkerCanvas = { workers: 0, offscreenTransfers: 0 });',
        '  const OrigWorker = window.Worker;',
        '  if (OrigWorker) {',
        '    window.Worker = function (u, o) { S.workers += 1; return new OrigWorker(u, o); };',
        '    window.Worker.prototype = OrigWorker.prototype;',
        '  }',
        '  if (HTMLCanvasElement.prototype.transferControlToOffscreen) {',
        '    const orig = HTMLCanvasElement.prototype.transferControlToOffscreen;',
        '    HTMLCanvasElement.prototype.transferControlToOffscreen = function (...a) { S.offscreenTransfers += 1; return orig.apply(this, a); };',
        '  }',
        '})();',
        INSTALL_DETERMINISM_SCRIPT,
      ].join('\n'),
    });

    const page = await context.newPage();
    const capturedAssets = captureAssets(config.outDir);
    capturedAssets.attach(page);
    page.on('dialog', (dialog) => {
      void dialog.dismiss().catch(() => undefined);
    });

    const navigationStartedAt = Date.now();
    const navigation = await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: config.timeoutMs });
    // Halaman error (402/403/5xx) BUKAN situsnya: menolak dengan suara lebih
    // jujur daripada menghasilkan trace "valid" dari halaman galat.
    const httpFailure = describeHttpFailure(navigation?.status());
    if (httpFailure) {
      throw new Error(`${config.url} answered ${httpFailure} — refusing to record an error page as the reference`);
    }
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    // P0: protokol font/media bersama dengan sensor referensi.
    const protocol = await waitForMeasurementProtocol(page, { mediaTimeoutMs: config.mediaTimeoutMs });
    await page.waitForTimeout(config.warmupMs);
    // Tunggu preloader aplikasi berbasis WebGL/React (mis. [aria-label="Loading"] / tombol "Retry loading")
    // selesai dan di-unmount sebelum pemangkasan DOM di s=0 dijalankan.
    {
      const loaderDeadline = Date.now() + 8000;
      while (Date.now() < loaderDeadline) {
        const loaderState = await page.evaluate(() => {
          const retryBtn = Array.from(document.querySelectorAll<HTMLElement>('button')).find(
            (b) => /retry\s+loading/i.test(b.innerText || b.textContent || '') && b.offsetParent !== null,
          );
          if (retryBtn) {
            retryBtn.click();
            return 'retried';
          }
          const loader = document.querySelector<HTMLElement>('[aria-label="Loading"]');
          if (!loader) return 'done';
          const r = loader.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) return 'done';
          let cur: HTMLElement | null = loader;
          while (cur) {
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) {
              return 'done';
            }
            cur = cur.parentElement;
          }
          return 'waiting';
        }).catch(() => 'done');
        if (loaderState === 'done') break;
        await page.waitForTimeout(400);
      }
    }

    const title = (await page.title()).trim();
    const renderingParadigm = await detectRenderingParadigm(page).catch(() => 'dom' as RenderingParadigm);

    let consentDismissed: string | null = null;
    if (config.dismissCookies) {
      const consent = await dismissConsent(page).catch(() => null);
      if (consent) {
        consentDismissed = consent.label;
      }
      // Selalu jalankan pembersih residu: dialog axeptio Mistral muncul
      // TERLAMBAT (setelah percobaan dismiss) dan dulu ter-bake ke trace.
      const hidden = await hideConsentResidue(page).catch(() => 0);
      if (hidden > 0) console.log(`[probe] consent residue: ${hidden} overlay(s) hidden`);
    }

    // Pemilik scroll ditetapkan dari input wheel tepercaya SEBELUM stimulus
    // apa pun (pre-sweep, prune, dense scan); sekaligus menunggu intro yang
    // mengunci scroll selesai. Tanpa ini probe bisa merekam frame yang tidak
    // pernah dilihat pengguna (mis. wrapper.scrollTop pada ScrollSmoother).
    const scrollDriver = await calibrateScrollDriver(page).catch((error) => {
      console.warn(`[probe] scroll-driver calibration failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    if (scrollDriver) {
      scrollDriver.readySinceNavigationMs = Date.now() - navigationStartedAt;
      console.log(
        `[probe] scroll driver: ${scrollDriver.driver}${scrollDriver.selector ? ` ${scrollDriver.selector}` : ''} ` +
          `(${scrollDriver.method}; ready after ${scrollDriver.readyAfterMs}ms, locked attempts=${scrollDriver.lockedAttempts}` +
          `${scrollDriver.note ? `; ${scrollDriver.note}` : ''})`,
      );
    }

    const scrollOwner = ownerFromEvidence(scrollDriver);
    await jumpToScrollProgress(page, 0, scrollOwner);
    const topDeadline = Date.now() + 2000;
    while (Date.now() < topDeadline) {
      const y = await readScrollOffset(page, scrollOwner);
      if (Math.abs(y) < 2) break;
      await jumpToScrollProgress(page, 0, scrollOwner);
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(config.settleMs);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );

    // ── Discovery pre-pass (Fase 4.9): find interaction controls + diffed
    //    elements BEFORE pruning, so the pruner can guarantee them a slot.
    //    Plan eksplisit menang atas discovery (hindari graf ganda di scope sama).
    // Soft settle: many Awwwards sites never reach networkidle (analytics /
    // video). Match the main navigation path — hard networkidle here used to
    // abort the whole probe after a successful first load (e.g. numa).
    const softGoto = async (arm: Page): Promise<void> => {
      const nav = await arm.goto(config.url, { waitUntil: 'domcontentloaded', timeout: config.timeoutMs });
      const fail = describeHttpFailure(nav?.status());
      if (fail) throw new Error(`${config.url} answered ${fail} — refusing to record an error page as the reference`);
      await arm.waitForLoadState('load').catch(() => undefined);
      await arm.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    };
    const makeReset = (arm: Page) => async (): Promise<void> => {
      await softGoto(arm);
      if (config.dismissCookies) await dismissConsent(arm).catch(() => null);
      await arm.waitForTimeout(1200);
    };
    let discoveryPlan: DiscoveryPlan | null = null;
    if (config.interactionDiscovery && !config.interactionPlans?.length) {
      const arm = await context.newPage();
      capturedAssets.attach(arm);
      const reset = makeReset(arm);
      await reset();
      discoveryPlan = await prepareDiscovery(arm, {
        settleMs: 900,
        maxClusters: 2,
        maxControls: 6,
        maxInterest: 32,
        reset,
      });
      console.log(
        `[probe] discovery: ${discoveryPlan.clusters.length} cluster(s), interest=${discoveryPlan.interest.length}` +
          (discoveryPlan.skipped.length ? `, skipped=[${discoveryPlan.skipped.join(' | ')}]` : ''),
      );
      await arm.close();
    }

    // Multi-scroll pre-sweep: bangkitkan konten dinamis berbasis ScrollTrigger/ScrambleText
    // serta proxy DOM WebGL sebelum pemangkasan di s=0 dijalankan.
    // STAGE94: snapshot inner overflow scrollports BEFORE pre-sweep and restore
    // them afterward so scroll-spy sidebars (e.g. howvideo elem_50) do not retain
    // leftover pre-sweep scrollTop at s=0 while deliberately pre-scrolled elements keep theirs.
    if (config.denseScan) {
      await page.evaluate(() => {
        const saved = new Map<HTMLElement, [number, number]>();
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
          if (el === document.documentElement || el === document.body) continue;
          const cs = getComputedStyle(el);
          if (/(auto|scroll|overlay)/.test(`${cs.overflowY} ${cs.overflowX}`)) {
            saved.set(el, [el.scrollLeft, el.scrollTop]);
          }
        }
        (window as unknown as { __probePreSweepScrolls?: Map<HTMLElement, [number, number]> }).__probePreSweepScrolls = saved;
      }).catch(() => undefined);
    }
    const preSweep = config.denseScan
      ? await preSweepScrollDom(page, undefined, scrollOwner).catch(() => ({ preserveSelectors: [] as string[], revealedTextBySelector: {} as Record<string, string>, scrollDriver: scrollOwner.driver }))
      : { preserveSelectors: [] as string[], revealedTextBySelector: {} as Record<string, string> };
    if (config.denseScan) {
      await page.evaluate(() => {
        const w = window as unknown as { __probePreSweepScrolls?: Map<HTMLElement, [number, number]> };
        const saved = w.__probePreSweepScrolls;
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
          if (el === document.documentElement || el === document.body) continue;
          if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
            const orig = saved?.get(el);
            if (orig) {
              el.scrollLeft = orig[0];
              el.scrollTop = orig[1];
            } else {
              const cs = getComputedStyle(el);
              if (/(auto|scroll|overlay)/.test(`${cs.overflowY} ${cs.overflowX}`)) {
                el.scrollLeft = 0;
                el.scrollTop = 0;
              }
            }
          }
        }
        delete w.__probePreSweepScrolls;
      }).catch(() => undefined);
    }
    const webglReport = await extractWebglAndBundleIntelligence(page, config.outDir, renderingParadigm).catch(() => null);

    await page.evaluate(installDomPruner);
    await page.evaluate(installSomOverlay);
    await page.evaluate(installScrollSampler);
    const environment = await captureEnvironment(page, protocol);
    // STAGE112B: warna kanvas dokumen (html → body, aturan propagasi CSS).
    const canvasBackground = await page
      .evaluate(() => {
        const toHex = (raw: string): string | null => {
          const value = raw.trim();
          const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(value);
          if (!m) {
            if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
            if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + value.slice(1).split('').map((ch) => ch + ch).join('').toLowerCase();
            return null;
          }
          if (m[4] !== undefined && Number(m[4]) < 0.9) return null;
          return '#' + [1, 2, 3].map((i) => Math.round(Number(m[i])).toString(16).padStart(2, '0')).join('');
        };
        return toHex(getComputedStyle(document.documentElement).backgroundColor) ?? toHex(getComputedStyle(document.body).backgroundColor);
      })
      .catch(() => null);

    if (discoveryPlan?.openBoxes.length) {
      const stamped = await stampOpenBoxes(page, discoveryPlan.openBoxes);
      if (stamped > 0) console.log(`[probe] discovery: stamped ${stamped} open accordion box(es) before prune`);
    }
    // STAGE114 Wave 5: dialog consent yang baru muncul terlambat pasca-preloader/timer
    // (sondaven .cookies tampil ~4 dtk setelah load) dibersihkan ulang sebelum prune
    // agar konsisten dengan lengan referensi dan tidak memakan slot cap elemen.
    if (config.dismissCookies) {
      const lateHidden = await hideConsentResidue(page).catch(() => 0);
      if (lateHidden > 0) console.log(`[probe] consent residue (late): ${lateHidden} overlay(s) hidden`);
    }
    const rawDomNodeCount = await page.evaluate(() => document.querySelectorAll('*').length);
    const domHtmlLength = await page.evaluate(() => document.documentElement.outerHTML.length);
    const pruned = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      {
        maxElements: config.maxElements,
        minWidth: 0.5,
        minHeight: 0.5,
        maxTextLength: config.maxTextLength,
        viewport: { ...config.viewport },
        preserveSelectors: [
          ...preservedSelectors(config.interactionPlans ?? []),
          ...(discoveryPlan?.interest ?? []),
          ...preSweep.preserveSelectors,
        ],
        // STAGE108: driver transform-scroll — perluas amplop pruner sejauh jelajah shelf agar
        // kartu yang baru terlihat setelah shelf bergerak ikut ditangkap (absen = perilaku lama).
        ...(scrollDriver?.driver === 'transform' && scrollDriver.transform
          ? {
              transformEnvelope: {
                selector: scrollDriver.transform.selector,
                axis: scrollDriver.transform.axis,
                delta: scrollDriver.transform.end - scrollDriver.transform.start,
              },
            }
          : {}),
        // STAGE112B: driver gulir horizontal — kolom yang baru terlihat setelah isi
        // bergeser ke kiri (x > 1,2×viewport saat diam) wajib tertangkap: perluas
        // amplop pruner sejauh rentang horizontal ke kanan (mesin yang sama dengan
        // STAGE108; pemilik window memakai body sebagai wadah jelajah).
        ...(scrollDriver?.horizontal
          ? {
              transformEnvelope: {
                selector: scrollDriver.selector ?? 'body',
                axis: 'x' as const,
                delta: -scrollDriver.horizontal.range,
              },
            }
          : {}),
      },
    );
    const bindings = await nodeBindings(page);
    if (Object.keys(preSweep.revealedTextBySelector).length > 0) {
      const textById = new Map<string, string>();
      for (const b of bindings) {
        const revealed = preSweep.revealedTextBySelector[b.selector];
        if (revealed) textById.set(b.id, revealed);
      }
      for (const item of pruned) {
        if (!item.text && textById.has(item.id)) {
          item.text = config.maxTextLength > 0 ? textById.get(item.id)!.slice(0, config.maxTextLength) : textById.get(item.id)!;
        }
      }
    }

    const prepared = await page.evaluate(() => window.__PROBE__!.prepareScroll());
    // Bukti akhir = pemilik yang BENAR-BENAR dipakai sampler. Bila kalibrasi
    // gagal/terlepas, catat tebakan statis apa adanya (method tetap fallback).
    const scrollDriverEvidence = scrollDriver
      ? {
          ...scrollDriver,
          driver: prepared.driver,
          selector: prepared.selector,
          method: prepared.verified ? scrollDriver.method : ('static-fallback' as const),
        }
      : undefined;

    // STAGE114 (B5): penanda fase dengan timestamp relatif — breakdown durasi per fase
    // selalu tercatat di probe.log (telemetri), tanpa mengubah urutan/isi pengukuran.
    const phaseMarks: Array<[string, number]> = [];
    const markPhase = (name: string): void => {
      phaseMarks.push([name, Date.now()]);
      console.log(`[probe] fase ${name} @ ${((Date.now() - navigationStartedAt) / 1000).toFixed(1)}s`);
    };
    markPhase('load+calibrate');
    const {
      dense,
      visual,
      totalScrollHeight,
      settle: scrollSettle,
      denseAdaptive: denseAdaptiveSummary,
    } = await sampleScrollStates(page, {
      steps: config.steps,
      settleMs: config.settleMs,
      denseScan: config.denseScan,
      denseStepPx: config.denseStepPx,
      denseSettleMs: config.denseSettleMs,
      minDenseSamples: config.minDenseSamples,
      maxDenseSamples: config.maxDenseSamples,
      denseAdaptive: config.denseAdaptive !== false,
      captureScreenshots: config.captureScreenshots,
      screenshotsDirAbs,
    });
    markPhase('dense-scan');
    if (denseAdaptiveSummary?.sampleMs) {
      const s = denseAdaptiveSummary.sampleMs;
      console.log(`[probe] dense sample ms: min=${s.min} p50=${s.p50} p95=${s.p95} max=${s.max} (n=${denseAdaptiveSummary.totalSamples})`);
    }
    // Segarkan URL media (currentSrc/src) yang baru ter-hidrasi selama dense scroll
    // (mis. gambar lazy Next.js pada galeri horizontal di tengah halaman).
    const hydratedSrcById = await page
      .evaluate(() => {
        const bridge = window.__PROBE__;
        const out: Record<string, string> = {};
        if (!bridge?.elements || !bridge?.elementIds) return out;
        for (let i = 0; i < bridge.elements.length; i += 1) {
          const el = bridge.elements[i];
          const id = bridge.elementIds[i];
          if (!el || !id) continue;
          if (el.tagName.toLowerCase() === 'img') {
            const img = el as HTMLImageElement;
            const s = (img.currentSrc || img.getAttribute('src') || '').trim();
            if (s && !s.startsWith('data:image/gif') && !s.startsWith('data:image/svg')) {
              out[id] = s;
            }
          }
        }
        return out;
      })
      .catch(() => ({} as Record<string, string>));
    for (const item of pruned) {
      const hydrated = hydratedSrcById[item.id];
      if (hydrated && (!item.src || item.src.startsWith('data:image/gif') || item.src.startsWith('data:image/svg'))) {
        item.src = hydrated;
      }
    }

    // P3: stimulus horizontal — sama dengan scrubH referensi, dijalankan di
    // ujung V-pass (window di bawah) dengan langkah yang sama.
    const hpass = config.hpass
      ? await sampleHorizontalPass(page, { stepPx: config.hStepPx, settleMs: config.denseSettleMs })
      : null;

    // ── Lengan geometri SETTLE: kotak elemen pada keadaan diam tiap stop ──
    // Sampel dense mencatat posisi mid-flight (scrub/lerp masih mengejar);    // frame referensi memotret keadaan diam. Tanpa kotak settle, builder
    // menaruh konten ber-animasi waktu di posisi lag-nya dan stop visual
    // membandingkan dua fase berbeda (two26: kartu marquee dua fase).
    markPhase('settled-geometry');
    const settledGeometry = await captureSettledGeometry(page, {
      steps: config.steps,
      scrollOwner,
      settleMs: 300,
    }).catch((error) => {
      console.warn(`[probe] settled-geometry arm failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    const pruneAudit = await page.evaluate(() => window.__PROBE__!.pruneAudit ?? null);

    // Independent loads preserve node correspondence and separate causes.
    // `timeRuns` mereplikasi jendela load untuk meredam variasi antar-load
    // (merger best-of-N di deriveObservedTimeTracks; jendela tidak pernah digabung).
    // Early-exit: after ≥2 load runs, stop if consecutive settled-ramp signatures
    // agree within epsilon — claim remains auditable via metadata.timeSampling.earlyExit.
    const timeObservations: TimeObservation[] = [];
    let timeEarlyExit: import('../dsl/observed-time.js').TimeRunEarlyExit | undefined;
    if (config.timeWindowMs > 0) {
      const { assessLoadRunConvergence, loadRampSignature, TIME_RUN_EPSILON } = await import('../dsl/observed-time.js');
      const arm = await context.newPage();
      capturedAssets.attach(arm);
      await registerEarlyTime(arm, bindings, config.timeWindowMs);
      const runs = Math.max(1, config.timeRuns ?? 1);
      const loadBatches: TimeObservation[][] = [];
      let lastMaxDelta: number | null = null;
      let lastComparedKeys = 0;
      for (let run = 0; run < runs; run += 1) {
        const batch = await captureEarlyTime(arm, config.url, config.timeWindowMs, config.timeoutMs);
        loadBatches.push(batch);
        timeObservations.push(...batch);
        if (run >= 1) {
          const previous = loadRampSignature(loadBatches[run - 1]!);
          const current = loadRampSignature(loadBatches[run]!);
          const decision = assessLoadRunConvergence(previous, current, TIME_RUN_EPSILON);
          lastMaxDelta = decision.maxDelta;
          lastComparedKeys = decision.comparedKeys;
          if (decision.converged) {
            timeEarlyExit = {
              requestedRuns: runs,
              completedLoadRuns: run + 1,
              stoppedEarly: true,
              epsilon: { ...decision.epsilon },
              maxDelta: decision.maxDelta,
              comparedKeys: decision.comparedKeys,
              reason: `load-run ramp signatures within epsilon after ${run + 1}/${runs} runs`,
            };
            break;
          }
        }
      }
      if (!timeEarlyExit) {
        timeEarlyExit = {
          requestedRuns: runs,
          completedLoadRuns: loadBatches.length,
          stoppedEarly: false,
          epsilon: { ...TIME_RUN_EPSILON },
          maxDelta: lastMaxDelta,
          comparedKeys: lastComparedKeys,
          reason:
            runs <= 1
              ? 'single load run requested; early-exit not applicable'
              : 'all requested load runs completed without signature agreement',
        };
      }
      if (config.dismissCookies) await dismissConsent(arm).catch(() => null);
      for (const progress of [0.25, 0.5, 0.75, 1]) {
        timeObservations.push(...await captureScrollTime(arm, bindings, progress, config.timeWindowMs, scrollOwner));
      }
      if (!timeObservations.some(o => o.samples.length >= 3)) throw new Error('Time arm produced no usable observations');
      await capturedAssets.flush();
      await arm.close();
      console.log(
        `[probe] time-arm: ${timeObservations.length} independent windows ` +
          `(${timeEarlyExit.completedLoadRuns}/${runs}× load` +
          `${timeEarlyExit.stoppedEarly ? ', early-exit' : ''} + scroll; no click mixing, no cross-window joins)`,
      );
    }
    let interactions: InteractionRecording[] = [];
    let interactionSource: 'plan' | 'discovery' | null = null;
    let interactionDiscoveryEvidence: {
      graphs: number;
      edges: number;
      skipped: string[];
    } | null = null;
    if (config.interactionPlans?.length) {
      const arm = await context.newPage();
      capturedAssets.attach(arm);
      await softGoto(arm);
      if (config.dismissCookies) await dismissConsent(arm).catch(() => null);
      interactions = await recordInteractions(arm, config.interactionPlans, bindings);
      await capturedAssets.flush();
      await arm.close();
      interactionSource = 'plan';
      console.log(`[probe] interactions: ${interactions.length} graph(s), ${interactions.reduce((n, g) => n + g.transitions.length, 0)} measured edges (plan)`);
    } else if (discoveryPlan) {
      const arm = await context.newPage();
      capturedAssets.attach(arm);
      const reset = makeReset(arm);
      await reset();
      interactions = await recordDiscovered(arm, bindings, discoveryPlan, { settleMs: 900, maxProbes: 36, reset });
      await capturedAssets.flush();
      await arm.close();
      await fs.writeJson(path.join(config.outDir, 'discovery.json'), discoveryPlan, { spaces: 2 });
      if (discoveryPlan.skipped.length > 0) console.log(`[probe] discovery notes: ${discoveryPlan.skipped.join(' | ')}`);
      // Source 'discovery' dipersistenkan BAHWA bila arm berjalan — hasil
      // nihil (0 graf) adalah PENGUKURAN, bukan ketidakhadiran pengukuran.
      // Tanpa ini kontrak demo tak bisa membedakan "sudah diukur, nihil"
      // dari "tidak pernah diukur" (two26: klik proyek = navigasi antar
      // halaman, di luar lingkup state-machine in-page).
      interactionSource = 'discovery';
      interactionDiscoveryEvidence = {
        graphs: interactions.length,
        edges: interactions.reduce((n, g) => n + g.transitions.length, 0),
        skipped: discoveryPlan.skipped.slice(0, 8),
      };
      console.log(
        `[probe] interactions: ${interactions.length} graph(s), ${interactions.reduce((n, g) => n + g.transitions.length, 0)} measured edges (discovery)`,
      );
    }

    const fontFamilyCounts = new Map<string, number>();
    for (const item of pruned) {
      const family = item.styles.fontFamily;
      if (family) fontFamilyCounts.set(family, (fontFamilyCounts.get(family) ?? 0) + 1);
    }
    let dominantFontFamily = '';
    let dominantFamilyCount = -1;
    for (const [family, count] of fontFamilyCounts) {
      if (count > dominantFamilyCount) {
        dominantFamilyCount = count;
        dominantFontFamily = family;
      }
    }

    // ── Frame referensi DIAM (arm terpisah): dijalankan SEBELUM snapshotDynamicMedia
    //    agar offset referensi (referenceFrames.offsetY) dipakai langsung oleh
    //    snapshot multi-fase SVG/video — paritas piksel mutlak pada halaman yang
    //    tingginya berubah pasca-hidrasi (pudding 0.25: 8167 vs 8563px). ─────────
    let settledResult: Awaited<ReturnType<typeof captureSettledFrames>> | null = null;
    // STAGE114A: deteksi worker-canvas (diisi bila lengan frame berjalan; lihat di bawah).
    let workerCanvas: { workers: number; offscreenTransfers: number; canvases: number } | null = null;
    if (config.captureScreenshots && visual.length > 0) {
      const { comparePngPairOnPage, maskDataUrlPairOnPage } = await import('../eval/visual-diff.js');
      const dataUrl = (buffer: Buffer) => `data:image/png;base64,${buffer.toString('base64')}`;
      const metricsPage = await browser.newPage({ viewport: { width: 400, height: 300 } });
      // STAGE114A: deteksi worker-canvas dari halaman utama (init-script menghitung
      // Worker + transferControlToOffscreen). Bila terdeteksi, lengan referensi
      // mengklasifikasikan stop tak-stabil sebagai `worker-canvas` (vacuous jujur).
      workerCanvas = await page
        .evaluate(() => {
          const state = (window as unknown as { __probeWorkerCanvas?: { workers: number; offscreenTransfers: number } }).__probeWorkerCanvas;
          if (!state) return null;
          const canvases = document.querySelectorAll('canvas').length;
          return { workers: state.workers, offscreenTransfers: state.offscreenTransfers, canvases };
        })
        .catch(() => null);
      const workerCanvasDetected = Boolean(workerCanvas && workerCanvas.offscreenTransfers > 0 && workerCanvas.workers > 0);
      if (workerCanvasDetected) {
        console.log(`[probe] worker-canvas detected: workers=${workerCanvas!.workers} offscreenTransfers=${workerCanvas!.offscreenTransfers} canvases=${workerCanvas!.canvases}`);
      }
      settledResult = await captureSettledFrames(context, {
        url: config.url,
        steps: visual.map((sample) => sample.progress),
        driver: scrollDriverEvidence ?? null,
        expect: {
          title,
          scrollRange: Math.max(0, Math.round(totalScrollHeight) - config.viewport.height),
        },
        screenshotsDirAbs,
        timeoutMs: config.timeoutMs,
        workerCanvasDetected,
        // STAGE114A (A4): boxSampling aktif agar lengan referensi merekam opacity
        // per stop (metadata.expandedLayout) — otoritas bagi builder (buildTracks).
        boxSampling: true,
        pruneOptions: {
          maxElements: config.maxElements,
          minWidth: 0.5,
          minHeight: 0.5,
          maxTextLength: config.maxTextLength,
          viewport: { ...config.viewport },
          preserveSelectors: [],
        },
        prepare: async (arm) => {
          if (config.dismissCookies) {
            await dismissConsent(arm).catch(() => null);
            await hideConsentResidue(arm).catch(() => 0);
          }
          await freezeVideosOnPage(arm, VIDEO_FREEZE_SEC);
        },
        beforeFreeze: async (arm) => {
          if (config.dismissCookies) {
            await hideConsentResidue(arm).catch(() => 0);
          }
        },
        similarity: async (a, b, maskRects) => {
          const urlA = dataUrl(a);
          const urlB = dataUrl(b);
          const [maskedA, maskedB] = maskRects && maskRects.length > 0
            ? await maskDataUrlPairOnPage(metricsPage, urlA, urlB, maskRects)
            : [urlA, urlB];
          return (await comparePngPairOnPage(metricsPage, maskedA, maskedB)).combinedScore;
        },
      })
        .catch((error) => {
          console.warn(`[probe] settled-frame arm failed: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        })
        .finally(async () => {
          await metricsPage.close().catch(() => undefined);
        });
      markPhase('reference-frames');
    }

    // Snapshot elemen dinamis (canvas + poster video + multi-fase SVG) WAJIB
    // sebelum compact dibangun; memakai offset kanonik referenceFrames bila ada.
    const dynamicOffsets =
      settledResult?.frames && settledResult.frames.length > 0
        ? settledResult.frames.map((frame) => ({ progress: frame.progress, offsetY: frame.offsetY }))
        : visual.map((sample) => ({ progress: sample.progress, offsetY: sample.actualY }));
    markPhase('snapshot-dynamic-media');
    await snapshotDynamicMedia(page, config, pruned, scrollOwner, {
      settledOffsets: dynamicOffsets,
      cleanBaseArm: {
        url: config.url,
        timeoutMs: config.timeoutMs,
        readyAfterNavMs: scrollDriver?.readySinceNavigationMs ?? 0,
        scrollRange: Math.max(0, Math.round(totalScrollHeight) - config.viewport.height),
        prepare: async (arm) => {
          if (config.dismissCookies) {
            await dismissConsent(arm).catch(() => null);
            await hideConsentResidue(arm).catch(() => 0);
          }
          await freezeVideosOnPage(arm, VIDEO_FREEZE_SEC);
        },
        beforeFreeze: async (arm) => {
          if (config.dismissCookies) {
            await hideConsentResidue(arm).catch(() => 0);
          }
        },
      },
    }).catch(() => undefined);

    const elements = pruned.map((item) =>
      toCompactElement(item, dense, config.maxKeyframes, dominantFontFamily),
    );
    if (hpass) {
      const scrollerById = new Map(
        hpass.record.scrollers.filter((scroller) => scroller.id).map((scroller) => [scroller.id!, scroller]),
      );
      for (const element of elements) {
        const scroller = scrollerById.get(element.id);
        if (scroller) element.hscroll = { sw: scroller.sw, cw: scroller.cw, sl: 0 };
        const series = hpass.hx[element.id];
        if (series) element.hx = series;
      }
    }

    const assetCoverage = await capturedAssets.complete(page, [
      ...elements.flatMap((e) => [e.src, e.poster].filter((s): s is string => Boolean(s))),
      ...(webglReport?.discoveredAssetUrls ?? []),
    ]);
    await fs.writeJson(path.join(config.outDir, 'assets', 'coverage.json'), assetCoverage, { spaces: 2 });
    // Descriptor @font-face (roman vs italic, bobot) untuk setiap binary font.
    const fontDescriptors = await captureFontDescriptors(page, config.userAgent).catch(
      () => new Map<string, { family?: string; style?: string; weight?: string }>(),
    );
    const assetBase = (value: string): string => (value.split('?')[0] ?? value).split('/').pop() ?? value;
    const descriptorsByBase = new Map<string, { family?: string; style?: string; weight?: string }>();
    for (const [url, descriptor] of fontDescriptors) descriptorsByBase.set(assetBase(url), descriptor);
    const manifestFonts = capturedAssets.fonts.map((font) => {
      const descriptor = fontDescriptors.get(font.url) ?? descriptorsByBase.get(assetBase(font.url));
      if (!descriptor) return font;
      return {
        ...font,
        ...(descriptor.family ? { family: descriptor.family } : {}),
        ...(descriptor.style ? { style: descriptor.style } : {}),
        ...(descriptor.weight ? { weight: descriptor.weight } : {}),
      };
    });
    if (capturedAssets.fonts.length > 0) {
      const described = manifestFonts.filter((font) => font.family || font.style || font.weight).length;
      console.log(`[probe] font descriptors: ${described} of ${capturedAssets.fonts.length} captured font(s) resolved`);
    }
    await fs.ensureDir(path.join(config.outDir, 'assets'));
    await fs.writeJson(
      path.join(config.outDir, 'assets', 'manifest.json'),
      {
        generatedAt: new Date().toISOString(),
        fonts: manifestFonts,
        models: capturedAssets.models,
        media: capturedAssets.media,
      },
      { spaces: 2 },
    );

    const elementsWithKeyframes = elements.filter((element) => element.states.length > 0).length;

    const output: ProbeOutput = {
      metadata: {
        url: config.url,
        slug: slugifyUrl(config.url),
        title,
        viewport: [config.viewport.width, config.viewport.height],
        totalScrollHeight: Math.round(totalScrollHeight),
        // States memakai progress = y/maxScroll (lihat scrollToProgress), jadi
        // runtime tidak boleh mengalikan lagi (dulu 1.496 utk format dokumen).
        scrollProgressMode: 'maxScroll',
        ...(scrollDriverEvidence ? { scrollDriver: scrollDriverEvidence } : {}),
        ...(canvasBackground ? { canvasBackground } : {}),
        scrollSettle,
        scrollSteps: visual.length > 0 ? visual.map((sample) => sample.progress) : [...config.steps],
        denseScanCount: dense.length,
        ...(denseAdaptiveSummary ? { denseAdaptive: denseAdaptiveSummary } : {}),
        ...(timeObservations.length > 0
          ? {
              timeSampling: {
                windowMs: config.timeWindowMs,
                samples: timeObservations.reduce((n, o) => n + o.samples.length, 0),
                runs: Math.max(1, config.timeRuns ?? 1),
                completedLoadRuns: timeEarlyExit?.completedLoadRuns ?? Math.max(1, config.timeRuns ?? 1),
                positions: [0, 0.25, 0.5, 0.75, 1],
                interactions: [],
                installedBeforeNavigation: true,
                ...(timeEarlyExit ? { earlyExit: timeEarlyExit } : {}),
              },
            }
          : {}),
        keyframeCoverage:
          elements.length === 0 ? 0 : Math.round((elementsWithKeyframes / elements.length) * 100) / 100,
        sampledAt: new Date().toISOString(),
        elementCount: elements.length,
        rawDomNodeCount,
        domTokensEstimate: Math.round(domHtmlLength / 4),
        estimatedTokens: 0,
        renderingParadigm,
        dominantFontFamily,
        capturedAssets: {
          fonts: capturedAssets.fonts.length,
          models: capturedAssets.models.length,
          media: capturedAssets.media.length,
        },
        consentDismissed,
        userAgent: config.userAgent,
        ...(workerCanvas && workerCanvas.offscreenTransfers > 0 ? { workerCanvas: { workers: workerCanvas.workers, offscreenTransfers: workerCanvas.offscreenTransfers, canvases: workerCanvas.canvases } } : {}),
        environment,
        observability: {
          textAlign: 'explicit',
          containingBlock: 'explicit',
          scrollport: 'explicit',
          ...(pruneAudit ? { dataNodes: pruneAudit } : {}),
          ...(hpass ? { hpass: hpass.record } : {}),
        },
        ...(settledGeometry ? { settledGeometry } : {}),
      },
      legend: TRACE_LEGEND,
      elements,
      ...(interactions.length || interactionSource ? { interactions, ...(interactionSource ? { interactionSource } : {}) } : {}),
      ...(interactionDiscoveryEvidence ? { interactionDiscovery: interactionDiscoveryEvidence } : {}),
      ...(timeObservations.length ? { timeObservations } : {}),
      screenshots: visual.map((sample) => ({
        progress: sample.progress,
        path: sample.screenshot,
      })),
    };

    if (config.captureScreenshots && visual.length > 0) {
      output.metadata.videoFreeze = { seekSec: VIDEO_FREEZE_SEC, synchronized: true };
      output.metadata.referenceFrames =
        settledResult?.frames ??
        visual.map((sample) => ({
          progress: sample.progress,
          source: 'sweep' as const,
          offsetY: sample.actualY,
          stable: false,
          waitedMs: 0,
          lastStability: 0,
          threshold: 0,
          note: 'settled-arm unavailable; frame taken mid-sweep',
        }));
      const settledCount = output.metadata.referenceFrames.filter((frame) => frame.source === 'settled-arm' && frame.stable).length;
      console.log(`[probe] reference frames: ${settledCount}/${output.metadata.referenceFrames.length} settled on a clean load`);
      // STAGE114 (B5): ringkasan durasi fase (dari penanda) ikut ditulis ke trace agar
      // bisa dibaca tanpa probe.log.
      if (phaseMarks.length > 1) {
        const breaks: Array<{ fase: string; ms: number }> = [];
        for (let i = 1; i < phaseMarks.length; i += 1) {
          breaks.push({ fase: phaseMarks[i]![0], ms: phaseMarks[i]![1] - phaseMarks[i - 1]![1] });
        }
        (output.metadata as unknown as Record<string, unknown>).phaseBreakdownMs = Object.fromEntries(breaks.map((b) => [b.fase, b.ms]));
      }
      if (settledResult?.boxSamples?.length) {
        output.metadata.expandedLayout = settledResult.boxSamples;
      }
    }
    output.metadata.estimatedTokens = estimateTokens(output);

    const tracePath = path.join(config.outDir, 'trace.json');
    await fs.writeJson(tracePath, output, { spaces: 2 });
    const contract = validateProbeTrace(output);
    if (!contract.valid || contract.warnings.length > 0) {
      console.log(
        `[probe] contract: ${contract.valid ? 'VALID' : 'INVALID'} ` +
          `(errors=${contract.errors.length}, warnings=${contract.warnings.length})`,
      );
      for (const issue of contract.errors.slice(0, 5)) {
        console.log(`[probe]   error   [${issue.code}]${issue.elementId ? ` ${issue.elementId}` : ''}: ${issue.detail}`);
      }
      for (const issue of contract.warnings.slice(0, 5)) {
        console.log(`[probe]   warning [${issue.code}]${issue.elementId ? ` ${issue.elementId}` : ''}: ${issue.detail}`);
      }
    }
    // Ekspor trajektori dense opsional: konsumen di luar proses probe (agent
    // mandiri) membutuhkan sampel dense untuk channel kinematik evaluator v3.
    if (config.exportDense) {
      await fs.writeJson(path.join(config.outDir, 'dense.json'), dense, { spaces: 0 });
    }

    return { ...output, outDir: config.outDir, tracePath, denseSamples: dense, contract };
  } finally {
    activeBrowsers.delete(browser);
    await browser.close().catch(() => undefined);
  }
}
