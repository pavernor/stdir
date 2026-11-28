import fs from 'fs-extra';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  DenseScrollSample,
  HPassRecord,
  ProbeBridge,
  ReferenceFrameEvidence,
  ScrollDriverEvidence,
  ScrollSettleSummary,
  ScrollState,
  SettledGeometrySample,
} from './types.js';
import { isHorizontalOwner, jumpToScrollProgress, ownerFromEvidence, readScrollMax, readScrollOffset, type ScrollDriverKind, type ScrollOwner } from './scroll-owner.js';
import { freezePage, freezeVideosOnPage, pumpUntilSynthetic, syntheticTargetMs, VIDEO_FREEZE_SEC } from './determinism.js';
import { installDomPruner } from './dom-pruner.js';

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

export type VerticalScrollerCandidate = {
  delta: number;
};

/**
 * STATIC fallback rule (used only when behavioural calibration is impossible,
 * e.g. the page has no wheel-reachable range).
 *
 * A container owns vertical scroll only when it has STRICTLY more range than
 * the window (STAGE74 semantics). A tie goes to the window: a fixed
 * `overflow:hidden` wrapper that mirrors the document height (ScrollSmoother,
 * transform-proxy smooth scroll) reports the SAME delta as the window, but
 * real input moves the window — writing `wrapper.scrollTop` shifts pixels
 * without notifying the page's scroll logic, producing frames no user sees.
 *
 * No id/class heuristics here on purpose: ownership is decided by measured
 * behaviour (`calibrateScrollDriver`), never by a site-specific name.
 */
export function preferContainerScroller(
  windowMax: number,
  best: VerticalScrollerCandidate | null,
): boolean {
  if (!best || best.delta <= 200) return false;
  return best.delta > windowMax;
}

/** Largest-range candidate; first one wins on equal range (document order). */
export function pickBestScrollerCandidate<T extends VerticalScrollerCandidate>(
  candidates: T[],
): T | null {
  let best: T | null = null;
  for (const c of candidates) {
    if (!best || c.delta > best.delta) best = c;
  }
  return best;
}

/**
 * Decide the scroll owner from what TRUSTED wheel input actually moved.
 * `windowMoved` / `containerMoved` are px advanced that also stayed advanced
 * on a second read (a scroll-locked intro snaps back to 0 and yields 0 here).
 */
