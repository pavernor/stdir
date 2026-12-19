import { createHash } from 'node:crypto';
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
import { extractWebglAndBundleIntelligence, preSweepScrollDom } from './webgl-intelligence.js';
import { jumpToScrollProgress, ownerFromEvidence, readScrollMax, readScrollOffset, waitForBoxesStable, WINDOW_OWNER, type ScrollOwner } from './scroll-owner.js';
import { validateProbeTrace } from './trace-contract.js';
import { classifyArmParityExclusions, computeArmParity, describeArmParity, describeArmParityExclusions } from './arm-parity.js';
import { captureBandFrames, freezePage, freezeVideosOnPage, pumpFrames, pumpUntilSynthetic, syntheticTargetMs, unfreezePage, VIDEO_FREEZE_SEC } from './determinism.js';
import { PROBE_INIT_SCRIPT } from './init-script.js';
import { captureDeepWebgl, mergeDeepIntoWebglIntelligence, summarizeDeepWebgl } from './webgl-deep.js';
import {
  PageIntegrityError,
  assessPageIntegrity,
  describePageIntegrityFailure,
  readPageIntegrity,
  type PageIntegrityFailureEvidence,
} from './page-integrity.js';
import {
  captureFontDescriptors,
  clickCarouselCandidate,
  detectRenderingParadigmWithEvidence,
  dismissConsent,
  hideConsentResidue,
  mergeParadigmSignals,
} from './consent-and-fonts.js';
import {
  CANVAS_SCENE_LUMA_DELTA,
  CANVAS_TRANSPARENT_ALPHA,
  CANVAS_UNIFORM_STD,
  canvasIntersectsViewport,
  isCanvasFrameUnrendered,
  isCanvasSceneChange,
  pngStatsInPage,
  snapshotDynamicMedia,
  waitForCanvasSettle,
  type CanvasSettleResult,
  type PngPixelStats,
} from './dynamic-media-snapshot.js';
import {
  FLOW_CONTRA_MIN_PX,
  FLOW_CONTRA_RATIO,
  matrixChanged,
  PIN_ANCHOR_EPS_PX,
  plateauBoundaryIndexes,
  toCompactElement,
  type AnchorEvidenceSpans,
} from './compact-builder.js';
import type {
  CompactElement,
  ProbeBridge,
  ProbeConfig,
  ProbeOutput,
  ProbeRunResult,
  RenderingParadigm,
  SettledGeometrySample,
  PageIntegrityBaseline,
  PageIntegrityReport,
} from './types.js';

// Re-export modular probe helpers to preserve 100% backwards-compatibility.
export {
  CANVAS_SCENE_LUMA_DELTA,
  CANVAS_TRANSPARENT_ALPHA,
  CANVAS_UNIFORM_STD,
  canvasIntersectsViewport,
  FLOW_CONTRA_MIN_PX,
  FLOW_CONTRA_RATIO,
  hideConsentResidue,
  isCanvasFrameUnrendered,
  isCanvasSceneChange,
  matrixChanged,
  PIN_ANCHOR_EPS_PX,
  plateauBoundaryIndexes,
  pngStatsInPage,
  snapshotDynamicMedia,
  toCompactElement,
  waitForCanvasSettle,
};
export type { AnchorEvidenceSpans, CanvasSettleResult, PngPixelStats };

export const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
export const DEFAULT_STEPS = [0, 0.25, 0.5, 0.75, 1];
export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_TEXT_LENGTH = 120;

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

/**
 * STAGE128B: Anggaran elemen adaptif sadar panjang dokumen + jumlah seksi utama
 * ketika pemanggil memakai `--max-elements auto` (`<= 0`). Halaman pendek/sedang
 * (≤ 7 viewport & ≤ 6 seksi) tetap di lantai 200; halaman panjang (mis. 16.664px,
 * 11 seksi) diskalakan hingga batas aman 600.
 */
