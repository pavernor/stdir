import path from 'node:path';
import type { Page } from 'playwright';
import type { DenseScrollSample, HPassRecord, ProbeBridge, ScrollState } from './types.js';

export interface ScrollSample {
  progress: number;
  requestedY: number;
  actualY: number;
  maxScroll: number;
  screenshot: string;
  states: Record<string, ScrollState>;
}

export interface SampleScrollOptions {
  steps: number[];
  settleMs: number;
  denseScan: boolean;
  denseStepPx: number;
  denseSettleMs: number;
  minDenseSamples: number;
  maxDenseSamples: number;
  captureScreenshots: boolean;
  screenshotsDirAbs: string;
  screenshotsDirRel?: string;
}

export interface SamplingResult {
  dense: DenseScrollSample[];
  visual: ScrollSample[];
  totalScrollHeight: number;
}

export function stepLabel(step: number): string {
  if (step === 0) return '0.0';
  if (step === 1) return '1.0';
  return String(step);
}

const MATRIX_NUMBER_RE = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;

export function parseMatrixNumbers(value: string): number[] {
  const open = value.indexOf('(');
  const close = value.lastIndexOf(')');
  const inner = open !== -1 && close > open ? value.slice(open + 1, close) : value;
  const matches = inner.match(MATRIX_NUMBER_RE);
  return matches ? matches.map((match) => Number.parseFloat(match)) : [];
}