export function decideWheelOwner(input: {
  windowMoved: number;
  containerMoved: number;
  containerRange: number;
  largestRange: number;
}): 'window' | 'container' | 'inconclusive' {
  const MIN_MOVE = 8;
  if (input.windowMoved >= MIN_MOVE) return 'window';
  if (input.containerMoved >= MIN_MOVE) {
    // A small nested scroll area under the cursor is not the page scroller.
    return input.containerRange >= input.largestRange * 0.5 ? 'container' : 'inconclusive';
  }
  return 'inconclusive';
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
async function calibrateTransformScroll(
  context: BrowserContext,
  url: string,
  tickPx: number,
): Promise<{ selector: string; axis: 'x' | 'y'; start: number; end: number; measured?: boolean } | null> {
  // Halaman sekali-pakai wajib bisa dibuat (konteks dari browser.newContext()). Bila tidak
  // (konteks default dari browser.newPage()), JANGAN kalibrasi di halaman utama — itu akan
  // mencemarinya dengan wheel; kembalikan null → static-fallback seperti sebelum STAGE107.
  let page: Page;
  try {
    page = await context.newPage();
  } catch {
    return null;
  }
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined);
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
    const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
    const minArea = viewport.width * viewport.height * 0.2;
    type Base = { sel: string; x: number; y: number; e: number; f: number; pure: boolean };
    const snap = () =>
      page.evaluate((minAreaArg: number) => {
        const selOf = (el: HTMLElement): string => {
          const cls = (el.className?.toString?.() ?? '').trim().split(/\s+/).filter(Boolean)[0] ?? '';
          return el.id ? `#${el.id}` : cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
        };
        const out: Array<{ sel: string; x: number; y: number; e: number; f: number; pure: boolean }> = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
          const cs = getComputedStyle(el);
          if (!cs.transform || cs.transform === 'none') continue;
          const r = el.getBoundingClientRect();
          if (r.width * r.height < minAreaArg && r.width < window.innerWidth * 0.4) continue;
          let e = 0; let f = 0; let pure = false;
          try {
            const m = new DOMMatrix(cs.transform);
            e = m.e; f = m.f;
            pure = Math.abs(m.a - 1) < 1e-3 && Math.abs(m.d - 1) < 1e-3 && Math.abs(m.b) < 1e-3 && Math.abs(m.c) < 1e-3;
          } catch { pure = false; }
          out.push({ sel: selOf(el), x: r.x, y: r.y, e, f, pure });
        }
        (window as unknown as { __tCalib?: unknown }).__tCalib = out;
        return out.length;
      }, minArea);
    const readBase = (): Promise<Base[]> =>
      page.evaluate(() => (window as unknown as { __tCalib?: Base[] }).__tCalib ?? []);
    const diffFromBase = (sel?: string) =>
      page.evaluate((only) => {
        const base = (window as unknown as { __tCalib?: Array<{ sel: string; x: number; y: number }> }).__tCalib ?? [];
        return base
          .filter((b) => !only || b.sel === only)
          .map((b) => {
            const el = document.querySelector(b.sel);
            if (!el) return { sel: b.sel, dx: 0, dy: 0 };
            const r = el.getBoundingClientRect();
            return { sel: b.sel, dx: r.x - b.x, dy: r.y - b.y };
          });
      }, sel);

    let n = await snap();
    // Halaman mungkin masih animasi entrance: ulangi snapshot sampai diam (maks 3×).
    for (let attempt = 0; attempt < 3 && n > 0; attempt += 1) {
      await page.waitForTimeout(1000);
      const drift = await diffFromBase();
      if (!drift.some((d) => Math.abs(d.dx) >= 40 || Math.abs(d.dy) >= 40)) break;
      n = await snap();
      if (attempt === 2) return null; // auto-drift berkelanjutan = bukan wheel-driven
    }
    if (n === 0) return null;
    const base = await readBase();

    // Gestur wheel beruntun (banyak situs hanya merespons rantai event, bukan event tunggal).
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    for (let i = 0; i < 3; i += 1) {
      await page.mouse.wheel(0, tickPx);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(300);
    const after1 = await diffFromBase();
    const moved = after1
      .filter((d) => Math.abs(d.dx) >= 40 || Math.abs(d.dy) >= 40)
      .sort((a, b) => Math.max(Math.abs(b.dx), Math.abs(b.dy)) - Math.max(Math.abs(a.dx), Math.abs(a.dy)))[0];
    if (!moved) return null;
    const axis: 'x' | 'y' = Math.abs(moved.dx) >= Math.abs(moved.dy) ? 'x' : 'y';
    const firstDelta = axis === 'x' ? moved.dx : moved.dy;
    const dir = Math.sign(firstDelta);
    const baseEntry = base.find((b) => b.sel === moved.sel);
    if (!baseEntry) return null;
    // Nilai ABSOLUT translate saat diam (komponen matrix sumbu dominan).
    const rest = axis === 'x' ? baseEntry.e : baseEntry.f;

    // Rentang geometris: kotak layout elemen & luas konten descendant dalam koordinat
    // pra-translate (translasi saat ini dikurangi), clamp "konten selalu menutupi kotak".
    const geo = baseEntry.pure
      ? await page
          .evaluate(({ sel, ax }: { sel: string; ax: 'x' | 'y' }) => {
            const el = document.querySelector(sel);
            if (!(el instanceof HTMLElement)) return null;
            const tf = getComputedStyle(el).transform;
            const t = tf === 'none' ? 0 : (ax === 'x' ? new DOMMatrix(tf).e : new DOMMatrix(tf).f);
            const r = el.getBoundingClientRect();
            const boxLo = (ax === 'x' ? r.left : r.top) - t;
            const boxHi = (ax === 'x' ? r.right : r.bottom) - t;
            let cMin = Number.POSITIVE_INFINITY;
            let cMax = Number.NEGATIVE_INFINITY;
            for (const d of Array.from(el.querySelectorAll('*'))) {
              const dr = d.getBoundingClientRect();
              if (dr.width === 0 || dr.height === 0) continue;
              const lo = (ax === 'x' ? dr.left : dr.top) - t;
              const hi = (ax === 'x' ? dr.right : dr.bottom) - t;
              if (lo < cMin) cMin = lo;
              if (hi > cMax) cMax = hi;
            }
            if (!Number.isFinite(cMin) || !Number.isFinite(cMax) || cMax - cMin <= (boxHi - boxLo)) return null;
            return { lo: boxHi - cMax, hi: boxLo - cMin };
          }, { sel: moved.sel, ax: axis })
          .catch(() => null)
      : null;
    let end: number;
    let measured = false;
    if (geo) {
      // Ujung searah gerak wheel; bila arah itu sudah mentok (<40px), pakai ujung satunya.
      const forward = dir < 0 ? geo.lo : geo.hi;
      end = Math.abs(forward - rest) >= 40 ? forward : (dir < 0 ? geo.hi : geo.lo);
    } else {
      // Fallback terukur (tidak deterministik px-perfect): pergeseran setelah burst.
      await page.waitForTimeout(900);
      const d = (await diffFromBase(moved.sel))[0];
      end = rest + (d ? (axis === 'x' ? d.dx : d.dy) : firstDelta);
      measured = true;
    }
    if (Math.abs(end - rest) < 40) return null;
    return { selector: moved.sel, axis, start: rest, end, measured };
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** Kontrak STAGE112B: rentang gulir horizontal minimum agar sebuah permukaan dianggap scrollable. */
export const HORIZONTAL_MIN_RANGE_PX = 200;
/** Gerak minimum (px) yang dibuktikan wheel tepercaya — paritas `decideWheelOwner`. */
export const HORIZONTAL_MIN_MOVE_PX = 8;
/** Kontainer "penuh/utama": minimal 50% lebar DAN 50% tinggi viewport. */
export const HORIZONTAL_MAIN_CONTAINER_RATIO = 0.5;

export interface HorizontalScrollCalibration {
  kind: 'x-window' | 'x-container';
  /** Selektor unik pemilik (null = window). */
  selector: string | null;
  /** Rentang horizontal SAAT DIAM (`scrollWidth − clientWidth`, px). */
  range: number;
  /** Pergeseran horizontal isi yang dibuktikan wheel tepercaya (px). */
  movedPx: number;
  readyAfterMs: number;
  /** Jumlah kandidat geometris (window + kontainer penuh/utama) sebelum verifikasi. */
  candidates: number;
}

/**
 * Pure: putuskan pemilik horizontal dari bukti wheel.
 *
 * `windowMoved` = Δ`scrollX`; `candidates` = bukti per kontainer (urutan dokumen):
 * `contentMoved` (median |Δleft| elemen isi yang bergerak ≥ ambang, dengan jumlah
 * penggerak ≥ 10% sampel), `nativeMoved` (Δ`scrollLeft` sendiri), `range`.
 * Window menang bila `scrollX` maju; jika tidak, kontainer TERBESAR yang isinya
 * terbukti bergeser horizontal (bukan vertikal: `vertical` = median |Δtop|
 * penggerak harus lebih kecil dari `contentMoved`).
 */
export function decideHorizontalOwner(input: {
  windowMoved: number;
  windowRange: number;
  candidates: Array<{ contentMoved: number; nativeMoved: number; vertical: number; range: number }>;
}): { kind: 'x-window' | 'x-container'; index: number; movedPx: number } | null {
  const MIN_MOVE = HORIZONTAL_MIN_MOVE_PX;
  if (input.windowRange >= HORIZONTAL_MIN_RANGE_PX && input.windowMoved >= MIN_MOVE) {
    return { kind: 'x-window', index: -1, movedPx: input.windowMoved };
  }
  let bestIndex = -1;
  let bestMoved = 0;
  let bestRange = 0;
  for (let index = 0; index < input.candidates.length; index += 1) {
    const c = input.candidates[index]!;
    const moved = Math.max(c.contentMoved, c.nativeMoved);
    if (moved < MIN_MOVE) continue;
    if (c.contentMoved >= MIN_MOVE && c.vertical >= c.contentMoved) continue; // gerak dominan vertikal
    if (c.range < HORIZONTAL_MIN_RANGE_PX) continue;
    if (bestIndex < 0 || c.range > bestRange) {
      bestIndex = index;
      bestMoved = moved;
      bestRange = c.range;
    }
  }
  return bestIndex >= 0 ? { kind: 'x-container' as const, index: bestIndex, movedPx: bestMoved } : null;
}

/** Median dari daftar angka (kosong → 0). */
export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : ((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * STAGE112B — kalibrasi scroll HORIZONTAL pada halaman tanpa rentang vertikal
 * (`maxScrollY === 0`, bukan transform-scroll STAGE107).
 *
 * Dijalankan di HALAMAN SEKALI-PAKAI (load bersih, ditutup setelah ukur): banyak
 * situs menerjemahkan isi kontainer dari state wheel internal (Lenis/GSAP) yang
 * tidak bisa di-rewind — halaman utama harus tetap murni pada posisi diam.
 *
 * 1. Kandidat geometris: window (`scrollWidth − clientWidth ≥ 200`) dan kontainer
 *    penuh/utama (`≥ 50%` lebar & tinggi viewport, rentang ≥ 200) yang offset
 *    natifnya bisa ditulis programatik (`scrollLeft`; `overflow: clip|visible`
 *    bukan scroll container → dilewati).
 * 2. Verifikasi perilaku: isi tidak boleh auto-drift saat diam, lalu WHEEL
 *    tepercaya (CDP) di dalam kotak kandidat harus menggeser isi kontainer itu
 *    secara horizontal ≥ 8px dan pergeseran itu bertahan pada bacaan kedua.
 *    Halaman 100vh statis dengan strip lebar tersembunyi (rentang ≥ 200 tetapi
 *    tidak digulir wheel) GAGAL di sini → tetap static-fallback.
 * 3. Rentang = `scrollWidth − clientWidth` SAAT DIAM (kontainer yang
 *    menerjemahkan isinya bisa menyusut setelah bergerak).
 *
 * Offset stop kemudian ditulis natif (`scrollLeft`/`scrollX`): pada kontainer
 * wheel-virtualisasi dengan deck berdampingan, keadaan diam pada displacement
 * yang sama identik posisinya (terukur: kolom `[-340.3, -92.2, 155.8, …]` pada
 * wheel-Lenis maupun `scrollLeft` 400px) — deterministik dan bisa di-rewind.
 */
export async function calibrateHorizontalScroll(
  context: BrowserContext,
  url: string,
  tickPx = 240,
): Promise<HorizontalScrollCalibration | null> {
  let page: Page;
  try {
    page = await context.newPage();
  } catch {
    return null;
  }
  const t0 = Date.now();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined);
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
    const viewport = page.viewportSize() ?? { width: 1440, height: 900 };

    // (1) kandidat geometris + uji daya-gerak programatik (ditulis lalu dikembalikan).
    const collected = await page.evaluate(
      ({ minRange, mainRatio }) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // Selektor unik: id unik → `#id`; jika tidak, rantai tag:nth-child sampai leluhur unik.
        const uniquePath = (el: Element): string | null => {
          if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${CSS.escape(el.id)}`;
          const parts: string[] = [];
          for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
            if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
              parts.unshift(`#${CSS.escape(node.id)}`);
              break;
            }
            const siblings = Array.from(node.parentElement?.children ?? []);
            parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
          }
          if (parts.length === 0) return 'html';
          const path = parts.join(' > ');
          return document.querySelector(path) === el ? path : null;
        };
        type Cand = {
          kind: 'window' | 'container';
          el: HTMLElement | null;
          selector: string | null;
          range: number;
          box: [number, number, number, number];
        };
        const cands: Cand[] = [];
        const de = document.documentElement;
        const winRange = de.scrollWidth - de.clientWidth;
        if (winRange >= minRange) {
          const prevX = window.scrollX;
          window.scrollTo({ left: Math.min(200, winRange), top: window.scrollY, behavior: 'instant' as ScrollBehavior });
          const drivable = window.scrollX !== prevX;
          window.scrollTo({ left: prevX, top: window.scrollY, behavior: 'instant' as ScrollBehavior });
          if (drivable) cands.push({ kind: 'window', el: null, selector: null, range: winRange, box: [0, 0, vw, vh] });
        }
        const mainRatioW = vw * mainRatio;
        const mainRatioH = vh * mainRatio;
        for (const el of [document.body, ...Array.from(document.querySelectorAll<HTMLElement>('body *'))]) {
          if (!(el instanceof HTMLElement)) continue;
          if (el.clientWidth < mainRatioW || el.clientHeight < mainRatioH) continue;
          const range = el.scrollWidth - el.clientWidth;
          if (range < minRange) continue;
          const ov = getComputedStyle(el).overflowX;
          if (ov !== 'auto' && ov !== 'scroll' && ov !== 'hidden' && ov !== 'overlay') continue;
          const prev = el.scrollLeft;
          el.scrollLeft = Math.min(200, range);
          const drivable = el.scrollLeft !== prev;
          el.scrollLeft = prev;
          if (!drivable) continue;
          const selector = uniquePath(el);
          if (!selector) continue;
          const r = el.getBoundingClientRect();
          cands.push({ kind: 'container', el, selector, range, box: [r.left, r.top, r.width, r.height] });
        }
        // Sampel elemen isi per kandidat (identitas elemen disimpan di halaman agar
        // bacaan sebelum/sesudah wheel membandingkan elemen yang sama).
        const holder = (window as unknown as { __hcalib?: unknown }).__hcalib as
          | { cands: Array<Cand & { els: Element[] }> }
          | undefined;
        (window as unknown as { __hcalib?: unknown }).__hcalib = { cands: [] };
        const store = (window as unknown as { __hcalib: { cands: Array<Cand & { els: Element[] }> } }).__hcalib;
        for (const c of cands) {
          const all = Array.from((c.el ?? document.body).querySelectorAll('*'));
          const sized = all.filter((n) => {
            const r = n.getBoundingClientRect();
            return r.width >= 1 && r.height >= 1;
          });
          const stride = Math.max(1, Math.ceil(sized.length / 400));
          const els: Element[] = [];
          for (let i = 0; i < sized.length; i += stride) els.push(sized[i]!);
          store.cands.push({ ...c, els });
        }
        void holder;
        return store.cands.map((c) => ({ kind: c.kind, selector: c.selector, range: c.range, box: c.box }));
      },
      { minRange: HORIZONTAL_MIN_RANGE_PX, mainRatio: HORIZONTAL_MAIN_CONTAINER_RATIO },
    );
    if (!collected || collected.length === 0) return null;

    type Read = { windowX: number; windowY: number; lefts: number[][]; tops: number[][]; scrollLefts: number[] };
    const read = (): Promise<Read> =>
      page.evaluate(() => {
        const store = (window as unknown as { __hcalib: { cands: Array<{ el: HTMLElement | null; els: Element[] }> } }).__hcalib;
        const lefts: number[][] = [];
        const tops: number[][] = [];
        const scrollLefts: number[] = [];
        for (const c of store.cands) {
          const l: number[] = [];
          const t: number[] = [];
          for (const n of c.els) {
            const r = n.getBoundingClientRect();
            l.push(r.left);
            t.push(r.top);
          }
          lefts.push(l);
          tops.push(t);
          scrollLefts.push(c.el ? c.el.scrollLeft : window.scrollX);
        }
        return { windowX: window.scrollX, windowY: window.scrollY, lefts, tops, scrollLefts };
      });
    const median = medianOf;
    const movement = (base: Read, now: Read) =>
      base.lefts.map((lefts, index) => {
        const tops = base.tops[index] ?? [];
        const dl: number[] = [];
        const dt: number[] = [];
        for (let i = 0; i < lefts.length; i += 1) {
          const d = (now.lefts[index]?.[i] ?? 0) - (lefts[i] ?? 0);
          if (Math.abs(d) >= HORIZONTAL_MIN_MOVE_PX) {
            dl.push(d);
            dt.push(Math.abs((now.tops[index]?.[i] ?? 0) - (tops[i] ?? 0)));
          }
        }
        const need = Math.max(3, Math.ceil(lefts.length * 0.1));
        const contentMoved = dl.length >= need ? Math.abs(median(dl)) : 0;
        // Pergeseran vertikal TERBESAR di sampel: animasi entrance (panel meluncur
        // masuk dari bawah) masih berjalan → halaman belum diam.
        let maxTopShift = 0;
        for (let i = 0; i < tops.length; i += 1) {
          const shift = Math.abs((now.tops[index]?.[i] ?? 0) - (tops[i] ?? 0));
          if (shift > maxTopShift) maxTopShift = shift;
        }
        return {
          contentMoved,
          vertical: dl.length >= need ? median(dt) : 0,
          nativeMoved: Math.abs((now.scrollLefts[index] ?? 0) - (base.scrollLefts[index] ?? 0)),
          range: collected[index]?.range ?? 0,
          maxTopShift,
        };
      });
    /** True bila halaman masih bergerak (entrance / auto-drift / scroll vertikal). */
    const restless = (before: Read, after: Read): boolean =>
      Math.abs(after.windowY - before.windowY) >= HORIZONTAL_MIN_MOVE_PX ||
      movement(before, after).some((m) => m.contentMoved >= HORIZONTAL_MIN_MOVE_PX || m.maxTopShift >= 40);

    // (1b) tunggu entrance selesai: kotak kandidat & isinya tidak lagi bergeser
    // (2 bacaan diam berurutan; batas 10 dtk). Situs nyata meluncurkan panel
    // horizontal masuk dari bawah selama ±2–3 dtk setelah load — wheel yang
    // dikirim sebelum waktunya tidak direspons dan deteksi menjadi palsu-negatif.
    const settleDeadline = Date.now() + 10000;
    let stillReads = 0;
    while (Date.now() < settleDeadline && stillReads < 2) {
      const before = await read();
      await page.waitForTimeout(450);
      const after = await read();
      stillReads = restless(before, after) ? 0 : stillReads + 1;
    }

    // (2a) keadaan diam: isi yang auto-drift (marquee) bukan bukti wheel.
    const rest0 = await read();
    await page.waitForTimeout(600);
    const rest1 = await read();
    if (movement(rest0, rest1).some((m) => m.contentMoved >= HORIZONTAL_MIN_MOVE_PX)) return null;

    // (2b) verifikasi wheel: pointer di dalam kotak kandidat terbesar dahulu.
    const order = collected
      .map((c, index) => ({ index, range: c.range }))
      .sort((a, b) => b.range - a.range || a.index - b.index)
      .slice(0, 3);
    let owner: ReturnType<typeof decideHorizontalOwner> = null;
    for (const { index } of order) {
      // Kotak dibaca ULANG saat wheel (posisi saat diam — bukan saat kandidat
      // dikumpulkan, ketika panel entrance bisa saja masih di luar viewport).
      const liveBox = collected[index]!.kind === 'window'
        ? null
        : await page.evaluate((sel: string) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return [r.left, r.top, r.width, r.height] as [number, number, number, number];
          }, collected[index]!.selector!)
            .catch((): [number, number, number, number] | null => null);
      const box = liveBox ?? collected[index]!.box;
      const cx = collected[index]!.kind === 'window'
        ? viewport.width / 2
        : Math.min(viewport.width - 8, Math.max(8, box[0] + box[2] / 2));
      const cy = collected[index]!.kind === 'window'
        ? viewport.height / 2
        : Math.min(viewport.height - 8, Math.max(8, box[1] + box[3] / 2));
      await page.mouse.move(cx, cy);
      const base = await read();
      // Gestur beruntun: banyak situs hanya merespons rantai event wheel.
      for (let i = 0; i < 3; i += 1) {
        await page.mouse.wheel(0, tickPx);
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(300);
      const early = await read();
      await page.waitForTimeout(350);
      const late = await read();
      // Gerak sesaat yang snap balik (intro lock) bukan bukti.
      if (movement(base, early).every((m) => m.contentMoved < HORIZONTAL_MIN_MOVE_PX) && Math.abs(early.windowX - base.windowX) < HORIZONTAL_MIN_MOVE_PX) continue;
      owner = decideHorizontalOwner({
        windowMoved: late.windowX - base.windowX,
        windowRange: collected.find((c) => c.kind === 'window')?.range ?? 0,
        candidates: movement(base, late),
      });
      if (owner) break;
    }
    if (!owner) return null;
    const chosen = owner.index >= 0 ? collected[owner.index] : collected.find((c) => c.kind === 'window');
    if (!chosen) return null;
    return {
      kind: owner.kind,
      selector: chosen.selector,
      range: Math.round(chosen.range),
      movedPx: Math.round(owner.movedPx),
      readyAfterMs: Date.now() - t0,
      candidates: collected.length,
    };
  } finally {
    await page.close().catch(() => undefined);
  }
}