export function computeAdaptiveMaxElements(
  docHeightPx: number,
  viewportHeightPx: number,
  sectionCount = 0,
): number {
  const vh = Math.max(1, Number.isFinite(viewportHeightPx) ? viewportHeightPx : 900);
  const docH = Math.max(vh, Number.isFinite(docHeightPx) ? docHeightPx : vh);
  const viewports = docH / vh;
  const sections = Math.max(0, Number.isFinite(sectionCount) ? sectionCount : 0);
  const byHeight = Math.round(viewports * 28);
  const bySections = Math.round(sections * 32);
  return Math.min(600, Math.max(200, byHeight, bySections));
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
    maxDenseSamples: partial.maxDenseSamples ?? 0, // STAGE128F: 0 = auto (skala 200..360 sesuai maxScroll/vh); >0 = batas eksplisit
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
    deepWebgl: partial.deepWebgl ?? false,
  };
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
  const launchArgs = config.showScrollbars ? gpuArgs : ['--hide-scrollbars', ...gpuArgs];
  const ignoreArgs = config.showScrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {};
  let browser: Browser;
  try {
    browser = await chromium.launch({
      headless: config.headless,
      channel: config.channel ?? undefined,
      args: launchArgs,
      ...ignoreArgs,
    });
  } catch (error) {
    if (!config.channel) throw error;
    console.warn(
      `[probe] channel "${config.channel}" unavailable (${error instanceof Error ? error.message.slice(0, 160) : String(error)}); falling back to bundled Playwright Chromium — install Google Chrome if you need proprietary media codecs`,
    );
    browser = await chromium.launch({
      headless: config.headless,
      args: launchArgs,
      ...ignoreArgs,
    });
  }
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
    // STAGE127: init script tunggal (helper nama, perekam integritas, registri
    // konteks canvas, deteksi worker-canvas, scheduler determinisme) — lihat init-script.ts.
    await context.addInitScript({ content: PROBE_INIT_SCRIPT });

    const page = await context.newPage();
    const capturedAssets = captureAssets(config.outDir);
    capturedAssets.attach(page);
    page.on('dialog', (dialog) => {
      void dialog.dismiss().catch(() => undefined);
    });

    const navigationStartedAt = Date.now();
    const navigation = await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: config.timeoutMs });
    // STAGE127: bacaan integritas PERTAMA di dokumen yang baru selesai di-parse (HTML
    // respons). Bila keruntuhan terjadi sebelum warmup selesai, keadaan "setelah load"
    // bukan lagi dokumen sehat — bacaan awal inilah yang jadi acuan (terukur: dengan
    // script determinisme lama, error page sudah menggantikan dokumen sebelum baseline).
    const earlyIntegrity = await readPageIntegrity(page).catch(() => null);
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

    // ── STAGE127: integritas halaman. Baseline = dokumen sehat setelah load; tiap
    //    titik pemeriksaan membandingkan keadaan kini terhadapnya. Error page sisi
    //    klien menjawab HTTP 200 (penjaga HTTP tidak menyala), jadi dibuktikan dari
    //    dalam halaman. Runtuh → gagal keras + `integrity-failure.json`.
    const integrity: PageIntegrityReport = {
      baseline: { href: '', title: '', nodeCount: 0, scrollRange: 0 },
      checkpoints: [],
      pageErrors: [],
      unhandledRejections: 0,
      collapsed: false,
    };
    const baselineOf = (snapshot: PageIntegrityBaseline) => ({
      href: snapshot.href,
      title: snapshot.title,
      nodeCount: snapshot.nodeCount,
      scrollRange: snapshot.scrollRange,
    });
    const healthy = await readPageIntegrity(page);
    integrity.baseline = baselineOf(earlyIntegrity ?? healthy);
    const checkIntegrity = async (phase: string, extraRanges: number[] = [], earlyWindow = false): Promise<void> => {
      const current = await readPageIntegrity(page);
      const assessment = assessPageIntegrity(integrity.baseline, current, {
        viewportHeight: config.viewport.height,
        extraRanges,
        earlyWindow,
      });
      integrity.pageErrors = current.pageErrors;
      integrity.unhandledRejections = current.unhandledRejections;
      if (assessment.collapsed) {
        integrity.collapsed = true;
        integrity.collapseReason = describePageIntegrityFailure(phase, assessment, current);
        const evidence: PageIntegrityFailureEvidence = {
          phase,
          url: config.url,
          baseline: integrity.baseline,
          current,
          assessment,
          at: new Date().toISOString(),
        };
        const evidencePath = path.join(config.outDir, 'integrity-failure.json');
        await fs.writeJson(evidencePath, evidence, { spaces: 2 }).catch(() => undefined);
        throw new PageIntegrityError(integrity.collapseReason, assessment, evidence, evidencePath);
      }
      integrity.checkpoints.push({
        phase,
        collapsed: false,
        nodeCount: current.nodeCount,
        scrollRange: current.scrollRange,
        title: current.title,
      });
    };
    // Titik pemeriksa 0 — dokumen setelah load masih dokumen yang di-parse tadi?
    await checkIntegrity('load', [], true);
    // Utuh → keadaan setelah load (hidrasi selesai) jadi baseline: animasi masuk /
    // preloader yang dibongkar bukan keruntuhan.
    integrity.baseline = baselineOf(healthy);
    const initialParadigm = await detectRenderingParadigmWithEvidence(page).catch(() => null);
    let renderingParadigm: RenderingParadigm = initialParadigm?.paradigm ?? 'dom';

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
    // STAGE126: geometri diam (prune) dibaca SETELAH kotak berhenti bergerak —
    // setelah kembali bertahap ke s=0, lerp situs masih bisa sedang konvergen.
    const boxesStable = await waitForBoxesStable(page, { deadlineMs: 1500 });
    if (!boxesStable) console.log('[probe] pre-sweep: boxes still changing after 1.5s (ambient animation) — measuring as-is');
    // STAGE127: titik pemeriksa 1 — pre-sweep selesai, sebelum prune membaca DOM.
    await checkIntegrity('pre-sweep');
    const postSweepParadigm = await detectRenderingParadigmWithEvidence(page).catch(() => null);
    const mergedParadigmSignals = mergeParadigmSignals(
      initialParadigm?.signals ?? null,
      postSweepParadigm?.signals ?? null,
    );
    const webglReport = await extractWebglAndBundleIntelligence(
      page,
      config.outDir,
      postSweepParadigm?.paradigm ?? renderingParadigm,
      mergedParadigmSignals,
    ).catch(() => null);
    if (webglReport?.renderingParadigm) {
      renderingParadigm = webglReport.renderingParadigm;
    } else if (postSweepParadigm?.paradigm) {
      renderingParadigm = postSweepParadigm.paradigm;
    }

    // STAGE129: kanal opsional "deep WebGL" — halaman sendiri + hook level-halaman,
    // jadi halaman utama dan lengan lain tidak disentuh. Tidak pernah membatalkan run.
    let webglDeep: ProbeOutput['webglDeep'];
    if (config.deepWebgl) {
      try {
        const deep = await captureDeepWebgl({
          context,
          url: config.url,
          outDir: config.outDir,
          viewport: config.viewport,
          timeoutMs: config.timeoutMs,
          dismissCookies: config.dismissCookies,
        });
        if (deep) {
          webglDeep = summarizeDeepWebgl(deep);
          await mergeDeepIntoWebglIntelligence(config.outDir, deep);
          console.log(
            `[probe] deep-webgl: contexts=${webglDeep.contexts} programs=${webglDeep.programs} paradigm=${webglDeep.paradigm} ` +
              `passes=${deep.frameWindow.recordedPasses} frames=${deep.frameWindow.framesAdvanced ?? 'real-time'} report=${webglDeep.report}`,
          );
        }
      } catch (error) {
        console.warn(`[probe] deep-webgl: skipped (${error instanceof Error ? error.message : String(error)})`);
      }
    }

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
    // STAGE128B: `maxElements <= 0` (`--max-elements auto`) menskalakan kuota
    // elemen secara adaptif terhadap panjang dokumen + jumlah seksi utama
    // (200..600); nilai positif tetap menghormati batas eksplisit pemanggil.
    const [budgetMetrics, ownerMaxScroll] = await Promise.all([
      page
        .evaluate(({ vw, vh }) => {
          const docH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
          const sectionCandidates = new Set<Element>();
          for (const el of Array.from(document.querySelectorAll('section, article, footer, main > div, body > div'))) {
            sectionCandidates.add(el);
          }
          const qualifying: Element[] = [];
          for (const el of sectionCandidates) {
            try {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden') continue;
              let op = 1;
              for (let cur: Element | null = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
                const v = parseFloat(getComputedStyle(cur).opacity);
                if (!Number.isFinite(v)) { op = 0; break; }
                op *= v;
                if (op < 0.01) { op = 0; break; }
              }
              if (op < 0.01) continue;
              const r = el.getBoundingClientRect();
              if (r.width >= vw * 0.6 && r.height >= vh * 0.4 && r.height < docH * 0.85) {
                qualifying.push(el);
              }
            } catch {
              /* abaikan */
            }
          }
          // STAGE128B: Dedup seksi bersarang (mis. `body > div` pembungkus `<footer>`
          // atau `<article>` di dalam `<section>`) agar jumlah seksi tidak tergandakan.
          let majorSections = 0;
          for (const el of qualifying) {
            if (!qualifying.some((other) => other !== el && other.contains(el))) {
              majorSections += 1;
            }
          }
          return { docH, majorSections };
        }, { vw: config.viewport.width, vh: config.viewport.height })
        .catch(() => ({ docH: config.viewport.height, majorSections: 0 })),
      readScrollMax(page, scrollOwner).catch(() => 0),
    ]);
    const effectiveDocH = Math.max(budgetMetrics.docH, ownerMaxScroll + config.viewport.height);
    const effectiveMaxElements =
      config.maxElements > 0
        ? config.maxElements
        : computeAdaptiveMaxElements(effectiveDocH, config.viewport.height, budgetMetrics.majorSections);
    const pruned = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      {
        maxElements: effectiveMaxElements,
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
    // STAGE127: titik pemeriksa 2 — setelah sweep; tinggi hasil sweep ikut diadili
    // (kalibrasi sempat mengukur 20414px, lalu dokumen runtuh jadi 900px).
    await checkIntegrity('dense-scan', [Math.max(0, Math.round(totalScrollHeight) - config.viewport.height)]);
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
          // STAGE127: rentang yang diharapkan = nilai TERBESAR antara saat kalibrasi
          // (`windowMax`) dan pasca-sweep. Bila halaman utama sudah runtuh, nilai
          // pasca-sweep 0 ikut mematikan penjaga STAGE126 di lengan (syarat `> 3·vh`
          // tak pernah terpenuhi); nilai kalibrasi menjaganya tetap aktif.
          scrollRange: Math.max(
            scrollDriver?.windowMax ?? 0,
            Math.max(0, Math.round(totalScrollHeight) - config.viewport.height),
          ),
        },
        screenshotsDirAbs,
        timeoutMs: config.timeoutMs,
        workerCanvasDetected,
        // STAGE114A (A4): boxSampling aktif agar lengan referensi merekam opacity
        // per stop (metadata.expandedLayout) — otoritas bagi builder (buildTracks).
        boxSampling: true,
        // STAGE126: paritas lengan — selector path DOM per id prune halaman utama.
        paritySelectors: Object.fromEntries(bindings.map((binding) => [binding.id, binding.selector])),
        pruneOptions: {
          maxElements: effectiveMaxElements,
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
    // STAGE120C: ekstrak font inline `data:font/...;base64,...` dari aturan @font-face
    // CSSOM (bundling zero-FOUT Astro/Next.js/Vite — mis. nesilnoble) yang tidak
    // memicu network response HTTP sehingga luput dari interceptor `capturedAssets.fonts`.
    const inlineFontsDir = path.join(config.outDir, 'assets', 'fonts');
    const seenInlineFonts = new Set<string>();
    let inlineFontCount = 0;
    for (const [url, descriptor] of fontDescriptors) {
      const dataMatch = /^data:(font\/[a-z0-9.+-]+|application\/(?:font-[a-z0-9.+-]+|x-font-[a-z0-9.+-]+|octet-stream));base64,(.+)$/i.exec(url);
      if (!dataMatch || !descriptor.family) continue;
      const mime = dataMatch[1]!.toLowerCase();
      const buf = Buffer.from(dataMatch[2]!, 'base64');
      if (buf.length < 100) continue;
      const hash = createHash('sha256').update(buf).digest('hex').slice(0, 12);
      const dedupKey = `${hash}:${descriptor.family}:${descriptor.style ?? 'normal'}:${descriptor.weight ?? '400'}`;
      if (seenInlineFonts.has(dedupKey)) continue;
      seenInlineFonts.add(dedupKey);
      const ext = mime.includes('woff2')
        ? 'woff2'
        : mime.includes('woff')
          ? 'woff'
          : mime.includes('otf') || mime.includes('opentype')
            ? 'otf'
            : 'ttf';
      const safeFam = descriptor.family.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'font';
      const fileName = `${hash}_${safeFam}.${ext}`;
      await fs.ensureDir(inlineFontsDir);
      await fs.writeFile(path.join(inlineFontsDir, fileName), buf);
      manifestFonts.push({
        url: `inline://${fileName}`,
        path: `assets/fonts/${fileName}`,
        bytes: buf.length,
        family: descriptor.family,
        ...(descriptor.style ? { style: descriptor.style } : {}),
        ...(descriptor.weight ? { weight: descriptor.weight } : {}),
      });
      inlineFontCount += 1;
    }
    if (manifestFonts.length > 0) {
      const described = manifestFonts.filter((font) => font.family || font.style || font.weight).length;
      console.log(
        `[probe] font descriptors: ${described} of ${manifestFonts.length} captured font(s) resolved` +
          (inlineFontCount > 0 ? ` (+${inlineFontCount} inline data-URI)` : ''),
      );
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

    // STAGE127: titik pemeriksa 3 — snapshot media bisa berlangsung menit-an; pastikan
    // trace yang akan ditulis masih menggambarkan dokumen yang diukur.
    await checkIntegrity('sebelum tulis trace', [Math.max(0, Math.round(totalScrollHeight) - config.viewport.height)]);
    console.log(
      `[probe] integrity : utuh di ${integrity.checkpoints.length} titik pemeriksaan ` +
        `(baseline: ${integrity.baseline.nodeCount} node, rentang ${Math.round(integrity.baseline.scrollRange)}px)` +
        (integrity.pageErrors.length > 0 || integrity.unhandledRejections > 0
          ? `; uncaught=${integrity.pageErrors.length} unhandledRejection=${integrity.unhandledRejections} (halaman tetap utuh)` +
            (integrity.pageErrors[0] ? ` — pertama: ${integrity.pageErrors[0].split('\n')[0]!.slice(0, 160)}` : '')
          : ''),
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
        // STAGE127: bukti integritas halaman utama (baseline, titik pemeriksaan, error).
        pageIntegrity: integrity,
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
          fonts: manifestFonts.length,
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
      ...(webglDeep ? { webglDeep } : {}),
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
      // STAGE127: frame lengan yang TETAP runtuh setelah percobaan ulang = bukan referensi
      // (stop visual vacuous, kontrak P8 memperingatkan) — jangan berlalu diam-diam.
      for (const frame of output.metadata.referenceFrames) {
        if (!frame.documentCollapsed) continue;
        const range = frame.documentCollapsed;
        console.log(
          `[probe] integrity : reference frame ${frame.progress} — document collapsed after arrival ` +
            `(${range.reason === 'title' ? 'judul dokumen kosong' : `scroll range ${range.expected ?? '?'} → ${range.actual}`}); ` +
            'stop visual = vacuous',
        );
      }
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
      // STAGE126: paritas lengan s=0 — geometri halaman utama (rect prune) vs kotak
      // elemen yang sama di lengan referensi. Selisih = dua lengan mengukur dunia
      // berbeda (keadaan scroll riwayat-dependent); kandidat dibangun dari dunia
      // halaman utama tetapi diadili terhadap screenshot lengan.
      const zeroBoxSample = settledResult?.boxSamples?.find((sample) => sample.progress === 0);
      const zeroParityBoxes = zeroBoxSample?.parityBoxes;
      if (zeroParityBoxes) {
        // Kotak halaman utama = pose DIAM s=0 (settledGeometry), bukan rect prune
        // (pra-animasi-masuk). Lengan referensi memotret muatan segar. Selisih yang
        // tersisa setelah pengecualian (gelisah / skala / cangkang / penunjuk) =
        // keadaan riwayat-dependent yang glide tidak memulihkan.
        const settledZero = settledGeometry?.find((sample) => sample.progress === 0);
        const restRect = (item: (typeof pruned)[number]): [number, number, number, number] => {
          const rendered = settledZero?.scrollY === 0 ? settledZero.boxes[item.id]?.rendered : undefined;
          return rendered ? [rendered[0]!, rendered[1]!, rendered[2]!, rendered[3]!] : [item.rect.x, item.rect.y, item.rect.width, item.rect.height];
        };
        const main = pruned.map((item) => ({ id: item.id, tag: item.tagName, rect: restRect(item) }));
        const exclusions = classifyArmParityExclusions({
          elements: pruned.map((item) => ({ id: item.id, style: item.styles })),
          main,
          armBoxes: zeroParityBoxes,
          observations: timeObservations,
          viewport: config.viewport,
        });
        const armParity = computeArmParity(main, zeroParityBoxes, undefined, config.viewport, exclusions.ids);
        if (zeroBoxSample?.lazyHeightParity) {
          armParity.lazyHeightParity = zeroBoxSample.lazyHeightParity;
        }
        output.metadata.armParity = armParity;
        const breakdown = describeArmParityExclusions(exclusions.counts);
        console.log(`[probe] arm-parity s=0 (pose diam halaman utama vs lengan): ${describeArmParity(armParity)}${breakdown ? `; dikecualikan: ${breakdown}` : ''}`);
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
