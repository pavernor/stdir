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
  /** STAGE128F: anggaran sampel efektif (auto 200..360 sesuai maxScroll/vh, atau batas eksplisit). */
  effectiveBudget?: number;
  /** STAGE128F: jumlah segmen aktif berbeda yang mendapat minimal satu sampel fine hasil prioritas gradien. */
  prioritizedSegments?: number;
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

// ── STAGE128F: Adaptive dense budget scaling & gradient-prioritized refinement ─

export const DEFAULT_MIN_ADAPTIVE_DENSE_BUDGET = 200;
export const DEFAULT_MAX_ADAPTIVE_DENSE_BUDGET = 360;

/**
 * Skala anggaran sampel dense terhadap panjang gulir dokumen (`maxScrollPx`)
 * relatif terhadap tinggi viewport (`viewportHeightPx`):
 *   - halaman pendek/sedang (≤ ~12.5 vh): tetap 200 (perilaku lama);
 *   - halaman panjang (mis. 16k px = ~17.5 vh): naik proporsional (~280) agar
 *     kuota fine tidak habis sebelum transisi tengah/bawah halaman;
 *   - halaman sangat panjang (35k–60k px): dibatasi di 360 agar waktu capture
 *     terkendali, sementara cadangan fine (~35%) tetap terjaga.
 */
export function computeAdaptiveMaxDenseSamples(
  maxScrollPx: number,
  viewportHeightPx = 900,
): number {
  const vh = Math.max(400, Number.isFinite(viewportHeightPx) ? viewportHeightPx : 900);
  const scroll = Math.max(0, Number.isFinite(maxScrollPx) ? maxScrollPx : 0);
  const scaled = Math.round((scroll / vh) * 16);
  return Math.min(
    DEFAULT_MAX_ADAPTIVE_DENSE_BUDGET,
    Math.max(DEFAULT_MIN_ADAPTIVE_DENSE_BUDGET, scaled),
  );
}

export interface AdaptiveSegmentScore {
  score: number;
  quiet: boolean;
  changedElements: number;
  dominantChannel: 'none' | 'transform' | 'clip' | 'pin' | 'opacity' | 'motion' | 'style';
}

export interface AdaptiveSegmentContext {
  prevY?: number;
  prevStates?: Record<string, ScrollState>;
  nextY?: number;
  nextStates?: Record<string, ScrollState>;
}

const IDENTITY_2D = [1, 0, 0, 1, 0, 0];
const IDENTITY_3D = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const MATRIX3D_LINEAR_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15];

function normalizeMatrixNumbers(raw: string | null | undefined): number[] | null {
  if (!raw || raw === 'none') return null;
  const nums = parseMatrixNumbers(raw);
  if (nums.length === 6) {
    const isIdentity =
      Math.abs(nums[0]! - 1) < 1e-4 &&
      Math.abs(nums[1]!) < 1e-4 &&
      Math.abs(nums[2]!) < 1e-4 &&
      Math.abs(nums[3]! - 1) < 1e-4 &&
      Math.abs(nums[4]!) < 0.5 &&
      Math.abs(nums[5]!) < 0.5;
    return isIdentity ? null : nums;
  }
  if (nums.length === 16) {
    const isIdentity = nums.every((val, idx) => {
      const diag = idx === 0 || idx === 5 || idx === 10 || idx === 15;
      const tol = idx === 12 || idx === 13 || idx === 14 ? 0.5 : 1e-4;
      return Math.abs(val - (diag ? 1 : 0)) < tol;
    });
    return isIdentity ? null : nums;
  }
  return nums.length > 0 ? nums : null;
}

