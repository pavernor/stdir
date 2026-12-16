import fs from 'fs-extra';
import { parseMatrixNumbers } from './scroll-sampler.js';
import {
  decomposeMatrix3D,
  inverse,
  isPureTranslation,
  parseMatrix2D,
  requiresAxisDecomposition,
} from './matrix.js';
import { attachPinProgress } from './pin-progress.js';
import type {
  BrowserPrunedElement,
  CompactElement,
  CompactScrollState,
  CompactStyle,
  CssPosition,
  DenseScrollSample,
  ScrollState,
} from './types.js';

const EPS_OPACITY = 0.08;
const PIN_SCROLL_DELTA = 40;
const FLOW_DEVIATION_PX = 16;
const MAX_TEXT_LENGTH = 120;
const LM_THRESHOLD_PX = 4;


function isActiveState(state: ScrollState): boolean {
  return state.isVisible || state.opacity < 0.99 || state.transformMatrix !== null || state.isPinned;
}

function paintAabbOffset(
  matrix: ReturnType<typeof parseMatrix2D>,
  paint?: BrowserPrunedElement['paint'],
): [number, number] {
  if (!matrix) return [0, 0];
  if (!paint || isPureTranslation(matrix)) return [matrix.e, matrix.f];
  const [width, height] = paint.size;
  if (!(width > 0 && height > 0)) return [matrix.e, matrix.f];
  const parts = paint.origin.split(/\s+/).map((s) => Number.parseFloat(s));
  const ox = Number.isFinite(parts[0]) ? parts[0]! : width / 2;
  const oy = Number.isFinite(parts[1]) ? parts[1]! : height / 2;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (const [cx, cy] of [[0, 0], [width, 0], [0, height], [width, height]] as const) {
    const dx = cx - ox;
    const dy = cy - oy;
    const tx = matrix.a * dx + matrix.c * dy + ox + matrix.e;
    const ty = matrix.b * dx + matrix.d * dy + oy + matrix.f;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
  }
  return [minX, minY];
}

function paintCenterOffset(
  matrix: ReturnType<typeof parseMatrix2D>,
  paint?: BrowserPrunedElement['paint'],
): [number, number] {
  if (!matrix) return [0, 0];
  if (!paint || isPureTranslation(matrix)) return [matrix.e, matrix.f];
  const [width, height] = paint.size;
  if (!(width > 0 && height > 0)) return [matrix.e, matrix.f];
  const parts = paint.origin.split(/\s+/).map((s) => Number.parseFloat(s));
  const ox = Number.isFinite(parts[0]) ? parts[0]! : width / 2;
  const oy = Number.isFinite(parts[1]) ? parts[1]! : height / 2;
  const cx = width / 2 - ox;
  const cy = height / 2 - oy;
  return [
    matrix.a * cx + matrix.c * cy + ox + matrix.e - width / 2,
    matrix.b * cx + matrix.d * cy + oy + matrix.f - height / 2,
  ];
}

