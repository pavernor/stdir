import { parseMatrix2D } from '../probe/matrix.js';
import type { CompactElement, ProbeOutput, SettledGeometrySample } from '../probe/types.js';
import { clipRevealScalar } from './clip.js';
import { deriveObservedTimeTracks } from './observed-time.js';
import { normalizeCssColorValue, round1 } from './theme-media.js';
import type {
  STDIRNode,
  STDIRPivot,
  STDIRScrollTimeline,
  STDIRTimeTrack,
  STDIRTrack,
  STDIRTrackProperty,
} from './types.js';

/** Parameter 'terbuka' inset() ∈ [0,1]: 0 = tertutup penuh, 1 = terbuka. */
export { clipRevealScalar } from './clip.js';

/**
 * STAGE112A — translasi statis milik simpul sebagaimana tertulis di
 * `visual.transform` (matrix/matrix3d → e,f; `translate3d(x,y,z)` dari kanal
 * ax → x,y). Ambang 0,5 px = ambang "transform sendiri" yang dipakai arm
 * depth-1; di bawahnya offset tak terlihat dan tidak berguna menjadi layer.
 *
 * Mengapa penting: GSAP MENIMPA komponen translasi sebuah elemen saat track
 * translate ada (terukur: statis `matrix(1,0,0,1,0,-450)` + track y 0→100 →
 * render `matrix(1,0,0,1,0,50)`, bukan -400), dan `tl.set(…,0)` +
 * `tl.progress(0)` runtime TIDAK dirender pada playhead 0. Jadi:
 *  (1) tanpa track — inset pra-transform (rect − translasi) WAJIB
 *      disertai transform statis, jika tidak elemen melor sebesar translasi;
 *  (2) dengan track drift — nilai track harus relatif ke pose statis inset
 *      (rect − translasi), bukan ke rect pasca-transform.
 */
export function staticTranslateOfTransform(transform: string | undefined): [number, number] | null {
  if (!transform) return null;
  const matrix = parseMatrix2D(transform);
  let x: number;
  let y: number;
  if (matrix) {
    x = matrix.e;
    y = matrix.f;
  } else {
    const fn = /translate3d\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px/.exec(transform);
    if (!fn) return null;
    x = Number.parseFloat(fn[1]!);
    y = Number.parseFloat(fn[2]!);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5) return null;
  return [x, y];
}

export function buildPivots(points: Array<{ progress: number; value: number }>, scrollScale = 1): STDIRPivot[] {
  const sorted = [...points].sort((a, b) => a.progress - b.progress);
  const pivots: STDIRPivot[] = [];
  let lastProgress = -1;
  let lastValue = Number.NaN;
  for (const point of sorted) {
    if (Math.abs(lastValue - point.value) < 1e-4 && Math.abs(lastProgress - point.progress) < 1e-4) {
      continue;
    }
    const clamped = Math.min(1, Math.max(0, point.progress * scrollScale));
    pivots.push({ progress: round1(clamped * 1000) / 1000, value: Math.round(point.value * 1000) / 1000 });
    lastProgress = point.progress;
    lastValue = point.value;
  }
  return pivots;
}

// Pilar 3: kanal clip-path kontinu. Nilai string tidak boleh lewat
// pembulatan numerik buildPivots; progres tetap diskalakan seperti kanal lain.
export function buildStringPivots(points: Array<{ progress: number; value: string }>, scrollScale = 1): STDIRPivot[] {
  const sorted = [...points].sort((a, b) => a.progress - b.progress);
  const pivots: STDIRPivot[] = [];
  for (const point of sorted) {
    const clamped = Math.min(1, Math.max(0, point.progress * scrollScale));
    const progress = round1(clamped * 1000) / 1000;
    const previous = pivots[pivots.length - 1];
    if (previous && previous.value === point.value && Math.abs(previous.progress - progress) < 1e-4) continue;
    pivots.push({ progress, value: point.value });
  }
  return pivots;
}

/**
 * Reduksi keyframe clip esensial (Ramer–Douglas–Peucker atas kurva reveal).
 * Trajektori sensor punya ~30 sampel nyaris kolinear; RDP mempertahankan
 * titik balik/perubahan laju dan membuang sampel yang tak mengubah geometri.
 */
export function simplifyClipPivots(
  points: Array<{ progress: number; value: string; reveal: number }>,
  epsilon = 0.008,
): Array<{ progress: number; value: string }> {
  if (points.length <= 2) return points.map((point) => ({ progress: point.progress, value: point.value }));
  const xs = points.map((point) => point.progress);
  const ys = points.map((point) => point.reveal);
  const keep = new Set<number>([0, xs.length - 1]);
  const stack: Array<[number, number]> = [[0, xs.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start < 2) continue;
    const dx = (xs[end] ?? 0) - (xs[start] ?? 0);
    const dy = (ys[end] ?? 0) - (ys[start] ?? 0);
    const norm = Math.hypot(dx, dy) || 1;
    let maxDistance = -1;
    let index = -1;
    for (let i = start + 1; i < end; i += 1) {
      const distance = Math.abs(dy * ((xs[i] ?? 0) - (xs[start] ?? 0)) - dx * ((ys[i] ?? 0) - (ys[start] ?? 0))) / norm;
      if (distance > maxDistance) {
        maxDistance = distance;
        index = i;
      }
    }
    if (index !== -1 && maxDistance > epsilon) {
      keep.add(index);
      stack.push([start, index], [index, end]);
    }
  }
  return [...keep].sort((a, b) => a - b).map((i) => ({ progress: points[i]!.progress, value: points[i]!.value }));
}

/** Minimum panjang fase kunci agar dianggap pin (kontrak sensor `pin`, px). */
export const NATIVE_STICKY_MIN_EXTENT_PX = 80;

/**
 * STAGE114 — level kunci + bukti ruang untuk sticky NATIF (klaim CSS sensor +
 * fase kunci terverifikasi), atau `null` bila induk ter-retensi bukan containing
 * block yang plausibel: ruang sticky (tinggi induk − offset statis − tinggi
 * elemen) harus ≈ rentang kunci terukur (toleransi satu langkah coarse + 8px).
 * Induk body 54.129 px dengan fase kunci 536 px (shopify elem_288) ditolak —
 * intermediat asli ter-prune, jadi `sticky` di body akan menempel sepanjang
 * sisa dokumen.
 */
export function nativeStickyEvidence(
  el: CompactElement,
  parent: CompactElement,
  scale: { maxScrollPx: number; coarseStepPx: number },
): { top: number; stickStart: number; stickEnd: number; room: number } | null {
  const phases = el.pin ?? [];
  if (phases.length === 0) return null;
  const stickStart = Math.min(...phases.map((phase) => phase[0]));
  const stickEnd = Math.max(...phases.map((phase) => phase[1]));
  const extent = stickEnd - stickStart;
  if (extent < NATIVE_STICKY_MIN_EXTENT_PX) return null;
  const staticTop = el.rect[1] - parent.rect[1];
  const room = parent.rect[3] - staticTop - el.rect[3];
  if (room < NATIVE_STICKY_MIN_EXTENT_PX) return null;
  if (Math.abs(room - extent) > scale.coarseStepPx + 8) return null;
  // Level kunci = viewport-Y saat fase kunci mulai (dari state terdekat yang
  // masih di dalam fase); bila panggung sudah menskala saat itu, kotak dirender
  // bergeser setengah susut tinggi (origin tengah) — kembalikan ke tepi pra-skala.
  let top = staticTop - stickStart;
  const inPhase = el.states
    .filter((state) => typeof state.y === 'number')
    .map((state) => ({ state, at: state.s * scale.maxScrollPx }))
    .filter(({ at }) => at >= stickStart - scale.coarseStepPx && at <= stickEnd + scale.coarseStepPx)
    .sort((a, b) => Math.abs(a.at - stickStart) - Math.abs(b.at - stickStart));
  const startState = inPhase[0]?.state;
  if (startState && typeof startState.y === 'number') {
    const designH = Math.max(el.rect[3], ...el.states.map((state) => state.sz?.[1] ?? 0));
    const shrink = startState.sz ? designH - startState.sz[1] : 0;
    top = startState.y + shrink / 2;
  }
  return { top: Math.round(top), stickStart, stickEnd, room };
}