function scoreTransformDelta(aRaw: string | null | undefined, bRaw: string | null | undefined): number {
  if ((aRaw ?? '') === (bRaw ?? '')) return 0;
  const na = normalizeMatrixNumbers(aRaw);
  const nb = normalizeMatrixNumbers(bRaw);
  if (!na && !nb) return 0;
  const aNums = na ?? (nb!.length === 16 ? IDENTITY_3D : IDENTITY_2D);
  const bNums = nb ?? (na!.length === 16 ? IDENTITY_3D : IDENTITY_2D);
  if (aNums.length !== bNums.length) return 6;
  let lin = 0;
  let tr = 0;
  if (aNums.length === 6) {
    lin = Math.max(
      Math.abs(aNums[0]! - bNums[0]!),
      Math.abs(aNums[1]! - bNums[1]!),
      Math.abs(aNums[2]! - bNums[2]!),
      Math.abs(aNums[3]! - bNums[3]!),
    );
    tr = Math.hypot(aNums[4]! - bNums[4]!, aNums[5]! - bNums[5]!);
  } else if (aNums.length === 16) {
    for (const idx of MATRIX3D_LINEAR_INDICES) {
      lin = Math.max(lin, Math.abs(aNums[idx]! - bNums[idx]!));
    }
    tr = Math.hypot(aNums[12]! - bNums[12]!, aNums[13]! - bNums[13]!, aNums[14]! - bNums[14]!);
  } else {
    for (let i = 0; i < aNums.length; i += 1) {
      lin = Math.max(lin, Math.abs(aNums[i]! - bNums[i]!));
    }
  }
  let score = 0;
  if (lin > 0.005) score += Math.min(18, lin * 30);
  if (tr > 2) score += Math.min(6, tr / 40);
  return score;
}

function scoreClipPathDelta(aClip: string | null | undefined, bClip: string | null | undefined): number {
  const aNorm = aClip && aClip !== 'none' ? aClip : '';
  const bNorm = bClip && bClip !== 'none' ? bClip : '';
  if (aNorm === bNorm) return 0;
  const na = parseMatrixNumbers(aNorm);
  const nb = parseMatrixNumbers(bNorm);
  if (na.length === 0 || nb.length === 0 || na.length !== nb.length) return 10;
  let maxDelta = 0;
  for (let i = 0; i < na.length; i += 1) {
    maxDelta = Math.max(maxDelta, Math.abs(na[i]! - nb[i]!));
  }
  return 4 + Math.min(8, maxDelta / 10);
}

function hasValidBox(state: ScrollState | undefined): state is ScrollState {
  return Boolean(state && !state.styleHidden && (state.width > 0 || state.height > 0));
}

/**
 * STAGE128F: Skor gradien kinetik segmen coarse `[fromY, toY]` dengan kompensasi
 * gerak alir-dokumen normal (`ΔviewportY ≈ -ΔscrollY`) dan deteksi kelengkungan
 * kecepatan (velocity kink) lintas tetangga `prev`/`next`.
 *
 * Mengapa diperlukan: `fingerprintScrollStates` mencatat `viewportY` mentah,
 * sehingga seluruh elemen in-flow mengubah fingerprint di tiap langkah coarse
 * (`quietSegments` selalu 0) dan semua sampel fine tersedot ke 1k px pertama.
 * Skor ini:
 *  - memberi `quiet: true` pada seksi alir normal & header fixed statis;
 *  - meniadakan redundansi pada plateau/parallax berkecepatan konstan (interpolasi
 *    linear antar-anchor sudah eksak), sambil memberi skor tinggi pada titik belok
 *    (pin/unpin, latch, easing);
 *  - memprioritaskan lonjakan `transform`, `clip-path`, `pin`, `opacity`, dan
 *    kink gerak non-alir dengan agregasi sublinear (`log2`) agar satu subtree
 *    berisi puluhan span tidak menenggelamkan transisi hero/reveal tunggal.
 */
