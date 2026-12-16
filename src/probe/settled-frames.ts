import fs from 'fs-extra';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  ProbeBridge,
  ReferenceFrameEvidence,
  ScrollDriverEvidence,
  SettledGeometrySample,
} from './types.js';
import { arriveAtScrollProgress, isHorizontalOwner, jumpToScrollProgress, ownerFromEvidence, readScrollMax, readScrollOffset, type ScrollOwner } from './scroll-owner.js';
import { freezePage, freezeVideosOnPage, pumpUntilSynthetic, syntheticTargetMs, unfreezePage, VIDEO_FREEZE_SEC } from './determinism.js';
import { mergeLazyZeroParityBoxes, type LazyHeightParityInfo } from './arm-parity.js';
import { installDomPruner } from './dom-pruner.js';
import { calibrateScrollDriver } from './scroll-calibration.js';

export function stepLabel(step: number): string {
  if (step === 0) return '0.0';
  if (step === 1) return '1.0';
  return String(step);
}


export function describeHttpFailure(status: number | null | undefined): string | null {
  if (status === null || status === undefined || status === 0) return null; // file://, about:, cached
  return status >= 400 ? `HTTP ${status}` : null;
}

/**
 * Is a fresh load the SAME document the main page measured? Guards the frame
 * arm against error pages, consent walls and A/B variants served on reload.
 */
export function describeDocumentMismatch(
  expected: { title?: string; scrollRange?: number },
  actual: { title: string; scrollRange: number },
): string | null {
  if (expected.title !== undefined && expected.title.trim() !== actual.title.trim()) {
    return `document title differs ("${actual.title.trim().slice(0, 60)}" vs probed "${expected.title.trim().slice(0, 60)}")`;
  }
  if (expected.scrollRange !== undefined && expected.scrollRange > 200) {
    const drift = Math.abs(actual.scrollRange - expected.scrollRange) / expected.scrollRange;
    if (drift > 0.15) return `scroll range differs (${actual.scrollRange}px vs probed ${expected.scrollRange}px)`;
  }
  return null;
}

export interface SettledFrameOptions {
  /** Identity of the probed document; a fresh load that differs is rejected. */
  expect?: { title?: string; scrollRange?: number };
  url: string;
  steps: number[];
  /** Verified owner from `calibrateScrollDriver` on the main page. */
  driver: ScrollDriverEvidence | null;
  screenshotsDirAbs: string;
  timeoutMs: number;
  /** Per-page setup identical to the main page (consent, loader wait). */
  prepare?: (page: Page) => Promise<void>;
  /** STAGE114 Wave 5: pembersihan ulang tepat sebelum freezePage (menangkap dialog
   *  consent yang baru muncul terlambat pasca-preloader/timer setelah `prepare`). */
  beforeFreeze?: (page: Page) => Promise<void>;
  /** Opsi prune untuk sampling kotak elemen per stop (kanal layout expand). */
  pruneOptions?: Record<string, unknown>;
  /** Rekam kotak semua elemen jembatan per stop (layout expand scroll-jack). */
  boxSampling?: boolean;
  /** STAGE126: selector path DOM per id prune halaman utama — kotak elemen yang sama diukur di lengan pada s=0 (paritas lengan). */
  paritySelectors?: Record<string, string>;
  /** Similarity of two PNG frames in [0,1]; 1 = identical. The optional
   *  third argument lists viewport rects whose pixels are KNOWN-AMBIENT
   *  (mis. `<video>` loop di fold awal) dan harus dikecualikan dari
   *  pengukuran stabilitas — konten statis di sekitarnya yang dinilai. */
  similarity: (a: Buffer, b: Buffer, maskRects?: Array<[number, number, number, number]>) => Promise<number>;
  /** Hard cap per stop for the stability loop. */
  stabilityDeadlineMs?: number;
  /** STAGE98: diagnostic hook — dipanggil saat bounded hydration pass aktif (opsional, non-breaking). */
  onParityPass?: (info: { progress: number; maxBefore: number; maxAfter: number; expectRange?: number }) => void;
  /** How long to keep retrying a jump whose offset snaps back. */
  stickDeadlineMs?: number;
  /**
   * Max concurrent fresh loads AFTER s=0. Default = all remaining stops.
   * s=0 always runs first so the ambient stability floor is measured before
   * later stops wait against it.
   */
  parallel?: number;
  /**
   * STAGE114A: bila true, stop yang tidak stabil karena kanvas WebGL di-render
   * dari Web Worker (OffscreenCanvas) diklasifikasikan `worker-canvas` (sejajar
   * ambient — vacuous jujur), bukan `unstable` (unverified ambigu). Dipasok
   * probe dari deteksi init-script; default false = perilaku lama.
   */
  workerCanvasDetected?: boolean;
}

/**
 * Reference frames as a function of (url, progress) ONLY.
 *
 * Frames taken mid-sweep on the main page inherit everything the probe did
 * before (pre-sweep, calibration, dense scan): on madebyigor the WebGL scene
 * needs 16–25 s to recover after a sweep, so the "s=0" frame showed the work
 * gallery over the hero. Here every stop gets a fresh load, at most ONE jump
 * from the top, and is captured only once consecutive frames stop changing
 * beyond the page's own ambient motion (measured at s=0, where no stimulus is
 * applied at all).
 *
 * Parallelism: s=0 always runs alone (ambient floor). Remaining stops load in
 * parallel contexts — wall-clock ≈ slowest stop, each still an isolated load.
 */
export interface SettledGeometryOptions {
  steps: number[];
  scrollOwner: ScrollOwner;
  /** Jeda antar waypoint & poll offset (ms). */
  settleMs: number;
}

/**
 * Lengan geometri SETTLE: di setiap stop, datang lewat waypoint (rezim sama
 * dengan frame referensi — lompatan penuh memicu jalur `fastScrollEnd` situs
 * yang tidak pernah dilihat pengguna yang berhenti), tunggu offset bertahan,
 * lalu beri masa tenam animasi waktu (scrub 0.8, lerp marquee) sebelum kotak
 * setiap elemen ter-jembatan dibaca. Sampel dense mencatat posisi mid-flight;
 * kotak inilah yang dilihat pengguna saat berhenti — dan yang dipakai scorer.
 */