/** Toleransi (px) kotak settle vs track pada elemen terkunci-viewport. */
export const LOCKED_TRACK_STOP_TOLERANCE_PX = 2;
/** Radius progres (±) di sekitar sebuah stop referensi. */
export const LOCKED_TRACK_STOP_RADIUS = 0.02;

/** Nilai track linear pada sebuah progres; `null` bila pivot tak numerik. */
export function interpolatePivots(pivots: STDIRPivot[], at: number): number | null {
  if (pivots.length === 0) return null;
  if (at <= pivots[0]!.progress) return Number(pivots[0]!.value);
  for (let index = 1; index < pivots.length; index += 1) {
    const pivot = pivots[index]!;
    const previous = pivots[index - 1]!;
    if (at > pivot.progress) continue;
    const span = pivot.progress - previous.progress;
    if (span <= 0) return Number(pivot.value);
    return Number(previous.value) + (Number(pivot.value) - Number(previous.value)) * ((at - previous.progress) / span);
  }
  return Number(pivots[pivots.length - 1]!.value);
}

/**
 * STAGE114 — track translateY elemen TERKUNCI-VIEWPORT (fixed / pola hide)
 * diselaraskan dengan kotak settle per stop. Track dibangun dari sweep dense
 * yang bisa (a) path-dependent — stop visual di luar grid coarse direkam SETELAH
 * halaman menyentuh dasar, lompatan ke atas memunculkan nav "show on scroll-up"
 * (sondaven elem_2: state hantu `{s:0.25, y:0, v:1}` padahal lengan settle
 * mencatat −76 px) — dan (b) korban dekimasi 80-keyframe yang meruntuhkan
 * plateau (−76 px dari s=0,39 sampai 0,99 hilang → ramp linear −62/−31).
 * Kotak settle berasal dari rezim yang SAMA dengan frame referensi (muat
 * bersih, menurun), jadi pada stop referensi ia menang.
 *  - pivot TEPAT di stop yang menyimpang: nilainya diganti bila tetangga
 *    sepakat dengan settle atau berada jauh (state hantu);
 *  - tanpa pivot dalam radius: pivot stop disisipkan (plateau dipulihkan);
 *  - pivot lain dalam radius (transisi di sekitar stop): ambigu, tidak disentuh.
 * Tanpa bukti penyimpangan (>2px) track dikembalikan apa adanya.
 */
export function reconcileLockedTrackAtStops(
  timeline: STDIRScrollTimeline | null,
  element: CompactElement,
  samples: SettledGeometrySample[],
  referenceMax: number,
  scrollScale = 1,
  viewportHeight = 900,
): STDIRScrollTimeline | null {
  if (!timeline) return timeline;
  const usable = samples.filter(
    (sample) =>
      Math.abs(sample.scrollY - sample.progress * referenceMax) <= 8 &&
      Boolean(sample.boxes[element.id]?.rendered),
  );
  if (usable.length < 2) return timeline;
  const numeric = (value: number | string): number => (typeof value === 'number' ? value : Number.parseFloat(String(value)));
  let changed = false;
  const tracks = timeline.tracks.map((track) => {
    if (track.targetId !== element.id || track.property !== 'translateY' || track.pivots.length < 2) return track;
    if (track.pivots.some((pivot) => typeof pivot.value !== 'number')) return track;
    const pivots = track.pivots.map((pivot) => ({ ...pivot }));
    for (const sample of usable) {
      const settled = Math.round((sample.boxes[element.id]!.rendered[1] - element.rect[1]) * 10) / 10;
      const at = Math.round(Math.min(1, Math.max(0, sample.progress * scrollScale)) * 1000) / 1000;
      // Stop tak teramati: elemen di luar viewport pada KEDUA pose (track maupun
      // settle) — header yang sudah tergulir (−900 vs −2470) tak perlu diselaraskan.
      const trackValue = interpolatePivots(pivots, at);
      const visibleIn = (value: number): boolean => element.rect[1] + value < viewportHeight && element.rect[1] + value + element.rect[3] > 0;
      if (trackValue !== null && !visibleIn(trackValue) && !visibleIn(settled)) continue;
      const exactIndex = pivots.findIndex((pivot) => Math.abs(pivot.progress - at) <= 1e-3);
      if (exactIndex >= 0) {
        if (Math.abs(numeric(pivots[exactIndex]!.value) - settled) <= LOCKED_TRACK_STOP_TOLERANCE_PX) continue;
        const neighborAgrees = (pivot: STDIRPivot | undefined): boolean =>
          !pivot || Math.abs(pivot.progress - at) > LOCKED_TRACK_STOP_RADIUS || Math.abs(numeric(pivot.value) - settled) <= LOCKED_TRACK_STOP_TOLERANCE_PX;
        if (neighborAgrees(pivots[exactIndex - 1]) && neighborAgrees(pivots[exactIndex + 1])) {
          pivots[exactIndex] = { ...pivots[exactIndex]!, value: settled };
          changed = true;
        }
        continue;
      }
      if (pivots.some((pivot) => Math.abs(pivot.progress - at) <= LOCKED_TRACK_STOP_RADIUS)) continue;
      const insertAt = pivots.findIndex((pivot) => pivot.progress > at);
      pivots.splice(insertAt < 0 ? pivots.length : insertAt, 0, { progress: at, value: settled });
      changed = true;
    }
    return changed ? { ...track, pivots } : track;
  });
  return changed ? { ...timeline, tracks } : timeline;
}

/**
 * STAGE114 — pin GSAP di dalam LAPISAN TRANSFORM wajib `pinType: 'transform'`.
 *
 * Pin GSAP bawaan (pinType `fixed` untuk scroller window) memberi elemen
 * `position: fixed` + `top/left` KOORDINAT VIEWPORT. Generator memromosikan
 * setiap simpul ber-track menjadi lapisan transform (`transform-gpu
 * will-change-transform`, termasuk wrapper `__wrap`), dan CSS menjadikan
 * leluhur ber-transform sebagai containing block `fixed` — akibatnya
 * (terukur pada eksperimen GSAP 3.15, induk (16, 600), pin 'top top'):
 *  1. origin leluhur dihitung DUA KALI — x 16 → 32 (sondaven: layout elem_46
 *     +112/+610, elem_49 +1400/+1856, elem_51/52/34 +16 pada pin bersarang);
 *  2. pin TIDAK tertahan — ia `fixed` terhadap wrapper yang ikut tergulir
 *     (scroll 500 → y −500 alih-alih 0).
 * `pinType: 'transform'` menahan pin lewat translate: x 16, y 0 (benar).
 * Bunyinya hanya untuk pin yang TERBUKTI statis berada di dalam lapisan
 * transform: punya wrapper `__wrap` sendiri, atau punya leluhur ber-track /
 * ber-transform statis. Pin di dalam leluhur `fixed`/`sticky` (ruang koordinat
 * terkunci-viewport) dan pin tanpa lapisan mempertahankan perilaku lama.
 */