export function scoreAdaptiveSegment(
  fromY: number,
  toY: number,
  statesA: Record<string, ScrollState>,
  statesB: Record<string, ScrollState>,
  context?: AdaptiveSegmentContext,
): AdaptiveSegmentScore {
  const scrollDelta = toY - fromY;
  const ids = new Set<string>([...Object.keys(statesA), ...Object.keys(statesB)]);
  const elementScores: number[] = [];
  const channelTotals: Record<Exclude<AdaptiveSegmentScore['dominantChannel'], 'none'>, number> = {
    transform: 0,
    clip: 0,
    pin: 0,
    opacity: 0,
    motion: 0,
    style: 0,
  };

  for (const id of ids) {
    const a = statesA[id];
    const b = statesB[id];
    if (!a || !b) {
      const present = a ?? b;
      if (present && present.isVisible && present.opacity >= 0.01 && !present.styleHidden) {
        elementScores.push(4);
        channelTotals.opacity += 4;
      }
      continue;
    }
    if (!a.isVisible && !b.isVisible) continue;
    if (a.opacity < 0.01 && b.opacity < 0.01) continue;

    let elScore = 0;

    const tf = scoreTransformDelta(a.transformMatrix, b.transformMatrix);
    if (tf > 0) {
      elScore += tf;
      channelTotals.transform += tf;
    }

    const cp = scoreClipPathDelta(a.clipPath, b.clipPath);
    if (cp > 0) {
      elScore += cp;
      channelTotals.clip += cp;
    }

    if (a.isPinned !== b.isPinned) {
      elScore += 8;
      channelTotals.pin += 8;
    }

    const dOp = Math.abs(b.opacity - a.opacity);
    if (dOp >= 0.03) {
      const opScore = dOp * 8;
      elScore += opScore;
      channelTotals.opacity += opScore;
    }
    if (Boolean(a.styleHidden) !== Boolean(b.styleHidden)) {
      elScore += 4;
      channelTotals.opacity += 4;
    }

    if ((a.color ?? '') !== (b.color ?? '') || (a.bgColor ?? '') !== (b.bgColor ?? '')) {
      elScore += 3;
      channelTotals.style += 3;
    }
    if (Math.abs(b.width - a.width) > 4 || Math.abs(b.height - a.height) > 4) {
      elScore += 2;
      channelTotals.style += 2;
    }

    if (a.isPinned && b.isPinned) {
      const moved = Math.hypot(b.viewportX - a.viewportX, b.viewportY - a.viewportY);
      if (moved > 2) {
        const motionScore = Math.min(6, moved / 25);
        elScore += motionScore;
        channelTotals.motion += motionScore;
      }
    } else if (!a.isPinned && !b.isPinned && Math.abs(scrollDelta) > 0.5) {
      const nonFlowY = Math.abs((b.viewportY - a.viewportY) + scrollDelta);
      const nonFlowX = Math.abs(b.viewportX - a.viewportX);
      if (nonFlowY > 4 || nonFlowX > 4) {
        const velY = (b.viewportY - a.viewportY) / scrollDelta;
        const velX = (b.viewportX - a.viewportX) / scrollDelta;
        const absDelta = Math.abs(scrollDelta);
        let kinkPx = 0;
        let hasNeighbor = false;

        const prevState = context?.prevStates?.[id];
        if (
          context?.prevY !== undefined &&
          Math.abs(fromY - context.prevY) > 0.5 &&
          hasValidBox(prevState)
        ) {
          hasNeighbor = true;
          const prevDelta = fromY - context.prevY;
          const prevVelY = (a.viewportY - prevState.viewportY) / prevDelta;
          const prevVelX = (a.viewportX - prevState.viewportX) / prevDelta;
          kinkPx = Math.max(
            kinkPx,
            Math.hypot((velX - prevVelX) * absDelta, (velY - prevVelY) * absDelta),
          );
        }

        const nextState = context?.nextStates?.[id];
        if (
          context?.nextY !== undefined &&
          Math.abs(context.nextY - toY) > 0.5 &&
          hasValidBox(nextState)
        ) {
          hasNeighbor = true;
          const nextDelta = context.nextY - toY;
          const nextVelY = (nextState.viewportY - b.viewportY) / nextDelta;
          const nextVelX = (nextState.viewportX - b.viewportX) / nextDelta;
          kinkPx = Math.max(
            kinkPx,
            Math.hypot((nextVelX - velX) * absDelta, (nextVelY - velY) * absDelta),
          );
        }

        const motionPx = hasNeighbor ? kinkPx : Math.hypot(nonFlowX, nonFlowY);
        if (motionPx > 4) {
          const motionScore = Math.min(8, motionPx / 20);
          elScore += motionScore;
          channelTotals.motion += motionScore;
        }
      }
    }

    if (elScore > 0) {
      elementScores.push(Math.min(20, elScore));
    }
  }

  if (elementScores.length === 0) {
    return { score: 0, quiet: true, changedElements: 0, dominantChannel: 'none' };
  }

  elementScores.sort((a, b) => b - a);
  let total =
    elementScores[0]! +
    (elementScores[1] ?? 0) * 0.6 +
    (elementScores[2] ?? 0) * 0.4;
  if (elementScores.length > 3) {
    const restCount = elementScores.length - 3;
    let restSum = 0;
    for (let i = 3; i < elementScores.length; i += 1) restSum += elementScores[i]!;
    total += (restSum / restCount) * Math.log2(1 + restCount);
  }

  let dominantChannel: AdaptiveSegmentScore['dominantChannel'] = 'none';
  let bestChannelVal = 0;
  for (const [ch, val] of Object.entries(channelTotals) as Array<
    [Exclude<AdaptiveSegmentScore['dominantChannel'], 'none'>, number]
  >) {
    if (val > bestChannelVal) {
      bestChannelVal = val;
      dominantChannel = ch;
    }
  }

  return {
    score: Math.round(total * 100) / 100,
    quiet: false,
    changedElements: elementScores.length,
    dominantChannel,
  };
}

