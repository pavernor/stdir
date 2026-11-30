import fs from 'fs-extra';
import path from 'node:path';
import type { Page } from 'playwright';
import type {
  DenseScrollSample,
  HPassRecord,
  ProbeBridge,
  ScrollSettleSummary,
  ScrollState,
} from './types.js';
import { GLIDE_MAX_STEPS, GLIDE_STEP_MS, GLIDE_STEP_PX, glideArrivalEnabled, isHorizontalOwner, jumpToScrollProgress, readScrollMax, readScrollOffset, type ScrollDriverKind, type ScrollOwner } from './scroll-owner.js';
import { freezePage, freezeVideosOnPage, pumpUntilSynthetic, syntheticTargetMs, VIDEO_FREEZE_SEC } from './determinism.js';
import {
  calibrateHorizontalScroll,
  calibrateScrollDriver,
  decideHorizontalOwner,
  decideWheelOwner,
  HORIZONTAL_MAIN_CONTAINER_RATIO,
  HORIZONTAL_MIN_MOVE_PX,
  HORIZONTAL_MIN_RANGE_PX,
  medianOf,
  pickBestScrollerCandidate,
  preferContainerScroller,
  type HorizontalScrollCalibration,
  type VerticalScrollerCandidate,
} from './scroll-calibration.js';
import {
  captureSettledFrames,
  captureSettledGeometry,
  describeDocumentMismatch,
  describeHttpFailure,
  stepLabel,
  waitForSplashPreloader,
  waitForViewportImages,
  type SettledFrameOptions,
  type SettledGeometryOptions,
} from './settled-frames.js';

// Re-export modular calibration & settled-frame helpers for 100% backwards-compatibility.
export {
  calibrateHorizontalScroll,
  calibrateScrollDriver,
  captureSettledFrames,
  captureSettledGeometry,
  decideHorizontalOwner,
  decideWheelOwner,
  describeDocumentMismatch,
  describeHttpFailure,
  HORIZONTAL_MAIN_CONTAINER_RATIO,
  HORIZONTAL_MIN_MOVE_PX,
  HORIZONTAL_MIN_RANGE_PX,
  medianOf,
  pickBestScrollerCandidate,
  preferContainerScroller,
  stepLabel,
  waitForSplashPreloader,
  waitForViewportImages,
};
export type { HorizontalScrollCalibration, SettledFrameOptions, SettledGeometryOptions, VerticalScrollerCandidate };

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
  /**
   * Coarse→fine dense scan (default true): sparse sweep first; refine only
   * where consecutive fingerprints differ. Quiet spans stay verified-identical.
   */
  denseAdaptive?: boolean;
  captureScreenshots: boolean;
  screenshotsDirAbs: string;
  screenshotsDirRel?: string;
  /**
   * STAGE113 (opsional): batas waktu konvergensi state per sampel dense (default
   * 1500ms; stop visual 4000ms). Dipakai pengujian untuk membuktikan bahwa batas
   * waktu yang habis BUKAN bukti gerak — lihat SETTLE_MIN_POLLS.
   */
  settleDeadlineMs?: number;
}

export interface DenseAdaptiveSummary {
  mode: 'adaptive' | 'linear';
  fineStepPx: number;
  coarseStepPx: number;
  coarseSamples: number;
  refineSegments: number;
  fineSamplesAdded: number;
  quietSegments: number;
  totalSamples: number;
  /** STAGE114 (B5): statistik durasi per sampel dense (ms) — telemetri, tanpa memangkas akurasi. */
  sampleMs?: { min: number; p50: number; p95: number; max: number };
}

/** Kuantil sederhana dari deret durasi (tanpa dependensi eksternal). */
export function durationStats(values: number[]): { min: number; p50: number; p95: number; max: number } | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))]!;
  return { min: sorted[0]!, p50: pick(0.5), p95: pick(0.95), max: sorted[sorted.length - 1]! };
}

export interface SamplingResult {
  dense: DenseScrollSample[];
  visual: ScrollSample[];
  totalScrollHeight: number;
  settle: ScrollSettleSummary;
  denseAdaptive?: DenseAdaptiveSummary;
}

/**
 * Stable fingerprint of scrub-relevant channels (equality ⇒ quiet segment).
 * Pin-local progress is intentionally absent: coarse samples already carry
 * actualY, and fingerprinting progress would refill every quiet pin.
 */
export function fingerprintScrollStates(states: Record<string, ScrollState>): string {
  const parts: string[] = [];
  for (const id of Object.keys(states).sort()) {
    const s = states[id]!;
    parts.push(
      [
        id,
        Math.round(s.opacity * 1000),
        Math.round(s.viewportY),
        Math.round(s.viewportX),
        Math.round(s.width),
        Math.round(s.height),
        s.isPinned ? 1 : 0,
        s.isVisible ? 1 : 0,
        s.transformMatrix ?? '',
        s.clipPath ?? '',
        s.color ?? '',
        s.bgColor ?? '',
      ].join(':'),
    );
  }
  return parts.join('|');
}