export function applyTransformPinType(
  kinetics: STDIRScrollTimeline[],
  tree: { root: STDIRNode },
): STDIRScrollTimeline[] {
  const nodeById = new Map<string, STDIRNode>();
  const parentOf = new Map<string, STDIRNode | undefined>();
  const index = (node: STDIRNode, parent?: STDIRNode): void => {
    nodeById.set(node.id, node);
    parentOf.set(node.id, parent);
    for (const child of node.children) index(child, node);
  };
  index(tree.root);
  // Lapisan transform = simpul ber-track (dipromosikan generator) atau ber-transform statis.
  const layerIds = new Set<string>();
  for (const timeline of kinetics) {
    for (const track of timeline.tracks) layerIds.add(track.targetId.replace(/__wrap$/, ''));
  }
  for (const node of nodeById.values()) if (node.visual?.transform) layerIds.add(node.id);
  const wrapTrackIds = new Set(
    kinetics.flatMap((timeline) => timeline.tracks.filter((track) => track.targetId.endsWith('__wrap')).map((track) => track.targetId)),
  );
  const insideTransformLayer = (id: string): boolean => {
    for (let node = parentOf.get(id); node; node = parentOf.get(node.id)) {
      const position = node.layout?.position;
      // Ruang koordinat terkunci-viewport: pin relatif leluhur, bukan dokumen — perilaku lama.
      if (position === 'fixed' || position === 'sticky') return false;
      if (layerIds.has(node.id)) return true;
    }
    return wrapTrackIds.has(`${id}__wrap`);
  };
  return kinetics.map((timeline) => {
    if (!timeline.pin) return timeline;
    return insideTransformLayer(timeline.triggerId.replace(/__wrap$/, '')) ? { ...timeline, pinType: 'transform' } : timeline;
  });
}

/**
 * Kanal properti yang akan ditangani oleh timeline trigger diskrit. Track scrub
 * untuk kanal yang sama WAJIB dibuang — kalau tidak, keduanya menimpa dan
 * trajektori keluar fase (terukur: hero cost 7,66 vs 0,15).
 */
export function trigNowFromTo(element: CompactElement): Record<string, [number, number]> | undefined {
  return element.trig?.fromTo;
}

export function triggerChannels(element: CompactElement): Set<string> {
  const trig = element.trig;
  const out = new Set<string>();
  if (!trig) return out;
  // Cerminkan emisi per-grup: elemen bisa punya clip-path DAN transform DAN
  // opacity sekaligus — early return membuat transform-nya tetap di-scrub.
  if (trig.clipFrom && (trig.prop === 'clip-path' || trig.props?.['clip-path'])) out.add('clipPath');
  const transformish = trig.prop.includes('transform') || trig.prop === 'all' || Boolean(trig.props?.['transform']);
  if (!transformish) {
    if (trig.prop === 'all' || trig.prop.includes('opacity') || trig.props?.['opacity']) out.add('opacity');
    return out;
  }
  const hasAx = element.states.some((state) => state.ax);
  if (hasAx) {
    for (const prop of ['translateX', 'translateY', 'translateZ', 'scaleX', 'scaleY', 'scaleZ', 'rotateX', 'rotateY', 'rotateZ', 'skewX', 'skewY']) out.add(prop);
  } else {
    for (const prop of ['translateX', 'translateY', 'scale', 'rotate']) out.add(prop);
  }
  out.add('opacity');
  return out;
}

/**
 * STAGE128C: Deteksi apakah elemen pinned parsial (`p===1` >= 3) sudah membawa
 * kompensasi tahan-scroll yang akurat melalui track wrapper `lm[1]` (mis. kartu
 * Services GSAP-pinned yang bergulir masuk dari bawah viewport, tertahan lewat
 * `lm[1]: 0 -> +1310`, lalu skala/rotasi keluar). Memancarkan GSAP `pin: true`
 * di atas track `__wrap.translateY` tersebut menerapkan tahan-pin DUA KALI dan
 * mem-pin terlalu awal pada `states[0].s` sebelum kartu mencapai atas viewport.
 */
export function hasScrollHoldWrapperLm(element: CompactElement): boolean {
  const states = element.states;
  if (states.length < 3) return false;
  const pinStates = states.filter((st) => st.p === 1);
  if (pinStates.length < 3) return false;
  const pinLmY = pinStates.map((st) => st.lm?.[1] ?? 0);
  const firstPinLmY = pinLmY[0]!;
  const lastPinLmY = pinLmY[pinLmY.length - 1]!;
  if (lastPinLmY - firstPinLmY < 40) return false;
  for (let i = 1; i < pinLmY.length; i += 1) {
    if (pinLmY[i]! < pinLmY[i - 1]! - 12) return false;
  }
  const first = states[0]!;
  const last = states[states.length - 1]!;
  const firstPinned = pinStates[0]!;
  const hasPrePinApproach = first.s < firstPinned.s - 1e-4 && (first.y ?? 0) > 40 && !first.p;
  const hasUncoveredPin = Boolean(
    element.pin?.length &&
    element.pin.every(([, , s0, s1]) => first.s < s0 - 1e-3 || last.s > s1 + 1e-3),
  );
  return hasPrePinApproach || hasUncoveredPin;
}