export function installScrollSampler(): void {
  const bridge = (window.__PROBE__ ??= {} as ProbeBridge);

  const round = (value: number, decimals: number): number => {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
  };

  const browserParseMatrixNumbers = (value: string): number[] => {
    const open = value.indexOf('(');
    const close = value.lastIndexOf(')');
    const inner = open !== -1 && close > open ? value.slice(open + 1, close) : value;
    const matches = inner.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi);
    return matches ? matches.map((match) => Number.parseFloat(match)) : [];
  };

  const roundMatrix = (value: string): string | null => {
    if (!value || value === 'none') return null;
    const numbers = browserParseMatrixNumbers(value);
    const count = numbers.length;
    if (count === 0) return value;
    const identity2d =
      count === 6 &&
      numbers[0] === 1 && numbers[1] === 0 && numbers[2] === 0 &&
      numbers[3] === 1 && numbers[4] === 0 && numbers[5] === 0;
    const identity3d =
      count === 16 &&
      numbers.every((valueAt, index) => {
        const diagonal = index === 0 || index === 5 || index === 10 || index === 15;
        return diagonal ? valueAt === 1 : valueAt === 0;
      });
    if (identity2d || identity3d) return null;
    const open = value.indexOf('(');
    const close = value.lastIndexOf(')');
    if (open === -1 || close <= open) return value;
    let cursor = 0;
    const roundedInner = value
      .slice(open + 1, close)
      .replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, () => String(round(numbers[cursor++] ?? 0, 3)));
    return `${value.slice(0, open + 1)}${roundedInner}${value.slice(close)}`;
  };

  const detectScroller = (): HTMLElement | null => {
    const windowMax = document.documentElement.scrollHeight - window.innerHeight;

    // STAGE74 rev-2: DUA BUG dari pengujian langsung validator:
    //
    // BUG A (baris 93 lama): `if (windowMax > 200) return null` → bila window
    // punya scroll range, kontainer TIDAK diperiksa sama sekali. Pada situs
    // Lenis, window bisa punya scroll kecil (scrollbar/margin) sementara
    // scroll SEBENARNYA ada di kontainer (rentang jauh lebih besar).
    // → FIX: kumpulkan kandidat kontainer DULU; pilih yang terbesar ANTARA
    //   window vs kontainer (bukan langsung pakai window).
    //
    // BUG B (baris 122-126 lama): bila kontainer sudah di scrollTop=50,
    //   test menulis 50 lagi → `el.scrollTop !== prev` = false → dianggap
    //   "tidak bisa digerakkan" → kandidat DITOLAK padahal valid.
    //   → FIX: coba nilai yang BERBEDA dari posisi saat ini.

    const candidates: Array<{ el: HTMLElement; delta: number }> = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const cs = getComputedStyle(el);
      if (el.clientHeight < window.innerHeight * 0.6) continue;
      const delta = el.scrollHeight - el.clientHeight;
      if (delta <= 200) continue;
      if (/(auto|scroll|overlay)/.test(cs.overflowY)) {
        candidates.push({ el, delta });
      } else if (cs.overflowY === 'hidden' || cs.overflow === 'hidden') {
        // Verifikasi perilaku: coba scrollTop di posisi BERBEDA dari saat ini.
        const prev = el.scrollTop;
        // Bila sudah di 0 → coba maju; bila sudah di tengah → coba mundur.
        const testTarget = prev === 0 ? Math.min(50, delta) : Math.max(0, prev - 50);
        el.scrollTop = testTarget;
        const moved = el.scrollTop !== prev;
        el.scrollTop = prev;
        if (moved) candidates.push({ el, delta });
      }
    }

    // Pilih kandidat dengan rentang terbesar; bandingkan dengan window.
    let bestEl: HTMLElement | null = null;
    let bestDelta = 0;
    for (const c of candidates) {
      if (c.delta > bestDelta) { bestEl = c.el; bestDelta = c.delta; }
    }
    // Kontainer menang bila rentangnya > window (bukan hanya > 200).
    // Window menang bila tidak ada kontainer lebih besar.
    if (bestEl && bestDelta > windowMax) return bestEl;
    // Bila window punya rentang cukup dan tidak ada kontainer lebih besar → window.
    if (windowMax > 200) return null;
    // Bila ada kontainer (sekecil apa pun) dan window nol → pakai kontainer.
    return bestEl;
  };

  bridge.prepareScroll = (): void => {
    bridge.scroller = detectScroller();
    document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
  };

  bridge.scrollToProgress = (progress: number): { y: number; maxScroll: number } => {
    const scroller = bridge.scroller;
    const maxScroll = scroller
      ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const y = Math.round(maxScroll * progress);
    if (scroller) {
      scroller.scrollTop = y;
    } else {
      window.scrollTo(0, y);
    }
    return { y, maxScroll };
  };

  bridge.readScrollY = (): number => {
    const scroller = bridge.scroller;
    return Math.round(scroller ? scroller.scrollTop : window.scrollY);
  };

  bridge.readScrollMetrics = (): { maxScroll: number; viewportHeight: number } => {
    const scroller = bridge.scroller;
    if (scroller) {
      return {
        maxScroll: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
        viewportHeight: scroller.clientHeight,
      };
    }
    return {
      maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      viewportHeight: window.innerHeight,
    };
  };

  bridge.snapshotStates = (progress: number): Record<string, ScrollState> => {
    const out: Record<string, ScrollState> = {};
    const list = bridge.elements ?? [];
    const ids = bridge.elementIds ?? [];
    for (let index = 0; index < list.length; index += 1) {
      const el = list[index];
      if (!el || !el.isConnected) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const visible =
        cs.display !== 'none' &&
        cs.visibility !== 'hidden' &&
        r.width > 0 &&
        r.height > 0 &&
        r.bottom > 2 &&
        r.top < window.innerHeight - 2 &&
        r.right > 2 &&
        r.left < window.innerWidth - 2;

      let pinned = false;
      if (cs.position === 'fixed') {
        pinned = true; // klaim CSS — bisa berarti menempel leluhur ber-transform (ikut dokumen)
      } else if (cs.position === 'sticky') {
        const topOffset = parseFloat(cs.top);
        pinned = Number.isFinite(topOffset) && Math.abs(r.top - topOffset) < 2;
        // Kontrak A (validator: jalur sticky sesaat): kebetulan BERADA di
        // offset ≠ menahan selama interval. isPinned di sini = KLAIM;
        // verifikasi perilaku (isPinVerified/pv/pvc) hanya dari rentang
        // stabil lintas lompatan scroll di extractor.
      }

      out[ids[index] ?? `elem_${index}`] = {
        scrollProgress: progress,
        viewportY: Math.round(r.top),
        viewportX: Math.round(r.left),
        width: Math.round(r.width),
        height: Math.round(r.height),
        opacity: round(parseFloat(cs.opacity) || 0, 2),
        transformMatrix: roundMatrix(cs.transform),
        isPinned: pinned,
        // isPinVerified tidak diisi sampler (klaim sesaat ≠ bukti interval);
        // extractor yang menetapkannya dari kestabilan lintas lompatan.
        isVisible: visible,
        clipPath: cs.clipPath && cs.clipPath !== 'none' ? cs.clipPath : null,
      };
    }
    return out;
  };

  // ── Kanal horizontal (P3) ────────────────────────────────────────────────
  // Predikat scroller = sensor v3 (`hScrollers` di 01-sensor.js): overflow-x
  // auto|scroll dengan scrollWidth > clientWidth + 1, urutan dokumen.
  let hScrollerEls: HTMLElement[] = [];
  bridge.listHScrollers = () => {
    const list = bridge.elements ?? [];
    const ids = bridge.elementIds ?? [];
    const idOf = new Map<Element, string>();
    list.forEach((el, index) => idOf.set(el, ids[index] ?? `elem_${index}`));
    hScrollerEls = Array.from(document.querySelectorAll<HTMLElement>('*')).filter((el) => {
      const cs = getComputedStyle(el);
      return (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
    });
    return hScrollerEls.map((el, index) => ({
      id: idOf.get(el) ?? null,
      index,
      sw: el.scrollWidth,
      cw: el.clientWidth,
      contains: list.filter((child) => child !== el && el.contains(child)).map((child) => idOf.get(child)!),
    }));
  };

  bridge.setHScroll = (index: number, left: number): number => {
    const el = hScrollerEls[index];
    if (!el) return 0;
    el.style.setProperty('scroll-behavior', 'auto', 'important');
    el.scrollLeft = left;
    return el.scrollLeft;
  };

  bridge.readX = (): Record<string, number> => {
    const out: Record<string, number> = {};
    const list = bridge.elements ?? [];
    const ids = bridge.elementIds ?? [];
    for (let index = 0; index < list.length; index += 1) {
      const el = list[index];
      if (!el || !el.isConnected) continue;
      out[ids[index] ?? `elem_${index}`] = Math.round(el.getBoundingClientRect().left * 10) / 10;
    }
    return out;
  };
}