/**
 * Plan Y offsets for adaptive dense scan: coarse grid, then fine fills only
 * inside segments marked `changed` (caller decides from fingerprints).
 *
 * STAGE113 — sadar-anggaran. Tanpa `maxSamples`, langkah coarse tetap
 * `fine × multiplier` dan sweep dihentikan pemanggil begitu anggaran habis:
 * pada dokumen yang lebih panjang dari `maxSamples × coarse` (53.229 px ÷ 100 px
 * = 533 titik > 200) sampel coarse HANYA menutup bagian awal halaman (terukur:
 * shopify-winter2026 berhenti di 19.409 px — 36% pertama; 64% sisanya tanpa
 * sampel dense). Bila `maxSamples` diberikan, langkah coarse dinaikkan agar
 * grid coarse meliputi SELURUH rentang dalam anggaran (selisih langkah dibulatkan
 * ke atas); dokumen yang sudah muat dalam anggaran mendapat grid identik dengan
 * perilaku lama.
 */
export function planAdaptiveDenseYs(
  maxScroll: number,
  fineStepPx: number,
  coarseMultiplier = 4,
  maxSamples?: number,
): { coarseYs: number[]; fineStepPx: number; coarseStepPx: number } {
  const fine = Math.max(8, Math.round(fineStepPx));
  let coarse = Math.max(fine * coarseMultiplier, fine);
  if (maxScroll > 0 && maxSamples !== undefined && maxSamples >= 2) {
    const spanStep = Math.ceil(maxScroll / (maxSamples - 1));
    if (spanStep > coarse) coarse = spanStep;
  }
  if (maxScroll <= 0) return { coarseYs: [0], fineStepPx: fine, coarseStepPx: coarse };
  const coarseYs: number[] = [];
  for (let y = 0; y < maxScroll; y += coarse) coarseYs.push(y);
  if (coarseYs[coarseYs.length - 1] !== maxScroll) coarseYs.push(maxScroll);
  return { coarseYs, fineStepPx: fine, coarseStepPx: coarse };
}