export interface PrioritizedSegmentInput {
  fromY: number;
  toY: number;
  score: number;
  quiet?: boolean;
}

export interface PrioritizedFinePlan {
  /** Titik Y fine terurut menaik agar sweep refine berjalan satu arah (STAGE114 B2). */
  fineYs: number[];
  /** Jumlah segmen aktif berbeda yang menerima setidaknya satu titik fine. */
  prioritizedSegments: number;
}

function bisectionLevels(pts: number[]): number[][] {
  if (pts.length === 0) return [];
  const levels: number[][] = [];
  let ranges: Array<[number, number]> = [[0, pts.length - 1]];
  while (ranges.length > 0) {
    const level: number[] = [];
    const nextRanges: Array<[number, number]> = [];
    for (const [lo, hi] of ranges) {
      if (lo > hi) continue;
      const mid = Math.floor((lo + hi) / 2);
      level.push(pts[mid]!);
      if (lo <= mid - 1) nextRanges.push([lo, mid - 1]);
      if (mid + 1 <= hi) nextRanges.push([mid + 1, hi]);
    }
    if (level.length > 0) levels.push(level);
    ranges = nextRanges;
  }
  return levels;
}

/**
 * STAGE128F: Alokasikan kuota fine `fineBudget` berdasarkan peringkat skor gradien
 * dengan strategi biseksi berlapis:
 *   - Depth 0: titik tengah setiap segmen aktif (urut skor tertinggi) — memangkas
 *     langkah setengahnya di seluruh transisi utama sebelum satu segmen menghabiskan
 *     banyak titik;
 *   - Depth 1+: titik seperempat, seperdelapan, dst. sesuai peringkat skor sampai
 *     `fineBudget` terpenuhi.
 * Keluaran `fineYs` diurutkan menaik (`a - b`) untuk satu sweep maju yang bersih.
 */
