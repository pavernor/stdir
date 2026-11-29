import path from 'node:path';
import fs from 'fs-extra';
import type { Page } from 'playwright';
import {
  captureSettledFrames,
  waitForSplashPreloader,
  waitForViewportImages,
} from './scroll-sampler.js';
import { jumpToScrollProgress, readScrollMax, WINDOW_OWNER, type ScrollOwner } from './scroll-owner.js';
import {
  freezePage,
  freezeVideosOnPage,
  pumpFrames,
  pumpUntilSynthetic,
  syntheticTargetMs,
  unfreezePage,
  VIDEO_FREEZE_SEC,
} from './determinism.js';
import { decodePngPixelStats, isCanvasPngTransparent } from '../dsl/theme-media.js';
import type { BrowserPrunedElement } from './types.js';

export { decodePngPixelStats, isCanvasPngTransparent };

export interface PngPixelStats {
  /** Rata-rata luma (0–255). */
  mean: number;
  /** Simpangan baku luma (0–255) — ≈0 berarti gambar polos. */
  std: number;
  /** Rata-rata alfa (0–1) — ≈0 berarti seluruhnya transparan. */
  alphaMean: number;
  /** Fraksi piksel dengan alfa >= 16 (0–1). */
  opaqueRatio?: number;
  /** Nilai alfa maksimum (0–255). */
  maxAlpha?: number;
}

/**
 * STAGE113 + STAGE122 — statistik piksel sebuah PNG: mendekode langsung di
 * Node (`decodePngPixelStats`, kebal CSP `connect-src` & `freezePage`, ~10×
 * lebih cepat), dengan fallback `OffscreenCanvas` di halaman hanya untuk PNG
 * eksotis (indexed/16-bit/interlaced).
 */
export async function pngStatsInPage(page: Page, png: Buffer): Promise<PngPixelStats | null> {
  const native = decodePngPixelStats(png);
  if (native) return native;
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
      let opaqueCount = 0;
      let maxAlpha = 0;
      const count = bitmap.width * bitmap.height;
      for (let i = 0; i < data.length; i += 4) {
        const luma = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
        const a = data[i + 3]!;
        sum += luma;
        sum2 += luma * luma;
        alpha += a;
        if (a >= 16) opaqueCount += 1;
        if (a > maxAlpha) maxAlpha = a;
      }
      const mean = sum / Math.max(1, count);
      return {
        mean,
        std: Math.sqrt(Math.max(0, sum2 / Math.max(1, count) - mean * mean)),
        alphaMean: alpha / (Math.max(1, count) * 255),
        opaqueRatio: opaqueCount / Math.max(1, count),
        maxAlpha,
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
  return !stats || stats.std < CANVAS_UNIFORM_STD || isCanvasPngTransparent(stats, CANVAS_TRANSPARENT_ALPHA);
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
        // STAGE119: kanvas tersembunyi gaya (`visibility:hidden`, `display:none`,
        // `opacity:0`) tidak pernah dilukis ke viewport — lewati segera tanpa
        // membakar deadline settle 6 dtk × N stop (hemat 18–30 dtk per kanvas).
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) <= 0.01) {
          return false;
        }
        const r = el.getBoundingClientRect();
        if (r.width < 16 || r.height < 16) return false;
        return r.right > margin && r.bottom > margin && r.left < vw - margin && r.top < vh - margin;
      },
      { sel: selector, vw: viewport.width, vh: viewport.height, margin: marginPx },
    )
    .catch(() => false);
}

/**
 * STAGE125: tunggu posisi scroll window DAN kotak elemen berhenti bergerak (dua
 * bacaan identik 60ms berturut-turut) sebelum rect target diukur. Gulir instan
 * selesai dalam satu bacaan; kontainer fixed/sticky yang ditransformasikan
 * secara lerped (scroll-smoothing library tanpa CSS) ditahan sampai benar-benar
 * diam atau deadline tercapai.
 */