/** Fine Ys strictly between two coarse anchors (exclusive). */
export function planRefineYs(fromY: number, toY: number, fineStepPx: number): number[] {
  const fine = Math.max(8, Math.round(fineStepPx));
  if (toY - fromY <= fine) return [];
  const out: number[] = [];
  for (let y = fromY + fine; y < toY - 0.5; y += fine) out.push(Math.round(y));
  return out;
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
    //
    // KOREKSI 2026-11-11 (madebyigor / ScrollSmoother): wrapper fixed
    // `overflow:hidden` melaporkan delta == windowMax. Seri → WINDOW (wheel
    // nyata menggerakkan window; menulis wrapper.scrollTop menggeser piksel
    // tanpa memberi tahu ScrollTrigger → frame kosong yang tak pernah dilihat
    // pengguna). Aturan statis ini hanya fallback; pemilik scroll ditetapkan
    // secara perilaku oleh calibrateScrollDriver (bridge.scrollDriver).

    const isCoveredByModal = (el: HTMLElement): boolean => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pts: Array<[number, number]> = [
        [vw / 2, vh / 2],
        [vw / 2, vh * 0.8],
        [8, vh / 2],
      ];
      let sawModal = false;
      for (const [px, py] of pts) {
        const hit = document.elementFromPoint(px, py);
        if (!hit || el === hit || el.contains(hit)) return false;
        // Cek apakah elemen penutup adalah overlay fixed penuh-viewport di luar `el`.
        let cur: Element | null = hit;
        let hitInModal = false;
        while (cur && cur !== document.body) {
          const hcs = getComputedStyle(cur);
          if (hcs.position === 'fixed') {
            const hr = cur.getBoundingClientRect();
            if (hr.width >= vw * 0.8 && hr.height >= vh * 0.8 && !el.contains(cur)) {
              hitInModal = true;
              break;
            }
          }
          cur = cur.parentElement;
        }
        if (!hitInModal) return false;
        sawModal = true;
      }
      return sawModal;
    };
    const candidates: Array<{ el: HTMLElement; delta: number }> = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const cs = getComputedStyle(el);
      // STAGE115: kontainer tersembunyi (visibility:hidden / display:none / opacity:0)
      // atau yang 100% tertutup modal fixed penuh-viewport tidak dapat digulir pengguna.
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.05) continue;
      if (el.clientHeight < window.innerHeight * 0.6 || el.clientWidth < window.innerWidth * 0.5) continue;
      const delta = el.scrollHeight - el.clientHeight;
      if (delta <= 200) continue;
      if (isCoveredByModal(el)) continue;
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

    let best: { el: HTMLElement; delta: number } | null = null;
    for (const c of candidates) {
      if (!best || c.delta > best.delta) best = c;
    }
    // Kontainer menang hanya bila rentangnya > window (seri → window).
    if (best && best.delta > 200 && best.delta > windowMax) return best.el;
    // Window owns the range and no competitive container.
    if (windowMax > 200) return null;
    // Window is empty — any remaining container is better than nothing.
    return best?.el ?? null;
  };

  const seenVisible = new WeakSet<Element>();

  const describe = (el: HTMLElement | null): string | null => {
    if (!el) return null;
    if (el.id) return `#${el.id}`;
    const cls = (el.className?.toString?.() ?? '').trim().split(/\s+/).filter(Boolean)[0];
    return cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
  };

  bridge.prepareScroll = (): { driver: ScrollDriverKind; selector: string | null; verified: boolean } => {
    // Pemilik scroll hasil kalibrasi wheel (bila ada) SELALU menang atas
    // tebakan statis; elemen yang terlepas dari DOM dianggap tidak berlaku.
    const calibrated = bridge.scrollDriver;
    const usable = Boolean(calibrated) && (calibrated!.el === null || calibrated!.el.isConnected);
    // STAGE107: transform-scroll (halaman 100vh, wheel mentranslate elemen) —
    // elemen hasil kalibrasi dipakai apa adanya sebagai penggerak transform.
    if (calibrated?.transform && calibrated.el?.isConnected) {
      bridge.scroller = null;
      bridge.xDriver = null;
      bridge.transformDriver = { el: calibrated.el, ...calibrated.transform };
      document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
      return { driver: 'transform', selector: describe(calibrated.el), verified: true };
    }
    bridge.transformDriver = null;
    // STAGE112B: pemilik gulir horizontal (halaman tanpa rentang vertikal) — offset
    // native sumbu-X: `scrollLeft` kontainer penuh/utama atau `scrollX` window.
    // Kalibrasi dilakukan di halaman sekali-pakai (lihat calibrateHorizontalScroll)
    // sehingga state wheel-driven halaman utama tetap murni pada posisi diam.
    if (calibrated?.horizontal && usable) {
      bridge.scroller = null;
      bridge.xDriver = { el: calibrated.el };
      document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
      return {
        driver: calibrated.el ? 'x-container' : 'x-window',
        selector: calibrated.el ? describe(calibrated.el) : null,
        verified: true,
      };
    }
    bridge.xDriver = null;
    bridge.scroller = usable ? calibrated!.el : detectScroller();
    document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
    return {
      driver: bridge.scroller ? 'container' : 'window',
      selector: describe(bridge.scroller),
      verified: usable,
    };
  };

  // Tanda-tangan numerik murah untuk uji konvergensi settle: posisi + opasitas
  // sampai 48 simpul terlacak (merata). Smooth-scroll (ScrollSmoother/Lenis)
  // menggerakkan konten SETELAH offset scroll tercapai; "scrollTop == target"
  // bukan bukti state sudah diam.
  bridge.settleSignature = (): number[] => {
    const list = bridge.elements ?? [];
    const stride = Math.max(1, Math.ceil(list.length / 48));
    const out: number[] = [];
    for (let index = 0; index < list.length; index += stride) {
      const el = list[index];
      if (!el || !el.isConnected) {
        out.push(0, 0);
        continue;
      }
      const r = el.getBoundingClientRect();
      out.push(Math.round(r.top * 10) / 10, Math.round((parseFloat(getComputedStyle(el).opacity) || 0) * 100));
    }
    return out;
  };

  bridge.scrollToProgress = (progress: number): { y: number; maxScroll: number } => {
    // STAGE112B: gulir horizontal — offset virtual = px sepanjang sumbu-X (positif,
    // semantik window.scrollY). Lompatan tidak dianimasi (scroll-behavior: auto).
    const xd = bridge.xDriver;
    if (xd) {
      const el = xd.el;
      const maxScroll = el
        ? Math.max(0, el.scrollWidth - el.clientWidth)
        : Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const y = Math.round(maxScroll * Math.min(1, Math.max(0, progress)));
      if (el) {
        el.style.setProperty('scroll-behavior', 'auto', 'important');
        el.scrollLeft = y;
      } else {
        window.scrollTo({ left: y, top: window.scrollY, behavior: 'instant' as ScrollBehavior });
      }
      return { y, maxScroll };
    }
    // STAGE107: transform-scroll — gerakkan translate elemen, bukan scrollTop/window.
    const td = bridge.transformDriver;
    if (td) {
      const range = Math.abs(td.end - td.start);
      const target = td.start + (td.end - td.start) * Math.min(1, Math.max(0, progress));
      const m = new DOMMatrix(getComputedStyle(td.el).transform === 'none' ? undefined : getComputedStyle(td.el).transform);
      if (td.axis === 'x') m.e = target; else m.f = target;
      td.el.style.transform = m.toString();
      const dirT = Math.sign(td.end - td.start) || 1;
      return { y: Math.round((target - td.start) * dirT) || 0, maxScroll: Math.round(range) }; // || 0: normalisasi -0
    }
    const scroller = bridge.scroller;
    const maxScroll = scroller
      ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const y = Math.round(maxScroll * progress);
    if (scroller) {
      scroller.style.setProperty('scroll-behavior', 'auto', 'important');
      scroller.scrollTop = y;
    } else {
      window.scrollTo({ left: 0, top: y, behavior: 'instant' as ScrollBehavior });
    }
    return { y, maxScroll };
  };

  bridge.readScrollY = (): number => {
    const xd = bridge.xDriver;
    if (xd) return Math.round(xd.el ? xd.el.scrollLeft : window.scrollX);
    const td = bridge.transformDriver;
    if (td) {
      const m = new DOMMatrix(getComputedStyle(td.el).transform === 'none' ? undefined : getComputedStyle(td.el).transform);
      const cur = td.axis === 'x' ? m.e : m.f;
      const dirR = Math.sign(td.end - td.start) || 1;
      return Math.round((cur - td.start) * dirR) || 0; // || 0: normalisasi -0
    }
    const scroller = bridge.scroller;
    return Math.round(scroller ? scroller.scrollTop : window.scrollY);
  };

  bridge.readScrollMetrics = (): { maxScroll: number; viewportHeight: number } => {
    const xd = bridge.xDriver;
    if (xd) {
      // Rentang = lebar konten yang bisa digulir; "viewport" tetap tinggi jendela —
      // dokumen virtual kandidat harus menjaga panggung 100vh tetap di layar.
      return {
        maxScroll: xd.el
          ? Math.max(0, xd.el.scrollWidth - xd.el.clientWidth)
          : Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        viewportHeight: window.innerHeight,
      };
    }
    const td = bridge.transformDriver;
    if (td) {
      return { maxScroll: Math.round(Math.abs(td.end - td.start)), viewportHeight: window.innerHeight };
    }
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
    const retainedSet = new Set<Element>(list);
    const normalizeSnapColor = (raw: string): string | undefined => {
      if (!raw || raw === 'transparent' || raw === 'rgba(0, 0, 0, 0)' || /\/\s*0(?:\.0+)?\s*\)$/.test(raw)) {
        return undefined;
      }
      return raw.replace(/,\s+/g, ',').replace(/\s+/g, ' ').trim();
    };
    for (let index = 0; index < list.length; index += 1) {
      const el = list[index];
      if (!el) continue;
      if (!el.isConnected) {
        if (seenVisible.has(el)) {
          out[ids[index] ?? `elem_${index}`] = {
            scrollProgress: progress,
            viewportY: 0,
            viewportX: 0,
            width: 0,
            height: 0,
            opacity: 0,
            transformMatrix: null,
            isPinned: false,
            isVisible: false,
            styleHidden: true,
            clipPath: null,
          };
        }
        continue;
      }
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
      if (visible) seenVisible.add(el);

      let effOpacity = parseFloat(cs.opacity);
      if (!Number.isFinite(effOpacity)) effOpacity = 0;
      let anc = el.parentElement;
      while (anc && anc !== document.body && !retainedSet.has(anc)) {
        const acs = getComputedStyle(anc);
        const aop = parseFloat(acs.opacity);
        if (Number.isFinite(aop) && aop < 1) effOpacity *= aop;
        anc = anc.parentElement;
      }
      if ((cs.display === 'none' || cs.visibility === 'hidden') && seenVisible.has(el)) {
        effOpacity = 0;
      }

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

      const parsedZi = Number.parseInt(cs.zIndex, 10);
      out[ids[index] ?? `elem_${index}`] = {
        scrollProgress: progress,
        viewportY: Math.round(r.top),
        viewportX: Math.round(r.left),
        width: Math.round(r.width),
        height: Math.round(r.height),
        opacity: round(effOpacity, 2),
        transformMatrix: roundMatrix(cs.transform),
        isPinned: pinned,
        // isPinVerified tidak diisi sampler (klaim sesaat ≠ bukti interval);
        // extractor yang menetapkannya dari kestabilan lintas lompatan.
        isVisible: visible,
        // STAGE112B: tersembunyi gaya ≠ sekadar di luar viewport (lihat ScrollState.styleHidden).
        styleHidden: cs.display === 'none' || cs.visibility === 'hidden',
        clipPath: cs.clipPath && cs.clipPath !== 'none' ? cs.clipPath : null,
        color: normalizeSnapColor(cs.color),
        bgColor: normalizeSnapColor(cs.backgroundColor),
        zIndex: Number.isFinite(parsedZi) ? parsedZi : null,
        position: cs.position || 'static',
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

export interface TimeBurstSample {
  /** Milidetik wall-clock sejak mulai burst. */
  t: number;
  /**
   * State per elemen memakai SKEMA SCROLLSTATE YANG SAMA dengan snapshotStates
   * (`opacity`, `viewportY`, …). Jangan memakai alias pendek (`o`/`y`) di sini:
   * burst membaca fungsi bridge yang sama, jadi nama field harus identik.
   */
  states: Record<string, ScrollState>;
}

/**
 * Time-sampling arm: burst sampling wall-clock IN-BROWSER pada progress tetap.
 * Menangkap tween berbasis waktu (entrance, loader, autoplay) yang hilang dari
 * sumbu scroll. Mengembalikan deret [{t, states}] per elemen tersimpan.
 */
export async function sampleTimeBurst(
  page: Page,
  options: { windowMs: number; intervalMs?: number; progress?: number },
): Promise<TimeBurstSample[]> {
  const intervalMs = options.intervalMs ?? 100;
  const progress = options.progress ?? 0;
  return page.evaluate(
    ({ windowMs: burstMs, intervalMs: tickMs, progress: at }) =>
      new Promise<Array<{ t: number; states: Record<string, unknown> }>>((resolve) => {
        const probe = (
          window as unknown as {
            __PROBE__?: { snapshotStates?: (progress: number) => Record<string, unknown> };
          }
        ).__PROBE__;
        const out: Array<{ t: number; states: Record<string, unknown> }> = [];
        const t0 = performance.now();
        const tick = () => {
          if (probe?.snapshotStates) {
            out.push({ t: Math.round(performance.now() - t0), states: probe.snapshotStates(at) });
          }
          if (performance.now() - t0 >= burstMs || !probe?.snapshotStates) resolve(out);
          else setTimeout(tick, tickMs);
        };
        tick();
      }),
    { windowMs: options.windowMs, intervalMs, progress },
  ) as unknown as Promise<TimeBurstSample[]>;
}

/**
 * Behavioural scroll-owner calibration.
 *
 * Ground truth = TRUSTED wheel input (CDP), i.e. what a real user moves. The
 * loop also doubles as a readiness gate: intro/preloader phases that lock
 * scroll (snap back to 0) are waited out instead of being sampled.
 *
 * Result is stored on `window.__PROBE__.scrollDriver` and honoured by
 * `prepareScroll()`. When wheel input moves nothing before the deadline the
 * evidence says `static-fallback` — callers must surface that as UNVERIFIED.
 */
/**
 * STAGE107/108: deteksi & kalibrasi transform-scroll — halaman dengan maxScroll=0
 * (100vh) di mana wheel justru mentranslate sebuah elemen besar. Sinyal perilaku umum:
 * saat diam tidak ada yang bergerak (bukan auto-drift), saat di-wheel beruntun ada elemen
 * yang rect-nya bergeser >=40px secara monoton sementara window/kontainer tidak bergerak.
 *
 * Kalibrasi dilakukan di HALAMAN SEKALI-PAKAI (load bersih, ditutup setelah ukur) agar
 * halaman utama tidak pernah menerima wheel: banyak situs memberi state "pasca-interaksi"
 * (dixonbaxi: kartu scale 0.95 / opacity 0.86) dan menyimpan posisi internal sendiri —
 * halaman utama harus tetap murni supaya konsisten dengan lengan referensi (load bersih).
 *
 * Kontrak nilai (STAGE108): `start`/`end` adalah nilai ABSOLUT komponen translate matrix
 * (posisi diam alami elemen bisa bukan 0 — dixonbaxi: tx = -18786). Rentang dihitung
 * DETERMINISTIK dari luas konten descendant terhadap kotak layout elemen (clamp scroller
 * standar) ke ujung searah gerak wheel — bukan dari jarak wheel (ber-lerp, bergantung
 * tempo gestur). Mengembalikan null bila tidak terdeteksi.
 */

interface ConvergenceResult {
  converged: boolean;
  waitedMs: number;
  residual: number;
  moving: number[];
  tracked: number;
  /** Jumlah poll yang benar-benar diambil — keputusan settle butuh bukti, bukan sekadar batas waktu. */
  polls: number;
  /**
   * STAGE113: alasan tidak konvergen (lihat ScrollSettleSummary.unconvergedReasons).
   * `moving` = gerak TAK BERURAI (marquee/autoplay/loop — kandidat masker);
   * `settling` = gerak yang MEROSOT (lerp smooth-scroll, entrance finit) — isi
   * masih menuju diam; `signature-length` = tanda tangan tak terbaca;
   * `poll-starved` = tutup keras habis sebelum dua poll stabil.
   */
  reason?: 'moving' | 'settling' | 'signature-length' | 'poll-starved';
}

/** Kontrak STAGE113: keputusan settle minimal diambil atas tiga poll (dua stabil berturut + satu). */
export const SETTLE_MIN_POLLS = 3;

/**
 * In-page (diserialisasi Playwright — tanpa closure Node): loop konvergensi
 * settle dengan jam FRAME halaman.
 *
 * STAGE113 — poll dijadwalkan di dalam halaman, bukan lewat round-trip CDP per
 * poll. Pada halaman dengan main thread jenuh (WebGL software-rendering) tiap
 * round-trip menunggu satu frame penuh (terukur ±0,35–1,8 dtk) dan timer in-page
 * kelaparan oleh loop rAF (`setTimeout 60` → 1,06 dtk) — jadi jeda minimum
 * `pollMs` dihitung pada jam dinding tetapi dijadwalkan lewat rAF: satu frame
 * per poll, spasi antar-poll tetap ≥ `pollMs` (kriteria "diam selama ≥ pollMs"
 * tidak berubah), tanpa biaya round-trip.
 */
export async function settleConvergenceProbe(input: {
  deadlineMs: number;
  hardCapMs: number;
  minPolls: number;
  pollMs: number;
  tolerance: number;
  mask: number[];
}): Promise<ConvergenceResult> {
  const bridge = (window as unknown as { __PROBE__?: { settleSignature?: () => number[] } }).__PROBE__;
  const mask = new Set(input.mask);
  const now = () => performance.now();
  const read = () => (bridge?.settleSignature ? bridge.settleSignature() : []);
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const start = now();
      let done = false;
      let raf = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cancelAnimationFrame(raf);
        resolve();
      };
      const tick = () => {
        if (now() - start >= ms) finish();
        else raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      // Jaring pengaman halaman tersembunyi (rAF ditangguhkan): timer tetap hidup.
      timer = setTimeout(finish, ms);
    });
  const t0 = now();
  let prev = read();
  let polls = 0;
  let stable = 0;
  let residual = Number.POSITIVE_INFINITY;
  let firstResidual = Number.POSITIVE_INFINITY;
  let moving: number[] = [];
  let signatureChanged = false;
  while (now() - t0 < input.deadlineMs || (polls < input.minPolls && now() - t0 < input.hardCapMs)) {
    await sleep(input.pollMs);
    const next = read();
    polls += 1;
    moving = [];
    residual = 0;
    signatureChanged = false;
    if (next.length !== prev.length) {
      // Tanda tangan tak bisa dibandingkan (bridge hilang / daftar elemen berubah):
      // jadikan bacaan ini baseline baru — bukan bukti gerak.
      signatureChanged = true;
      residual = Number.POSITIVE_INFINITY;
    } else {
      for (let i = 0; i < next.length; i += 1) {
        if (mask.has(i)) continue;
        // Slot ganjil = opasitas (×100): 1 unit = 0.01; slot genap = px.
        const d = Math.abs(next[i]! - prev[i]!) / (i % 2 === 1 ? 2 : 1);
        if (d > input.tolerance) moving.push(i);
        if (d > residual) residual = d;
      }
    }
    if (residual > input.tolerance && firstResidual === Number.POSITIVE_INFINITY) firstResidual = residual;
    stable = residual <= input.tolerance ? stable + 1 : 0;
    prev = next;
    if (stable >= 2) {
      return { converged: true, waitedMs: Math.round(now() - t0), residual, moving: [], tracked: next.length, polls };
    }
  }
  // Gerak yang MEROSOT ke bawah setengah dari residual pertama = isi masih mengejar
  // offset (lerp/entrance finit) — bukan loop jam dinding; tidak boleh dimasker.
  const decaying = Number.isFinite(firstResidual) && Number.isFinite(residual) && residual < firstResidual * 0.5;
  const reason: ConvergenceResult['reason'] = signatureChanged
    ? 'signature-length'
    : residual > input.tolerance
      ? (decaying ? 'settling' : 'moving')
      : 'poll-starved';
  return { converged: false, waitedMs: Math.round(now() - t0), residual, moving, tracked: prev.length, polls, reason };
}