export interface HorizontalPassOptions {
  stepPx: number;
  settleMs: number;
  maxFramesPerScroller?: number;
}

/**
 * H-pass (P3): stimulus horizontal yang sama dengan `scrubH` sensor v3 —
 * setiap scroller digeser scrollLeft 0→maks dengan langkah tetap, posisi x
 * setiap simpul dicatat saat berubah ([scrollLeft aktual, x]). Dijalankan
 * setelah V-pass (window di ujung bawah), sama seperti referensi.
 */
export async function sampleHorizontalPass(
  page: Page,
  options: HorizontalPassOptions,
): Promise<{ record: HPassRecord; hx: Record<string, Record<string, [number, number][]>> }> {
  const stepPx = Math.max(1, options.stepPx);
  const maxFrames = options.maxFramesPerScroller ?? 400;
  const scrollers = await page.evaluate(() => window.__PROBE__!.listHScrollers());
  const windowScrollY = await page.evaluate(() => Math.round(window.scrollY));
  const series: Record<string, Record<string, [number, number][]>> = {};
  const record: HPassRecord = { executed: true, stepPx, windowScrollY, scrollers: [] };

  const settle = async (): Promise<void> => {
    await page.waitForTimeout(options.settleMs);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  };

  for (const scroller of scrollers) {
    const key = String(scroller.index);
    await page.evaluate((index) => window.__PROBE__!.setHScroll(index, 0), scroller.index);
    let frames = 0;
    let maxScrollLeft = 0;
    for (let requested = 0; frames < maxFrames; requested += stepPx) {
      const actual = await page.evaluate(
        ({ index, left }) => window.__PROBE__!.setHScroll(index, left),
        { index: scroller.index, left: requested },
      );
      await settle();
      const positions = await page.evaluate(() => window.__PROBE__!.readX());
      frames += 1;
      maxScrollLeft = Math.max(maxScrollLeft, actual);
      for (const [id, x] of Object.entries(positions)) {
        const perScroller = (series[id] ??= {});
        const points = (perScroller[key] ??= []);
        const last = points[points.length - 1];
        if (!last || last[1] !== x) points.push([actual, x]);
      }
      // scrollLeft ter-clamp → rentang habis (satu frame ter-clamp dicatat).
      if (actual < requested - 0.5) break;
    }
    await page.evaluate((index) => window.__PROBE__!.setHScroll(index, 0), scroller.index);
    record.scrollers.push({ ...scroller, frames, maxScrollLeft });
  }

  // Paritas bridge: hanya seri yang bergerak (>1 titik) yang dipancarkan.
  const hx: Record<string, Record<string, [number, number][]>> = {};
  for (const [id, perScroller] of Object.entries(series)) {
    const moving = Object.fromEntries(Object.entries(perScroller).filter(([, points]) => points.length > 1));
    if (Object.keys(moving).length > 0) hx[id] = moving;
  }
  return { record, hx };
}