export async function captureSettledGeometry(
  page: Page,
  options: SettledGeometryOptions,
): Promise<SettledGeometrySample[]> {
  await page.evaluate('globalThis.__name ||= (f) => f').catch(() => undefined);
  // STAGE94: reset inner scrollable containers before starting settled-geometry pass
  // so leftover scrollTop from prior dense sweeps does not skew s=0 measurements.
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
      if (el === document.documentElement || el === document.body) continue;
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        const cs = getComputedStyle(el);
        if (/(auto|scroll|overlay)/.test(`${cs.overflowY} ${cs.overflowX}`)) {
          el.scrollTop = 0;
          el.scrollLeft = 0;
        }
      }
    }
  }).catch(() => undefined);
  const steps = [...options.steps].sort((a, b) => a - b);
  const samples: SettledGeometrySample[] = [];
  for (const progress of steps) {
    // STAGE126: menuju stop dengan protokol kedatangan (langkah ≤400px) — dua
    // waypoint (0.35/0.7) adalah lompatan ribuan px yang bisa meninggalkan mesin
    // keadaan scroll situs di fase basi sebelum kotak dibaca.
    await arriveAtScrollProgress(page, progress, options.scrollOwner);
    await page.waitForTimeout(500);
    // Offset wajib BERTAHAN (dua bacaan sama) — halaman yang menahan scroll
    // (intro snap) tidak boleh direkam pada offset semu.
    const stickDeadline = Date.now() + 8000;
    let last = Number.NaN;
    for (;;) {
      const offset = await readScrollOffset(page, options.scrollOwner);
      if (offset === last) break;
      last = offset;
      if (Date.now() > stickDeadline) break;
      await page.waitForTimeout(options.settleMs);
    }
    // Masa tenam animasi waktu: scrub 0.8 butuh ~1 dtk setelah scroll terakhir.
    await page.waitForTimeout(2200);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    const readBoxes = await page.evaluate(() => {
      const bridge = (window as unknown as { __PROBE__?: ProbeBridge }).__PROBE__;
      const out: Record<string, { layout: [number, number, number, number]; rendered: [number, number, number, number]; clip?: string }> = {};
      if (!bridge?.elements || !bridge?.elementIds) return out;
      const retainedSet = new Set<Element>(bridge.elements);
      for (let index = 0; index < bridge.elements.length; index += 1) {
        const el = bridge.elements[index];
        const id = bridge.elementIds[index];
        if (!el || !id || !el.isConnected) continue;
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        let effClip: string | undefined = cs.clipPath && cs.clipPath !== 'none' ? cs.clipPath : undefined;
        if (!effClip) {
          let anc = el.parentElement;
          while (anc && anc !== document.body && !retainedSet.has(anc)) {
            try {
              const acs = getComputedStyle(anc);
              if (acs.clipPath && acs.clipPath !== 'none') {
                const ar = anc.getBoundingClientRect();
                if (
                  Math.abs(ar.left - rect.left) <= 8 &&
                  Math.abs(ar.top - rect.top) <= 8 &&
                  Math.abs(ar.width - rect.width) <= 8 &&
                  Math.abs(ar.height - rect.height) <= 8
                ) {
                  effClip = acs.clipPath;
                  break;
                }
              }
            } catch {
              /* abaikan */
            }
            anc = anc.parentElement;
          }
        }
        out[id] = {
          layout: [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight],
          rendered: [
            Math.round(rect.x * 10) / 10,
            Math.round(rect.y * 10) / 10,
            Math.round(rect.width * 10) / 10,
            Math.round(rect.height * 10) / 10,
          ],
          ...(effClip ? { clip: effClip } : {}),
        };
      }
      return out;
    });
    const scrollY = await readScrollOffset(page, options.scrollOwner);
    samples.push({ progress, scrollY, boxes: readBoxes });
  }
  await arriveAtScrollProgress(page, 0, options.scrollOwner);
  return samples;
}

/**
 * STAGE95: wait for fullscreen fixed splash/preloader overlays (common on Awwwards /
 * GSAP studio sites) to finish animating out before scrolling or freezing rAF/timers.
 * Returns immediately (~1ms) on pages without an opaque fullscreen fixed overlay.
 */
export async function waitForSplashPreloader(page: Page, maxWaitMs = 6000, expectedScrollRange?: number): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const hasSplash = await page
      .evaluate((expectedRange) => {
        const vw = window.innerWidth || 1;
        const vh = window.innerHeight || 1;
        const scrollH = Math.max(
          document.documentElement?.scrollHeight ?? 0,
          document.body?.scrollHeight ?? 0,
        );
        // Only guard scrollable documents; single-screen fullscreen apps have no scroll range.
        // STAGE103: jangan early-exit bila main sweep sudah membuktikan halaman scrollable
        // (expectedRange > vh*0.2) namun body kini masih terkunci 100vh oleh preloader.
        if (scrollH <= vh * 1.2 && !(expectedRange !== undefined && expectedRange > vh * 0.2)) return false;
        const parseAlpha = (bg: string): number => {
          if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return 0;
          const m = /rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/i.exec(bg);
          return m ? Number.parseFloat(m[1]!) : 1;
        };
        const coversViewport = (r: DOMRect): boolean =>
          r.width >= vw * 0.9 &&
          r.height >= vh * 0.9 &&
          r.left < vw * 0.1 &&
          r.right > vw * 0.9 &&
          r.top < vh * 0.1 &&
          r.bottom > vh * 0.9;
        const isOpaqueSurface = (el: Element, cs: CSSStyleDeclaration): boolean => {
          if (parseAlpha(cs.backgroundColor) >= 0.85) return true;
          if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
          for (const child of Array.from(el.querySelectorAll<HTMLElement>('*'))) {
            const ccs = getComputedStyle(child);
            if (ccs.display === 'none' || ccs.visibility === 'hidden') continue;
            const cop = Number.parseFloat(ccs.opacity || '1');
            if (!Number.isFinite(cop) || cop <= 0.05) continue;
            if (parseAlpha(ccs.backgroundColor) < 0.85 && (!ccs.backgroundImage || ccs.backgroundImage === 'none')) continue;
            if (coversViewport(child.getBoundingClientRect())) return true;
          }
          return false;
        };
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
          const tag = el.tagName;
          if (tag === 'HTML' || tag === 'BODY' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'MAIN' || tag === 'HEADER' || tag === 'NAV' || tag === 'FOOTER') continue;
          const cs = getComputedStyle(el);
          if (cs.position !== 'fixed') continue;
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const opacity = Number.parseFloat(cs.opacity || '1');
          if (!Number.isFinite(opacity) || opacity <= 0.05) continue;
          const zi = Number.parseInt(cs.zIndex || '0', 10);
          // STAGE103: banyak situs memakai skala z-index kecil (2..10) untuk preloader;
          // turunkan ambang 50 -> 5 (tetap kecualikan background layer zi <= 1 di atas).
          if (!Number.isFinite(zi) || zi < 5) continue;
          if (!coversViewport(el.getBoundingClientRect())) continue;
          // Exclude consent dialogs / navigation overlays containing multiple interactive controls.
          const interactive = el.querySelectorAll('a[href], button, input, select, textarea').length;
          if (interactive >= 3) continue;
          if (!isOpaqueSurface(el, cs)) continue;
          return true;
        }
        return false;
      }, expectedScrollRange)
      .catch(() => false);
    if (!hasSplash) return;
    await page.waitForTimeout(250);
  }
}