/**
 * Wait until the tracked-node signature stops changing (two consecutive polls
 * within `tolerance`), or the deadline. `mask` holds signature slots known to
 * animate on wall-clock time (marquee, autoplay) — they never converge and
 * must not hold every sample hostage.
 *
 * STAGE113 — batas waktu bukan bukti gerak. Pada halaman dengan main thread jenuh
 * (WebGL software-rendering: RAF 3–4/dtk, tiap round-trip ±0,7–1,8 dtk) batas
 * 1,5 dtk hanya cukup untuk SATU poll: halaman sudah diam (residual 0, offset
 * on-target) tetapi tercatat "tidak konvergen" karena belum ada poll kedua
 * (terukur: shopify-winter2026 77/204 sampel `0px residual` → `reference: scroll
 * settle` UNVERIFIED). Keputusan kini mewajibkan ≥ `minPolls` poll (tutup keras
 * 4× batas): halaman diam yang lambat dipoll konvergen jujur setelah dua poll
 * stabil; halaman yang MASIH BERGERAK tetap gagal — residual > toleransi
 * mereset rantai stabil berapa pun banyaknya poll. Tutup keras = 4× batas
 * (sekurang-kurangnya ruang `minPolls` × 8 jeda nominal) agar halaman beku
 * tidak menggantung.
 */