export function computeLocalMotionResidual(
  samples: DenseScrollSample[],
  childId: string,
  parentId: string,
  initialPaint?: BrowserPrunedElement['paint'],
  initialTransformOrigin?: string,
): Map<number, [number, number]> | null {
  const residuals = new Map<number, [number, number]>();
  let baselineIndex = -1;
  let baselineLocal: [number, number] | null = null;
  // STAGE128C: bila induk mengalami transform linear non-identitas (rotasi,
  // skala, atau proyeksi 3D) di sampel mana pun, ukur offset lokal dari PUSAT
  // ke PUSAT dan kalikan balik dengan matriks linear 2×2 induk. Pusat AABB
  // adalah invarian afin terhadap rotasi/skala induk sehingga anak yang diam
  // di dalam induk ber-skala/3D-tilt menghasilkan residual 0 (sebelumnya
  // pengurangan origin tanpa penjumlahan balik menghasilkan lompatan −W/2,−H/2
  // pada elem_303 dan elem_112/132/151).
  const parentHasLinearTransform = samples.some((sample) => {
    const m = parseMatrix2D(sample.states[parentId]?.transformMatrix ?? null);
    return m !== null && !isPureTranslation(m);
  });

  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const child = sample?.states[childId];
    const parent = sample?.states[parentId];
    if (!sample || !child || !parent) continue;

    const parentMatrix = parseMatrix2D(parent.transformMatrix);
    let local: [number, number];

    if (parentHasLinearTransform) {
      const deltaCenter: [number, number] = [
        (child.viewportX + child.width / 2) - (parent.viewportX + parent.width / 2),
        (child.viewportY + child.height / 2) - (parent.viewportY + parent.height / 2),
      ];
      if (parentMatrix && !isPureTranslation(parentMatrix)) {
        const inverseMatrix = inverse(parentMatrix);
        local = inverseMatrix
          ? [
              inverseMatrix.a * deltaCenter[0] + inverseMatrix.c * deltaCenter[1],
              inverseMatrix.b * deltaCenter[0] + inverseMatrix.d * deltaCenter[1],
            ]
          : deltaCenter;
      } else {
        local = deltaCenter;
      }
    } else {
      local = [
        child.viewportX - parent.viewportX,
        child.viewportY - parent.viewportY,
      ];
    }

    if (baselineIndex === -1) {
      baselineIndex = index;
      baselineLocal = local;
      continue;
    }

    const own = parseMatrix2D(child.transformMatrix);
    const ownBaselineState = samples[baselineIndex]?.states[childId];
    const ownBaseline = parseMatrix2D(ownBaselineState?.transformMatrix ?? null);
    const effectivePaint: BrowserPrunedElement['paint'] | undefined =
      initialPaint ??
      (ownBaselineState &&
      (!ownBaseline || isPureTranslation(ownBaseline)) &&
      ownBaselineState.width > 0 &&
      ownBaselineState.height > 0
        ? {
            size: [ownBaselineState.width, ownBaselineState.height],
            offset: [0, 0],
            origin:
              initialTransformOrigin ??
              `${ownBaselineState.width / 2}px ${ownBaselineState.height / 2}px`,
            transform: '',
          }
        : undefined);
    // STAGE128A + STAGE128C: kurangkan pergeseran AABB (jalur sudut kiri-atas)
    // atau pergeseran pusat (jalur pusat-ke-pusat) akibat transform `own` elemen
    // sendiri agar `lm` hanya merekam gerak orbit/translasi nyata, bukan penyusutan
    // AABB simetris saat kartu/chevron ber-skala/rotasi.
    const [ownOffX, ownOffY] = parentHasLinearTransform
      ? paintCenterOffset(own, effectivePaint)
      : paintAabbOffset(own, effectivePaint);
    const [baseOffX, baseOffY] = parentHasLinearTransform
      ? paintCenterOffset(ownBaseline, effectivePaint)
      : paintAabbOffset(ownBaseline, effectivePaint);
    const ownDeltaX = ownOffX - baseOffX;
    const ownDeltaY = ownOffY - baseOffY;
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
    (current.clipPath !== previous.clipPath ? 70 : 0) +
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
      a.clipPath !== b.clipPath ||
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

/**
 * STAGE128F: Cari indeks sampel terukur terdekat `j < index` dengan jarak scroll
 * `|actualY[index] - actualY[j]| >= PIN_SCROLL_DELTA` sepanjang rentang terlihat
 * tanpa celah. Tanpa jendela kumulatif ini, sampel fine `denseStepPx=25` (< 40px)
 * maupun stop visual berjarak < 40px dari anchor coarse selalu dilewati sehingga
 * memecah satu fase pin kontinu menjadi potongan kecil dan melenyapkan bukti
 * `pvc`/`pfc`/`pvo`. Untuk pasangan coarse (≥ 40px), `j = index - 1` langsung
 * cocok — identik dengan perilaku sebelumnya.
 */
function findPinWindowStart(
  samples: DenseScrollSample[],
  id: string,
  index: number,
  anchorY: (st: ScrollState) => number,
): { startIndex: number; scrollDelta: number; anchorMin: number; anchorMax: number } | null {
  const current = samples[index]?.states[id];
  if (!current || !current.isVisible) return null;
  const y1 = samples[index]!.actualY;
  const a1 = anchorY(current);
  let anchorMin = a1;
  let anchorMax = a1;
  for (let j = index - 1; j >= 0; j -= 1) {
    const prev = samples[j]?.states[id];
    if (!prev || !prev.isVisible) return null;
    const aj = anchorY(prev);
    if (aj < anchorMin) anchorMin = aj;
    if (aj > anchorMax) anchorMax = aj;
    const scrollDelta = Math.abs(y1 - samples[j]!.actualY);
    if (scrollDelta >= PIN_SCROLL_DELTA) {
      return { startIndex: j, scrollDelta, anchorMin, anchorMax };
    }
  }
  return null;
}

/** Bukti anchoring dari seri MENTAH (pra-decimation): verifikasi perilaku
 *  per interval + interval bertentangan. Frame JANGKAR (viewportY −
 *  translasi-sendiri) — konsisten dengan kanal anchor-flow, sehingga
 *  animasi entrance pada elemen fixed tidak memutus verifikasi.
 *  Semua interval dalam PIKSEL SCROLL AKTUAL (kontrak §12 — koordinat
 *  kanonik lintas produsen). */
export function anchorEvidenceSpans(id: string, samples: DenseScrollSample[]): AnchorEvidenceSpans {
  const verified: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [];
  const contradicted: Array<[number, number]> = [];
  const observed: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [];
  const anchorY = (st: ScrollState): number => st.viewportY - ownTyOf(st.transformMatrix);
  for (let index = 1; index < samples.length; index += 1) {
    const win = findPinWindowStart(samples, id, index, anchorY);
    if (!win) continue;
    const current = samples[index]!.states[id]!;
    const previous = samples[win.startIndex]!.states[id]!;
    const y0 = samples[win.startIndex]!.actualY;
    const y1 = samples[index]!.actualY;
    const a0 = anchorY(previous);
    const a1 = anchorY(current);
    const spanDelta = win.anchorMax - win.anchorMin;
    const endpointDelta = Math.abs(a1 - a0);
    // pvo (kontrak §13): SEMUA interval terukur — termasuk dead-zone predikat.
    observed.push({ y0, y1, anchorMin: win.anchorMin, anchorMax: win.anchorMax });
    if (spanDelta <= PIN_ANCHOR_EPS_PX) {
      verified.push({ y0, y1, anchorMin: win.anchorMin, anchorMax: win.anchorMax });
    } else if (endpointDelta >= Math.max(FLOW_CONTRA_MIN_PX, FLOW_CONTRA_RATIO * win.scrollDelta)) {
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
    initialPaint?: BrowserPrunedElement['paint'];
    initialTransformOrigin?: string;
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
  // STAGE119: pada halaman SPA 100vh non-scrollable murni (`maxScroll <= 1` di
  // seluruh sweep, ≥3 sampel lengkap dan semuanya mengamati elemen ini), semua
  // sampel yang mungkin sudah teramati — `styleHidden` konsisten = `hid: 1`.
  // Pengamatan parsial / 2 sampel (Test 57c) tetap ditolak.
  const allNonScrollable =
    samples.length >= 3 &&
    observedStates.length === samples.length &&
    samples.every((sample) => sample.maxScroll <= 1);
  const hiddenThroughout =
    (observedStates.length >= 8 || allNonScrollable) &&
    observedStates.every((state) => state.styleHidden === true);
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
  const residuals = parentRef
    ? computeLocalMotionResidual(samples, id, parentRef, options.initialPaint, options.initialTransformOrigin)
    : null;
  const evidence = anchorEvidenceSpans(id, samples);
  const anchorY = (st: ScrollState): number => st.viewportY - ownTyOf(st.transformMatrix);
  const needsAx = raw.some((st) => st !== null && requiresAxisDecomposition(st.transformMatrix));

  for (let index = 1; index < raw.length; index += 1) {
    const current = raw[index];
    if (!current || !current.isVisible) continue;
    const win = findPinWindowStart(samples, id, index, anchorY);
    if (win && win.anchorMax - win.anchorMin <= PIN_ANCHOR_EPS_PX) {
      // FRAME JANGKAR (bukan visual): konsisten dengan kanal — animasi
      // entrance pada fixed tidak memutus verifikasi; fixed-di-dalam-leluhur
      // ber-transform tetap TIDAK terverifikasi (jangkarnya ikut dokumen).
      // STAGE128F: tandai seluruh sampel (startIndex, index] dalam jendela
      // terverifikasi agar sampel fine 25px maupun stop visual < 40px dari
      // anchor tidak kehilangan `isPinned`/`isPinVerified`.
      for (let k = win.startIndex + 1; k <= index; k += 1) {
        const st = raw[k];
        if (!st || !st.isVisible) continue;
        st.isPinned = true;
        st.isPinVerified = true; // kontrak A: verifikasi perilaku (interval ada di evidence.pvc)
      }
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
        state.clipPath !== previous.clipPath ||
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
      initialPaint: item.paint,
      initialTransformOrigin: item.styles.transformOrigin,
      initialColor: color,
      initialBg: background,
      initialPos: pos || 'static',
      mediaHost,
    });
    compact.states = built.states;
    if (built.hiddenThroughout) compact.hid = 1;
    if (item.textAgg) compact.agg = 1;
    if (item.mask) compact.mask = item.mask;
    const staticClip = (item.styles.clipPath ?? '').trim();
    if (staticClip && staticClip !== 'none') compact.clip = staticClip;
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