export async function calibrateScrollDriver(
  page: Page,
  options: { deadlineMs?: number; tickPx?: number } = {},
): Promise<ScrollDriverEvidence> {
  const deadlineMs = options.deadlineMs ?? 30000;
  const tickPx = options.tickPx ?? 240;
  await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');

  // Snapshot offsets of the window and every plausible container; `diff`
  // reports what advanced since the last snapshot (element identity kept
  // in-page so DOM churn between reads cannot misattribute movement).
  const snapshot = () =>
    page.evaluate(() => {
      const holder = window as unknown as {
        __PROBE__?: Record<string, unknown>;
        __scrollCalib?: { windowY: number; tops: Map<HTMLElement, number> };
      };
      holder.__PROBE__ ??= {};
      const tops = new Map<HTMLElement, number>();
      let largest = 0;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const probePts: Array<[number, number]> = [
        [vw / 2, vh / 2],
        [vw / 2, vh * 0.8],
        [8, vh / 2],
      ];
      const isCoveredByModal = (el: HTMLElement): boolean => {
        let sawModal = false;
        for (const [px, py] of probePts) {
          const hit = document.elementFromPoint(px, py);
          if (!hit || el === hit || el.contains(hit)) return false;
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
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        if (el.clientHeight < window.innerHeight * 0.6 || el.clientWidth < window.innerWidth * 0.5) continue;
        const delta = el.scrollHeight - el.clientHeight;
        if (delta <= 200) continue;
        const cs = getComputedStyle(el);
        // STAGE115: kontainer tersembunyi (mis. drawer visibility:hidden) atau yang
        // tertutup penuh oleh modal fixed penuh-viewport tidak dapat digulir pengguna —
        // kecualikan agar tidak menyabotase kalibrasi wheel.
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.05) continue;
        if (!/(auto|scroll|overlay|hidden)/.test(cs.overflowY)) continue;
        if (isCoveredByModal(el)) continue;
        tops.set(el, el.scrollTop);
        if (delta > largest) largest = delta;
      }
      holder.__scrollCalib = { windowY: window.scrollY, tops };
      const windowMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      return { windowMax, largestContainer: largest };
    });

  const diff = () =>
    page.evaluate(() => {
      const holder = window as unknown as {
        __scrollCalib?: { windowY: number; tops: Map<HTMLElement, number> };
        __scrollCalibMoved?: HTMLElement | null;
      };
      const base = holder.__scrollCalib;
      if (!base) return { windowMoved: 0, containerMoved: 0, containerRange: 0, selector: null as string | null };
      let moved: HTMLElement | null = null;
      let movedPx = 0;
      let movedRange = 0;
      for (const [el, top] of base.tops) {
        if (!el.isConnected) continue;
        const px = el.scrollTop - top;
        const range = el.scrollHeight - el.clientHeight;
        if (px >= 8 && range > movedRange) {
          moved = el;
          movedPx = px;
          movedRange = range;
        }
      }
      holder.__scrollCalibMoved = moved;
      const cls = moved ? (moved.className?.toString?.() ?? '').trim().split(/\s+/).filter(Boolean)[0] : '';
      const selector = !moved
        ? null
        : moved.id
          ? `#${moved.id}`
          : cls
            ? `${moved.tagName.toLowerCase()}.${cls}`
            : moved.tagName.toLowerCase();
      return {
        windowMoved: Math.round(window.scrollY - base.windowY),
        containerMoved: Math.round(movedPx),
        containerRange: movedRange,
        selector,
      };
    });

  const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
  const points: Array<[number, number]> = [
    [viewport.width / 2, viewport.height / 2],
    [viewport.width / 2, viewport.height * 0.8],
    [8, viewport.height / 2],
  ];

  const t0 = Date.now();
  const first = await snapshot();
  const evidence: ScrollDriverEvidence = {
    driver: 'window',
    selector: null,
    method: 'static-fallback',
    readyAfterMs: 0,
    lockedAttempts: 0,
    wheelMovedPx: { window: 0, container: 0 },
    windowMax: first.windowMax,
  };
  if (first.windowMax <= 200 && first.largestContainer <= 200) {
    // STAGE107/108: sebelum static-fallback, deteksi transform-scroll — halaman 100vh
    // di mana wheel mentranslate elemen besar sementara window/kontainer tidak bergerak.
    // Dikalibrasi di halaman sekali-pakai agar halaman utama tetap murni (tanpa wheel).
    const t = await calibrateTransformScroll(page.context(), page.url(), tickPx);
    if (t) {
      // Elemen penggerak harus ada juga di halaman utama (struktur DOM sama setelah hidrasi).
      const resolved = await page
        .evaluate(({ sel, tr }: { sel: string; tr: { axis: 'x' | 'y'; start: number; end: number } }) => {
          const holder = window as unknown as { __PROBE__?: { scrollDriver?: unknown } };
          const el = document.querySelector(sel);
          if (!holder.__PROBE__ || !(el instanceof HTMLElement)) return false;
          holder.__PROBE__.scrollDriver = { el, transform: tr };
          return true;
        }, { sel: t.selector, tr: { axis: t.axis, start: t.start, end: t.end } })
        .catch(() => false);
      if (resolved) {
        evidence.driver = 'transform';
        evidence.selector = t.selector;
        evidence.method = 'wheel-verified';
        evidence.transform = { selector: t.selector, axis: t.axis, start: t.start, end: t.end };
        evidence.note = `transform-scroll ${t.selector} axis=${t.axis} range=${Math.round(Math.abs(t.end - t.start))}px start=${Math.round(t.start)} range=${t.measured ? 'measured' : 'geometry'}`;
        return evidence;
      }
    }
    // STAGE112B: sebelum static-fallback, coba gulir HORIZONTAL — halaman 100vh
    // tanpa rentang vertikal yang isinya bergeser sumbu-X lewat wheel (arsip
    // horizontal). Dikalibrasi di halaman sekali-pakai; halaman utama tetap murni.
    const h = await calibrateHorizontalScroll(page.context(), page.url(), tickPx).catch(() => null);
    if (h) {
      // Pemilik harus ada juga di halaman utama (struktur DOM sama setelah hidrasi).
      const resolvedH = await page
        .evaluate((sel: string | null) => {
          const holder = window as unknown as { __PROBE__?: { scrollDriver?: unknown } };
          holder.__PROBE__ ??= {};
          const el = sel ? document.querySelector(sel) : null;
          if (sel && !(el instanceof HTMLElement)) return false;
          holder.__PROBE__.scrollDriver = { el, horizontal: true };
          return true;
        }, h.selector)
        .catch(() => false);
      if (resolvedH) {
        evidence.driver = h.kind;
        evidence.selector = h.selector;
        evidence.method = 'wheel-verified';
        evidence.readyAfterMs = h.readyAfterMs;
        evidence.wheelMovedPx = {
          window: h.kind === 'x-window' ? h.movedPx : 0,
          container: h.kind === 'x-container' ? h.movedPx : 0,
        };
        evidence.horizontal = { axis: 'x', range: h.range, movedPx: h.movedPx };
        evidence.note = `horizontal-scroll ${h.selector ?? 'window'} axis=x range=${h.range}px (wheel-verified ${h.movedPx}px on a clean load; ${h.candidates} candidate(s))`;
        return evidence;
      }
    }
    evidence.note = 'no vertical scroll range to calibrate';
    return evidence;
  }

  let attempt = 0;
  let sawTransientMove = false;
  while (Date.now() - t0 < deadlineMs) {
    const [x, y] = points[attempt % points.length]!;
    attempt += 1;
    const base = await snapshot();
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, tickPx);
    await page.waitForTimeout(350);
    const early = await diff();
    await page.waitForTimeout(350);
    const late = await diff();
    const owner = decideWheelOwner({
      windowMoved: late.windowMoved,
      containerMoved: late.containerMoved,
      containerRange: late.containerRange,
      largestRange: Math.max(base.windowMax, base.largestContainer),
    });
    if (owner === 'inconclusive') {
      // Moved then snapped back = scroll-locked intro; keep waiting.
      if (early.windowMoved >= 8 || early.containerMoved >= 8) sawTransientMove = true;
      evidence.lockedAttempts += 1;
      continue;
    }
    evidence.driver = owner;
    evidence.selector = owner === 'container' ? late.selector : null;
    evidence.method = 'wheel-verified';
    evidence.readyAfterMs = Date.now() - t0;
    evidence.wheelMovedPx = { window: late.windowMoved, container: late.containerMoved };
    break;
  }
  if (evidence.method !== 'wheel-verified') {
    evidence.readyAfterMs = Date.now() - t0;
    evidence.note = sawTransientMove
      ? `scroll stayed locked for ${deadlineMs}ms (offset snapped back after wheel)`
      : `trusted wheel moved no scroll offset within ${deadlineMs}ms`;
  }

  // Publish the verified owner, rewind, and park the pointer where a fresh
  // page keeps it (0,0) so calibration leaves no hover state behind.
  await page.evaluate(
    ({ verified, owner }) => {
      const holder = window as unknown as {
        __PROBE__?: Record<string, unknown>;
        __scrollCalib?: { tops: Map<HTMLElement, number> };
        __scrollCalibMoved?: HTMLElement | null;
      };
      holder.__PROBE__ ??= {};
      if (verified) {
        holder.__PROBE__.scrollDriver = { el: owner === 'container' ? holder.__scrollCalibMoved ?? null : null };
      }
      for (const el of holder.__scrollCalib?.tops.keys() ?? []) {
        if (el.isConnected && el.scrollTop !== 0) {
          el.style.setProperty('scroll-behavior', 'auto', 'important');
          el.scrollTop = 0;
        }
      }
      // STAGE115: situs ber-CSS `html { scroll-behavior: smooth }` menganimasikan
      // `window.scrollTo(0, 0)` secara asinkron sehingga `prune()` pasca-kalibrasi
      // membaca `body.rect.y = -wheelMovedPx`. Gunakan `behavior: 'instant'`.
      window.scrollTo({ left: 0, top: 0, behavior: 'instant' as ScrollBehavior });
      delete holder.__scrollCalib;
    },
    { verified: evidence.method === 'wheel-verified', owner: evidence.driver },
  );
  // Pastikan gulir benar-benar kembali ke 0 (maks 300ms bila smooth-scroller JS
  // masih mendorong 1 frame pasca-wheel).
  const rewindDeadline = Date.now() + 300;
  while (Date.now() < rewindDeadline) {
    const stuckY = await page
      .evaluate(() => Math.round(window.scrollY))
      .catch(() => 0);
    if (Math.abs(stuckY) <= 1) break;
    await page
      .evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: 'instant' as ScrollBehavior }))
      .catch(() => undefined);
    await page.waitForTimeout(50);
  }
  await page.mouse.move(0, 0);
  return evidence;
}