async function waitForStateConvergence(
  page: Page,
  options: { deadlineMs: number; pollMs?: number; tolerance?: number; mask: Set<number>; minPolls?: number },
): Promise<ConvergenceResult> {
  const pollMs = options.pollMs ?? 60;
  const tolerance = options.tolerance ?? 0.5;
  const minPolls = options.minPolls ?? SETTLE_MIN_POLLS;
  const t0 = Date.now();
  try {
    const result = await page.evaluate(settleConvergenceProbe, {
      deadlineMs: options.deadlineMs,
      // Tutup keras: batas 4×, tetapi sekurang-kurangnya ruang untuk `minPolls` poll
      // (tiap poll boleh memakan 8× jeda nominal — halaman jank).
      hardCapMs: Math.max(options.deadlineMs * 4, options.deadlineMs + minPolls * pollMs * 8),
      minPolls,
      pollMs,
      tolerance,
      mask: [...options.mask],
    });
    if (result) return result;
  } catch {
    /* halaman navigasi / berganti dokumen di tengah poll — tanda tangan tak terbaca */
  }
  return {
    converged: false,
    waitedMs: Date.now() - t0,
    residual: Number.POSITIVE_INFINITY,
    moving: [],
    tracked: 0,
    polls: 0,
    reason: 'signature-length',
  };
}