export function selectPrioritizedFineYs(
  segments: PrioritizedSegmentInput[],
  fineStepPx: number,
  fineBudget: number,
): PrioritizedFinePlan {
  const budget = Math.max(0, Math.floor(fineBudget));
  if (budget === 0 || segments.length === 0) {
    return { fineYs: [], prioritizedSegments: 0 };
  }

  const ranked = segments
    .filter((seg) => !seg.quiet && seg.score > 0)
    .map((seg) => ({
      fromY: seg.fromY,
      toY: seg.toY,
      score: seg.score,
      levels: bisectionLevels(planRefineYs(seg.fromY, seg.toY, fineStepPx)),
    }))
    .filter((seg) => seg.levels.length > 0)
    .sort((a, b) => (b.score - a.score) || (a.fromY - b.fromY));

  if (ranked.length === 0) {
    return { fineYs: [], prioritizedSegments: 0 };
  }

  const maxDepth = ranked.reduce((best, seg) => Math.max(best, seg.levels.length), 0);
  const selected = new Set<number>();
  const touchedSegments = new Set<number>();

  for (let depth = 0; depth < maxDepth && selected.size < budget; depth += 1) {
    for (let idx = 0; idx < ranked.length && selected.size < budget; idx += 1) {
      const ptsAtDepth = ranked[idx]!.levels[depth];
      if (!ptsAtDepth) continue;
      for (const y of ptsAtDepth) {
        if (selected.size >= budget) break;
        if (!selected.has(y)) {
          selected.add(y);
          touchedSegments.add(idx);
        }
      }
    }
  }

  return {
    fineYs: [...selected].sort((a, b) => a - b),
    prioritizedSegments: touchedSegments.size,
  };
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
      const prunedAncs: Element[] = [];
      let anc = el.parentElement;
      while (anc && anc !== document.body && !retainedSet.has(anc)) {
        prunedAncs.push(anc);
        const acs = getComputedStyle(anc);
        const aop = parseFloat(acs.opacity);
        if (Number.isFinite(aop) && aop < 1) effOpacity *= aop;
        anc = anc.parentElement;
      }
      if ((cs.display === 'none' || cs.visibility === 'hidden') && seenVisible.has(el)) {
        effOpacity = 0;
      }

      // STAGE128A: Sejajar dengan pelipatan `paint` di dom-pruner — bila daun/media
      // memiliki leluhur ter-prune dengan transform 2D non-identitas (rotasi/skala/skew),
      // komposisikan bagian linear 2×2-nya ke `transformMatrix` tiap sampel scroll agar
      // rotasi statis maupun animasi scroll pada wrapper tetap terekam utuh.
      let effTransformMatrix = roundMatrix(cs.transform);
      const isPaintLeaf =
        el.children.length === 0 || ['img', 'svg', 'video', 'canvas'].includes(el.tagName.toLowerCase());
      if (isPaintLeaf) {
        try {
          const px = (s: string) => Number.parseFloat(s) || 0;
          const parseLin = (styleDecl: CSSStyleDeclaration): DOMMatrix | null => {
            let m = new DOMMatrix();
            const rot = !styleDecl.rotate || styleDecl.rotate === 'none' ? '0deg' : styleDecl.rotate.replace(/^z\s+/, '');
            if (!/^-?[\d.e+]+(deg|rad|turn|grad)$/.test(rot)) return null;
            const ang = px(rot) * (rot.endsWith('turn') ? 360 : rot.endsWith('grad') ? 0.9 : rot.endsWith('rad') ? 180 / Math.PI : 1);
            if (ang !== 0) m = m.rotate(ang);
            if (styleDecl.scale && styleDecl.scale !== 'none') {
              const sc = styleDecl.scale.split(/\s+/).map(Number);
              if (sc.length > 2 && Number.isFinite(sc[2]) && Math.abs(sc[2]! - 1) > 0.002) return null;
              m = m.scale(sc[0] ?? 1, sc[1] ?? sc[0] ?? 1);
            }
            if (styleDecl.transform && styleDecl.transform !== 'none') {
              const tm = new DOMMatrix(styleDecl.transform);
              if (!tm.is2D) return null;
              m = m.multiply(tm);
            }
            if (!m.is2D) return null;
            m.e = 0;
            m.f = 0;
            return m;
          };
          const nonIdent = (m: DOMMatrix): boolean =>
            Math.abs(m.a - 1) > 0.002 || Math.abs(m.d - 1) > 0.002 || Math.abs(m.b) > 0.002 || Math.abs(m.c) > 0.002;
          const isIsotropic = (m: DOMMatrix): boolean =>
            Math.abs(m.a - m.d) <= 0.01 && Math.abs(m.b + m.c) <= 0.01;
          const linearPrunedAncs: Element[] = [];
          let walkAnc: Element | null = el.parentElement;
          while (walkAnc && walkAnc !== document.body && walkAnc !== document.documentElement) {
            if (retainedSet.has(walkAnc)) {
              const klm = parseLin(getComputedStyle(walkAnc));
              if (!klm || (nonIdent(klm) && !isIsotropic(klm))) break;
            } else {
              linearPrunedAncs.push(walkAnc);
            }
            walkAnc = walkAnc.parentElement;
          }
          let ancLin = new DOMMatrix();
          let valid = true;
          let hasAnc = false;
          for (let i = linearPrunedAncs.length - 1; i >= 0; i -= 1) {
            const acs = getComputedStyle(linearPrunedAncs[i]!);
            const hasTf =
              (acs.transform && acs.transform !== 'none') ||
              (acs.rotate && acs.rotate !== 'none') ||
              (acs.scale && acs.scale !== 'none');
            if (!hasTf) continue;
            const lm = parseLin(acs);
            if (!lm) {
              valid = false;
              break;
            }
            if (nonIdent(lm)) {
              ancLin = ancLin.multiply(lm);
              hasAnc = true;
            }
          }
          const det = ancLin.a * ancLin.d - ancLin.b * ancLin.c;
          if (valid && hasAnc && nonIdent(ancLin) && Math.abs(det) > 1e-4) {
            const width = px(cs.width) + (cs.boxSizing === 'border-box' ? 0 : px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth));
            const height = px(cs.height) + (cs.boxSizing === 'border-box' ? 0 : px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth));
            let ownM: DOMMatrix | null = new DOMMatrix();
            const lengths = !cs.translate || cs.translate === 'none' ? [] : cs.translate.split(/\s+/);
            const len = (s: string | undefined, size: number) => s?.endsWith('%') ? (px(s) * size) / 100 : px(s ?? '0');
            if (lengths.length > 2 && px(lengths[2]!) !== 0) ownM = null;
            if (ownM && lengths.length > 0) ownM = ownM.translate(len(lengths[0], width), len(lengths[1], height));
            if (ownM) {
              const rot = !cs.rotate || cs.rotate === 'none' ? '0deg' : cs.rotate.replace(/^z\s+/, '');
              if (!/^-?[\d.e+]+(deg|rad|turn|grad)$/.test(rot)) {
                ownM = null;
              } else {
                const ang = px(rot) * (rot.endsWith('turn') ? 360 : rot.endsWith('grad') ? 0.9 : rot.endsWith('rad') ? 180 / Math.PI : 1);
                if (ang !== 0) ownM = ownM.rotate(ang);
              }
            }
            if (ownM && cs.scale && cs.scale !== 'none') {
              const sc = cs.scale.split(/\s+/).map(Number);
              if (sc.length > 2 && Number.isFinite(sc[2]) && Math.abs(sc[2]! - 1) > 0.002) {
                ownM = null;
              } else {
                ownM = ownM.scale(sc[0] ?? 1, sc[1] ?? sc[0] ?? 1);
              }
            }
            if (ownM && cs.transform && cs.transform !== 'none') {
              const tm = new DOMMatrix(cs.transform);
              ownM = tm.is2D ? ownM.multiply(tm) : null;
            }
            if (ownM && ownM.is2D) {
              effTransformMatrix = roundMatrix(ancLin.multiply(ownM).toString());
            }
          }
        } catch {
          /* pertahankan effTransformMatrix asal */
        }
      }

      // STAGE128A: Warisi `clip-path` dari leluhur ter-prune ber-kotak sama
      // (±8px) tiap sampel scroll agar animasi `clip-path` pada wrapper ter-prune
      // ikut terekam di seluruh lintasan scroll.
      let effClipPath: string | null = cs.clipPath && cs.clipPath !== 'none' ? cs.clipPath : null;
      if (!effClipPath && prunedAncs.length > 0) {
        for (const pa of prunedAncs) {
          try {
            const pacs = getComputedStyle(pa);
            if (pacs.clipPath && pacs.clipPath !== 'none') {
              const par = pa.getBoundingClientRect();
              if (
                Math.abs(par.left - r.left) <= 8 &&
                Math.abs(par.top - r.top) <= 8 &&
                Math.abs(par.width - r.width) <= 8 &&
                Math.abs(par.height - r.height) <= 8
              ) {
                effClipPath = pacs.clipPath;
                break;
              }
            }
          } catch {
            /* abaikan */
          }
        }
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
        transformMatrix: effTransformMatrix,
        isPinned: pinned,
        // isPinVerified tidak diisi sampler (klaim sesaat ≠ bukti interval);
        // extractor yang menetapkannya dari kestabilan lintas lompatan.
        isVisible: visible,
        // STAGE112B: tersembunyi gaya ≠ sekadar di luar viewport (lihat ScrollState.styleHidden).
        styleHidden: cs.display === 'none' || cs.visibility === 'hidden',
        clipPath: effClipPath,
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

  const captured = new Map<string, { fingerprint: string; actualY: number; states: Record<string, ScrollState> }>();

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

  const captureAt = async (
    progress: number,
  ): Promise<{ fingerprint: string; actualY: number; states: Record<string, ScrollState> }> => {
    const key = progress.toFixed(6);
    if (captured.has(key)) return captured.get(key)!;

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
    const entry = { fingerprint, actualY, states };
    captured.set(key, entry);
    return entry;
  };

  const yToProgress = (y: number): number =>
    maxScroll <= 0 ? 0 : Math.min(1, Math.max(0, y / maxScroll));

  const effectiveBudget =
    options.maxDenseSamples > 0
      ? options.maxDenseSamples
      : computeAdaptiveMaxDenseSamples(maxScroll, metrics.viewportHeight);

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
      effectiveBudget,
    };
  } else if (!adaptive) {
    // Legacy even spacing (unchanged planning: floor step at 120px for count).
    const planned = Math.ceil(maxScroll / Math.max(120, options.denseStepPx)) + 1;
    const denseCount = Math.max(
      options.minDenseSamples,
      Math.min(effectiveBudget, planned),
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
      effectiveBudget,
    };
  } else {
    // STAGE128F: Cadangkan ~35% anggaran untuk refine berprioritas gradien pada
    // anggaran realistis (≥40), sehingga halaman panjang (16k–53k px) tidak pernah
    // menghabiskan seluruh kuota pada grid coarse saja. Anggaran kecil eksplisit
    // (mis. maxDenseSamples: 12 di uji kontrak) tetap mendapat kuota coarse penuh.
    const coarseBudget =
      effectiveBudget >= 40 ? Math.max(20, Math.floor(effectiveBudget * 0.65)) : effectiveBudget;
    const { coarseYs, fineStepPx, coarseStepPx } = planAdaptiveDenseYs(
      maxScroll,
      options.denseStepPx,
      4,
      coarseBudget,
    );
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
    const coarseCaptured: {
      y: number;
      actualY: number;
      fingerprint: string;
      states: Record<string, ScrollState>;
    }[] = [];
    const sampleDurations: number[] = [];
    for (const y of coarseYs) {
      if (dense.length >= effectiveBudget) break;
      const startedAt = Date.now();
      const snap = await captureAt(yToProgress(y));
      coarseCaptured.push({ y, actualY: snap.actualY, fingerprint: snap.fingerprint, states: snap.states });
      sampleDurations.push(Date.now() - startedAt);
    }

    // STAGE128F: Nilai setiap segmen coarse dengan kompensasi alir dokumen + deteksi
    // kink kecepatan, lalu alokasikan kuota fine ke segmen bergradien tertinggi secara
    // biseksi berlapis (satu sweep maju menaik agar tanpa bolak-balik arah scroll).
    const scoredSegments: PrioritizedSegmentInput[] = [];
    let refineSegments = 0;
    let fineSamplesAdded = 0;
    let quietSegments = 0;
    for (let index = 0; index < coarseCaptured.length - 1; index += 1) {
      const prev = index > 0 ? coarseCaptured[index - 1] : undefined;
      const curr = coarseCaptured[index]!;
      const next = coarseCaptured[index + 1]!;
      const after = index + 2 < coarseCaptured.length ? coarseCaptured[index + 2] : undefined;
      const segScore = scoreAdaptiveSegment(
        curr.actualY,
        next.actualY,
        curr.states,
        next.states,
        {
          ...(prev ? { prevY: prev.actualY, prevStates: prev.states } : {}),
          ...(after ? { nextY: after.actualY, nextStates: after.states } : {}),
        },
      );
      if (segScore.quiet) {
        quietSegments += 1;
        continue;
      }
      refineSegments += 1;
      scoredSegments.push({
        fromY: curr.y,
        toY: next.y,
        score: segScore.score,
        quiet: false,
      });
    }

    const fineBudget = Math.max(0, effectiveBudget - dense.length);
    const { fineYs, prioritizedSegments } = selectPrioritizedFineYs(
      scoredSegments,
      fineStepPx,
      fineBudget,
    );
    for (const y of fineYs) {
      if (dense.length >= effectiveBudget) break;
      const before = dense.length;
      const startedAt = Date.now();
      await captureAt(yToProgress(y));
      sampleDurations.push(Date.now() - startedAt);
      if (dense.length > before) fineSamplesAdded += 1;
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
      effectiveBudget,
      prioritizedSegments,
      ...(durationStats(sampleDurations) ? { sampleMs: durationStats(sampleDurations) } : {}),
    };
  }

  // Keep dense ordered by progress (adaptive refine inserts mid-range).
  dense.sort((a, b) => a.progress - b.progress);
  visual.sort((a, b) => a.progress - b.progress);
  settle.maskedSlots = mask.size;
  return { dense, visual, totalScrollHeight, settle, denseAdaptive };
}