export function buildTracks(
  element: CompactElement,
  states: CompactElement['states'],
  totalScrollHeight: number,
  heroMedia?: CompactElement,
  heroAnchor?: CompactElement,
  hxOwners?: Set<string>,
  scrollScale = 1,
  fixedSubtreeIds?: Set<string>,
  stickyIds?: Set<string>,
  fixedHideIds?: Set<string>,
  childHideIds?: Set<string>,
  stickySubtreeIds?: Set<string>,
  inertStickyIds?: Set<string>,
  pinnedEmissionIds?: Set<string>,
  transformScroll = false,
  /**
   * STAGE114: elemen yang residual `lm`-nya TIDAK boleh dipancarkan sebagai track
   * wrapper — keturunan panggung sticky natif yang membawa transform non-translasi
   * sendiri (scale). Sensor mengukur `lm` terhadap offset lokal s=0; saat panggung
   * menskala setelah s=0, kerangka lokal semua keturunan berubah dan residualnya
   * menjadi artefak skala, bukan gerak (terukur: sondaven elem_50 lm=(−704,−450)
   * = minus origin panggung 1408×900).
   */
  unreliableLmIds?: Set<string>,
  /**
   * STAGE114A (A4): opasitas per stop dari lengan bersih (boxSampling lengan
   * referensi → `expandedLayout`), otoritas menggantikan sweep cepat.
   */
  settledStopOpacity?: Map<string, Map<number, number>>,
  /**
   * STAGE128C: keturunan dari kontainer yang sudah di-pin (baik lewat GSAP `pin`
   * maupun lewat kompensasi wrapper `lm`) — tidak boleh memancarkan `pin: true`
   * bersarang sendiri.
   */
  pinnedSubtreeIds?: Set<string>,
): STDIRScrollTimeline | null {
  // Pivot dari trace dinormalisasi ke totalScrollHeight; GSAP men-scrub atas
  // rentang scroll (totalScrollHeight - viewportHeight). Tanpa koreksi ini
  // semua animasi maju ~18% terlalu awal (terukur pada kartu COLLINS).
  const makePivots = (points: Array<{ progress: number; value: number }>) => buildPivots(points, scrollScale);
  const matrixStates = states.map((state) => ({ state, matrix: parseMatrix2D(state.t ?? null) }));
  const hasOwnMotion = matrixStates.some(({ matrix }) => matrix !== null && (!matrix || matrix.e !== 0 || matrix.f !== 0 || Math.abs(matrix.a - 1) > 0.01 || Math.abs(matrix.d - 1) > 0.01 || Math.abs(matrix.b) > 0.01)) || states.some((state) => state.ax) || Boolean(element.hx);
  const effectiveOpacityOf = (state: CompactElement['states'][number], index: number): number => {
    if (state.o !== undefined) return state.o;
    if (
      state.v === 0 &&
      index > 0 &&
      !hasOwnMotion &&
      element.rect[0] >= 0 &&
      typeof state.y === 'number' &&
      state.y >= 0 &&
      state.y < 100 &&
      states.slice(0, index).some((prev) => prev.v === 1 && prev.p === 1)
    ) {
      return 0;
    }
    return 1;
  };
  const hasOpacity = states.some((state, index) => effectiveOpacityOf(state, index) < 0.99);
  // Pilar 3: trajektori clip-path kontinu antar-scroll (bukan hanya transisi
  // CSS terpicu). Hanya inset() yang bisa diinterpolasi GSAP; url()/polygon()
  // dilewati (tidak punya struktur numerik yang sepadan).
  const clipPoints = states
    .map((state) => ({ progress: state.s, value: state.clip, reveal: clipRevealScalar(state.clip) }))
    .filter((point): point is { progress: number; value: string; reveal: number } =>
      typeof point.value === 'string' && point.reveal !== null);
  const clipReveals = clipPoints.map((point) => point.reveal);
  const hasClipMotion = clipPoints.length >= 2
    && Math.max(...clipReveals) - Math.min(...clipReveals) > 0.02;
  const hasWrapperMotion = states.some((state) => state.lm && (Math.abs(state.lm[0]) > 1 || Math.abs(state.lm[1]) > 1));
  const inertSticky = Boolean(inertStickyIds?.has(element.id));
  const wrapperWillEmit =
    hasWrapperMotion &&
    !unreliableLmIds?.has(element.id) &&
    (transformScroll ||
      inertSticky ||
      (!fixedSubtreeIds?.has(element.id) && !stickyIds?.has(element.id) && !pinnedEmissionIds?.has(element.id)));
  const pinnedCandidate =
    element.style?.pos !== 'fixed' &&
    element.style?.pos !== 'sticky' &&
    !fixedSubtreeIds?.has(element.id) &&
    !stickyIds?.has(element.id) &&
    !stickySubtreeIds?.has(element.id) &&
    !pinnedSubtreeIds?.has(element.id) &&
    (element.role === 'container' || element.role === 'card') &&
    states.filter((state) => state.p === 1).length >= 3;
  // STAGE128C: bila track `__wrap.translateY` (`lm`) sudah menahan posisi pin secara
  // eksak dan timeline memiliki fase sebelum/sesudah pin, tekan GSAP `pin: true` agar
  // tidak terjadi tahan-pin ganda + `pinSpacing` yang menggeser seluruh halaman.
  const pinned =
    pinnedCandidate &&
    !(wrapperWillEmit && !inertSticky && !transformScroll && hasScrollHoldWrapperLm(element));
  const hasColorOrBgMotion = states.some((state) =>
    Boolean((state as { col?: string; bg?: string }).col || (state as { col?: string; bg?: string }).bg),
  );

  if (!hasOwnMotion && !hasOpacity && !hasClipMotion && !pinned && !hasWrapperMotion && !hasColorOrBgMotion) return null;
  if (states.length < 2) return null;

  const first = states[0];
  const last = states[states.length - 1];
  if (!first || !last) return null;

  const span = Math.max(0, last.s - first.s);
  const tracks: STDIRTrack[] = [];

  const hasAx = states.some((state) => state.ax);
  const isTransformTrigger = element.trig && (element.trig.prop.includes('transform') || element.trig.prop.includes('opacity') || element.trig.prop === 'all');

  if (!isTransformTrigger) {
    if (!hasAx) {
      const varies = (points: Array<{ value: number }>, epsilon: number): boolean =>
        !element.paint || Math.max(...points.map(p => p.value)) - Math.min(...points.map(p => p.value)) > epsilon;
      const translateYPoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix?.f ?? 0,
      }));
      if (translateYPoints.some((point) => Math.abs(point.value) > 1) && varies(translateYPoints, 0.05)) {
        tracks.push({ targetId: element.id, property: 'translateY', pivots: makePivots(translateYPoints) });
      }

      const translateXPoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix?.e ?? 0,
      }));
      if (translateXPoints.some((point) => Math.abs(point.value) > 1) && varies(translateXPoints, 0.05)) {
        tracks.push({ targetId: element.id, property: 'translateX', pivots: makePivots(translateXPoints) });
      }

      const scalePoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix ? Math.round((Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d)) / 2 * 1000) / 1000 : 1,
      }));
      if (scalePoints.some((point) => Math.abs(point.value - 1) > 0.01) && varies(scalePoints, 0.001)) {
        tracks.push({ targetId: element.id, property: 'scale', pivots: makePivots(scalePoints) });
      }

      const rotatePoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix ? Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI * 10) / 10 : 0,
      }));
      if (rotatePoints.some((point) => Math.abs(point.value) > 0.5) && varies(rotatePoints, 0.05)) {
        tracks.push({ targetId: element.id, property: 'rotate', pivots: makePivots(rotatePoints) });
      }
    } else {
      // ax (matrix3d) processing
      // Variasi MURNI (tanpa pintu paint-less): komponen yang tidak ada di
      // data ax (default 0) tidak boleh dianggap bervariasi.
      const axVaries = (points: Array<{ value: number }>, epsilon: number): boolean =>
        Math.max(...points.map(p => p.value)) - Math.min(...points.map(p => p.value)) > epsilon;
      const hasRot = states.some((state) => Array.isArray(state.ax?.r));
      const hasSkew = states.some((state) => Array.isArray(state.ax?.k));
      // Anti-ganda Fase H (.3.1 wits: translasi konstan -152 terpasang DUA
      // kali — statis visual.transform DARI ax0 + track scrub translateY
      // konstan yang sama → terukur -304; shelf mux: scale konstan + statis
      // → 165 simpul bergeser, kembali 32 saat scale-drop aktif / 197 saat
      // dikembalikan — A/B): track TRANSLATE+SCALE scrub yang KONSTAN
      // di-skip, tercakup penuh oleh visual.transform statis (ambang emisi
      // >> ambang statis → cakupan terjamin).
      // SENGAJA bukan rotate: skip pada rotate terbukti mengubah
      // serialisasi matriks terkomputasi (matrix3d→matrix, rx hilang) →
      // F4 palsu sistematis (wearecollins q0.1.0.0.1.0.0.2.1.0.2, rotateX
      // −180; hilang setelah penyempitan). Skew status quo (tanpa kasus).
      // Opacity/warna/clip tidak disentuh (tanpa padanan statis).
      // Cabang matrix di atas TIDAK diubah (tanpa statis — track esensial).
      const constTrack = (points: Array<{ progress: number; value: number }>, eps: number): boolean => {
        if (points.length === 0) return true;
        let lo = points[0]!.value; let hi = lo;
        for (const p of points) { if (p.value < lo) lo = p.value; if (p.value > hi) hi = p.value; }
        return hi - lo <= eps;
      };
      const txPoints = states.map((state) => ({ progress: state.s, value: state.ax?.t?.[0] ?? 0 }));
      if (txPoints.some((p) => Math.abs(p.value) > 1) && !constTrack(txPoints, 0.05)) tracks.push({ targetId: element.id, property: 'translateX', pivots: makePivots(txPoints) });
      const tyPoints = states.map((state) => ({ progress: state.s, value: state.ax?.t?.[1] ?? 0 }));
      if (tyPoints.some((p) => Math.abs(p.value) > 1) && !constTrack(tyPoints, 0.05)) tracks.push({ targetId: element.id, property: 'translateY', pivots: makePivots(tyPoints) });
      const tzPoints = states.map((state) => ({ progress: state.s, value: state.ax?.t?.[2] ?? 0 }));
      if (tzPoints.some((p) => Math.abs(p.value) > 1) && !constTrack(tzPoints, 0.05)) tracks.push({ targetId: element.id, property: 'translateZ', pivots: makePivots(tzPoints) });

      const sxPoints = states.map((state) => ({ progress: state.s, value: state.ax?.s?.[0] ?? 1 }));
      if (sxPoints.some((p) => Math.abs(p.value - 1) > 0.01) && !constTrack(sxPoints, 0.001)) tracks.push({ targetId: element.id, property: 'scaleX', pivots: makePivots(sxPoints) });
      const syPoints = states.map((state) => ({ progress: state.s, value: state.ax?.s?.[1] ?? 1 }));
      if (syPoints.some((p) => Math.abs(p.value - 1) > 0.01) && !constTrack(syPoints, 0.001)) tracks.push({ targetId: element.id, property: 'scaleY', pivots: makePivots(syPoints) });
      const szPoints = states.map((state) => ({ progress: state.s, value: state.ax?.s?.[2] ?? 1 }));
      if (szPoints.some((p) => Math.abs(p.value - 1) > 0.01) && !constTrack(szPoints, 0.001)) tracks.push({ targetId: element.id, property: 'scaleZ', pivots: makePivots(szPoints) });

      const rxPoints = states.map((state) => ({ progress: state.s, value: state.ax?.r?.[0] ?? 0 }));
      if (rxPoints.some((p) => Math.abs(p.value) > 0.5) || (hasRot && axVaries(rxPoints, 0.05))) tracks.push({ targetId: element.id, property: 'rotateX', pivots: makePivots(rxPoints) });
      const ryPoints = states.map((state) => ({ progress: state.s, value: state.ax?.r?.[1] ?? 0 }));
      if (ryPoints.some((p) => Math.abs(p.value) > 0.5) || (hasRot && axVaries(ryPoints, 0.05))) tracks.push({ targetId: element.id, property: 'rotateY', pivots: makePivots(ryPoints) });
      const rzPoints = states.map((state) => ({ progress: state.s, value: state.ax?.r?.[2] ?? 0 }));
      if (rzPoints.some((p) => Math.abs(p.value) > 0.5) || (hasRot && axVaries(rzPoints, 0.05))) tracks.push({ targetId: element.id, property: 'rotateZ', pivots: makePivots(rzPoints) });

      const kxPoints = states.map((state) => ({ progress: state.s, value: state.ax?.k?.[0] ?? 0 }));
      if (kxPoints.some((p) => Math.abs(p.value) > 0.01) || (hasSkew && axVaries(kxPoints, 0.05))) tracks.push({ targetId: element.id, property: 'skewX', pivots: makePivots(kxPoints) });
      const kyPoints = states.map((state) => ({ progress: state.s, value: state.ax?.k?.[1] ?? 0 }));
      if (kyPoints.some((p) => Math.abs(p.value) > 0.01) || (hasSkew && axVaries(kyPoints, 0.05))) tracks.push({ targetId: element.id, property: 'skewY', pivots: makePivots(kyPoints) });
      // Komponen transform yang IKUT dicetak statis (ambang 0,01 di
      // initialTransform) wajib punya track menuju nilai settle-nya, sekecil
      // apa pun amplitudonya. Tanpa ini GSAP mengurai-ulang pose 3D dan
      // komponen tanpa track tidak pernah mencapai nilai terukur: kartu
      // marquee two26 (rotateZ 0,49° → 0) nyangkut di rotasi −5,19° hasil
      // dekomposisi ulang GSAP — kotak kartu bergeser dan gambar terklip
      // keluar mask-nya di stop 0.5.
    }
  }

  const opacityPoints = states.map((state, index) => ({ progress: state.s, value: effectiveOpacityOf(state, index) }));
  // Guard aliasing (Fase 4.7): opacity yang berubah sementara elemen TAK
  // PERNAH terlihat (v=0 di semua state) dan tanpa klaim anchor adalah
  // mid-tween yang tertangkap basah (entrance/crossfade), bukan scrub.
  // Kasus terukur: slide carousel mistral (o 0→0.9→1, v:0 ×3) dulu menjadi
  // 4 timeline scrub seluruh-dokumen yang semantically salah.
  const opacityTrusted =
    states.some((state) => state.v === 1) || states.some((state) => state.p === 1);
  // STAGE114A (A4): bila lengan bersih (expandedLayout dari boxSampling) mencatat
  // opacity elemen pada stop referensi, nilai itu yang otoritatif — menggantikan
  // pembacaan sweep cepat (artefak sampling: elemen terlihat di frame referensi
  // tapi terekam o=0 pada satu sampel sweep). Hanya untuk elemen yang memang
  // punya track opacity; sisanya perilaku lama.
  const settledOpacity = settledStopOpacity?.get(element.id);
  const opacityPointsFinal = settledOpacity
    ? states.map((state, index) => {
        const settled = settledOpacity.get(Math.round(state.s * 1000) / 1000);
        if (settled === undefined) return { progress: state.s, value: effectiveOpacityOf(state, index) };
        return { progress: state.s, value: settled };
      })
    : opacityPoints;
  if (hasOpacity && !isTransformTrigger && opacityTrusted) {
    tracks.push({ targetId: element.id, property: 'opacity', pivots: makePivots(opacityPointsFinal) });
  }

  // warna teks beranimasi (kanvas menggelap → teks menerang)
  {
    const initialColor = normalizeCssColorValue(element.style?.c);
    const colorPivots: STDIRPivot[] = [];
    if (initialColor) colorPivots.push({ progress: 0, value: initialColor });
    for (let i = 0; i < states.length; i += 1) {
      const state = states[i]!;
      const col = normalizeCssColorValue((state as { col?: string }).col);
      const p = Math.round(state.s * 1000) / 1000;
      const lastPivot = colorPivots[colorPivots.length - 1];
      if (col && lastPivot?.value !== col) {
        if (lastPivot && lastPivot.progress === p) {
          colorPivots[colorPivots.length - 1] = { progress: p, value: col };
        } else {
          if (lastPivot && i > 0) {
            const prevP = Math.round(states[i - 1]!.s * 1000) / 1000;
            if (prevP > lastPivot.progress && prevP < p) {
              colorPivots.push({ progress: prevP, value: lastPivot.value });
            }
          }
          colorPivots.push({ progress: p, value: col });
        }
      }
    }
    if (colorPivots.length > 1) {
      tracks.push({ targetId: element.id, property: 'color', pivots: colorPivots });
    }
  }

  // latar beranimasi (kanvas): html COLLINS terang → rgb(20,7,0) saat masuk
  // seksi gelap. GSAP men-tween backgroundColor secara native.
  {
    const initialBg = normalizeCssColorValue(element.style?.bg);
    const bgPivots: STDIRPivot[] = [];
    if (initialBg) bgPivots.push({ progress: 0, value: initialBg });
    for (let i = 0; i < states.length; i += 1) {
      const state = states[i]!;
      const bg = normalizeCssColorValue((state as { bg?: string }).bg);
      const p = Math.round(state.s * 1000) / 1000;
      const lastPivot = bgPivots[bgPivots.length - 1];
      if (bg && lastPivot?.value !== bg) {
        if (lastPivot && lastPivot.progress === p) {
          bgPivots[bgPivots.length - 1] = { progress: p, value: bg };
        } else {
          if (lastPivot && i > 0) {
            const prevP = Math.round(states[i - 1]!.s * 1000) / 1000;
            if (prevP > lastPivot.progress && prevP < p) {
              bgPivots.push({ progress: prevP, value: lastPivot.value });
            }
          }
          bgPivots.push({ progress: p, value: bg });
        }
      }
    }
    if (bgPivots.length > 1) {
      tracks.push({ targetId: element.id, property: 'backgroundColor', pivots: bgPivots });
    }
  }

  // hx (horizontal scroll) TIDAK lagi dipancarkan sebagai track translateX
  // terscrub: h-pass hanya berjalan pada scroller horizontal NATIVE (gerak
  // terlepas dari scroll vertikal — terukur di referensi live: kartu statis
  // x=334..3358 pada scroll 2334/2917/3501). Scrub vertikal adalah model
  // reproduksi yang salah (fase meleset ~1,5 kartu, docs/07 §9n). Kontainer
  // kini dirender overflow-x-auto (lihat toNode) dan kepemilikan hx tetap
  // dipakai evaluator (kanal F6).
  void hxOwners;

  // Pilar 3: reveal box scroll-driven — bila kanal clipPath ditangani trigger
  // diskrit (trig.clipFrom), track scrub ini tersaring oleh `covered` di bawah.
  if (hasClipMotion) {
    const clipPivots = buildStringPivots(simplifyClipPivots(clipPoints), scrollScale);
    if (clipPivots.length >= 2) {
      tracks.push({ targetId: element.id, property: 'clipPath', pivots: clipPivots });
    }
  }

  // Subtree FIXED: track lm (pembalik-scroll) dibuang — posisi viewport
  // dikunci CSS native oleh leluhur ber-position:fixed. Sama untuk STICKY
  // Fase G: gerak kunci-lepas dikerjakan `position:sticky` native, bukan scrub.
  // PENGECUALIAN: sticky INERT (leluhur fixed → tak ada scroll container) tidak
  // pernah menempel, jadi `lm` terukurlah yang menahan elemen di viewport.
  // Track-nya menarget elemen sendiri, bukan `__wrap`, karena tidak ada pin CSS
  // yang boleh digeser ulang oleh wrapper.
  // STAGE108: pada driver transform-scroll, gerak lm (pembalik-scroll horizontal/vertikal
  // hasil translate shelf) adalah gerak NYATA elemen relatif panggung fixed — pancarkan sebagai
  // track pada elemen itu sendiri (progress dokumen 0..1), tanpa menimpa scale/transform lain
  // (GSAP menggabungkan property terpisah). Supresi fixed/sticky/pinned sengaja dilewati.
  if (wrapperWillEmit) {
    const wrapperTarget = inertSticky || transformScroll ? element.id : `${element.id}__wrap`;
    const wrapperY = states.map((state) => ({ progress: state.s, value: state.lm?.[1] ?? 0 }));
    if (wrapperY.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: wrapperTarget, property: 'translateY', pivots: makePivots(wrapperY) });
    }
    const wrapperX = states.map((state) => ({ progress: state.s, value: state.lm?.[0] ?? 0 }));
    if (wrapperX.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: wrapperTarget, property: 'translateX', pivots: makePivots(wrapperX) });
    }
  }

  // Pola nav-hide (fixed + sembunyi) & anak terkunci yang menyembunyikan
  // diri: perpindahan ke level kunci (di luar viewport) direproduksi track
  // translateY pada elemen itu sendiri — pivots = viewportY terukur − rect
  // awal, jadi s=0 tepat di posisi dokumen.
  if (fixedHideIds?.has(element.id) || childHideIds?.has(element.id)) {
    const hideY = states.map((state) => ({
      progress: state.s,
      value: Math.round((state.y ?? element.rect[1]) - element.rect[1]),
    }));
    if (hideY.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: element.id, property: 'translateY', pivots: makePivots(hideY) });
    }
  }

  // Buang track scrub yang kanalnya ditangani trigger diskrit (hindari tumpang
  // tindih yang menggeser fase kinematik).
  const covered = triggerChannels(element);
  const finalTracks = covered.size > 0 ? tracks.filter((track) => !covered.has(track.property)) : tracks;
  if (finalTracks.length === 0) return null;

  const isTopElement =
    element.rect[1] <= 60 ||
    Boolean(heroMedia && element.rect[1] < heroMedia.rect[1] + heroMedia.rect[3] && element.rect[1] <= 900) ||
    Boolean(heroAnchor && element.rect[1] <= 900) ||
    (element.rect[1] < 900 && (element.states.length === 0 || element.states[0]?.s === 0));
  return {
    id: `tl_${element.id}`,
    triggerId: element.id,
    start: pinned || isTopElement ? 'top top' : 'top bottom',
    end: pinned ? `+=${Math.round(span * totalScrollHeight)}px` : 'bottom top',
    ...(pinned ? { pin: true, anticipatePin: 1 } : {}),
    scrub: true,
    tracks: finalTracks,
  };
}