/**
 * STAGE96: wait for lazy-loaded viewport images (`loading="lazy"`, Next.js `<Image>`,
 * IntersectionObserver reveals) to finish fetching and decoding after scrolling to a
 * stop on a clean load, before freezing rAF/timers. Returns in ~1ms when already loaded.
 */
export async function waitForViewportImages(page: Page, maxWaitMs = 5000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  let waited = false;
  while (Date.now() < deadline) {
    const pending = await page
      .evaluate(() => {
        const vw = window.innerWidth || 1;
        const vh = window.innerHeight || 1;
        let count = 0;
        for (const img of Array.from(document.images)) {
          const src = img.currentSrc || img.getAttribute('src') || img.getAttribute('srcset') || '';
          if (!src) continue;
          const r = img.getBoundingClientRect();
          if (r.width < 8 || r.height < 8) continue;
          if (r.bottom < -200 || r.top > vh + 200 || r.right < -200 || r.left > vw + 200) continue;
          if (!img.complete) count += 1;
        }
        return count;
      })
      .catch(() => 0);
    if (pending === 0) break;
    waited = true;
    await page.waitForTimeout(250);
  }
  if (waited) {
    await page
      .evaluate(async () => {
        const vh = window.innerHeight || 1;
        const vw = window.innerWidth || 1;
        const visible = Array.from(document.images).filter((img) => {
          const r = img.getBoundingClientRect();
          return (
            r.width >= 8 &&
            r.height >= 8 &&
            r.bottom >= 0 &&
            r.top <= vh &&
            r.right >= 0 &&
            r.left <= vw &&
            img.complete &&
            img.naturalWidth > 0
          );
        });
        await Promise.allSettled(visible.map((img) => img.decode().catch(() => undefined)));
      })
      .catch(() => undefined);
    await page.waitForTimeout(450);
  }
}