/**
 * A navigation that answers with an HTTP error is NOT the site: recording it
 * yields a perfectly "stable", perfectly wrong reference (seen live: Vercel
 * 402 DEPLOYMENT_DISABLED captured as four settled frames). Null = usable.
 */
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
    for (const waypoint of [0.35, 0.7]) {
      await jumpToScrollProgress(page, progress * waypoint, options.scrollOwner);
      await page.waitForTimeout(300);
    }
    await jumpToScrollProgress(page, progress, options.scrollOwner);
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
      for (let index = 0; index < bridge.elements.length; index += 1) {
        const el = bridge.elements[index];
        const id = bridge.elementIds[index];
        if (!el || !id || !el.isConnected) continue;
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        out[id] = {
          layout: [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight],
          rendered: [
            Math.round(rect.x * 10) / 10,
            Math.round(rect.y * 10) / 10,
            Math.round(rect.width * 10) / 10,
            Math.round(rect.height * 10) / 10,
          ],
          ...(cs.clipPath && cs.clipPath !== 'none' ? { clip: cs.clipPath } : {}),
        };
      }
      return out;
    });
    const scrollY = await readScrollOffset(page, options.scrollOwner);
    samples.push({ progress, scrollY, boxes: readBoxes });
  }
  await jumpToScrollProgress(page, 0, options.scrollOwner);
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
): Promise<{ frames: ReferenceFrameEvidence[]; boxSamples: Array<{ progress: number; scrollY: number; boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }> }> }> {
  const deadlineMs = options.stabilityDeadlineMs ?? 20000;
  const readyAfterNav = options.driver?.readySinceNavigationMs ?? 0;
  const steps = [...options.steps].sort((a, b) => a - b);
  let threshold = 0.995;

  const captureOne = async (
    progress: number,
    stabilityThreshold: number,
  ): Promise<{ evidence: ReferenceFrameEvidence; ambientFloor?: number; boxSample?: { progress: number; scrollY: number; boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }> } }> => {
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
      if (options.boxSampling && options.pruneOptions) {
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

      let offsetY = 0;
      let note: string | undefined;
      let offsetAdjusted: { target: number; actual: number } | undefined;
      if (progress > 0 && xOwner) {
        // STAGE112B: waypoint progresif (rezim sama dengan pemilik vertikal) lalu
        // lompatan tunggal ke stop; offset wajib BERTAHAN.
        const frameViewport = page.viewportSize() ?? { width: 1440, height: 900 };
        const xMax = await readScrollMax(page, xOwner);
        const targetDist = xMax * progress;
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
        const jumpTo = (fraction: number) =>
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
        // STAGE98 (kontrak beku docs/STAGE98_LAZY_HEIGHT_PARITY.md §2.1): lazy
        // scroll-height parity antara clean-load arm dan main sweep. Guard ketat —
        // tanpa drift tinggi, perilaku 100% identik (nol overhead, situs stabil aman).
        const readMax = () =>
          page.evaluate((sel) => {
            const el = sel ? document.querySelector<HTMLElement>(sel) : null;
            return el
              ? Math.max(0, el.scrollHeight - el.clientHeight)
              : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          }, selector);
        const readDoc = () =>
          page.evaluate((sel) => {
            const el = sel ? document.querySelector<HTMLElement>(sel) : null;
            return {
              docH: el ? el.scrollHeight : document.documentElement.scrollHeight,
              vh: el ? el.clientHeight : window.innerHeight,
            };
          }, selector);
        {
          const doc0 = await readDoc().catch(() => ({ docH: 0, vh: 900 }));
          const expectRange = options.expect?.scrollRange;
          const longDoc = doc0.docH > doc0.vh * 3;
          const max0 = await readMax().catch(() => 0);
          const drift = expectRange !== undefined ? Math.abs(max0 - expectRange) : 0;
          if (!tOwner && longDoc && expectRange !== undefined && expectRange > doc0.vh * 3 && drift > 40) {
            // Eager-image parity (sama seperti preSweepScrollDom) + 1 bounded
            // hydration pass agar tinggi lazy di seluruh dokumen mengembang sama
            // seperti main sweep SEBELUM waypoint progresif.
            await page
              .evaluate(() => {
                for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img'))) {
                  if (img.loading === 'lazy') img.loading = 'eager';
                }
                const w = window as unknown as { __stage98Parity?: number };
                w.__stage98Parity = (w.__stage98Parity ?? 0) + 1;
              })
              .catch(() => undefined);
            // Sapu lebih rapat (10 stop) agar reveal berbasis IntersectionObserver
            // di band apa pun tidak terloncat (lompatan 0.2 bisa melompati band
            // dengan viewport 900px pada dokumen 35k px).
            for (let stop = 0.1; stop <= 1.0001; stop = Math.round((stop + 0.1) * 10) / 10) {
              await jumpTo(stop);
              await page.waitForTimeout(250);
              await waitForViewportImages(page, 1500);
            }
            await jumpTo(0);
            await page.waitForTimeout(250);
            // Stabilisasi scrollHeight berbatas waktu (maks 2500ms; berhenti begitu
            // |ΔmaxScroll| <= 20px pada 3 bacaan berurutan berjarak 300ms — gambar
            // eager di luar viewport terus mengalir saat pass, jadi butuh lebih dari
            // 2 bacaan agar tidak berhenti prematur).
            let prev = await readMax().catch(() => max0);
            let stableReads = 0;
            const stabDeadline = Date.now() + 2500;
            while (Date.now() < stabDeadline && stableReads < 3) {
              await page.waitForTimeout(300);
              const cur = await readMax().catch(() => prev);
              stableReads = Math.abs(cur - prev) <= 20 ? stableReads + 1 : 0;
              prev = cur;
            }
            const maxAfter = await readMax().catch(() => 0);
            console.log(`[stage98] parity pass stop=${progress} maxBefore=${max0} maxAfter=${maxAfter} expectRange=${expectRange}`);
            options.onParityPass?.({ progress, maxBefore: max0, maxAfter, expectRange });
          }
        }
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
      let boxSample: { progress: number; scrollY: number; boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }> } | undefined;
      if (options.boxSampling && options.pruneOptions) {
        boxSample = await page
          .evaluate((sy) => {
            const bridge = (window as unknown as { __PROBE__?: { elements: Array<HTMLElement | null>; elementIds: Array<string> } }).__PROBE__;
            const out: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }> = {};
            if (!bridge?.elements || !bridge?.elementIds) return out;
            for (let index = 0; index < bridge.elements.length; index += 1) {
              const el = bridge.elements[index];
              const id = bridge.elementIds[index];
              if (!el || !id || !el.isConnected) continue;
              const r = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              const effOp = cs.display === 'none' || cs.visibility === 'hidden' ? '0' : cs.opacity;
              out[id] = {
                x: Math.round((r.x + window.scrollX) * 10) / 10,
                y: Math.round((r.y + window.scrollY) * 10) / 10,
                w: Math.round(r.width * 10) / 10,
                h: Math.round(r.height * 10) / 10,
                ...(effOp && effOp !== '1' ? { opacity: effOp } : {}),
                ...(cs.display && cs.display !== 'inline' && cs.display !== 'block' ? { display: cs.display } : {}),
              };
            }
            return out;
          }, Math.round(offsetY))
          .then((boxes) => ({ progress, scrollY: Math.round(offsetY), boxes }))
          .catch(() => undefined);
      }
      return {
        boxSample,
        evidence: {
          progress,
          source: 'settled-arm',
          offsetY,
          stable: stable && !note?.includes('did not stick') && !note?.includes('not found'),
          settleClass,
          waitedMs: Date.now() - t0,
          lastStability: Number(last.toFixed(4)),
          threshold: Number((progress === 0 ? 0.995 : stabilityThreshold).toFixed(4)),
          ...(ambientLevel !== undefined ? { ambientLevel } : {}),
          ...(ambientAmplitude !== undefined ? { ambientAmplitude } : {}),
          ...(seen.length > 0 ? { stabilitySeries: seen.map((value) => Number(value.toFixed(4))) } : {}),
          ...(offsetAdjusted ? { offsetAdjusted } : {}),
          ...(ambientMasked ? { note: `stability excludes ${videoRects.length} ambient video region(s)` } : {}),
          ...(note ? { note } : {}),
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

  const boxSamples: Array<{ progress: number; scrollY: number; boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }> }> = [];
  if (hasZero) {
    const zero = await captureOne(0, 0.995);
    evidence.push(zero.evidence);
    if (zero.ambientFloor !== undefined) threshold = zero.ambientFloor;
    if (zero.boxSample) boxSamples.push(zero.boxSample);
  }

  const concurrency = Math.max(1, Math.min(options.parallel ?? 2, rest.length || 1));
  for (let index = 0; index < rest.length; index += concurrency) {
    const batch = rest.slice(index, index + concurrency);
    const captured = await Promise.all(batch.map((progress) => captureOne(progress, threshold)));
    for (const item of captured) {
      evidence.push(item.evidence);
      if (item.boxSample) boxSamples.push(item.boxSample);
    }
  }

  return { frames: evidence.sort((a, b) => a.progress - b.progress), boxSamples };
}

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

  const captureAt = async (progress: number): Promise<string> => {
    const key = progress.toFixed(6);
    if (captured.has(key)) return captured.get(key)!.fingerprint;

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