export async function sampleScrollStates(
  page: Page,
  options: SampleScrollOptions,
): Promise<SamplingResult> {
  const dirRel = options.screenshotsDirRel ?? 'screenshots';
  const dense: DenseScrollSample[] = [];
  const visual: ScrollSample[] = [];
  let totalScrollHeight = 0;

  const metrics = await page.evaluate(() => window.__PROBE__!.readScrollMetrics());
  const planned = options.denseScan
    ? Math.ceil(metrics.maxScroll / Math.max(120, options.denseStepPx)) + 1
    : 1;
  const denseCount = Math.max(
    options.denseScan ? options.minDenseSamples : 1,
    Math.min(options.maxDenseSamples, planned),
  );

  const progressMap = new Map<string, number>();
  if (options.denseScan) {
    for (let index = 0; index < denseCount; index += 1) {
      const progress = denseCount === 1 ? 0 : index / (denseCount - 1);
      progressMap.set(progress.toFixed(6), progress);
    }
  }
  for (const step of options.steps) progressMap.set(step.toFixed(6), step);
  const progresses = [...progressMap.values()].sort((a, b) => a - b);

  const isVisualStep = (progress: number): boolean =>
    options.captureScreenshots &&
    options.steps.some((step) => Math.abs(step - progress) < 1e-6);

  for (const progress of progresses) {
    const isVisual = isVisualStep(progress);
    const target = await page.evaluate(
      (value) => window.__PROBE__!.scrollToProgress(value),
      progress,
    );

    const settleDeadline = Date.now() + (isVisual ? 1500 : 500);
    while (Date.now() < settleDeadline) {
      const y = await page.evaluate(() => window.__PROBE__!.readScrollY());
      if (Math.abs(y - target.y) < 2) break;
      await page.waitForTimeout(isVisual ? 100 : 40);
    }

    await page.waitForTimeout(isVisual ? options.settleMs : options.denseSettleMs);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );

    const states = await page.evaluate(
      (value) => window.__PROBE__?.snapshotStates?.(value) ?? {},
      progress,
    );
    const actualY = await page.evaluate(() => window.__PROBE__!.readScrollY());
    totalScrollHeight = Math.max(totalScrollHeight, target.maxScroll + metrics.viewportHeight);
    dense.push({ progress, actualY, maxScroll: target.maxScroll, states });

    if (isVisual) {
      await page.evaluate(() => window.__PROBE__?.injectOverlay?.());
      const fileName = `step_${stepLabel(progress)}.png`;
      await page.screenshot({
        path: path.join(options.screenshotsDirAbs, fileName),
        animations: 'allow',
      });
      await page.evaluate(() => window.__PROBE__?.removeOverlay?.());
      visual.push({
        progress,
        requestedY: target.y,
        actualY,
        maxScroll: target.maxScroll,
        screenshot: path.posix.join(dirRel, fileName),
        states,
      });
    }
  }

  return { dense, visual, totalScrollHeight };
}