export async function captureSettledFrames(
  context: BrowserContext,
  options: SettledFrameOptions,
): Promise<{
  frames: ReferenceFrameEvidence[];
  boxSamples: Array<{
    progress: number;
    scrollY: number;
    boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }>;
    parityBoxes?: Record<string, { x: number; y: number; w: number; h: number }>;
    lazyHeightParity?: LazyHeightParityInfo;
  }>;
}> {
  const deadlineMs = options.stabilityDeadlineMs ?? 20000;
  const readyAfterNav = options.driver?.readySinceNavigationMs ?? 0;
  const steps = [...options.steps].sort((a, b) => a - b);
  let threshold = 0.995;

  type BoxSampleEntry = {
    progress: number;
    scrollY: number;
    boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }>;
    parityBoxes?: Record<string, { x: number; y: number; w: number; h: number }>;
    lazyHeightParity?: LazyHeightParityInfo;
  };

  const captureOne = async (
    progress: number,
    stabilityThreshold: number,
  ): Promise<{ evidence: ReferenceFrameEvidence; ambientFloor?: number; boxSample?: BoxSampleEntry }> => {
    const hasParitySelectors = Boolean(options.paritySelectors && Object.keys(options.paritySelectors).length > 0);
    const page = await context.newPage();
    try {
      const navStart = Date.now();
      const response = await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs });
      const httpFailure = describeHttpFailure(response?.status());
      if (httpFailure) throw new Error(`${httpFailure} on fresh load — not the probed document`);
      await page.waitForLoadState('load').catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
      await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
      if (options.prepare) await options.prepare(page);
      if (options.boxSampling && options.pruneOptions && !hasParitySelectors) {
        await page.evaluate(installDomPruner).catch(() => undefined);
        await page
          .evaluate((opts) => (window as unknown as { __PROBE__: { prune(o: Record<string, unknown>): unknown } }).__PROBE__.prune(opts), options.pruneOptions)
          .catch(() => undefined);
      }
      await page.waitForTimeout(Math.max(0, readyAfterNav + 1000 - (Date.now() - navStart)));
      // STAGE95: wait for fullscreen fixed splash/preloader overlays to clear
      // before scrolling (releases scroll-lock and prevents freezing splash screens).
      // STAGE103: teruskan expect.scrollRange agar preloader yang mengunci
      // scrollHeight=100vh tetap ditunggu (halaman terbukti scrollable dari sweep).
      await waitForSplashPreloader(page, 6000, options.expect?.scrollRange);

      const selector = options.driver?.driver === 'container' ? options.driver.selector : null;
      // STAGE107: transform-scroll driver — lompatan & pembacaan offset via translate elemen.
      const tOwner = options.driver?.driver === 'transform' && options.driver.transform
        ? ownerFromEvidence(options.driver)
        : null;
      const tRange = tOwner?.transform ? Math.abs(tOwner.transform.end - tOwner.transform.start) : 0;
      // STAGE112B: pemilik gulir horizontal — lompatan & offset via scrollLeft/scrollX
      // (offset virtual positif 0 → rentang, semantik window.scrollY).
      const xOwner = options.driver && isHorizontalOwner(options.driver) ? ownerFromEvidence(options.driver) : null;
      const xRange = xOwner ? await readScrollMax(page, xOwner) : 0;
      if (options.expect) {
        const actual = tOwner
          ? { title: await page.title(), scrollRange: tRange }
          : xOwner
            ? { title: await page.title(), scrollRange: xRange }
            : await page.evaluate((sel) => {
              const el = sel ? document.querySelector<HTMLElement>(sel) : null;
              return {
                title: document.title,
                scrollRange: el
                  ? Math.max(0, el.scrollHeight - el.clientHeight)
                  : Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
              };
            }, selector);
        const mismatch = describeDocumentMismatch(options.expect, actual);
        if (mismatch) throw new Error(mismatch);
      }

      const jumpToFraction = (fraction: number) =>
        tOwner
          ? jumpToScrollProgress(page, fraction, tOwner)
          : page.evaluate(
              ({ sel, p }) => {
                const el = sel ? document.querySelector<HTMLElement>(sel) : null;
                const max = el
                  ? Math.max(0, el.scrollHeight - el.clientHeight)
                  : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
                const target = Math.round(max * p);
                if (el) {
                  el.style.setProperty('scroll-behavior', 'auto', 'important');
                  el.scrollTop = target;
                } else {
                  window.scrollTo({ left: 0, top: target, behavior: 'instant' as ScrollBehavior });
                }
              },
              { sel: selector, p: fraction },
            );
      const readVerticalMax = () =>
        page.evaluate((sel) => {
          const el = sel ? document.querySelector<HTMLElement>(sel) : null;
          return el
            ? Math.max(0, el.scrollHeight - el.clientHeight)
            : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        }, selector);
      const readVerticalDoc = () =>
        page.evaluate((sel) => {
          const el = sel ? document.querySelector<HTMLElement>(sel) : null;
          return {
            docH: el ? el.scrollHeight : document.documentElement.scrollHeight,
            vh: el ? el.clientHeight : window.innerHeight,
          };
        }, selector);
      const runLazyHeightParityPass = async (
        tag: string,
      ): Promise<{ maxBefore: number; maxAfter: number; expectRange: number } | null> => {
        const doc0 = await readVerticalDoc().catch(() => ({ docH: 0, vh: 900 }));
        const expectRange = options.expect?.scrollRange;
        const longDoc = doc0.docH > doc0.vh * 3;
        const max0 = await readVerticalMax().catch(() => 0);
        const drift = expectRange !== undefined ? Math.abs(max0 - expectRange) : 0;
        if (tOwner || xOwner || !longDoc || expectRange === undefined || expectRange <= doc0.vh * 3 || drift <= 40) {
          return null;
        }
        // Eager-image parity (sama seperti preSweepScrollDom) + 1 bounded
        // hydration pass agar tinggi lazy di seluruh dokumen mengembang sama
        // seperti main sweep.
        await page
          .evaluate(() => {
            for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img'))) {
              if (img.loading === 'lazy') img.loading = 'eager';
            }
            const w = window as unknown as { __stage98Parity?: number };
            w.__stage98Parity = (w.__stage98Parity ?? 0) + 1;
          })
          .catch(() => undefined);
        for (let stop = 0.1; stop <= 1.0001; stop = Math.round((stop + 0.1) * 10) / 10) {
          await jumpToFraction(stop);
          await page.waitForTimeout(250);
          await waitForViewportImages(page, 1500);
        }
        // STAGE126: turun kembali per 0.1 — satu lompatan 1.0 → 0 meninggalkan
        // keadaan scroll situs basi sebelum frame/kotak diukur.
        for (let stop = 0.9; stop >= 0.0999; stop = Math.round((stop - 0.1) * 10) / 10) {
          await jumpToFraction(stop);
          await page.waitForTimeout(80);
        }
        await jumpToFraction(0);
        await page.waitForTimeout(250);
        let prev = await readVerticalMax().catch(() => max0);
        let stableReads = 0;
        const stabDeadline = Date.now() + 2500;
        while (Date.now() < stabDeadline && stableReads < 3) {
          await page.waitForTimeout(300);
          const cur = await readVerticalMax().catch(() => prev);
          stableReads = Math.abs(cur - prev) <= 20 ? stableReads + 1 : 0;
          prev = cur;
        }
        const maxAfter = await readVerticalMax().catch(() => 0);
        console.log(`[stage98] parity pass stop=${progress}${tag} maxBefore=${max0} maxAfter=${maxAfter} expectRange=${expectRange}`);
        options.onParityPass?.({ progress, maxBefore: max0, maxAfter, expectRange });
        return { maxBefore: max0, maxAfter, expectRange };
      };

      let offsetY = 0;
      let note: string | undefined;
      let offsetAdjusted: { target: number; actual: number } | undefined;
      if (progress > 0 && xOwner) {
        // STAGE112B: waypoint progresif (rezim sama dengan pemilik vertikal) lalu
        // lompatan tunggal ke stop; offset wajib BERTAHAN.
        const frameViewport = page.viewportSize() ?? { width: 1440, height: 900 };
        const xMax = await readScrollMax(page, xOwner);
        const targetDist = xMax * progress;
        // STAGE126: lengan referensi tetap memakai hop progresif kasar (≤2,5×vh) untuk
        // mendekati stop dari muatan segar. Protokol kedatangan (langkah ≤400px) hanya
        // untuk gerak MUNDUR/riwayat-dependent di halaman utama: di lengan, langkah
        // halus memicu hidrasi lazy banyak section bersamaan dan SPA runtuh ("This page
        // couldn't load" — switchblade stop 0.75/1.0 pada 2/2 run), sedangkan hop kasar
        // dari muatan segar tidak pernah meninggalkan keadaan basi (terukur).
        const waypoints =
          targetDist > frameViewport.height * 3
            ? (() => {
                const nSteps = Math.min(12, Math.max(3, Math.ceil(targetDist / (frameViewport.height * 2.5))));
                return Array.from({ length: nSteps - 1 }, (_, i) => (i + 1) / nSteps);
              })()
            : [0.35, 0.7];
        const waypointWaitMs = waypoints.length > 2 ? 180 : 300;
        const xStickDeadline = Date.now() + (options.stickDeadlineMs ?? 10000);
        let target = 0;
        for (let attempt = 0; ; attempt += 1) {
          const hopList = attempt === 0 ? waypoints : [0.35, 0.7];
          for (const waypoint of hopList) {
            await jumpToScrollProgress(page, progress * waypoint, xOwner);
            await page.waitForTimeout(attempt === 0 ? waypointWaitMs : 300);
          }
          const jumped = await jumpToScrollProgress(page, progress, xOwner);
          target = jumped.y;
          await page.waitForTimeout(500);
          offsetY = await readScrollOffset(page, xOwner);
          if (Math.abs(offsetY - target) <= 4 || Date.now() > xStickDeadline) break;
        }
        if (Math.abs(offsetY - target) > 4) {
          const maxNow = await readScrollMax(page, xOwner);
          const atEnd = offsetY >= maxNow - 4;
          note = atEnd
            ? `offset adjusted to actual document end (target ${target}, actual ${offsetY})`
            : `offset did not stick (target ${target}, actual ${offsetY})`;
          if (atEnd) offsetAdjusted = { target, actual: offsetY };
        }
      } else if (progress > 0) {
        const jump = () =>
          tOwner
            ? jumpToScrollProgress(page, progress, tOwner)
            : page.evaluate(
                ({ sel, p }) => {
                  const el = sel ? document.querySelector<HTMLElement>(sel) : null;
                  if (sel && !el) return { target: Number.NaN, actual: Number.NaN };
                  const max = el
                    ? Math.max(0, el.scrollHeight - el.clientHeight)
                    : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
                  const target = Math.round(max * p);
                  if (el) {
                    el.style.setProperty('scroll-behavior', 'auto', 'important');
                    el.scrollTop = target;
                  } else {
                    window.scrollTo({ left: 0, top: target, behavior: 'instant' as ScrollBehavior });
                  }
                  return { target, actual: Math.round(el ? el.scrollTop : window.scrollY) };
                },
                { sel: selector, p: progress },
              );
        const read = () =>
          tOwner
            ? readScrollOffset(page, tOwner)
            : page.evaluate((sel) => {
                const el = sel ? document.querySelector<HTMLElement>(sel) : null;
                return Math.round(el ? el.scrollTop : window.scrollY);
              }, selector);
        const jumpTo = jumpToFraction;
        // STAGE98 (kontrak beku docs/STAGE98_LAZY_HEIGHT_PARITY.md §2.1): lazy
        // scroll-height parity antara clean-load arm dan main sweep. Guard ketat —
        // tanpa drift tinggi, perilaku 100% identik (nol overhead, situs stabil aman).
        await runLazyHeightParityPass('');
        const stickDeadline = Date.now() + (options.stickDeadlineMs ?? 10000);
        let target = 0;
        // STAGE94: on tall pages (> 3 viewports to target), step progressively in
        // <= 2.5×vh increments (up to 12 waypoints) so IntersectionObserver /
        // scrollama / lazy chart steps hydrate cleanly on the clean-load arm.
        const initialSpan = tOwner
          ? { targetDist: tRange * progress, vh: Math.max(300, page.viewportSize()?.height ?? 900) }
          : await page
              .evaluate(
                ({ sel, p }) => {
                  const el = sel ? document.querySelector<HTMLElement>(sel) : null;
                  const max = el
                    ? Math.max(0, el.scrollHeight - el.clientHeight)
                    : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
                  const vh = el ? el.clientHeight : window.innerHeight;
                  return { targetDist: max * p, vh: Math.max(300, vh) };
                },
                { sel: selector, p: progress },
              )
              .catch(() => ({ targetDist: 0, vh: 900 }));
        const waypoints =
          initialSpan.targetDist > initialSpan.vh * 3
            ? (() => {
                const nSteps = Math.min(12, Math.max(3, Math.ceil(initialSpan.targetDist / (initialSpan.vh * 2.5))));
                return Array.from({ length: nSteps - 1 }, (_, i) => (i + 1) / nSteps);
              })()
            : [0.35, 0.7];
        const waypointWaitMs = waypoints.length > 2 ? 180 : 300;

        for (let attempt = 0; ; attempt += 1) {
          const hopList = attempt === 0 ? waypoints : [0.35, 0.7];
          for (const waypoint of hopList) {
            await jumpTo(progress * waypoint);
            await page.waitForTimeout(attempt === 0 ? waypointWaitMs : 300);
          }
          const j0 = await jump();
          target = 'target' in j0 ? j0.target : j0.y;
          await page.waitForTimeout(500);
          // Read-only check: if progressive hydration grew scrollHeight, realign once and wait again.
          if (attempt === 0 && waypoints.length > 2) {
            const hydratedTarget = await page
              .evaluate(
                ({ sel, p }) => {
                  const el = sel ? document.querySelector<HTMLElement>(sel) : null;
                  const max = el
                    ? Math.max(0, el.scrollHeight - el.clientHeight)
                    : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
                  return Math.round(max * p);
                },
                { sel: selector, p: progress },
              )
              .catch(() => target);
            if (Math.abs(hydratedTarget - target) > 20) {
              const j = await jump();
              target = 'target' in j ? j.target : j.y;
              await page.waitForTimeout(500);
            }
          }
          offsetY = await read();
          if (!Number.isFinite(target) || Math.abs(offsetY - target) <= 4 || Date.now() > stickDeadline) break;
        }
        if (!Number.isFinite(target)) note = `scroll owner ${selector} not found on fresh load`;
        else if (Math.abs(offsetY - target) > 4) {
          // R-D sticky-offset: bila offset aktual = maxScroll saat ini
          // (dokumen menyusut pasca-gulir — lazy content), frame JUDUL yang
          // ada di posisi aktual; adili di posisi aktual, catat jujur.
          const maxNow = await page.evaluate((sel) => {
            const el = sel ? document.querySelector<HTMLElement>(sel) : null;
            return Math.round(el ? el.scrollTop : 0) + Math.max(0,
              (el ? el.scrollHeight - el.clientHeight : document.documentElement.scrollHeight - window.innerHeight) -
              (el ? el.scrollTop : window.scrollY));
          }, selector).catch(() => Number.NaN);
          const atEnd = Number.isFinite(maxNow) && offsetY >= maxNow - 4;
          note = atEnd
            ? `offset adjusted to actual document end (target ${target}, actual ${offsetY})`
            : `offset did not stick (target ${target}, actual ${offsetY})`;
          if (atEnd) offsetAdjusted = { target, actual: offsetY };
        }
      }

      // STAGE126: dokumen RUNTUH setelah kedatangan? Halaman error SPA ("This page
      // couldn't load") mengganti dokumen setelah scroll — terukur pada switchblade
      // @0.75: offset 0, rentang gulir 13400 → 0, tetapi frame "stabil" (halaman
      // error memang diam) dan lolos sebagai referensi → visual:0.75 gagal karena
      // diadili terhadap halaman error. Deteksi: rentang gulir kini < 50% rentang
      // yang diharapkan (penyusutan lazy yang sah jauh lebih kecil dari itu).
      let documentCollapsed: ReferenceFrameEvidence['documentCollapsed'] = undefined;
      const expectedRange = options.expect?.scrollRange;
      const viewportHeightNow = page.viewportSize()?.height ?? 900;
      const readRangeNow = () =>
        page
          .evaluate((sel) => {
            const el = sel ? document.querySelector<HTMLElement>(sel) : null;
            return Math.round(el ? Math.max(0, el.scrollHeight - el.clientHeight) : Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
          }, selector)
          .catch(() => Number.NaN);
      if (!xOwner && !tOwner && expectedRange !== undefined && expectedRange > viewportHeightNow * 3) {
        const rangeNow = await readRangeNow();
        if (rangeNow < expectedRange * 0.5) documentCollapsed = { expected: expectedRange, actual: rangeNow, reason: 'scroll-range' };
      }
      // STAGE127: judul dokumen KOSONG setelah kedatangan — ui error bawaan Next.js
      // (<html id="__next_error__">) tidak membawa <title>. Melengkapi aturan rentang
      // (error page yang tidak menyusut >50%, atau ekspektasi rentang yang tidak ada).
      if (!documentCollapsed && options.expect?.title !== undefined && options.expect.title.trim() !== '') {
        const titleNow = (await page.title().catch(() => '')).trim();
        if (titleNow === '') {
          const rangeNow = xOwner || tOwner ? Number.NaN : await readRangeNow();
          documentCollapsed = {
            expected: expectedRange ?? null,
            actual: Number.isFinite(rangeNow) ? rangeNow : 0,
            reason: 'title',
          };
        }
      }

      // Determinisme: majukan jam animasi sintetis ke jadwal stop (fase
      // slideshow/timer situs = f(jam sintetis) — sama di kedua lengan) lalu
      // BEKUKAN halaman — screenshot referensi dan poster kandidat melihat
      // keadaan halaman yang identik (kontrak videoFreeze + determinisme).
      await waitForViewportImages(page, 5000);
      // STAGE110: tunggu juga konten lazy non-img (iframe preview, komponen JS yang
      // fetch saat masuk viewport — clerk: panel showcase kosong di frame referensi karena
      // iframe belum selesai load saat difoto). Bounded: networkidle bisa tidak pernah
      // tercapai pada halaman dengan polling → timeout pendek, lalu lanjut seperti biasa.
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(350);
      await waitForSplashPreloader(page, 4000, options.expect?.scrollRange);
      await pumpUntilSynthetic(page, syntheticTargetMs(progress));
      // STAGE114 Wave 5: jalankan hook pembersihan akhir sebelum freeze (mis.
      // hideConsentResidue ulang untuk banner cookie yang baru disuntik/tampil
      // beberapa detik setelah load/preloader).
      if (options.beforeFreeze) await options.beforeFreeze(page);
      // STAGE94: re-freeze videos AFTER scroll + synthetic pump so autoplay or
      // scroll-triggered video playbacks are locked to the exact same VIDEO_FREEZE_SEC
      // as snapshotDynamicMedia before freezing the page.
      await freezeVideosOnPage(page, VIDEO_FREEZE_SEC);
      await freezePage(page);

      // Region ambient yang diketahui: <video> di fold awal terus berputar
      // (dua26: video orang & kucing) sehingga stabilitas frame mentah
      // berhenti di lantai ambient — konten statis di sekitarnya sudah diam
      // jauh lebih dulu. Stabilitas diukur dengan MENGECUALIKAN bbox video
      // (dimasking pada kedua frame sebelum dibandingkan); screenshot yang
      // disimpan tetap utuh.
      const videoRects = await page
        .evaluate(() => {
          const out: Array<[number, number, number, number]> = [];
          for (const video of Array.from(document.querySelectorAll('video'))) {
            const rect = video.getBoundingClientRect();
            if (rect.width >= 16 && rect.height >= 16) {
              out.push([Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)]);
            }
          }
          return out;
        })
        .catch(() => [] as Array<[number, number, number, number]>);

      const screenshotTimeoutMs = Math.max(45_000, options.timeoutMs);
      let prev = await page.screenshot({ animations: 'allow', timeout: screenshotTimeoutMs });
      const t0 = Date.now();
      const hardDeadlineMs = deadlineMs * 2;
      let streak = 0;
      let last = 0;
      const seen: number[] = [];
      // STAGE114 Wave 4 (S5): ambang 0.995 dan syarat streak >= 3 TIDAK dilonggarkan.
      // Pada halaman WebGL software-rendering berat (sondaven @0.25: ~7 dtk/poll),
      // deadlineMs (20 dtk) bisa habis setelah baru 2 poll padahal halaman sudah diam
      // total (stabilitySeries=[1, 1], streak=2). Mulai t0 setelah tangkapan prev awal
      // dan izinkan streak aktif (streak > 0) menuntaskan poll tersisa hingga streak=3
      // (dibatasi hardDeadlineMs = 2× deadlineMs); bila poll berikutnya < threshold,
      // streak kembali 0 dan loop langsung keluar — halaman bergerak/ambient tidak
      // mendapat tambahan waktu apa pun.
      while (
        Date.now() - t0 < deadlineMs ||
        (streak > 0 && streak < 3 && Date.now() - t0 < hardDeadlineMs)
      ) {
        await page.waitForTimeout(1000);
        const next = await page.screenshot({ animations: 'allow', timeout: screenshotTimeoutMs });
        last = await options.similarity(prev, next, videoRects);
        seen.push(last);
        prev = next;
        streak = last >= stabilityThreshold ? streak + 1 : 0;
        if (streak >= 3) break;
      }
      const stable = streak >= 3;
      // R-D: klasifikasi ambient (frozen: 8 sampel terakhir, amplitudo ≤ 0,01,
      // level ≥ 0,95 — docs/STAGE76_R-D_FRAMES_SETTLED.md §2). Ambient = halaman
      // bergerak terus pada amplitudo rendah (loop): layout stabil, piksel
      // eksak mustahil — dilaporkan vacuous jujur, bukan unverified ambigu.
      let settleClass: 'stable' | 'ambient' | 'unstable' | 'worker-canvas' = stable ? 'stable' : 'unstable';
      let ambientLevel: number | undefined;
      let ambientAmplitude: number | undefined;
      // STAGE114A: kanvas WebGL yang di-render dari Web Worker (OffscreenCanvas)
      // tidak bisa di-freeze dari main thread (terukur: floema elem_21 — 0 draw call
      // di main thread, loop rAF 120/dtk + 8.500 draw/dtk di dalam worker). Bila
      // terdeteksi dan stop tidak pernah stabil, klasifikasikan jujur sebagai
      // `worker-canvas` (sejajar ambient: vacuous), bukan `unstable` (unverified).
      // Ambang 0.995 tidak disentuh; frame tetap direkam apa adanya.
      if (!stable && options.workerCanvasDetected) {
        settleClass = 'worker-canvas';
        // Catat juga pada note apa pun yang sudah ada (mis. ambient floor di s=0).
        note = `${note ? `${note}; ` : ''}unstable via worker-rendered WebGL canvas (OffscreenCanvas worker; not freezable from main thread)`;
      }
      if (!stable && settleClass !== 'worker-canvas' && seen.length >= 8) {
        const tail = seen.slice(-8);
        const amplitude = Math.max(...tail) - Math.min(...tail);
        const level = Math.min(...tail);
        if (amplitude <= 0.01 && level >= 0.95) {
          settleClass = 'ambient';
          ambientLevel = Number(level.toFixed(4));
          ambientAmplitude = Number(amplitude.toFixed(4));
        }
      }
      const ambientMasked = videoRects.length > 0;
      let ambientFloor: number | undefined;
      if (progress === 0 && seen.length >= 3) {
        const resting = seen.slice(-3);
        ambientFloor = Math.min(0.995, Math.min(...resting) - 0.002);
        if (!stable) note = `top frame never reached 0.995 stability; ambient floor ${Math.min(...resting).toFixed(4)} adopted${settleClass === 'worker-canvas' ? '; unstable via worker-rendered WebGL canvas (OffscreenCanvas worker; not freezable from main thread)' : ''}`;
        // Stop 0 dengan floor tinggi otomatis berkelas ambient bila lolos
        // ambang frozen di atas (kasus lume-land: 0.9896, floor 0.9876).
        if (settleClass === 'unstable' && ambientLevel === undefined && Math.min(...resting) >= 0.95) {
          const amplitude = Math.max(...resting) - Math.min(...resting);
          if (amplitude <= 0.01) {
            settleClass = 'ambient';
            ambientLevel = Number(Math.min(...resting).toFixed(4));
            ambientAmplitude = Number(amplitude.toFixed(4));
          }
        }
      }
      const file = path.join(options.screenshotsDirAbs, `step_${stepLabel(progress)}.png`);
      await fs.writeFile(file, prev);
      // Kanal layout expand (scroll-jack): kotak semua elemen jembatan pada
      // halaman beku ini — dok = scrollY + viewport y.
      const measureBoxes = () =>
        page
          .evaluate(({ selectors }) => {
            const out: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }> = {};
            const parity: Record<string, { x: number; y: number; w: number; h: number }> = {};
            const effectiveOpacityOf = (node: Element): string => {
              let op = 1;
              for (let cur: Element | null = node; cur && cur !== document.documentElement; cur = cur.parentElement) {
                const ccs = getComputedStyle(cur);
                if (ccs.display === 'none' || ccs.visibility === 'hidden') return '0';
                const v = parseFloat(ccs.opacity);
                if (!Number.isFinite(v)) return '0';
                op *= v;
                if (op < 0.01) return '0';
              }
              return op >= 0.999 ? '1' : String(Math.round(op * 1000) / 1000);
            };
            // STAGE128C: bila `paritySelectors` tersedia (semua runProbe nyata),
            // ukur `out[id]` langsung lewat selector DOM halaman utama — bukan
            // dari `bridge.elements[index]` hasil prune ulang pada muatan segar
            // (yang tidak menjalankan pre-sweep sehingga overlay opacity:0 menggeser
            // seluruh indeks elem_N dan menimpa opacity elemen tampak menjadi 0).
            if (selectors && Object.keys(selectors).length > 0) {
              for (const [id, selector] of Object.entries(selectors)) {
                let target: Element | null = null;
                try {
                  target = document.querySelector(selector);
                } catch {
                  target = null;
                }
                if (!target || !target.isConnected) continue;
                const box = target.getBoundingClientRect();
                const cs = getComputedStyle(target);
                const effOp = effectiveOpacityOf(target);
                const rect = {
                  x: Math.round((box.x + window.scrollX) * 10) / 10,
                  y: Math.round((box.y + window.scrollY) * 10) / 10,
                  w: Math.round(box.width * 10) / 10,
                  h: Math.round(box.height * 10) / 10,
                };
                parity[id] = rect;
                out[id] = {
                  ...rect,
                  opacity: effOp,
                  ...(cs.display && cs.display !== 'inline' && cs.display !== 'block' ? { display: cs.display } : {}),
                };
              }
              return { boxes: out, parity };
            }
            const bridge = (window as unknown as { __PROBE__?: { elements: Array<HTMLElement | null>; elementIds: Array<string> } }).__PROBE__;
            if (!bridge?.elements || !bridge?.elementIds) return { boxes: out, parity };
            for (let index = 0; index < bridge.elements.length; index += 1) {
              const el = bridge.elements[index];
              const id = bridge.elementIds[index];
              if (!el || !id || !el.isConnected) continue;
              const r = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              const effOp = effectiveOpacityOf(el);
              out[id] = {
                x: Math.round((r.x + window.scrollX) * 10) / 10,
                y: Math.round((r.y + window.scrollY) * 10) / 10,
                w: Math.round(r.width * 10) / 10,
                h: Math.round(r.height * 10) / 10,
                ...(effOp && effOp !== '1' ? { opacity: effOp } : {}),
                ...(cs.display && cs.display !== 'inline' && cs.display !== 'block' ? { display: cs.display } : {}),
              };
            }
            return { boxes: out, parity };
          }, { selectors: options.paritySelectors })
          .then(({ boxes, parity }) => ({ progress, scrollY: Math.round(offsetY), boxes, parityBoxes: parity }))
          .catch(() => undefined);

      let boxSample: BoxSampleEntry | undefined;
      if (options.boxSampling && (hasParitySelectors || options.pruneOptions) && !documentCollapsed) {
        boxSample = await measureBoxes();
        // STAGE128G: pada halaman lazy-mount (mis. iventions.com: +797 node &
        // +1.649px setelah pre-sweep), screenshot s=0 dan kotak tampak di atas
        // lipatan tetap berasal dari muatan segar, lalu SETELAH screenshot s=0
        // tersimpan kita jalankan 1 hydration pass berbatas (guard STAGE98 yang
        // sama — nol overhead pada situs stabil) untuk menyinkronkan kotak
        // lazy-mounted & off-screen agar armParity dan expandedLayout[s=0] tidak
        // mencatat ratusan unmatched / drift -1649px semu.
        if (progress === 0 && boxSample && hasParitySelectors && !tOwner && !xOwner && options.expect?.scrollRange !== undefined) {
          const doc0 = await readVerticalDoc().catch(() => ({ docH: 0, vh: 900 }));
          const max0 = await readVerticalMax().catch(() => 0);
          const expectRange = options.expect.scrollRange;
          const drift = Math.abs(max0 - expectRange);
          if (doc0.docH > doc0.vh * 3 && expectRange > doc0.vh * 3 && drift > 40) {
            await unfreezePage(page).catch(() => undefined);
            const passInfo = await runLazyHeightParityPass(' (post-screenshot lazy-mount sync)');
            if (passInfo && !(passInfo.maxAfter < 100 && passInfo.expectRange > 500)) {
              await page
                .evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
                .catch(() => undefined);
              const hydratedSample = await measureBoxes();
              if (hydratedSample?.parityBoxes && boxSample.parityBoxes) {
                const vp = page.viewportSize() ?? { width: 1440, height: 900 };
                const cleanMatched = Object.keys(boxSample.parityBoxes).length;
                const mergedParity = mergeLazyZeroParityBoxes(boxSample.parityBoxes, hydratedSample.parityBoxes, vp);
                const mergedBoxes = mergeLazyZeroParityBoxes(boxSample.boxes, hydratedSample.boxes, vp);
                boxSample = {
                  ...boxSample,
                  boxes: mergedBoxes,
                  parityBoxes: mergedParity,
                  lazyHeightParity: {
                    scrollRangeBefore: passInfo.maxBefore,
                    scrollRangeAfter: passInfo.maxAfter,
                    expectRange: passInfo.expectRange,
                    cleanMatched,
                    hydratedMatched: Object.keys(mergedParity).length,
                  },
                };
              }
            }
          }
        }
      }
      return {
        boxSample,
        evidence: {
          progress,
          source: 'settled-arm',
          offsetY,
          stable: stable && !note?.includes('did not stick') && !note?.includes('not found') && !documentCollapsed,
          settleClass: documentCollapsed ? ('unstable' as const) : settleClass,
          waitedMs: Date.now() - t0,
          lastStability: Number(last.toFixed(4)),
          threshold: Number((progress === 0 ? 0.995 : stabilityThreshold).toFixed(4)),
          ...(ambientLevel !== undefined ? { ambientLevel } : {}),
          ...(ambientAmplitude !== undefined ? { ambientAmplitude } : {}),
          ...(seen.length > 0 ? { stabilitySeries: seen.map((value) => Number(value.toFixed(4))) } : {}),
          ...(offsetAdjusted ? { offsetAdjusted } : {}),
          ...(documentCollapsed ? { documentCollapsed } : {}),
          ...(ambientMasked ? { note: `stability excludes ${videoRects.length} ambient video region(s)` } : {}),
          ...(note ? { note } : {}),
          ...(documentCollapsed
            ? {
                note:
                  documentCollapsed.reason === 'title'
                    ? `document collapsed after arrival (document title "" vs probed "${(options.expect?.title ?? '').slice(0, 60)}") — bukan halaman yang diharapkan`
                    : `document collapsed after arrival (scroll range ${documentCollapsed.expected} → ${documentCollapsed.actual}) — bukan halaman yang diharapkan`,
              }
            : {}),
        },
        ambientFloor,
      };
    } catch (error) {
      return {
        evidence: {
          progress,
          source: 'sweep',
          offsetY: 0,
          stable: false,
          waitedMs: 0,
          lastStability: 0,
          threshold: stabilityThreshold,
          note: `settled-arm failed: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`,
        },
      };
    } finally {
      await page.close().catch(() => undefined);
    }
  };

  const evidence: ReferenceFrameEvidence[] = [];
  const hasZero = steps.some((step) => step === 0);
  const rest = steps.filter((step) => step !== 0);

  const boxSamples: BoxSampleEntry[] = [];
  // STAGE126: dokumen runtuh (halaman error) → satu percobaan ulang dengan muatan
  // segar; bila tetap runtuh, frame ditandai tidak stabil (stop = vacuous).
  const captureGuarded = async (progress: number, localThreshold: number): Promise<Awaited<ReturnType<typeof captureOne>>> => {
    let item = await captureOne(progress, localThreshold);
    if (item.evidence.documentCollapsed) {
      console.log(`[probe] reference frame ${progress}: document collapsed after arrival — retrying once on a fresh load`);
      item = await captureOne(progress, localThreshold);
      if (item.evidence.documentCollapsed) console.log(`[probe] reference frame ${progress}: still collapsed after retry — marked unstable`);
    }
    return item;
  };

  if (hasZero) {
    const zero = await captureGuarded(0, 0.995);
    evidence.push(zero.evidence);
    if (zero.ambientFloor !== undefined) threshold = zero.ambientFloor;
    if (zero.boxSample) boxSamples.push(zero.boxSample);
  }

  const concurrency = Math.max(1, Math.min(options.parallel ?? 2, rest.length || 1));
  for (let index = 0; index < rest.length; index += concurrency) {
    const batch = rest.slice(index, index + concurrency);
    const captured = await Promise.all(batch.map((progress) => captureGuarded(progress, threshold)));
    for (const item of captured) {
      evidence.push(item.evidence);
      if (item.boxSample) boxSamples.push(item.boxSample);
    }
  }

  return { frames: evidence.sort((a, b) => a.progress - b.progress), boxSamples };
}