// ── Lengan geometri settle: pivot translate terukur pada keadaan diam ──────
// Sampel dense mencatat posisi mid-flight untuk halaman ber-animasi waktu
// (scrub 0.8, lerp marquee) — konten masih mengejar target saat sampel diambil.
// Frame referensi memotret keadaan DIAM; scorer membandingkan kandidat dengan
// frame itu. Pivot dari kotak settle membuat elemen mengikuti jalur diam
// terukur, bukan jalur lag-nya (two26: kartu marquee dua fase berbeda).
//
// Aturan: rendered(child) − rendered(parent) di setiap stop settle = offset
// lokal terukur. Pivot = offset lokal − inset statis (rect anak − rect induk
// di s=0), karena inset statis sudah memuat offset s=0. Induk punya pivotnya
// sendiri secara rekursif, sehingga komposisi rantai tetap konsisten.
// Elemem pin/sticky TIDAK disentuh (mekanismenya sudah model lain), dan
// sampel yang offset-nya tidak bertahan di progress-nya dibuang.
export function applySettledGeometryTracks(
  timeline: STDIRScrollTimeline | null,
  element: CompactElement,
  parent: CompactElement | undefined,
  samples: SettledGeometrySample[],
  totalScrollHeight: number,
  viewportHeight: number,
  overridden: boolean | 'first' | 'last',
  staticTranslate: [number, number] | null = null,
  staticSubtractedByPose = false,
): STDIRScrollTimeline | null {
  if (samples.length < 2 || !parent || element.pin) return timeline;
  const referenceMax = Math.max(totalScrollHeight - viewportHeight, ...samples.map((sample) => sample.scrollY), 1);
  // Basis pivot: simpul yang inset-nya DIKUNCI ke pose settle memakai offset
  // lokal stop terakhir sebagai basis; simpul ber-inset rect s=0 memakai
  // rect(anak) − rect(induk) seperti semula.
  // STAGE128A: Bila elemen `paint` ber-origin pusat membawa track `rotate`/`scale`,
  // ukuran AABB `rendered[2..3]` berubah sendiri akibat rotasi/skala di tempat —
  // mengukur `rendered[0..1]` (sudut kiri-atas AABB) mencampurkan penyusutan AABB
  // ke dalam drift translasi. Jangkar pusat kotak tetap invarian terhadap rotasi di tempat.
  const useCenterAnchor = (() => {
    if (!element.paint) return false;
    const hasLinearTrack = (timeline?.tracks ?? []).some(
      (track) =>
        track.targetId === element.id &&
        (track.property === 'rotate' ||
          track.property === 'rotateZ' ||
          track.property === 'scale' ||
          track.property === 'scaleX' ||
          track.property === 'scaleY'),
    );
    if (!hasLinearTrack) return false;
    const [pw, ph] = element.paint.size;
    if (!(pw > 0 && ph > 0)) return false;
    const parts = element.paint.origin.split(/\s+/).map((s) => Number.parseFloat(s));
    const ox = Number.isFinite(parts[0]) ? parts[0]! : pw / 2;
    const oy = Number.isFinite(parts[1]) ? parts[1]! : ph / 2;
    return Math.abs(ox - pw / 2) <= 2 && Math.abs(oy - ph / 2) <= 2;
  })();
  const locals: Array<{ progress: number; x: number; y: number }> = [];
  for (const sample of samples) {
    const box = sample.boxes[element.id];
    const parentBox = sample.boxes[parent.id];
    if (!box || !parentBox) continue;
    const expectedY = sample.progress * referenceMax;
    if (Math.abs(sample.scrollY - expectedY) > 8) continue;
    locals.push({
      progress: sample.progress,
      x: (useCenterAnchor ? box.rendered[0] + box.rendered[2] / 2 : box.rendered[0]) - parentBox.rendered[0],
      y: (useCenterAnchor ? box.rendered[1] + box.rendered[3] / 2 : box.rendered[1]) - parentBox.rendered[1],
    });
  }
  const first = locals[0];
  const last = locals[locals.length - 1];
  const overrideMode: 'first' | 'last' | null =
    overridden === true ? 'last' : overridden === false ? null : overridden;
  // STAGE112A: basis drift = pose STATIS simpul (apa yang dirender sebelum GSAP
  // menyentuhnya), bukan rect pasca-transform. Bila inset dikurangi translasi
  // awal matriks sendiri (arm pra-transform, default) maka pose statisnya
  // rect − translasi; GSAP menimpa translasi statis dengan nilai track, jadi
  // pivot = lokal − (rect − translasi) membuat render = lokal terukur.
  // Tanpa koreksi ini footer reveal (translateY −225 → 0) menerima drift +225
  // pada stop akhir — persis translasi yang sudah dibawa inset.
  // Untuk simpul yang inset-nya DIKUNCI pose settle: applySettledPose hanya
  // mengurangi translasi statis bila ia murni & konstan (`staticSubtractedByPose`).
  // STAGE128C: bila inset disinkronkan ke `s0Sample` (`overrideMode === 'first'`),
  // basis drift adalah `first` (s=0), BUKAN `last` (s=1) — mencegah footer yang
  // inset-nya `top-[-393.7px]` mendapat track `-393.5 → 0` alih-alih `0 → +393.5`.
  const subtractX = staticTranslate && (!overrideMode || staticSubtractedByPose) ? staticTranslate[0] : 0;
  const subtractY = staticTranslate && (!overrideMode || staticSubtractedByPose) ? staticTranslate[1] : 0;
  const initX = (useCenterAnchor ? element.rect[0] + element.rect[2] / 2 : element.rect[0]) - parent.rect[0];
  const initY = (useCenterAnchor ? element.rect[1] + element.rect[3] / 2 : element.rect[1]) - parent.rect[1];
  const baseX = (overrideMode === 'last' && last ? last.x : overrideMode === 'first' && first ? first.x : initX) - subtractX;
  const baseY = (overrideMode === 'last' && last ? last.y : overrideMode === 'first' && first ? first.y : initY) - subtractY;
  const driftX = locals.map((point) => ({ progress: point.progress, value: Math.round((point.x - baseX) * 10) / 10 }));
  const driftY = locals.map((point) => ({ progress: point.progress, value: Math.round((point.y - baseY) * 10) / 10 }));
  const varies = (points: Array<{ value: number }>): boolean =>
    points.length >= 2 && Math.max(...points.map((pivot) => pivot.value)) - Math.min(...points.map((pivot) => pivot.value)) > 2;
  const movesX = varies(driftX);
  const movesY = varies(driftY);
  const kept = (timeline?.tracks ?? []).filter((track) => track.property !== 'translateX' && track.property !== 'translateY');
  // Klip settle: nilai clip-path terukur per stop menggantikan track klip
  // derivasi (sampel dense mencatat jalur lag reveal — mask kartu two26
  // nyangkut inset 21% di stop 0.5 padahal keadaan diamnya 0%).
  const clipPoints: Array<{ progress: number; value: string | number }> = [];
  for (const sample of samples) {
    const box = sample.boxes[element.id];
    if (!box?.clip) continue;
    const expectedY = sample.progress * referenceMax;
    if (Math.abs(sample.scrollY - expectedY) > 8) continue;
    clipPoints.push({ progress: sample.progress, value: box.clip });
  }
  const clipsMatch = (a: { value: string | number }, b: { value: string | number }): boolean =>
    String(a.value).replace(/\s+/g, '') === String(b.value).replace(/\s+/g, '');
  if (clipPoints.length >= 1) {
    const s0Clip = element.states[0]?.clip;
    if (s0Clip && !clipsMatch({ value: s0Clip }, clipPoints[0]!)) {
      clipPoints.unshift({ progress: 0, value: s0Clip });
    }
    const clipVaries = clipPoints.length >= 2 && clipPoints.some((point) => !clipsMatch(point, clipPoints[0]!));
    if (clipVaries || (timeline?.tracks ?? []).some((track) => track.property === 'clipPath')) {
      const withoutClip = kept.filter((track) => track.property !== 'clipPath');
      withoutClip.push({ targetId: element.id, property: 'clipPath', pivots: clipPoints.map((point) => ({ progress: Math.round(point.progress * 100000) / 100000, value: point.value })) });
      kept.length = 0;
      kept.push(...withoutClip);
    }
  }
  // Drift translate butuh kotak anak DAN induk di ≥2 stop; klip di atas
  // berdiri sendiri (cukup kotak elemen) — jangan gugurkan klip di sini.
  const makePivots = (points: Array<{ progress: number; value: number }>): Array<{ progress: number; value: number }> =>
    points.map((point) => ({ progress: Math.round(point.progress * 100000) / 100000, value: point.value }));
  if (movesX) kept.push({ targetId: element.id, property: 'translateX', pivots: makePivots(driftX) });
  if (movesY) kept.push({ targetId: element.id, property: 'translateY', pivots: makePivots(driftY) });
  if (kept.length === 0) return timeline;
  if (!timeline) {
    return {
      id: `tl_${element.id}`,
      triggerId: element.id,
      start: 'top bottom',
      end: 'bottom top',
      scrub: true,
      tracks: kept,
    };
  }
  return { ...timeline, tracks: kept };
}