async function waitForTargetSettle(page: Page, selector: string, deadlineMs = 1000): Promise<void> {
  const startedAt = Date.now();
  let previous: string | null = null;
  while (Date.now() - startedAt < deadlineMs) {
    const current = await page
      .evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        const r = el?.getBoundingClientRect();
        return JSON.stringify([Math.round(window.scrollY), r ? [r.x, r.y, r.width, r.height].map((value) => Math.round(value * 2) / 2) : null]);
      }, selector)
      .catch(() => '');
    if (previous !== null && current === previous) return;
    previous = current;
    await page.waitForTimeout(60);
  }
}

/**
 * STAGE125: setiap `scrollIntoView`/`scrollBy` di fase ini memakai
 * `behavior: 'instant'` (harus literal di dalam `page.evaluate` — konstanta
 * modul tidak tersedia di halaman) agar MENGABAIKAN CSS `scroll-behavior`
 * situs. Pada situs `html { scroll-behavior: smooth }` (switchblade) gulir
 * default TERANIMASI, sehingga rect yang dibaca segera setelahnya masih posisi
 * lama: target jauh dari posisi scroll terukur di luar viewport lalu dilewati
 * diam-diam tanpa shot/frame/poster (3 kanvas Brand Journey + video overlay).
 * Urutan wajib: gulir instan → `waitForTargetSettle` → ukur rect.
 */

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
  options: { deadlineMs?: number; pollMs?: number; minStable?: number; acceptAnimatedAfterMs?: number } = {},
): Promise<CanvasSettleResult> {
  const deadlineMs = options.deadlineMs ?? 6000;
  const pollMs = options.pollMs ?? 350;
  const minStable = options.minStable ?? 2;
  const acceptAnimatedAfterMs = options.acceptAnimatedAfterMs;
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
  let renderedPolls = prev && !isCanvasFrameUnrendered(prev.stats) ? 1 : 0;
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
    if (!unrendered) renderedPolls += 1;
    else renderedPolls = 0;
    if (next && prev && !unrendered && !isCanvasSceneChange(next.stats, prev.stats)) stable += 1;
    else stable = 0;
    prev = next;
    if (stable >= minStable) return { settled: true, waitedMs: Date.now() - t0, unrendered: false };
    // STAGE122: kanvas kartu sekunder yang sudah tercat pada >=2 poll berturut-turut
    // (animasi kontinu seperti ikon 3D berputar) tidak perlu membakar seluruh
    // deadline menunggu berhenti bergerak — tangkap segera setelah acceptAnimatedAfterMs.
    if (
      acceptAnimatedAfterMs !== undefined &&
      renderedPolls >= 2 &&
      Date.now() - t0 >= acceptAnimatedAfterMs
    ) {
      return { settled: true, waitedMs: Date.now() - t0, unrendered: false };
    }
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
  // STAGE120B: anggaran multi-kanvas lintas target agar halaman dengan banyak
  // kanvas WebGL tak ter-render (mis. sybiosme: 17 target, 13 unrendered) tidak
  // membakar >160 dtk dan menabrak batas waktu probe, sembari menjaga kualitas
  // penuh 100% pada target kanvas hero pertama (completedCanvasTargets === 0).
  let canvasPhaseMs = 0;
  let completedCanvasTargets = 0;
  let consecutiveUnrenderedCanvases = 0;
  const MULTI_CANVAS_SOFT_BUDGET_MS = 45_000;
  const MULTI_CANVAS_HARD_BUDGET_MS = 75_000;
  const MULTI_CANVAS_ACTIVE_HARD_BUDGET_MS = 115_000;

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
      if (isCanvasPngTransparent(stats, CANVAS_TRANSPARENT_ALPHA)) {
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
    const hardCanvasBudgetMs =
      consecutiveUnrenderedCanvases >= 2 ? MULTI_CANVAS_HARD_BUDGET_MS : MULTI_CANVAS_ACTIVE_HARD_BUDGET_MS;
    if (
      target.kind === 'canvas' &&
      completedCanvasTargets >= 1 &&
      canvasPhaseMs >= hardCanvasBudgetMs
    ) {
      perTargetMs[target.key] = 0;
      console.log(
        `[probe] canvas budget: skipping ${target.key} after ${completedCanvasTargets} canvases (${(canvasPhaseMs / 1000).toFixed(1)}s >= ${(hardCanvasBudgetMs / 1000).toFixed(0)}s)`,
      );
      continue;
    }
    const canvasSettleDeadlineMs =
      consecutiveUnrenderedCanvases >= 2 || canvasPhaseMs >= MULTI_CANVAS_SOFT_BUDGET_MS
        ? 2000
        : 6000;
    try {
      if (target.kind === 'dense') {
        // STAGE97: satu snapshot raster statis untuk kontainer dense showcase
        // yang ter-evict budget. Kunci determinisme ×2: scroll ke viewport →
        // tunggu gambar siap → pump jam sintetis + freezePage (animasi/hover/
        // kursor liar tidak masuk raster) → screenshot → unfreezePage di
        // finally → scroll kembali ke 0 agar arm berikutnya deterministik.
        await page.evaluate((sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (el) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
        }, selector);
        await waitForTargetSettle(page, selector);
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
      if (((target.kind === 'canvas' || target.kind === 'video') && target.y < viewport.height * 1.5) || target.kind === 'svg') {
        // Svg pinned scrollytelling terakhir diposisikan pada pose ujung scan
        // (slide-out) — kembali ke s=0 lalu scrollIntoView menempatkannya di
        // fase masuk-pin yang netral.
        // STAGE125: video pita atas ikut — video di dalam kontainer hero
        // `position: fixed` yang ditransformasikan mengikuti scroll (switchblade
        // elem_15) tidak dapat dicapai `scrollIntoView` (kotak fixed tidak
        // digulirkan), sehingga halaman tertinggal di posisi target sebelumnya
        // dan video terukur jauh di luar viewport → tanpa poster.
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
      // STAGE125: gulir INSTAN ke target → tunggu scroll diam → baru ukur rect.
      // Gulir default mengikuti CSS `scroll-behavior: smooth` situs (TERANIMASI),
      // sehingga rect yang dibaca segera masih posisi lama (target jauh dianggap
      // di luar viewport dan dilewati tanpa shot/frame/poster).
      await page.evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || !el.isConnected) return;
        const cs = getComputedStyle(el);
        const hostCs = el.parentElement ? getComputedStyle(el.parentElement) : cs;
        // STAGE114 (B4): kanvas berinduk sticky (atau sticky-lain) di-scrollIntoView
        // TERHADAP SCROLLPORT-nya — scrollIntoView default bisa memilih scrollport luar
        // (window) sehingga elemen tetap di luar viewport pada halaman sticky-panjang
        // (sondaven elem_163/elem_495: induk sticky, clip check gagal total).
        if (cs.position !== 'fixed' && cs.position !== 'sticky' && hostCs.position !== 'fixed' && hostCs.position !== 'sticky') {
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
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
            // STAGE125: `scrollTop +=` pada scrollport ber-CSS smooth juga teranimasi.
            scroller.style.setProperty('scroll-behavior', 'auto', 'important');
            const targetRect = el.getBoundingClientRect();
            const scrollerRect = scroller.getBoundingClientRect();
            scroller.scrollTop += targetRect.top - (scrollerRect.top + scroller.clientHeight / 2 - targetRect.height / 2);
          } else {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
          }
        }
      }, selector);
      await waitForTargetSettle(page, selector);
      let rect = await page.evaluate((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || !el.isConnected) return null;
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
      const isSecondaryCardCanvas =
        target.kind === 'canvas' &&
        (rect.width < viewport.width * 0.5 || rect.height < viewport.height * 0.5);
      if (target.kind === 'canvas') {
        await page.evaluate((sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (el) {
            const cs = getComputedStyle(el);
            const hostCs = el.parentElement ? getComputedStyle(el.parentElement) : cs;
            if (cs.position !== 'fixed' && cs.position !== 'sticky' && hostCs.position !== 'fixed' && hostCs.position !== 'sticky') {
              el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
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
                // STAGE125: `scrollTop +=` pada scrollport ber-CSS smooth juga teranimasi.
                scroller.style.setProperty('scroll-behavior', 'auto', 'important');
                const targetRect = el.getBoundingClientRect();
                const scrollerRect = scroller.getBoundingClientRect();
                scroller.scrollTop += targetRect.top - (scrollerRect.top + scroller.clientHeight / 2 - targetRect.height / 2);
              } else {
                el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
              }
            }
          }
          // STAGE125: goyangan juga instan — `scrollBy` mengikuti CSS smooth situs.
          window.scrollBy({ top: 24, behavior: 'instant' as ScrollBehavior });
          window.scrollBy({ top: -24, behavior: 'instant' as ScrollBehavior });
        }, selector);
        await waitForTargetSettle(page, selector);
        // STAGE120B: pre-check geometri & visibilitas gaya sebelum pump+settle
        // kanvas dasar — kanvas tersembunyi/di luar layar tidak perlu membakar
        // 60 frame + 6 dtk deadline settle.
        if (await canvasIntersectsViewport(page, selector, viewport)) {
          // STAGE114A (A2): snapshot DASAR memakai protokol yang sama dengan frame
          // per-stop — pump jam sintetis ke target stop + freeze, baru ukur kotak dan
          // tangkap. STAGE122: kanvas kartu sekunder (lebar < 0.5*vw atau tinggi
          // < 0.5*vh) memakai pump 16 frame + deadline settle 1.8 dtk dengan
          // acceptAnimatedAfterMs=600ms agar halaman multi-kanvas (mis. sybiosme
          // 13 kanvas) tidak memotong 5 kanvas terakhir di batas anggaran.
          await pumpUntilSynthetic(page, syntheticTargetMs(0));
          await pumpFrames(page, isSecondaryCardCanvas ? 16 : 60);
          // STAGE113: scene lazily-loaded baru muncul beberapa detik setelah kembali
          // ke s=0 — tunggu konten kanvas berhenti berubah (dan tidak polos) sebelum
          // snapshot dasar; lihat waitForCanvasSettle.
          const baseSettle = await waitForCanvasSettle(
            page,
            selector,
            viewport,
            isSecondaryCardCanvas
              ? {
                  deadlineMs: Math.min(canvasSettleDeadlineMs, 1800),
                  pollMs: 250,
                  minStable: 1,
                  acceptAnimatedAfterMs: 600,
                }
              : { deadlineMs: canvasSettleDeadlineMs },
          );
          if (baseSettle.unrendered) {
            consecutiveUnrenderedCanvases += 1;
          } else if (baseSettle.settled && !baseSettle.offscreen) {
            consecutiveUnrenderedCanvases = 0;
          }
          if (!baseSettle.settled) {
            baseCanvasNeedsCleanArm =
              !baseSettle.unrendered ||
              (completedCanvasTargets === 0 &&
                rect.width >= viewport.width * 0.5 &&
                rect.height >= viewport.height * 0.5);
            console.log(
              `[probe] canvas settle: base shot not settled (${baseSettle.unrendered ? 'unrendered' : 'changing'}@${baseSettle.waitedMs}ms)`,
            );
          }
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
      await page.waitForTimeout(target.kind === 'counter' ? 2200 : isSecondaryCardCanvas ? 200 : target.kind === 'canvas' ? 650 : 450);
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
              el?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
              window.scrollBy({ top: 120, behavior: 'instant' as ScrollBehavior });
              window.scrollBy({ top: -120, behavior: 'instant' as ScrollBehavior });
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
          const baseTransparent = isCanvasPngTransparent(baseStats, CANVAS_TRANSPARENT_ALPHA);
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
              const canvasSettle = await waitForCanvasSettle(page, selector, viewport, {
                deadlineMs: canvasSettleDeadlineMs,
              });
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
            if (st && st.size > 2_000 && !isCanvasPngTransparent(stepStats, CANVAS_TRANSPARENT_ALPHA)) {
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
      const targetElapsed = Date.now() - targetT0;
      perTargetMs[target.key] = targetElapsed;
      if (target.kind === 'canvas') {
        canvasPhaseMs += targetElapsed;
        completedCanvasTargets += 1;
      }
      if (targetElapsed > perTargetBudgetMs) {
        console.log(`[probe] snapshotDynamicMedia: target ${target.key} melewati anggaran ${(perTargetBudgetMs / 1000).toFixed(0)}s (${(targetElapsed / 1000).toFixed(1)}s) — berhenti lebih awal`);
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