export async function sampleScrollStates(
  page: Page,
  options: SampleScrollOptions,
): Promise<SamplingResult> {
  const dirRel = options.screenshotsDirRel ?? 'screenshots';
  const dense: DenseScrollSample[] = [];
  const visual: ScrollSample[] = [];
  let totalScrollHeight = 0;
  const adaptive = options.denseAdaptive !== false;

  const metrics = await page.evaluate(() => window.__PROBE__!.readScrollMetrics());
  const maxScroll = metrics.maxScroll;


  const isVisualStep = (progress: number): boolean =>
    options.captureScreenshots &&
    options.steps.some((step) => Math.abs(step - progress) < 1e-6);

  // Rest calibration: slots that change while the page is NOT being scrolled
  // are wall-clock animations; exclude them from the convergence test.
  const mask = new Set<number>();
  {
    const rest = await waitForStateConvergence(page, { deadlineMs: 600, mask });
    if (!rest.converged && rest.moving.length < rest.tracked / 2) {
      for (const slot of rest.moving) mask.add(slot);
    }
  }
  const settle: ScrollSettleSummary = {
    samples: 0,
    converged: 0,
    maxResidualPx: 0,
    maxWaitMs: 0,
    maskedSlots: 0,
    unconvergedProgress: [],
  };

  const captured = new Map<string, { fingerprint: string }>();

  // STAGE126: jarak jauh ditempuh dengan langkah ≤400px (protokol kedatangan) —
  // lompatan besar (coarse ±3350px, kembali ke awal segmen refine) meninggalkan
  // mesin keadaan scroll situs di fase basi sebelum sampel direkam.
  const glideDense = async (progress: number): Promise<void> => {
    if (!glideArrivalEnabled()) return;
    const current = await page
      .evaluate(() => ({ y: window.__PROBE__!.readScrollY(), max: window.__PROBE__!.readScrollMetrics().maxScroll }))
      .catch(() => null);
    if (!current || current.max <= 0) return;
    const to = current.max * Math.min(1, Math.max(0, progress));
    const steps = Math.min(GLIDE_MAX_STEPS, Math.ceil(Math.abs(to - current.y) / GLIDE_STEP_PX));
    for (let index = 1; index < steps; index += 1) {
      await page.evaluate(
        (value) => window.__PROBE__!.scrollToProgress(value),
        (current.y + ((to - current.y) * index) / steps) / current.max,
      );
      await page.waitForTimeout(GLIDE_STEP_MS);
    }
  };

  const captureAt = async (progress: number): Promise<string> => {
    const key = progress.toFixed(6);
    if (captured.has(key)) return captured.get(key)!.fingerprint;

    const isVisual = isVisualStep(progress);
    await glideDense(progress);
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

    const convergence = await waitForStateConvergence(page, {
      deadlineMs: isVisual ? 4000 : (options.settleDeadlineMs ?? 1500),
      mask,
    });
    settle.samples += 1;
    settle.maxWaitMs = Math.max(settle.maxWaitMs, convergence.waitedMs);
    settle.pollsMin = Math.min(settle.pollsMin ?? Number.POSITIVE_INFINITY, convergence.polls);
    settle.pollsMax = Math.max(settle.pollsMax ?? 0, convergence.polls);
    if (convergence.converged) {
      settle.converged += 1;
    } else {
      // STAGE113: hanya gerak TAK BERURAI (`moving`) yang boleh dimasker sebagai animasi
      // jam dinding. Gerak yang merosot (`settling` = lerp/entrance) adalah bukti
      // scroll belum berhenti — dulu slotnya ikut dimasker setelah satu kegagalan,
      // sehingga sampel berikutnya "konvergen" padahal isi masih bergerak.
      if (convergence.reason === 'moving' && convergence.moving.length < convergence.tracked / 2) {
        for (const slot of convergence.moving) mask.add(slot);
      }
      if (Number.isFinite(convergence.residual)) {
        settle.maxResidualPx = Math.max(settle.maxResidualPx, Math.round(convergence.residual * 10) / 10);
      }
      // STAGE113: alasan tidak konvergen dicatat jujur — guard settle sejati
      // (`moving`) dibedakan dari kegagalan pembacaan tanda tangan.
      if (convergence.reason) {
        settle.unconvergedReasons = settle.unconvergedReasons ?? { moving: 0, settling: 0, 'signature-length': 0, 'poll-starved': 0 };
        settle.unconvergedReasons[convergence.reason] += 1;
      }
      settle.unconvergedProgress.push(Math.round(progress * 10000) / 10000);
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
    if (Math.abs(actualY - target.y) > 4) {
      settle.offTarget = (settle.offTarget ?? 0) + 1;
    }
    totalScrollHeight = Math.max(totalScrollHeight, target.maxScroll + metrics.viewportHeight);
    dense.push({ progress, actualY, maxScroll: target.maxScroll, states });

    if (isVisual) {
      const fileName = `step_${stepLabel(progress)}.png`;
      await page.screenshot({
        path: path.join(options.screenshotsDirAbs, fileName),
        animations: 'allow',
        timeout: 60_000,
      });
      visual.push({
        progress,
        requestedY: target.y,
        actualY,
        maxScroll: target.maxScroll,
        screenshot: path.posix.join(dirRel, fileName),
        states,
      });
    }

    const fingerprint = fingerprintScrollStates(states);
    captured.set(key, { fingerprint });
    return fingerprint;
  };

  const yToProgress = (y: number): number =>
    maxScroll <= 0 ? 0 : Math.min(1, Math.max(0, y / maxScroll));

  let denseAdaptive: DenseAdaptiveSummary;

  if (!options.denseScan) {
    for (const step of options.steps) await captureAt(step);
    denseAdaptive = {
      mode: 'linear',
      fineStepPx: options.denseStepPx,
      coarseStepPx: options.denseStepPx,
      coarseSamples: 0,
      refineSegments: 0,
      fineSamplesAdded: 0,
      quietSegments: 0,
      totalSamples: dense.length,
    };
  } else if (!adaptive) {
    // Legacy even spacing (unchanged planning: floor step at 120px for count).
    const planned = Math.ceil(maxScroll / Math.max(120, options.denseStepPx)) + 1;
    const denseCount = Math.max(
      options.minDenseSamples,
      Math.min(options.maxDenseSamples, planned),
    );
    const progressMap = new Map<string, number>();
    for (let index = 0; index < denseCount; index += 1) {
      const progress = denseCount === 1 ? 0 : index / (denseCount - 1);
      progressMap.set(progress.toFixed(6), progress);
    }
    for (const step of options.steps) progressMap.set(step.toFixed(6), step);
    for (const progress of [...progressMap.values()].sort((a, b) => a - b)) {
      await captureAt(progress);
    }
    denseAdaptive = {
      mode: 'linear',
      fineStepPx: options.denseStepPx,
      coarseStepPx: Math.max(120, options.denseStepPx),
      coarseSamples: denseCount,
      refineSegments: 0,
      fineSamplesAdded: 0,
      quietSegments: 0,
      totalSamples: dense.length,
    };
  } else {
    const { coarseYs, fineStepPx, coarseStepPx } = planAdaptiveDenseYs(maxScroll, options.denseStepPx, 4, options.maxDenseSamples);
    // STAGE114 (B2): stop visual digabungkan ke grid coarse MENAIK sejak awal, sehingga
    // tidak ada lompatan mundur di akhir sweep (stop 0.25/0.5/0.75 yang tidak tepat di
    // grid coarse dulu direkam SETELAH menyentuh dasar halaman — lompatan ke atas memicu
    // nav "show on scroll-up" dan state hantu arah-scroll: sondaven elem_2 {s:0.25,y:0}).
    const visualProgresses = options.captureScreenshots ? [...options.steps].sort((a, b) => a - b) : [];
    const coarseSet = new Set(coarseYs);
    for (const step of visualProgresses) {
      const y = Math.round(step * maxScroll);
      if (!coarseSet.has(y)) coarseYs.push(y);
    }
    coarseYs.sort((a, b) => a - b);
    const coarseCaptured: { y: number; fingerprint: string }[] = [];
    const sampleDurations: number[] = [];
    for (const y of coarseYs) {
      if (dense.length >= options.maxDenseSamples) break;
      const startedAt = Date.now();
      coarseCaptured.push({ y, fingerprint: await captureAt(yToProgress(y)) });
      sampleDurations.push(Date.now() - startedAt);
    }

    let refineSegments = 0;
    let fineSamplesAdded = 0;
    let quietSegments = 0;
    for (let index = 0; index < coarseCaptured.length - 1; index += 1) {
      const fromY = coarseCaptured[index]!.y;
      const toY = coarseCaptured[index + 1]!.y;
      const fpA = coarseCaptured[index]!.fingerprint;
      const fpB = coarseCaptured[index + 1]!.fingerprint;
      if (fpA === fpB) {
        quietSegments += 1;
        continue;
      }
      refineSegments += 1;
      for (const y of planRefineYs(fromY, toY, fineStepPx)) {
        if (dense.length >= options.maxDenseSamples) break;
        const before = dense.length;
        const startedAt = Date.now();
        await captureAt(yToProgress(y));
        sampleDurations.push(Date.now() - startedAt);
        if (dense.length > before) fineSamplesAdded += 1;
      }
    }

    // STAGE114 (B2): stop visual adalah jangkar bukti — selalu direkam (sudah ada di grid
    // coarse; baris ini hanya jaring pengaman untuk mode tanpa denseScan atau saat
    // coarse dibatasi anggaran).
    for (const step of options.steps) {
      if (captured.has(step.toFixed(6))) continue;
      const startedAt = Date.now();
      await captureAt(step);
      sampleDurations.push(Date.now() - startedAt);
    }

    denseAdaptive = {
      mode: 'adaptive',
      fineStepPx,
      coarseStepPx,
      coarseSamples: coarseCaptured.length,
      refineSegments,
      fineSamplesAdded,
      quietSegments,
      totalSamples: dense.length,
      ...(durationStats(sampleDurations) ? { sampleMs: durationStats(sampleDurations) } : {}),
    };
  }

  // Keep dense ordered by progress (adaptive refine inserts mid-range).
  dense.sort((a, b) => a.progress - b.progress);
  visual.sort((a, b) => a.progress - b.progress);
  settle.maskedSlots = mask.size;
  return { dense, visual, totalScrollHeight, settle, denseAdaptive };
}