// Transisi terpicu (F5): satu timeline non-scrub dari data `element.trig`.
// clipTo = kembaran terbuka inset (bridge menjamin strukturnya sama) supaya
// GSAP benar-benar menginterpolasi, bukan snap.
export function buildTriggerTimeline(element: CompactElement, scrollScale = 1): STDIRScrollTimeline[] {
  const trig = element.trig;
  if (!trig) return [];
  // `trig.at` dari trace = fraksi DOKUMEN (y/totalScrollHeight); runtime
  // memakai startProgress * scrollSpan() (px scroll) — konversi wajib.
  const at = Math.min(1, Math.max(0, (trig.atStart ?? trig.at) * scrollScale));
  const endAt = Math.min(1, at + 0.02);
  const props = trig.props ?? { [trig.prop]: { durMs: trig.durMs, ease: trig.ease, delayMs: trig.delayMs } };
  const timingFor = (candidates: string[]) => {
    for (const key of candidates) {
      const found = props[key];
      if (found) return found;
    }
    return { durMs: trig.durMs, ease: trig.ease, delayMs: trig.delayMs };
  };
  const out: STDIRScrollTimeline[] = [];
  const emit = (suffix: string, timing: { durMs: number; ease: string; delayMs: number }, tracks: STDIRTrack[]) => {
    if (tracks.length === 0) return;
    out.push({
      id: `trig_${element.id}_${suffix}`,
      triggerId: element.id,
      start: 'top bottom',
      end: 'bottom top',
      scrub: false,
      isTrigger: true,
      triggerData: { duration: timing.durMs, ease: timing.ease, delay: timing.delayMs },
      tracks,
    });
  };
  const states = element.states;
  const first = states[0];
  const last = states[states.length - 1];

  // 1) clip-path (reveal klasik F5)
  if (trig.clipFrom && (trig.prop === 'clip-path' || props['clip-path'])) {
    emit('clip', timingFor(['clip-path']), [{
      targetId: element.id,
      property: 'clipPath',
      pivots: [
        { progress: at, value: trig.clipFrom },
        { progress: endAt, value: trig.clipTo ?? 'inset(0% 0% 0% 0px)' },
      ],
    }]);
  }

  // 2) kanal transform (masing-masing punya timing sendiri di situs nyata)
  const transformish = trig.prop.includes('transform') || trig.prop === 'all' || Boolean(props['transform']);
  if (transformish && first && last) {
    const ttracks: STDIRTrack[] = [];
    const pushTrack = (prop: STDIRTrackProperty, v0: number, v1: number, threshold: number) => {
      if (Math.abs(v1 - v0) > threshold) {
        ttracks.push({ targetId: element.id, property: prop, pivots: [{ progress: at, value: v0 }, { progress: endAt, value: v1 }] });
      }
    };
    if (states.some((state) => state.ax)) {
      const getAx = (state: CompactElement['states'][0], key: 't' | 's' | 'r' | 'k', index: number, def: number) => state.ax?.[key]?.[index] ?? def;
      // Nilai from→to WAJIB dari jendela transisi (trig.fromTo), bukan ujung
      // trajektori: hero COLLINS berakhir di opacity 0,027 (fade-out lain) →
      // memakai ujung trajektori membalik fade-in menjadi fade-out.
      const pair = (prop: string, fallback: [number, number]): [number, number] => {
        const ft = trig.fromTo?.[prop];
        return ft ? [ft[0], ft[1]] : fallback;
      };
      const p2 = (prop: STDIRTrackProperty, v: [number, number], threshold: number) => pushTrack(prop, v[0], v[1], threshold);
      p2('translateX', pair('translateX', [getAx(first, 't', 0, 0), getAx(last, 't', 0, 0)]), 1);
      p2('translateY', pair('translateY', [getAx(first, 't', 1, 0), getAx(last, 't', 1, 0)]), 1);
      p2('translateZ', pair('translateZ', [getAx(first, 't', 2, 0), getAx(last, 't', 2, 0)]), 1);
      p2('scaleX', pair('scaleX', [getAx(first, 's', 0, 1), getAx(last, 's', 0, 1)]), 0.01);
      p2('scaleY', pair('scaleY', [getAx(first, 's', 1, 1), getAx(last, 's', 1, 1)]), 0.01);
      p2('scaleZ', pair('scaleZ', [getAx(first, 's', 2, 1), getAx(last, 's', 2, 1)]), 0.01);
      p2('rotateX', pair('rotateX', [getAx(first, 'r', 0, 0), getAx(last, 'r', 0, 0)]), 0.5);
      p2('rotateY', pair('rotateY', [getAx(first, 'r', 1, 0), getAx(last, 'r', 1, 0)]), 0.5);
      p2('rotateZ', pair('rotateZ', [getAx(first, 'r', 2, 0), getAx(last, 'r', 2, 0)]), 0.5);
      p2('skewX', pair('skewX', [getAx(first, 'k', 0, 0), getAx(last, 'k', 0, 0)]), 0.01);
      p2('skewY', pair('skewY', [getAx(first, 'k', 1, 0), getAx(last, 'k', 1, 0)]), 0.01);
    } else {
      const m0 = parseMatrix2D(first.t ?? null);
      const m1 = parseMatrix2D(last.t ?? null);
      if (m0 && m1) {
        pushTrack('translateX', m0.e, m1.e, 1);
        pushTrack('translateY', m0.f, m1.f, 1);
        const s0 = Math.round((Math.hypot(m0.a, m0.b) + Math.hypot(m0.c, m0.d)) / 2 * 1000) / 1000;
        const s1 = Math.round((Math.hypot(m1.a, m1.b) + Math.hypot(m1.c, m1.d)) / 2 * 1000) / 1000;
        pushTrack('scale', s0, s1, 0.01);
        const r0 = Math.round((Math.atan2(m0.b, m0.a) * 180) / Math.PI * 10) / 10;
        const r1 = Math.round((Math.atan2(m1.b, m1.a) * 180) / Math.PI * 10) / 10;
        pushTrack('rotate', r0, r1, 0.5);
      }
    }
    emit('transform', timingFor(['transform']), ttracks);
  }

  // 3) opacity — timing-nya sering BERBEDA dari transform (delay 0 vs 0,5s)
  const opacityish = trig.prop === 'all' || trig.prop.includes('opacity') || Boolean(props['opacity']);
  if (opacityish && first && last) {
    const oPair = trig.fromTo?.['opacity'];
    const o0 = oPair ? oPair[0] : first.o ?? 1;
    const o1 = oPair ? oPair[1] : last.o ?? 1;
    if (Math.abs(o1 - o0) > 0.01) {
      emit('opacity', timingFor(['opacity']), [{
        targetId: element.id,
        property: 'opacity',
        pivots: [{ progress: at, value: o0 }, { progress: endAt, value: o1 }],
      }]);
    }
  }

  return out;
}

/**
 * Time-sampling arm (Fase 4.7): turunkan trek tween waktu dari `tstates`
 * (deret [{t, o}] hasil burst wall-clock) — pola settle-to-final: elemen
 * turun ke opacity rendah (< 0.9) di suatu titik, LALU naik dan stabil.
 *
 * Robust terhadap: ramp yang tidak di awal seri (mis. entrance pada posisi
 * scroll ke-3), fade-out yang tak pernah kembali (di-skip), dan elemen yang
 * tak pernah tersembunyi (di-skip). `delayMs` diukur relatif terhadap awal
 * jendela burst yang memuat onset — bukan relatif awal seluruh sapuan —
 * supaya replay `onEnter` di compiler punya semantik "langsung saat masuk".
 */
export function deriveTimeTracks(trace: ProbeOutput): STDIRTimeTrack[] {
  if (trace.timeObservations) return deriveObservedTimeTracks(trace);
  const windowMs = trace.metadata.timeSampling?.windowMs ?? 1500;
  const tracks: STDIRTimeTrack[] = [];
  for (const element of trace.elements as (CompactElement & {
    tstates?: Array<{ t: number; o?: number }>;
  })[]) {
    const series = element.tstates ?? [];
    if (series.length < 3) continue;
    // 1) Minimum opacity (keadaan tersembunyi) di mana pun dalam seri.
    let minO = 1;
    let iMin = -1;
    for (let index = 0; index < series.length; index += 1) {
      const o = series[index]!.o;
      if (typeof o === 'number' && o < minO) {
        minO = o;
        iMin = index;
      }
    }
    if (iMin < 0 || minO >= 0.9) continue;
    // 2) Harus KEMBALI terlihat setelah minimum (settle-to-final).
    let iSettle = -1;
    for (let index = iMin + 1; index < series.length; index += 1) {
      const o = series[index]!.o ?? 1;
      if (o >= 0.95) {
        iSettle = index;
        break;
      }
    }
    if (iSettle < 0) continue;
    // 3) Onset = titik pertama setelah minimum yang mulai naik.
    let iOnset = iSettle;
    for (let index = iMin + 1; index <= iSettle; index += 1) {
      const o = series[index]!.o ?? 1;
      if (o > minO + 0.02) {
        iOnset = index;
        break;
      }
    }
    const tOnset = series[iOnset]!.t;
    const tSettle = series[iSettle]!.t;
    const windowStart = Math.floor(tOnset / windowMs) * windowMs;
    tracks.push({
      targetId: element.id,
      property: 'opacity',
      from: Math.round(minO * 1000) / 1000,
      to: 1,
      durationMs: Math.max(200, tSettle - tOnset),
      delayMs: Math.max(0, tOnset - windowStart),
    });
  }
  return tracks;
}
