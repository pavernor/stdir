/**
 * ST-DIR v3 Spatiotemporal Evaluator Metrics (Fase 5).
 *
 * Implements:
 * 1. Dynamic Spatial Relationship Graph (DSRG) & Edge Preservation Rate (EPR)
 * 2. High-Dimensional Kinematic Vector Distance (Weighted L2 Norm / D_state in R^11)
 * 3. Spatiotemporal Dynamic Time Warping (ST-DTW) with Sakoe-Chiba constraint
 * 4. Composite Fidelity Score (S_fidelity) & Diagnostic Feedback Generator
 *
 * Designed to resolve COLLINS evaluator blind spots (F9 & F10) where scalar 2D KVF
 * reported 1.000 on visually broken layouts.
 */

export interface KinematicVector11D {
  /** Translation vector [tx, ty, tz] in px */
  tx: number;
  ty: number;
  tz: number;
  /** Independent 3-axis scale [sx, sy, sz] */
  sx: number;
  sy: number;
  sz: number;
  /** Euler rotation angles [rx, ry, rz] in degrees */
  rx: number;
  ry: number;
  rz: number;
  /** Opacity in [0, 1] */
  opacity: number;
  /** Horizontal scroll offset in px (scrollLeft of container) */
  hx: number;
  /** Optional clip-path reveal parameter in [0, 1] */
  clipReveal?: number;
}

/**
 * Kelas simpul pada graf kanonik (P2). Hanya `semantic` dan `media-host`
 * yang menjadi pelanggaran fidelity utama saat hilang; `structural` dan
 * `atomic-internal` dilaporkan sebagai rincian sekunder.
 */
export type CanonicalClass = 'semantic' | 'media-host' | 'structural' | 'atomic-internal';

export interface SpatialNode {
  id: string;
  tag: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** text-align ternormalisasi (left|center|right|justify); undefined = tak terukur. */
  textAlign?: string;
  /** Kelas kanonik (diisi adapter dari hierarki trace; fallback: inferensi tag/teks). */
  canonicalClass?: CanonicalClass;
  clipPath?: string;
  text?: string;
  vector?: KinematicVector11D;
  color?: string;
  bgColor?: string;
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
}

export type SpatialRelationType =
  | 'contains'
  | 'inside'
  | 'above'
  | 'below'
  | 'left_of'
  | 'right_of'
  | 'aligned_center'
  | 'overlaps'
  | 'clip_masked';

export interface SpatialEdge {
  source: string;
  target: string;
  relation: SpatialRelationType;
}

export interface SpatialGraph {
  nodes: Map<string, SpatialNode>;
  edges: Set<string>;
}

export interface VectorWeights {
  w_t: number;
  sigma_t: number;
  w_s: number;
  sigma_s: number;
  w_r: number;
  sigma_r: number;
  w_o: number;
  sigma_o: number;
  w_hx: number;
  sigma_hx: number;
  w_clip: number;
  sigma_clip: number;
}

export const DEFAULT_WEIGHTS: VectorWeights = {
  w_t: 1.0,
  sigma_t: 100, // 100px normalization
  w_s: 2.0,     // High weight: catch anisotropic vs isotropic scale (F4)
  sigma_s: 0.2, // 20% scale change
  w_r: 1.5,     // 3D rotation (rotateX un-tilt F4)
  sigma_r: 15,  // 15 degrees
  w_o: 1.0,
  sigma_o: 0.1,
  w_hx: 2.5,    // Highest weight: horizontal shelf freezing (F6)
  sigma_hx: 200,// 200px scrollLeft
  w_clip: 2.0,  // Reveal transitions (F5)
  sigma_clip: 0.1,
};

// ── 0. Normalisasi atribut & kelas kanonik ──────────────────────────────────

/**
 * Nilai computed `text-align` → kanonik LTR. 'start'/'end' adalah nilai
 * computed default Chrome; tanpa normalisasi 'start' ≠ 'left' dianggap beda.
 */
export function normalizeTextAlign(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (v === 'start' || v === 'left' || v === '-webkit-left') return 'left';
  if (v === 'end' || v === 'right' || v === '-webkit-right') return 'right';
  if (v === 'center' || v === '-webkit-center') return 'center';
  if (v === 'justify' || v === 'justify-all') return 'justify';
  return undefined;
}

const TEXT_BEARING_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'button', 'li', 'blockquote', 'figcaption',
  'label', 'strong', 'em', 'b', 'i', 'small', 'sub', 'sup', 'th', 'td', 'dt', 'dd', 'time', 'q', 'cite',
]);

/** text-align hanya bermakna untuk konten inline — yaitu simpul pembawa teks. */
export function isTextBearingNode(node: { tag: string; text?: string }): boolean {
  if (node.text && node.text.trim().length > 0) return true;
  return TEXT_BEARING_TAGS.has(node.tag.toLowerCase());
}

/** Tag internal SVG: isi markup satu aset vektor, bukan simpul tata letak. */
export const SVG_INTERNAL_TAGS = new Set([
  'path', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use', 'defs', 'clippath',
  'mask', 'lineargradient', 'radialgradient', 'stop', 'symbol', 'tspan', 'pattern', 'filter', 'text',
  'foreignobject', 'marker', 'image',
]);

const MEDIA_HOST_TAGS = new Set([
  'img', 'video', 'picture', 'canvas', 'svg', 'mux-player', 'mux-video', 'model-viewer', 'iframe',
]);

/** Fallback kelas kanonik saat pemanggil tidak membawa hierarki. */
export function inferCanonicalClass(node: SpatialNode): CanonicalClass {
  if (node.canonicalClass) return node.canonicalClass;
  const tag = node.tag.toLowerCase();
  if (SVG_INTERNAL_TAGS.has(tag)) return 'atomic-internal';
  if (MEDIA_HOST_TAGS.has(tag)) return 'media-host';
  if (node.text && node.text.trim().length > 0) return 'semantic';
  if (/^h[1-6]$/.test(tag) || tag === 'button' || tag === 'input' || tag === 'textarea' || tag === 'select') return 'semantic';
  return 'structural';
}

// ── 1. Dynamic Spatial Relationship Graph (DSRG) & EPR ─────────────────────

export function serializeEdge(source: string, target: string, relation: SpatialRelationType): string {
  return `${source}->${target}:${relation}`;
}

export function parseEdge(edgeStr: string): SpatialEdge {
  const [src, rest] = edgeStr.split('->');
  const [tgt, rel] = (rest ?? '').split(':');
  return {
    source: src ?? '',
    target: tgt ?? '',
    relation: (rel ?? 'overlaps') as SpatialRelationType,
  };
}

export function buildSpatialGraph(nodes: SpatialNode[], tolerancePx = 2): SpatialGraph {
  const nodeMap = new Map<string, SpatialNode>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  const edges = new Set<string>();

  for (let i = 0; i < nodes.length; i++) {
    const u = nodes[i]!;
    // Node self-properties
    if (u.clipPath && u.clipPath !== 'none' && !u.clipPath.includes('100%')) {
      edges.add(serializeEdge(u.id, u.id, 'clip_masked'));
    }

    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const v = nodes[j]!;

      // Containment: v is inside u if bounding box of v is inside u
      const isInside =
        v.x >= u.x - tolerancePx &&
        v.y >= u.y - tolerancePx &&
        v.x + v.w <= u.x + u.w + tolerancePx &&
        v.y + v.h <= u.y + u.h + tolerancePx &&
        u.w * u.h > v.w * v.h;

      if (isInside) {
        edges.add(serializeEdge(u.id, v.id, 'contains'));
        edges.add(serializeEdge(v.id, u.id, 'inside'));

        // Center alignment check. text-align hanya menentukan posisi konten
        // inline, jadi hanya disyaratkan pada simpul pembawa teks yang
        // alignment-nya terukur; simpul non-teks cukup kotaknya terpusat.
        const centerU = u.x + u.w / 2;
        const centerV = v.x + v.w / 2;
        const alignTolerance = Math.max(16, 0.05 * u.w);
        const isBoxCentered = Math.abs(centerU - centerV) <= alignTolerance;
        const align = normalizeTextAlign(v.textAlign);
        const isTextCentered = align === undefined || !isTextBearingNode(v) || align === 'center';
        const isCenterAligned = isBoxCentered && isTextCentered;

        if (isCenterAligned) {
          edges.add(serializeEdge(u.id, v.id, 'aligned_center'));
        }
      } else {
        // Non-containing spatial ordering
        if (u.y + u.h <= v.y + tolerancePx) {
          edges.add(serializeEdge(u.id, v.id, 'above'));
          edges.add(serializeEdge(v.id, u.id, 'below'));
        }
        if (u.x + u.w <= v.x + tolerancePx) {
          edges.add(serializeEdge(u.id, v.id, 'left_of'));
          edges.add(serializeEdge(v.id, u.id, 'right_of'));
        }
        // Overlap without containment
        const xOverlap = Math.max(0, Math.min(u.x + u.w, v.x + v.w) - Math.max(u.x, v.x));
        const yOverlap = Math.max(0, Math.min(u.y + u.h, v.y + v.h) - Math.max(u.y, v.y));
        if (xOverlap > tolerancePx && yOverlap > tolerancePx) {
          edges.add(serializeEdge(u.id, v.id, 'overlaps'));
        }
      }
    }
  }

  return { nodes: nodeMap, edges };
}

export function computeEPR(refGraph: SpatialGraph, genGraph: SpatialGraph): {
  epr: number;
  totalRefEdges: number;
  preservedEdges: number;
  brokenEdges: SpatialEdge[];
  novelEdges: SpatialEdge[];
} {
  if (refGraph.edges.size === 0) {
    return { epr: 1.0, totalRefEdges: 0, preservedEdges: 0, brokenEdges: [], novelEdges: [] };
  }

  let preserved = 0;
  const brokenEdges: SpatialEdge[] = [];

  for (const e of refGraph.edges) {
    if (genGraph.edges.has(e)) {
      preserved++;
    } else {
      brokenEdges.push(parseEdge(e));
    }
  }

  const novelEdges: SpatialEdge[] = [];
  for (const e of genGraph.edges) {
    if (!refGraph.edges.has(e)) {
      novelEdges.push(parseEdge(e));
    }
  }

  return {
    epr: Math.round((preserved / refGraph.edges.size) * 1000) / 1000,
    totalRefEdges: refGraph.edges.size,
    preservedEdges: preserved,
    brokenEdges,
    novelEdges,
  };
}

// ── 2. High-Dimensional Vector Distance (Weighted L2 Norm) ─────────────────

export function defaultVector(v: Partial<KinematicVector11D> = {}): KinematicVector11D {
  return {
    tx: v.tx ?? 0,
    ty: v.ty ?? 0,
    tz: v.tz ?? 0,
    sx: v.sx ?? 1,
    sy: v.sy ?? 1,
    sz: v.sz ?? 1,
    rx: v.rx ?? 0,
    ry: v.ry ?? 0,
    rz: v.rz ?? 0,
    opacity: v.opacity ?? 1,
    hx: v.hx ?? 0,
    clipReveal: v.clipReveal ?? 1,
  };
}

export function computeStateDistance(
  vRef: KinematicVector11D,
  vGen: KinematicVector11D,
  weights: VectorWeights = DEFAULT_WEIGHTS,
): number {
  let sumSq = 0;

  // Translation 3D
  sumSq += weights.w_t * Math.pow((vRef.tx - vGen.tx) / weights.sigma_t, 2);
  sumSq += weights.w_t * Math.pow((vRef.ty - vGen.ty) / weights.sigma_t, 2);
  sumSq += weights.w_t * Math.pow((vRef.tz - vGen.tz) / weights.sigma_t, 2);

  // Scale 3D (independent axes!)
  sumSq += weights.w_s * Math.pow((vRef.sx - vGen.sx) / weights.sigma_s, 2);
  sumSq += weights.w_s * Math.pow((vRef.sy - vGen.sy) / weights.sigma_s, 2);
  sumSq += weights.w_s * Math.pow((vRef.sz - vGen.sz) / weights.sigma_s, 2);

  // Rotation 3D (Euler angles)
  sumSq += weights.w_r * Math.pow((vRef.rx - vGen.rx) / weights.sigma_r, 2);
  sumSq += weights.w_r * Math.pow((vRef.ry - vGen.ry) / weights.sigma_r, 2);
  sumSq += weights.w_r * Math.pow((vRef.rz - vGen.rz) / weights.sigma_r, 2);

  // Opacity
  sumSq += weights.w_o * Math.pow((vRef.opacity - vGen.opacity) / weights.sigma_o, 2);

  // Horizontal scroll offset (hx)
  sumSq += weights.w_hx * Math.pow((vRef.hx - vGen.hx) / weights.sigma_hx, 2);

  // Clip reveal parameter
  if (vRef.clipReveal !== undefined && vGen.clipReveal !== undefined) {
    sumSq += weights.w_clip * Math.pow((vRef.clipReveal - vGen.clipReveal) / weights.sigma_clip, 2);
  }

  return Math.sqrt(sumSq);
}

// ── 3. Spatiotemporal Dynamic Time Warping (ST-DTW) ────────────────────────

export interface TrajectorySample {
  scrollProgress: number; // s in [0, 1]
  vector: KinematicVector11D;
  targetId?: string;
  /** Posisi viewport elemen pada sampel (px) — kanal jangkar-viewport (F9). */
  viewportY?: number;
}

export interface STDTWResult {
  dtwCost: number;
  pathLength: number;
  maxPhaseOffset: number;
  corridorExceeded: boolean;
  warpingPath: Array<[number, number]>;
}

export function computeSTDTW(
  refTraj: TrajectorySample[],
  genTraj: TrajectorySample[],
  options: {
    tPhaseFraction?: number;
    weights?: VectorWeights;
    penaltyMultiplier?: number;
  } = {},
): STDTWResult {
  const N = refTraj.length;
  const M = genTraj.length;

  if (N === 0 || M === 0) {
    return {
      dtwCost: N === M ? 0 : 999.0,
      pathLength: 0,
      maxPhaseOffset: 0,
      corridorExceeded: N !== M,
      warpingPath: [],
    };
  }

  const weights = options.weights ?? DEFAULT_WEIGHTS;
  const tPhaseFraction = options.tPhaseFraction ?? 0.2;
  const tPhase = Math.max(2, Math.round(tPhaseFraction * Math.max(N, M)));
  const penalty = (options.penaltyMultiplier ?? 5.0) * 10.0;

  // Initialize DP matrix (N+1) x (M+1) with Infinity
  const dp: number[][] = Array.from({ length: N + 1 }, () =>
    Array.from({ length: M + 1 }, () => Number.POSITIVE_INFINITY),
  );
  dp[0]![0] = 0;

  for (let i = 1; i <= N; i++) {
    const centerJ = N === 1 ? 1 : Math.round(1 + ((i - 1) * (M - 1)) / (N - 1));
    const minJ = Math.max(1, centerJ - tPhase);
    const maxJ = Math.min(M, centerJ + tPhase);

    for (let j = minJ; j <= maxJ; j++) {
      const rSample = refTraj[i - 1]!;
      const gSample = genTraj[j - 1]!;
      const cost = computeStateDistance(rSample.vector, gSample.vector, weights);

      const prev = Math.min(
        dp[i - 1]![j]!,     // Insertion
        dp[i]![j - 1]!,     // Deletion
        dp[i - 1]![j - 1]!, // Match
      );

      if (Number.isFinite(prev)) {
        dp[i]![j] = prev + cost;
      }
    }
  }

  let finalCost = dp[N]![M]!;
  let corridorExceeded = false;

  if (!Number.isFinite(finalCost)) {
    // Sakoe-Chiba corridor was violated due to extreme phase stretch (e.g. F5)
    corridorExceeded = true;
    finalCost = penalty * Math.max(N, M);
  }

  // Backtrack warping path if finite
  const warpingPath: Array<[number, number]> = [];
  let maxPhaseOffset = 0;

  if (!corridorExceeded) {
    let currI = N;
    let currJ = M;
    while (currI > 0 && currJ > 0) {
      warpingPath.push([currI - 1, currJ - 1]);
      const expectedJ = N === 1 ? 1 : Math.round(1 + ((currI - 1) * (M - 1)) / (N - 1));
      maxPhaseOffset = Math.max(maxPhaseOffset, Math.abs(currJ - expectedJ));

      const diag = dp[currI - 1]![currJ - 1]!;
      const up = dp[currI - 1]![currJ]!;
      const left = dp[currI]![currJ - 1]!;

      if (diag <= up && diag <= left) {
        currI--;
        currJ--;
      } else if (up <= left) {
        currI--;
      } else {
        currJ--;
      }
    }
    warpingPath.reverse();
  }

  const pathLength = warpingPath.length > 0 ? warpingPath.length : Math.max(N, M);
  const normalizedCost = Math.round((finalCost / pathLength) * 1000) / 1000;

  return {
    dtwCost: normalizedCost,
    pathLength,
    maxPhaseOffset,
    corridorExceeded,
    warpingPath,
  };
}

// ── 4. Composite Fidelity Score & Diagnostic Feedback Generator ───────────

/** Ambang drift (px) sebelum perataan dianggap terinversi (guard presisi). */
export const ALIGNMENT_DRIFT_TOLERANCE_PX = 4;

// ── Detektor diagnostik spesifik (Pilar 4) ──────────────────────────────────
// Tag media yang membentuk kotak visual (kontrak: satu kotak = satu simpul).
const MEDIA_TAGS = new Set([
  'img', 'video', 'mux-player', 'mux-video', 'media-poster-image', 'picture', 'canvas',
]);

export function isMediaSpatialNode(node: SpatialNode): boolean {
  return MEDIA_TAGS.has(node.tag.toLowerCase());
}

/**
 * Tumpang-tindih terhadap area TERKECIL (bukan union): dua kotak yang
 * tertumpuk dengan offset ~90 px (poster di atas <video>) tetap terdeteksi —
 * IoU-union-nya hanya ~0,77 sehingga ambang 0,85 tidak pernah tercapai.
 * Guard kesebandingan ukuran wajib: ikon 8×8 di atas gambar besar juga
 * memberi rasio 1.0 terhadap area terkecil, tetapi bukan compound media.
 */
export function mediaOverlapOverMin(a: SpatialNode, b: SpatialNode): number {
  const areaA = a.w * a.h;
  const areaB = b.w * b.h;
  const minArea = Math.min(areaA, areaB);
  const maxArea = Math.max(areaA, areaB);
  if (minArea <= 0 || maxArea <= 0) return 0;
  if (minArea / maxArea < MEDIA_COLLISION_SIZE_RATIO) return 0;
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (x * y) / minArea;
}

export const MEDIA_COLLISION_SIZE_RATIO = 0.5;

export const MEDIA_COLLISION_OVERLAP = 0.85;
/** Ambang longgar untuk "referensi sendiri menumpuk pair ini" (suppresi). */
export const MEDIA_COLLISION_REFERENCE_OVERLAP = 0.6;

/** Pasangan simpul media yang menempati kotak visual sama (overlap ≥ ambang). */
export function detectMediaCollisions(
  nodes: SpatialNode[],
  threshold = MEDIA_COLLISION_OVERLAP,
): Array<{ a: SpatialNode; b: SpatialNode; overlap: number }> {
  const media = nodes.filter(isMediaSpatialNode);
  const collisions: Array<{ a: SpatialNode; b: SpatialNode; overlap: number }> = [];
  for (let i = 0; i < media.length; i += 1) {
    for (let j = i + 1; j < media.length; j += 1) {
      const overlap = mediaOverlapOverMin(media[i]!, media[j]!);
      if (overlap >= threshold) collisions.push({ a: media[i]!, b: media[j]!, overlap });
    }
  }
  return collisions;
}

function spanOf(values: number[]): number {
  if (values.length < 2) return 0;
  return maxOf(values) - minOf(values);
}

export interface DiagnosticViolation {
  type:
    | 'ALIGNMENT_INVERSION'
    | 'ALIGNMENT_DRIFT'
    | 'AXIS_COLLAPSE_F4'
    | 'TRIGGER_STRETCHED_F5'
    | 'FROZEN_CONTAINER_F6'
    | 'HORIZONTAL_RANGE_MISMATCH'
    | 'MISSING_SEMANTIC_NODE'
    | 'MISSING_MEDIA_HOST'
    | 'APPEARANCE_MISMATCH'
    | 'TYPOGRAPHY_MISMATCH'
    | 'COMPOUND_MEDIA_COLLISION'
    | 'FROZEN_REVEAL_ANOMALY'
    | 'MEDIA_HOST_MISALIGNMENT'
    | 'MEDIA_MOTION_DECOUPLING'
    | 'MEDIA_PHASE_CONFLATION'
    | 'MEDIA_CONTENT_MISSING'
    | 'MEDIA_FALLBACK_UNAVAILABLE'
    | 'MEDIA_ARM_INVALID'
    | 'VIEWPORT_ANCHOR_INVERSION'
    | 'VIEWPORT_ANCHOR_FLOW'
    | 'GEOMETRY_DISPLACEMENT';
  target: string;
  expected: string | Record<string, unknown>;
  actual: string | Record<string, unknown>;
  diagnosis: string;
  severity: 'FATAL' | 'HIGH' | 'MEDIUM';
  /** Tahap 7.4: violation tetap dilaporkan tetapi TIDAK memblokir PASS karena
   *  readiness per-media tidak teramati (trace lama / pair tanpa bukti). */
  ungated?: boolean;
}

/** Simpul referensi yang tidak ada di kandidat, dipilah per kelas kanonik (P2). */
export interface MissingBreakdown {
  semantic: string[];
  media_host: string[];
  structural: string[];
  atomic_internal: string[];
}

export type HorizontalChannelStatus = 'OBSERVED' | 'UNMEASURED' | 'NOT_APPLICABLE';

export interface HorizontalChannelReport {
  status: HorizontalChannelStatus;
  /** Fraksi scroller referensi yang stimulus horizontalnya juga dijalankan di kandidat. */
  stimulus_coverage: number;
  score?: number;
  scrollers: Array<{
    id: string;
    ref_range: number;
    gen_id: string | null;
    gen_range: number | null;
    elements_compared: number;
    mean_abs_err_px: number | null;
  }>;
}

// ── Tahap 6: kanal diagnostik lifecycle media ───────────────────────────────

export type MediaBox = [number, number, number, number];

/** Toleransi HCError (host↔content) dalam px pada DPR=1. */
export const MEDIA_ALIGNMENT_TOLERANCE_PX = 3;
/** Toleransi motion coupling rata-rata antar-state dalam px. */
export const MEDIA_MOTION_TOLERANCE_PX = 2;

/**
 * Satu logical media dari graf kanonik kedua arm. `motion` = rata-rata
 * |Δhost − Δcontent| antar state pada arm tersebut (null bila tak terukur).
 */
export interface MediaChannelEntryInput {
  hostId: string;
  contentId?: string;
  posterId?: string;
  /** Readiness per-media dari elemen sumber referensi (Tahap 7.4). */
  readiness?: 'OBSERVED' | 'UNOBSERVED' | 'UNMEASURED';
  ref: { hostRect?: MediaBox; contentRect?: MediaBox; posterRect?: MediaBox; motion: number | null };
  gen: {
    hostRect?: MediaBox;
    contentRect?: MediaBox;
    posterRect?: MediaBox;
    motion: number | null;
    /**
     * Mode render kandidat, diamati dari marker DOM `data-media-*`:
     * canonical = host/layer; legacy = host tunggal tanpa layer; absent = host
     * referensi tidak ditemukan (kanal topologi yang menangani).
     */
    mode?: 'canonical' | 'legacy' | 'absent';
    /** Kandidat merender layer content tersendiri (bukan host=media legacy). */
    contentLayerPresent?: boolean;
  };
}

export interface MediaChannelInput {
  entries: MediaChannelEntryInput[];
  /**
   * Tahap 6.1: apakah readiness arm referensi benar-benar teramati?
   * UNOBSERVED/TIMEOUT → kanal media menjadi diagnostic-only (tidak
   * memblokir PASS) — trace v3 COLLINS punya videos:0 saat readiness berjalan.
   */
  referenceReadiness?: 'OBSERVED' | 'UNOBSERVED' | 'TIMEOUT';
  /**
   * Tahap 7.3: arm yang dievaluasi diberikan EKSPLISIT oleh pemanggil.
   * 'canonical' tanpa marker host = output kanonik rusak (bukan legacy sah).
   */
  expectedArm?: 'canonical' | 'legacy';
}

export interface MediaDiagnosticEntry {
  hostId: string;
  contentId?: string;
  /** Mode render kandidat (marker `data-media-*`). */
  mode: 'canonical' | 'legacy' | 'absent';
  /** Readiness per-media; hanya OBSERVED yang mengaktifkan gate. */
  readiness: 'OBSERVED' | 'UNOBSERVED' | 'UNMEASURED';
  /** max_i |(genContent−genHost)_i − (refContent−refHost)_i| — HCError diferensial. */
  host_content_delta_error: number;
  /** Rata-rata |Δhost − Δcontent| kandidat pada grid progress bersama. */
  motion_coupling_error: number | null;
  ref_motion_coupling: number | null;
  /** Host kandidat berada di geometri fase loading referensi. */
  phase_conflation: boolean;
  content_missing: boolean;
  poster_missing: boolean;
}

export interface MediaDiagnostics {
  logical_media: MediaDiagnosticEntry[];
  /** Status readiness arm referensi; UNOBSERVED membuat kanal diagnostic-only. */
  reference_readiness: 'OBSERVED' | 'UNOBSERVED' | 'TIMEOUT';
  /** False = violation media tidak memblokir PASS (readiness referensi tak teramati). */
  gate_eligible: boolean;
  host_content_delta_max: number;
  motion_coupling_max: number;
  motion_unmeasured_count: number;
  /** Cakupan bukti per kanal (Tahap 7.1): data tak terukur bukan keberhasilan. */
  motion_pairs_measured: number;
  motion_pairs_unmeasured: number;
  motion_coverage: number;
  hc_pairs_measured: number;
  hc_coverage: number;
  /** Tahap 7.4: sebaran readiness per-media + berapa yang boleh menggating. */
  readiness_counts: { observed: number; unobserved: number; unmeasured: number };
  gated_entries: number;
  ungated_entries: number;
  phase_conflation_count: number;
  content_missing_count: number;
  poster_missing_count: number;
}

function mediaRectDelta(host?: MediaBox, content?: MediaBox): MediaBox | null {
  if (!host || !content) return null;
  return [
    Math.round((content[0] - host[0]) * 100) / 100,
    Math.round((content[1] - host[1]) * 100) / 100,
    Math.round((content[2] - host[2]) * 100) / 100,
    Math.round((content[3] - host[3]) * 100) / 100,
  ];
}

function mediaRectAligned(a?: MediaBox, b?: MediaBox, tolerance = MEDIA_ALIGNMENT_TOLERANCE_PX): boolean {
  if (!a || !b) return false;
  return [0, 1, 2, 3].every((i) => Math.abs(a[i]! - b[i]!) <= tolerance);
}

/**
 * Kanal diagnostik lifecycle media (Tahap 6). Semua perbandingan bersifat
 * DIFERENSIAL terhadap arm referensi: inset terukur yang sah di referensi
 * tidak dihukum, sedangkan offset fase yang hanya muncul di sintesis menyala.
 */
/**
 * Loop-based min/max: `Math.max(...array)` meledak ("Maximum call stack size
 * exceeded") pada halaman besar (data-stage7/foodnia: trajektori ~1 juta
 * entri). Semua agregat trajektori wajib memakai helper ini.
 */
function maxOf(values: number[]): number {
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) if (value > max) max = value;
  return max;
}

function minOf(values: number[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const value of values) if (value < min) min = value;
  return min;
}

export function evaluateMediaChannel(input: MediaChannelInput): {
  diagnostics: MediaDiagnostics;
  violations: DiagnosticViolation[];
} {
  const violations: DiagnosticViolation[] = [];
  const entries: MediaDiagnosticEntry[] = [];
  const referenceReadiness = input.referenceReadiness ?? 'OBSERVED';
  const gateEligible = referenceReadiness === 'OBSERVED';
  // Tahap 7.3: arm eksplisit. Kandidat canonical tanpa marker host berarti
  // output kanonik rusak — jangan jatuh ke jalur legacy yang tidak dihukum.
  if (input.expectedArm === 'canonical') {
    for (const entry of input.entries) {
      if (!entry.gen.hostRect || entry.gen.mode === 'absent' || entry.gen.mode === 'legacy') {
        violations.push({
          type: 'MEDIA_ARM_INVALID',
          target: entry.hostId,
          expected: "arm 'canonical' dengan marker data-media-host pada host",
          actual: `mode teramati: ${entry.gen.mode ?? 'absent'} (marker host hilang / host tidak dirender)`,
          diagnosis: 'Output kanonik kehilangan marker host; layer yang hilang tidak boleh disamarkan sebagai jalur legacy yang sah.',
          severity: 'HIGH',
        });
      }
    }
  }

  for (const entry of input.entries) {
    // Offset host→content, bukan posisi absolut: inset yang memang terukur di
    // referensi tidak dianggap salah.
    const refDelta = mediaRectDelta(entry.ref.hostRect, entry.ref.contentRect);
    const genDelta = mediaRectDelta(entry.gen.hostRect, entry.gen.contentRect);
    const hostContentDeltaError = refDelta && genDelta
      ? Math.max(...[0, 1, 2, 3].map((i) => Math.abs(genDelta[i]! - refDelta[i]!)))
      : 0;
    const refMotion = entry.ref.motion;
    const genMotion = entry.gen.motion;
    const mode = entry.gen.mode ?? (entry.gen.contentLayerPresent ? 'canonical' : entry.gen.hostRect ? 'legacy' : 'absent');
    const readiness = entry.readiness ?? 'UNMEASURED';
    const entryGated = readiness === 'OBSERVED';
    const phaseConflation = Boolean(
      entry.ref.posterRect
      && entry.gen.hostRect
      && entry.ref.hostRect
      && mediaRectAligned(entry.gen.hostRect, entry.ref.posterRect)
      && !mediaRectAligned(entry.gen.hostRect, entry.ref.hostRect),
    );
    // Mode eksplisit (Tahap 6.1): hanya kandidat kanonik yang bisa "kehilangan
    // layer". Jalur legacy (host = media) sah dan tidak dihukum.
    const contentMissing = mode === 'canonical' && Boolean(entry.contentId) && !entry.gen.contentRect;
    const posterMissing = mode === 'canonical' && Boolean(entry.ref.posterRect) && !entry.gen.posterRect;

    entries.push({
      hostId: entry.hostId,
      ...(entry.contentId ? { contentId: entry.contentId } : {}),
      mode,
      readiness,
      host_content_delta_error: Math.round(hostContentDeltaError * 100) / 100,
      motion_coupling_error: genMotion === null ? null : Math.round(genMotion * 100) / 100,
      ref_motion_coupling: refMotion === null ? null : Math.round(refMotion * 100) / 100,
      phase_conflation: phaseConflation,
      content_missing: contentMissing,
      poster_missing: posterMissing,
    });

    // HIGH: memblokir PASS — gejala inti yang ditemukan evidence packet.
    if (hostContentDeltaError > MEDIA_ALIGNMENT_TOLERANCE_PX) {
      violations.push({
        type: 'MEDIA_HOST_MISALIGNMENT',
        target: entry.hostId,
        expected: `host→content delta mengikuti referensi (error ≤ ${MEDIA_ALIGNMENT_TOLERANCE_PX}px)`,
        actual: `error ${Math.round(hostContentDeltaError * 100) / 100}px (ref ${JSON.stringify(refDelta)}, gen ${JSON.stringify(genDelta)})`,
        diagnosis: 'Konten media tidak sejajar dengan host kanoniknya — offset fase loading bocor ke layout (F7/84px).',
        severity: 'HIGH',
        ...(entryGated ? {} : { ungated: true }),
      });
    }
    if (phaseConflation) {
      violations.push({
        type: 'MEDIA_PHASE_CONFLATION',
        target: entry.hostId,
        expected: 'host memakai geometri fase ready',
        actual: 'host berada pada geometri fase loading referensi (posisi poster)',
        diagnosis: 'Geometri loading dan ready tercampur untuk satu slot media.',
        severity: 'MEDIUM',
        ...(entryGated ? {} : { ungated: true }),
      });
    }
    if (contentMissing) {
      violations.push({
        type: 'MEDIA_CONTENT_MISSING',
        target: entry.hostId,
        expected: 'layer content dirender pada host kanonik',
        actual: 'content layer tidak ditemukan di kandidat (mode canonical)',
        diagnosis: 'Host kanonik kehilangan lapisan isi — media tidak akan pernah tampil.',
        severity: 'HIGH',
        ...(entryGated ? {} : { ungated: true }),
      });
    }
    // refMotion null = baseline referensi tak terukur (mis. content id sintetis
    // untuk media tunggal): jangan fire secara buta — pakai ambang absolut.
    const decoupled = genMotion !== null && (refMotion === null
      ? genMotion > MEDIA_MOTION_TOLERANCE_PX
      : genMotion > Math.max(MEDIA_MOTION_TOLERANCE_PX, refMotion + MEDIA_MOTION_TOLERANCE_PX));
    if (decoupled) {
      violations.push({
        type: 'MEDIA_MOTION_DECOUPLING',
        target: entry.hostId,
        expected: `host dan content bergerak bersama (≤ ${MEDIA_MOTION_TOLERANCE_PX}px pada grid progress yang sama)`,
        actual: `motion coupling ${Math.round(genMotion * 100) / 100}px (ref ${refMotion === null ? 'unmeasured' : Math.round(refMotion * 100) / 100})`,
        diagnosis: 'Layer media bergerak lepas dari host kanoniknya (motion tidak host-owned).',
        severity: 'MEDIUM',
        ...(entryGated ? {} : { ungated: true }),
      });
    }
    if (posterMissing) {
      // Nomenklatur jujur (Tahap 6.1): kanal ini mengukur KETIADAAN layer
      // fallback, bukan durasi/opasitas eksposur (belum diukur).
      // Tahap 7.3: promosi Fase D DICABUT — replay independen menemukan
      // nondeterminisme probe (jumlah aset media 124 vs 121, tinggi beberapa
      // elemen), sehingga kriteria determinisme protokol tidak terpenuhi.
      // Kanal kembali diagnostik sampai replay deterministik terbukti.
      violations.push({
        type: 'MEDIA_FALLBACK_UNAVAILABLE',
        target: entry.hostId,
        expected: 'layer poster tersedia sebagai fallback loading/error',
        actual: 'poster layer tidak dirender pada kandidat kanonik',
        diagnosis: 'Host dapat tersingkap sebagai permukaan kosong (gray/fallback) saat media belum siap.',
        severity: 'MEDIUM',
        ...(entryGated ? {} : { ungated: true }),
      });
    }
  }

  const measuredMotions = entries
    .map((entry) => entry.motion_coupling_error)
    .filter((value): value is number => value !== null);
  const motionPairsMeasured = entries.filter(
    (entry) => entry.motion_coupling_error !== null && entry.ref_motion_coupling !== null,
  ).length;
  const hcPairsMeasured = input.entries.filter(
    (entry) => entry.gen.hostRect !== undefined && entry.gen.contentRect !== undefined
      && entry.ref.hostRect !== undefined && entry.ref.contentRect !== undefined,
  ).length;
  const diagnostics: MediaDiagnostics = {
    logical_media: entries,
    reference_readiness: referenceReadiness,
    gate_eligible: gateEligible,
    host_content_delta_max: entries.length ? Math.max(...entries.map((entry) => entry.host_content_delta_error)) : 0,
    motion_coupling_max: measuredMotions.length ? Math.max(...measuredMotions) : 0,
    motion_unmeasured_count: entries.filter((entry) => entry.motion_coupling_error === null).length,
    motion_pairs_measured: motionPairsMeasured,
    motion_pairs_unmeasured: entries.length - motionPairsMeasured,
    motion_coverage: entries.length ? Math.round((motionPairsMeasured / entries.length) * 1000) / 1000 : 1,
    hc_pairs_measured: hcPairsMeasured,
    hc_coverage: entries.length ? Math.round((hcPairsMeasured / entries.length) * 1000) / 1000 : 1,
    readiness_counts: {
      observed: entries.filter((entry) => entry.readiness === 'OBSERVED').length,
      unobserved: entries.filter((entry) => entry.readiness === 'UNOBSERVED').length,
      unmeasured: entries.filter((entry) => entry.readiness === 'UNMEASURED').length,
    },
    gated_entries: entries.filter((entry) => entry.readiness === 'OBSERVED').length,
    ungated_entries: entries.filter((entry) => entry.readiness !== 'OBSERVED').length,
    phase_conflation_count: entries.filter((entry) => entry.phase_conflation).length,
    content_missing_count: entries.filter((entry) => entry.content_missing).length,
    poster_missing_count: entries.filter((entry) => entry.poster_missing).length,
  };
  return { diagnostics, violations };
}

export type EvaluationVerdict =
  | 'PASS'
  | 'FAIL'
  | 'NO_DATA'
  /** P0: kondisi pengukuran kedua arm berbeda — skor tidak sah. */
  | 'INVALID_EVALUATION_CONTEXT'
  /** Kanal wajib (mis. horizontal) belum teramati — PASS tidak boleh diklaim. */
  | 'INCOMPLETE_OBSERVATION';

export interface EvaluationReportV3 {
  fidelity_score: number;
  topological_evaluation: {
    epr: number;
    total_edges: number;
    preserved_edges: number;
    broken_count: number;
    violations: DiagnosticViolation[];
    missing?: MissingBreakdown;
  };
  kinematic_evaluation: {
    dtw_cost: number;
    corridor_exceeded: boolean;
    violations: DiagnosticViolation[];
    horizontal?: HorizontalChannelReport;
  };
  appearance_evaluation: {
    color_fidelity: number;
    typography_fidelity?: number;
    elements_evaluated: number;
    violations: DiagnosticViolation[];
  };
  /** Tahap 6: kanal diagnostik lifecycle media. Violation HIGH (misalignment) memblokir PASS. */
  media_evaluation?: {
    diagnostics: MediaDiagnostics;
    violations: DiagnosticViolation[];
  };
  verdict: EvaluationVerdict;
  /** P0: laporan kesetaraan kondisi pengukuran (diisi adapter). */
  evaluation_context?: import('./protocol.js').EvaluationContextReport;
  /** P1: audit observabilitas (diisi adapter). */
  observability?: ObservabilityReport;
}

export interface ObservabilityReport {
  textAlign: {
    /** Simpul pembawa teks yang cocok (id) di kedua arm. */
    evaluated: number;
    reference_measured: number;
    candidate_measured: number;
    /** Fraksi simpul yang alignment-nya terukur di KEDUA arm. */
    coverage: number;
  };
  dataNodes?: {
    dom_count: number;
    dom_unique: number;
    traced: number;
    /** Id data-node semantik (bukan wrapper kompilator) di DOM / di trace. */
    semantic_dom: number;
    semantic_traced: number;
    /** Wrapper animasi kompilator (`__wrap`/`__stack`): batas atomik, bukan simpul. */
    wrappers: number;
    duplicates: string[];
    /** Id semantik yang tidak masuk trace + alasan (aturan paritas sensor). */
    rejected: Array<{ id: string; reason: string }>;
    rejected_wrappers: number;
  };
  /** Simpul referensi utama yang hilang beserta sebabnya di sisi kandidat. */
  missing: Array<{ id: string; tag: string; class: CanonicalClass; cause: string }>;
}

/** Input kanal horizontal (P3): respons x terhadap stimulus scrollLeft. */
export interface HorizontalChannelInput {
  /** Kandidat benar-benar menjalankan H-pass. */
  observed: boolean;
  stepPx: number;
  scrollers: Array<{
    id: string;
    refRange: number;
    genId: string | null;
    /** null = H-pass berjalan tetapi kandidat tak punya scroller padanan. */
    genRange: number | null;
    elements: Array<{ id: string; ref: [number, number][]; gen: [number, number][] | null }>;
  }>;
}

// ── Warna: ruang warna CSS Color 4 → sRGB 0..255 ───────────────────────────
// Chrome mempertahankan ruang warna asli pada nilai computed (oklab(),
// oklch(), lab(), color(display-p3 …)); parser lama hanya mengenal rgb()/hex
// sehingga putih oklab dinilai jarak 1.0 dari #ffffff66 (pelanggaran palsu).

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const srgbEncode = (linear: number): number =>
  linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(Math.max(0, linear), 1 / 2.4) - 0.055;
const srgbDecode = (encoded: number): number =>
  Math.abs(encoded) <= 0.04045 ? encoded / 12.92 : Math.sign(encoded) * Math.pow((Math.abs(encoded) + 0.055) / 1.055, 2.4);
const mul3 = (m: number[][], v: number[]): number[] => m.map((row) => row[0]! * v[0]! + row[1]! * v[1]! + row[2]! * v[2]!);

const XYZ_D65_TO_LINEAR_SRGB = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const D50_TO_D65 = [
  [0.9554734527042182, -0.023098536874261423, 0.0632593086610217],
  [-0.028369706963208136, 1.0099954580058226, 0.021041398966943008],
  [0.012314001688319899, -0.020507696433477912, 1.3303659366080753],
];
const LINEAR_P3_TO_XYZ_D65 = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];

function linearSrgbTo255(linear: number[]): [number, number, number] {
  return linear.map((c) => Math.round(clamp01(srgbEncode(c)) * 255)) as [number, number, number];
}

function oklabToLinearSrgb(L: number, a: number, b: number): number[] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function labToLinearSrgb(L: number, a: number, b: number): number[] {
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const xr = fx ** 3 > eps ? fx ** 3 : (116 * fx - 16) / kappa;
  const yr = L > kappa * eps ? fy ** 3 : L / kappa;
  const zr = fz ** 3 > eps ? fz ** 3 : (116 * fz - 16) / kappa;
  const xyzD50 = [xr * 0.3457 / 0.3585, yr, zr * (1 - 0.3457 - 0.3585) / 0.3585];
  return mul3(XYZ_D65_TO_LINEAR_SRGB, mul3(D50_TO_D65, xyzD50));
}

/** Komponen fungsi warna: angka/persen/'none', alpha setelah '/'. */
function colorComponents(inner: string, legacyAlpha: boolean): { values: string[]; alpha: string | undefined } {
  const [main, alpha] = inner.split('/');
  const values = (main ?? '').trim().split(/[\s,]+/).filter(Boolean);
  // Sintaks lama rgba(r, g, b, a): alpha sebagai komponen ke-4 (hanya rgb();
  // pada color() token pertama adalah nama ruang warna).
  if (legacyAlpha && alpha === undefined && values.length === 4) return { values: values.slice(0, 3), alpha: values[3] };
  return { values, alpha: alpha?.trim() };
}

function componentNumber(token: string | undefined, percentScale: number): number {
  if (!token || token === 'none') return 0;
  const value = Number.parseFloat(token);
  if (!Number.isFinite(value)) return Number.NaN;
  return token.endsWith('%') ? (value / 100) * percentScale : value;
}

function hueRadians(token: string | undefined): number {
  if (!token || token === 'none') return 0;
  const value = Number.parseFloat(token);
  if (token.endsWith('rad')) return value;
  if (token.endsWith('turn')) return value * 2 * Math.PI;
  if (token.endsWith('grad')) return (value * Math.PI) / 200;
  return (value * Math.PI) / 180;
}

export function parseColor(c: string | undefined): [number, number, number, number] | null {
  if (!c) return null;
  const s = c.toLowerCase().trim();
  if (s === 'transparent') return [0, 0, 0, 0];

  const fn = /^([a-z-]+)\((.*)\)$/.exec(s);
  if (fn) {
    const name = fn[1]!;
    const { values, alpha: alphaToken } = colorComponents(fn[2]!, name === 'rgb' || name === 'rgba');
    const alpha = alphaToken === undefined ? 1 : componentNumber(alphaToken, 1);
    let rgb: [number, number, number] | null = null;
    if (name === 'rgb' || name === 'rgba') {
      rgb = [0, 1, 2].map((index) => componentNumber(values[index], 255)) as [number, number, number];
    } else if (name === 'oklab') {
      rgb = linearSrgbTo255(oklabToLinearSrgb(componentNumber(values[0], 1), componentNumber(values[1], 0.4), componentNumber(values[2], 0.4)));
    } else if (name === 'oklch') {
      const chroma = componentNumber(values[1], 0.4);
      const hue = hueRadians(values[2]);
      rgb = linearSrgbTo255(oklabToLinearSrgb(componentNumber(values[0], 1), chroma * Math.cos(hue), chroma * Math.sin(hue)));
    } else if (name === 'lab') {
      rgb = linearSrgbTo255(labToLinearSrgb(componentNumber(values[0], 100), componentNumber(values[1], 125), componentNumber(values[2], 125)));
    } else if (name === 'lch') {
      const chroma = componentNumber(values[1], 150);
      const hue = hueRadians(values[2]);
      rgb = linearSrgbTo255(labToLinearSrgb(componentNumber(values[0], 100), chroma * Math.cos(hue), chroma * Math.sin(hue)));
    } else if (name === 'color') {
      const space = values[0];
      const channels = values.slice(1, 4).map((token) => componentNumber(token, 1));
      if (space === 'srgb') rgb = channels.map((value) => Math.round(clamp01(value) * 255)) as [number, number, number];
      else if (space === 'srgb-linear') rgb = linearSrgbTo255(channels);
      else if (space === 'display-p3') {
        rgb = linearSrgbTo255(mul3(XYZ_D65_TO_LINEAR_SRGB, mul3(LINEAR_P3_TO_XYZ_D65, channels.map(srgbDecode))));
      }
    }
    if (!rgb || rgb.some((value) => !Number.isFinite(value)) || !Number.isFinite(alpha)) return null;
    return [rgb[0], rgb[1], rgb[2], clamp01(alpha)];
  }

  if (s.startsWith('#')) {
    let hex = s.substring(1);
    if (hex.length === 3 || hex.length === 4) {
      hex = hex.split('').map(char => char + char).join('');
    }
    const r = Number.parseInt(hex.substring(0, 2), 16) || 0;
    const g = Number.parseInt(hex.substring(2, 4), 16) || 0;
    const b = Number.parseInt(hex.substring(4, 6), 16) || 0;
    const a = hex.length === 8 ? (Number.parseInt(hex.substring(6, 8), 16) / 255) : 1;
    return [r, g, b, a];
  }
  
  return null;
}

/**
 * Jarak warna ∈ [0, 1], atau null bila salah satu nilai tidak dapat diukur.
 * `undefined` = transparan: kedua encoder trace (sensor v3 & probe) membuang
 * warna transparan sebagai noise, jadi "tanpa warna" adalah nilai terukur.
 * String yang tak terurai BUKAN beda maksimum — itu celah parser.
 */
export function computeColorDistance(c1: string | undefined, c2: string | undefined): number | null {
  const p1 = c1 === undefined ? ([0, 0, 0, 0] as [number, number, number, number]) : parseColor(c1);
  const p2 = c2 === undefined ? ([0, 0, 0, 0] as [number, number, number, number]) : parseColor(c2);
  if (!p1 || !p2) return null;

  const rDiff = (p1[0] - p2[0]) / 255;
  const gDiff = (p1[1] - p2[1]) / 255;
  const bDiff = (p1[2] - p2[2]) / 255;
  const aDiff = p1[3] - p2[3];

  const distSq = rDiff * rDiff + gDiff * gDiff + bDiff * bDiff + aDiff * aDiff;
  return Math.sqrt(distSq) / 2.0; 
}

function measureActiveSpan(
  samples: TrajectorySample[],
  accessor: (v: KinematicVector11D) => number | undefined,
): number {
  const points = samples
    .map((s) => ({ p: s.scrollProgress, val: accessor(s.vector) }))
    .filter((x): x is { p: number; val: number } => x.val !== undefined);
  if (points.length < 2) return 0;
  const minVal = minOf(points.map((p) => p.val));
  const maxVal = maxOf(points.map((p) => p.val));
  const range = maxVal - minVal;
  if (range < 0.1) return 0;
  const active = points.filter((p) => p.val > minVal + 0.05 * range && p.val < maxVal - 0.05 * range);
  if (active.length === 0) return 0;
  const minP = minOf(active.map((p) => p.p));
  const maxP = maxOf(active.map((p) => p.p));
  return maxP - minP;
}

export function parseFontSizePx(s: string | undefined): number {
  if (!s) return 16;
  const str = s.trim().toLowerCase();
  const keywordSizes: Record<string, number> = {
    'xx-small': 9,
    'x-small': 10,
    small: 13,
    medium: 16,
    large: 18,
    'x-large': 24,
    'xx-large': 32,
    'xxx-large': 48,
  };
  if (keywordSizes[str]) return keywordSizes[str]!;
  const num = Number.parseFloat(str);
  if (Number.isNaN(num)) return 16;
  if (str.endsWith('rem') || str.endsWith('em')) return num * 16;
  if (str.endsWith('%')) return (num / 100) * 16;
  if (str.endsWith('pt')) return num * (96 / 72);
  return num;
}

export function parseFontWeight(w: string | undefined): number {
  if (!w) return 400;
  const s = w.trim().toLowerCase().replace(/[-_ ]/g, '');
  if (s === 'bold' || s === 'bolder') return 700;
  if (s === 'normal' || s === 'regular') return 400;
  if (s === 'lighter' || s === 'thin') return 100;
  if (s === 'extralight' || s === 'ultralight') return 200;
  if (s === 'light') return 300;
  if (s === 'medium') return 500;
  if (s === 'semibold' || s === 'demibold') return 600;
  if (s === 'extrabold' || s === 'ultrabold') return 800;
  if (s === 'black' || s === 'heavy') return 900;
  return Number.parseInt(s, 10) || 400;
}

export function evaluateSpatiotemporalV3(params: {
  refNodes: SpatialNode[];
  genNodes: SpatialNode[];
  refTraj: TrajectorySample[];
  genTraj: TrajectorySample[];
  /**
   * Seluruh simpul kandidat (bukan hanya yang ter-match id referensi).
   * Deteksi tabrakan media adalah sifat halaman sintesis, bukan sifat
   * kecocokan id — tanpa ini stack media dengan id shadow-path lolos.
   */
  genAllNodes?: SpatialNode[];
  /**
   * Kanal horizontal teramati (P3). Bila diberikan, F6 dinilai HANYA dari
   * kanal ini; aturan hx-trajektori lama hanya untuk pemanggil yang memberi
   * hx terukur di kedua trajektori.
   */
  horizontal?: HorizontalChannelInput;
  /** Tahap 6: data kanal media (dari graf kanonik kedua arm). */
  media?: MediaChannelInput;
  alpha?: number;   // Weight for EPR (default 0.4)
  beta?: number;    // Weight for Appearance (default 0.2)
  lambda?: number;  // Exponential decay parameter for DTW (default 0.5)
}): EvaluationReportV3 {
  const alpha = params.alpha ?? 0.4;
  const beta = params.beta ?? 0.2;
  const lambda = params.lambda ?? 0.5;

  // 1. Build CANONICAL graphs & compute EPR (P2): internal atomik (isi SVG,
  // internal pemutar shadow, duplikat compound media) bukan simpul tata letak
  // — ikut dihitung berarti ribuan busur palsu putus saat markup SVG dirender
  // sebagai satu aset.
  const classById = new Map(params.refNodes.map((node) => [node.id, inferCanonicalClass(node)]));
  const canonicalRef = params.refNodes.filter((node) => classById.get(node.id) !== 'atomic-internal');
  const canonicalGen = params.genNodes.filter((node) => classById.get(node.id) !== 'atomic-internal');
  const refGraph = buildSpatialGraph(canonicalRef);
  const genGraph = buildSpatialGraph(canonicalGen);
  const eprResult = computeEPR(refGraph, genGraph);

  if (canonicalRef.length === 0 || params.genNodes.length === 0 || eprResult.totalRefEdges === 0) {
    return {
      fidelity_score: 0,
      topological_evaluation: {
        epr: 0,
        total_edges: 0,
        preserved_edges: 0,
        broken_count: 0,
        violations: [],
      },
      kinematic_evaluation: {
        dtw_cost: 0,
        corridor_exceeded: false,
        violations: [],
      },
      appearance_evaluation: {
        color_fidelity: 0,
        typography_fidelity: 0,
        elements_evaluated: 0,
        violations: [],
      },
      verdict: 'NO_DATA',
    };
  }

  // Group by targetId
  const rTrajByTarget = new Map<string, TrajectorySample[]>();
  for (const s of params.refTraj) {
    const tid = s.targetId || 'default';
    if (!rTrajByTarget.has(tid)) rTrajByTarget.set(tid, []);
    rTrajByTarget.get(tid)!.push(s);
  }
  const gTrajByTarget = new Map<string, TrajectorySample[]>();
  for (const s of params.genTraj) {
    const tid = s.targetId || 'default';
    if (!gTrajByTarget.has(tid)) gTrajByTarget.set(tid, []);
    gTrajByTarget.get(tid)!.push(s);
  }

  // 2. Compute ST-DTW
  let dtwResult: STDTWResult;
  if (rTrajByTarget.size > 1 && gTrajByTarget.size > 1) {
    let totalCost = 0;
    let totalPathLength = 0;
    let maxOffset = 0;
    let anyExceeded = false;
    let elementCount = 0;

    for (const [targetId, rTraj] of rTrajByTarget.entries()) {
      const gTraj = gTrajByTarget.get(targetId);
      if (!gTraj || rTraj.length < 4 || gTraj.length < 4) continue;

      // Neutralize F5 artifact: late-appearing elements with short reference data
      const rSpan = maxOf(rTraj.map((s) => s.scrollProgress)) - minOf(rTraj.map((s) => s.scrollProgress));
      if (rSpan < 0.2) continue;

      const res = computeSTDTW(rTraj, gTraj);
      totalCost += res.dtwCost;
      totalPathLength += res.pathLength;
      maxOffset = Math.max(maxOffset, res.maxPhaseOffset);
      if (res.corridorExceeded) anyExceeded = true;
      elementCount++;
    }

    if (elementCount > 0) {
      dtwResult = {
        dtwCost: Math.round((totalCost / elementCount) * 1000) / 1000,
        pathLength: Math.round(totalPathLength / elementCount),
        maxPhaseOffset: maxOffset,
        corridorExceeded: anyExceeded,
        warpingPath: [],
      };
    } else {
      dtwResult = {
        dtwCost: 0,
        pathLength: 0,
        maxPhaseOffset: 0,
        corridorExceeded: false,
        warpingPath: [],
      };
    }
  } else {
    dtwResult = computeSTDTW(params.refTraj, params.genTraj);
  }

  // 3. Compute Appearance Score
  const appViolations: DiagnosticViolation[] = [];
  let totalColorDist = 0;
  let totalColorWeight = 0;
  let hasAppearanceProps = false;
  let totalTypoDist = 0;
  let totalTypoWeight = 0;
  let hasTypoProps = false;
  const evaluatedNodeIds = new Set<string>();

  for (const rNode of canonicalRef) {
    const gNode = genGraph.nodes.get(rNode.id);
    if (!gNode) continue;
    
    const area = rNode.w * rNode.h;
    const weight = Math.max(1, Math.sqrt(area));

    const colorDistance = rNode.color || gNode.color ? computeColorDistance(rNode.color, gNode.color) : null;
    if (colorDistance !== null) {
      hasAppearanceProps = true;
      evaluatedNodeIds.add(rNode.id);
      const d = colorDistance;
      totalColorDist += d * weight;
      totalColorWeight += weight;
      if (d > 0.2) { 
         appViolations.push({
            type: 'APPEARANCE_MISMATCH',
            target: `${rNode.tag}#${rNode.id}`,
            expected: `color: ${rNode.color ?? 'transparent'}`,
            actual: `color: ${gNode.color ?? 'transparent'} (dist: ${Math.round(d*100)/100})`,
            diagnosis: 'Text color significantly deviated from reference.',
            severity: 'MEDIUM',
         });
      }
    }

    const bgDistance = rNode.bgColor || gNode.bgColor ? computeColorDistance(rNode.bgColor, gNode.bgColor) : null;
    if (bgDistance !== null) {
      hasAppearanceProps = true;
      evaluatedNodeIds.add(rNode.id);
      const d = bgDistance;
      totalColorDist += d * weight;
      totalColorWeight += weight;
      if (d > 0.2) { 
         appViolations.push({
            type: 'APPEARANCE_MISMATCH',
            target: `${rNode.tag}#${rNode.id}`,
            expected: `background-color: ${rNode.bgColor ?? 'transparent'}`,
            actual: `background-color: ${gNode.bgColor ?? 'transparent'} (dist: ${Math.round(d*100)/100})`,
            diagnosis: 'Background color significantly deviated from reference (Theme/Contrast issue).',
            severity: 'HIGH',
         });
      }
    }

    const hasText = Boolean(
      (rNode.text && rNode.text.trim().length > 0) ||
      (gNode.text && gNode.text.trim().length > 0) ||
      ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'button', 'li', 'blockquote', 'figcaption', 'label', 'strong', 'em', 'b', 'i', 'small', 'sub', 'sup', 'th', 'td'].includes(rNode.tag.toLowerCase())
    );

    if ((rNode.fontFamily || gNode.fontFamily) && hasText) {
      evaluatedNodeIds.add(rNode.id);
      const rf = (rNode.fontFamily ?? '').toLowerCase().replace(/['"]/g, '');
      const gf = (gNode.fontFamily ?? '').toLowerCase().replace(/['"]/g, '');
      const rfBase = rf.split(',')[0]?.trim() ?? '';
      const gfBase = gf.split(',')[0]?.trim() ?? '';
      const isDefaultFont = ['times new roman', 'arial', 'sans-serif', 'serif', 'system-ui', 'ui-sans-serif', 'ui-serif', 'blinkmacsystemfont', 'helvetica'].includes(rfBase) || rfBase === '';

      if (!isDefaultFont) {
        hasTypoProps = true;
        const matches = rf === gf || (gf && rfBase && (gf.includes(rfBase) || rfBase.includes(gfBase)));
        if (!matches) {
           totalTypoDist += 1.0 * weight;
           appViolations.push({
              type: 'TYPOGRAPHY_MISMATCH',
              target: `${rNode.tag}#${rNode.id}`,
              expected: `font-family: ${rNode.fontFamily}`,
              actual: `font-family: ${gNode.fontFamily}`,
              diagnosis: 'Rendered font family mismatched.',
              severity: 'MEDIUM',
           });
        }
        totalTypoWeight += weight;
      }
    }

    if ((rNode.fontSize || gNode.fontSize) && hasText) {
      evaluatedNodeIds.add(rNode.id);
      hasTypoProps = true;
      const rs = parseFontSizePx(rNode.fontSize);
      const gs = parseFontSizePx(gNode.fontSize);
      const diff = Math.abs(rs - gs);
      if (diff > 2) { // 2px tolerance
        totalTypoDist += Math.min(1.0, diff / Math.max(rs, 16)) * weight;
        appViolations.push({
          type: 'TYPOGRAPHY_MISMATCH',
          target: `${rNode.tag}#${rNode.id}`,
          expected: `font-size: ${rNode.fontSize}`,
          actual: `font-size: ${gNode.fontSize}`,
          diagnosis: `Font size deviated by ${diff}px.`,
          severity: 'MEDIUM',
        });
      }
      totalTypoWeight += weight;
    }

    if ((rNode.fontWeight || gNode.fontWeight) && hasText) {
      evaluatedNodeIds.add(rNode.id);
      hasTypoProps = true;
      const rw = parseFontWeight(rNode.fontWeight);
      const gw = parseFontWeight(gNode.fontWeight);
      const diff = Math.abs(rw - gw);
      if (diff >= 100) {
        totalTypoDist += Math.min(1.0, diff / 400) * weight;
        appViolations.push({
          type: 'TYPOGRAPHY_MISMATCH',
          target: `${rNode.tag}#${rNode.id}`,
          expected: `font-weight: ${rNode.fontWeight}`,
          actual: `font-weight: ${gNode.fontWeight}`,
          diagnosis: `Font weight deviated by ${diff}.`,
          severity: 'MEDIUM',
        });
      }
      totalTypoWeight += weight;
    }
  }

  const colorFidelity = totalColorWeight > 0 ? Math.max(0, 1 - (totalColorDist / totalColorWeight)) : 1.0;
  const typoFidelity = totalTypoWeight > 0 ? Math.max(0, 1 - (totalTypoDist / totalTypoWeight)) : 1.0;
  
  let appearanceFidelity = 1.0;
  if (hasAppearanceProps && hasTypoProps) {
    appearanceFidelity = (colorFidelity + typoFidelity) / 2.0;
  } else if (hasAppearanceProps) {
    appearanceFidelity = colorFidelity;
  } else if (hasTypoProps) {
    appearanceFidelity = typoFidelity;
  }

  const actualBeta = (hasAppearanceProps || hasTypoProps) ? beta : 0.0;
  const kinWeight = Math.max(0, 1.0 - alpha - actualBeta);

  // 4. Composite score
  // Normalisasi panjang lintasan (§9g): biaya DTW kumulatif atas ~10 ribu
  // langkah warp menghukum sekuens panjang secara linear (path=10.094 langkah
  // → exp(−0,5·6,798)=0,033 meski cost/langkah=0,000673 ≈ sempurna).
  // Skor kini memakai biaya per langkah terhadap panjang warp path.
  const normalizedDtw = dtwResult.pathLength > 0
    ? dtwResult.dtwCost / dtwResult.pathLength
    : dtwResult.dtwCost;
  const dtwScore = Math.exp(-lambda * normalizedDtw);

  // 5. Scan for concrete violations
  const topoViolations: DiagnosticViolation[] = [];
  const kinViolations: DiagnosticViolation[] = [];

  // Kanal horizontal (P3) dinilai terpisah dari DTW vertikal: stimulusnya
  // (scrollLeft) berbeda dari stimulus V-pass (scrollY). Skor kinematika
  // hanya berubah setelah kanal ini benar-benar teramati di kandidat.
  const horizontal = params.horizontal
    ? evaluateHorizontalChannel(params.horizontal, DEFAULT_WEIGHTS, lambda)
    : undefined;
  if (horizontal) kinViolations.push(...horizontal.violations);
  const kinematicScore = horizontal?.report.status === 'OBSERVED' && horizontal.report.score !== undefined
    ? (dtwScore + horizontal.report.score) / 2
    : dtwScore;
  const rawFidelity = (alpha * eprResult.epr) + (kinWeight * kinematicScore) + (actualBeta * appearanceFidelity);
  const fidelityScore = Math.round(rawFidelity * 1000) / 1000;

  // Check F1: Alignment inversion via broken graph edges and node styles
  const brokenAlignmentEdges = eprResult.brokenEdges.filter((e) => e.relation === 'aligned_center');
  const alignmentReported = new Set<string>();

  for (const edge of brokenAlignmentEdges) {
    const rNode = refGraph.nodes.get(edge.target);
    const gNode = genGraph.nodes.get(edge.target);
    if (!gNode) continue; // Covered by MISSING_SEMANTIC_NODE / MISSING_MEDIA_HOST
    // Satu simpul bisa memutus busur aligned_center ke beberapa kontainer
    // bersarang; laporkan sekali per simpul.
    if (alignmentReported.has(gNode.id)) continue;
    // Fase H: penyimpangan diukur dari PUSAT kotak, bukan tepi kiri. Busur
    // aligned_center menegaskan perataan pusat; kotak yang diskalakan seragam
    // dengan tepat (pusat tetap: tarot wits 954,1 vs 954,5) namun menyusut
    // sisi kiri (841 vs 851) bukanlah misalignment — membandingkan tepi kiri
    // menghukum reproduksi skala yang tepat (17 drift palsu q0.1.13).
    // Geser rigid (ukuran sama) tak terpengaruh: Δpusat == Δtepi. Perubahan
    // ukuran murni (rotasi/aspek) tetap terpantau diagnostik
    // GEOMETRY_DISPLACEMENT (Fase E) yang membandingkan kotak penuh.
    const refCx = (rNode?.x ?? gNode.x) + (rNode?.w ?? gNode.w) / 2;
    const genCx = gNode.x + gNode.w / 2;
    const lateralDrift = Math.abs(genCx - refCx);
    if (lateralDrift <= ALIGNMENT_DRIFT_TOLERANCE_PX) continue;
    // (Komentar guard presisi menyatu dengan kondisi di atas: drift sub-piksel,
    // mis. 0,31 px akibat pembulatan lebar, bukan inversi perataan — kecuali
    // ukuran berubah nyata yang tetap dilaporkan.)
    alignmentReported.add(gNode.id);
    const refAlign = normalizeTextAlign(rNode?.textAlign);
    const genAlign = normalizeTextAlign(gNode.textAlign);
    // Bila text-align kedua arm sama (atau simpul bukan pembawa teks), busur
    // putus karena GEOMETRI kotak, bukan atribut perataan — beri label jujur
    // agar LLM tidak "memperbaiki" text-align yang sudah benar.
    const attributeCause = isTextBearingNode(gNode) && refAlign !== undefined && genAlign !== undefined && refAlign !== genAlign;
    const roundedDrift = Math.round(lateralDrift * 10) / 10;
    topoViolations.push(attributeCause
      ? {
          type: 'ALIGNMENT_INVERSION',
          target: `${gNode.tag}#${gNode.id}`,
          expected: `text-align: ${refAlign} / centered in containing block`,
          actual: `text-align: ${genAlign} (drift: ${roundedDrift}px relative to container)`,
          diagnosis: `Center alignment relative to container ${edge.source} was severed (COLLINS F1).`,
          severity: 'HIGH',
        }
      : {
          type: 'ALIGNMENT_DRIFT',
          target: `${gNode.tag}#${gNode.id}`,
          expected: `box centered in container ${edge.source} at cx=${Math.round(((rNode?.x ?? gNode.x) + (rNode?.w ?? gNode.w) / 2) * 10) / 10}`,
          actual: `box center offset ${roundedDrift}px (cx=${Math.round(genCx * 10) / 10}; left-edge Δ ${Math.round((gNode.x - (rNode?.x ?? gNode.x)) * 10) / 10}px; text-align ${genAlign ?? 'unmeasured'} matches reference)`,
          diagnosis: `Box center drifted off the container centerline (position/offset synthesis error, not text-align).`,
          severity: 'HIGH',
        });
  }

  const missing: MissingBreakdown = { semantic: [], media_host: [], structural: [], atomic_internal: [] };
  const genIds = new Set(params.genNodes.map((node) => node.id));
  for (const rNode of params.refNodes) {
    const cls = classById.get(rNode.id) ?? 'structural';
    const gNode = genGraph.nodes.get(rNode.id);
    if (!genIds.has(rNode.id)) {
      // P2: hanya simpul semantik dan host media yang menjadi pelanggaran
      // fidelity utama; struktural/internal atomik = rincian sekunder.
      if (cls === 'atomic-internal') missing.atomic_internal.push(rNode.id);
      else if (cls === 'structural') missing.structural.push(rNode.id);
      else {
        (cls === 'semantic' ? missing.semantic : missing.media_host).push(rNode.id);
        topoViolations.push({
          type: cls === 'semantic' ? 'MISSING_SEMANTIC_NODE' : 'MISSING_MEDIA_HOST',
          target: `${rNode.tag}#${rNode.id}`,
          expected: `Node present in DOM (${rNode.text?.slice(0, 30) || (cls === 'semantic' ? 'text node' : 'media host')})`,
          actual: 'Dropped / absent from generation',
          diagnosis: cls === 'semantic'
            ? 'Content-bearing element was omitted during reconstruction, severing spatial edges (COLLINS F8).'
            : 'Media host (image/video/player/vector asset) was omitted during reconstruction (COLLINS F7).',
          severity: 'FATAL',
        });
      }
      continue;
    }
    if (!gNode || alignmentReported.has(rNode.id)) continue;

    // Aturan atribut F1: hanya bila alignment terukur di KEDUA arm dan
    // simpulnya pembawa teks. Kandidat tak terukur ≠ 'left' — itu celah
    // observasi, bukan inversi (dulu setiap simpul 'center' di referensi
    // memicu ALIGNMENT_INVERSION karena kandidat tak pernah merekam ta).
    const refAlign = normalizeTextAlign(rNode.textAlign);
    const genAlign = normalizeTextAlign(gNode.textAlign);
    if (refAlign === undefined || genAlign === undefined || refAlign === genAlign) continue;
    if (!isTextBearingNode(rNode)) continue;
    const lateralDrift = Math.round(Math.abs(gNode.x - rNode.x) * 10) / 10;
    topoViolations.push({
      type: 'ALIGNMENT_INVERSION',
      target: `${rNode.tag}#${rNode.id}`,
      expected: `text-align: ${refAlign}`,
      actual: `text-align: ${genAlign} (box drift: ${lateralDrift}px)`,
      diagnosis: refAlign === 'center'
        ? 'Center alignment missing, causing lateral text offset (COLLINS F1).'
        : `Text alignment changed from ${refAlign} to ${genAlign}.`,
      severity: 'HIGH',
    });
  }

  // Check F4: Anisotropic scale collapse
  for (const [targetId, rTraj] of rTrajByTarget.entries()) {
    const gTraj = gTrajByTarget.get(targetId);
    if (!gTraj || rTraj.length === 0 || gTraj.length === 0) continue;

    // Neutralize F4 artifact: isolated 1-sample rotation curve spike is not a sustained kinematic trajectory
    const anisotropicSamples = rTraj.filter(
      (s) => Math.abs(s.vector.sx - s.vector.sy) >= 0.2 || Math.abs(s.vector.rx) >= 15 || Math.abs(s.vector.ry) >= 15,
    );
    const uniqueAnisoScrolls = new Set(anisotropicSamples.map((s) => Math.round(s.scrollProgress * 100) / 100));
    if (uniqueAnisoScrolls.size < 2) continue;

    let refAnisotropic = false;
    let maxRefRx = 0;
    for (const s of rTraj) {
      const v = s.vector;
      if (Math.abs(v.sx - v.sy) >= 0.2 || Math.abs(v.rx) >= 15 || Math.abs(v.ry) >= 15) {
        refAnisotropic = true;
        maxRefRx = Math.max(maxRefRx, Math.abs(v.rx));
      }
    }

    if (!refAnisotropic) continue;

    const genAnisotropicCount = gTraj.filter(
      (s) => Math.abs(s.vector.sx - s.vector.sy) >= 0.1 || Math.abs(s.vector.rx) >= 10 || Math.abs(s.vector.ry) >= 10,
    ).length;
    const genIsotropic = genAnisotropicCount < 2;

    if (genIsotropic) {
      // It completely collapsed!
      kinViolations.push({
        type: 'AXIS_COLLAPSE_F4',
        target: targetId,
        expected: { sx: 1, sy: 1, rx: maxRefRx || 50 },
        actual: { sx: 1, sy: 1, rx: 0 },
        diagnosis: '3D rotateX un-tilt collapsed into uniform 2D isotropic scale (COLLINS F4).',
        severity: 'HIGH',
      });
      break;
    }
  }

  // Check F5: Trigger stretched across scrub
  for (const [targetId, rTraj] of rTrajByTarget.entries()) {
    const gTraj = gTrajByTarget.get(targetId);
    if (!gTraj) continue;
    
    // Guard: elemen tanpa data trajektori atau elemen telat muncul dengan data referensi pendek (<4 sampel atau <0.2 scroll span)
    // tak bisa dinilai DTW mulur — computeSTDTW mengembalikan cost semu akibat data referensi pendek.
    if (rTraj.length < 4 || gTraj.length < 4) continue;
    const rScrollSpan =
      maxOf(rTraj.map((s) => s.scrollProgress)) - minOf(rTraj.map((s) => s.scrollProgress));
    if (rScrollSpan < 0.2) continue;

    const refClipSpan = measureActiveSpan(rTraj, (v) => v.clipReveal);
    const genClipSpan = measureActiveSpan(gTraj, (v) => v.clipReveal);
    const refOpSpan = measureActiveSpan(rTraj, (v) => v.opacity);
    const genOpSpan = measureActiveSpan(gTraj, (v) => v.opacity);
    const refActiveSpan = Math.max(refClipSpan, refOpSpan);
    const genActiveSpan = Math.max(genClipSpan, genOpSpan);

    const elementDtw = computeSTDTW(rTraj, gTraj);
    const isStretchedTrigger =
      refActiveSpan <= 0.2 && genActiveSpan >= 0.4 && elementDtw.dtwCost >= 1.0;

    if (isStretchedTrigger) {
      kinViolations.push({
        type: 'TRIGGER_STRETCHED_F5',
        target: targetId,
        expected: 'Localized CSS transition trigger (duration <= 0.15 scroll span)',
        actual: `Continuous scrub stretched across wide scroll span (${Math.round(genActiveSpan * 100)}% of scroll span)`,
        diagnosis: 'On-enter transition stretched into scroll scrub violating Sakoe-Chiba corridor or duration (COLLINS F5).',
        severity: 'HIGH',
      });
      break; // Only report once
    }
  }

  // Check F6 (legacy): hanya untuk pemanggil yang membawa hx TERUKUR di kedua
  // trajektori. Bila kanal horizontal diberikan, F6 dinilai di sana saja.
  const refMaxHx = params.refTraj.length > 0 ? maxOf(params.refTraj.map((t) => t.vector.hx)) : 0;
  const genMaxHx = params.genTraj.length > 0 ? maxOf(params.genTraj.map((t) => t.vector.hx)) : 0;
  if (!params.horizontal && refMaxHx > 100 && genMaxHx < 10) {
    kinViolations.push({
      type: 'FROZEN_CONTAINER_F6',
      target: params.refTraj.find((t) => t.vector.hx > 100)?.targetId ?? 'horizontal_scroller',
      expected: `scrollLeft progression up to ${refMaxHx}px`,
      actual: `scrollLeft static at ${genMaxHx}px`,
      diagnosis: 'Horizontal shelf container frozen at scrollLeft=0 (COLLINS F6).',
      severity: 'FATAL',
    });
  }

  // Pilar 4 · COMPOUND_MEDIA_COLLISION: 2+ simpul media di kotak yang sama di
  // sintesis, padahal referensi tidak menumpuk keduanya (layer poster/video).
  {
    const refMediaById = new Map(
      params.refNodes.filter(isMediaSpatialNode).map((node) => [node.id, node]),
    );
    const collisionSource = params.genAllNodes && params.genAllNodes.length > 0
      ? params.genAllNodes
      : params.genNodes;
    const collisions = detectMediaCollisions(collisionSource);
    const reported = new Set<string>();
    // Tahap 7.1: layer kanonik memakai id sintetis (`<host>__content`/`__poster`)
    // yang tidak ada di referensi. Normalisasi ke host agar (a) pasangan layer
    // dari satu logical media tidak dianggap tabrakan, dan (b) bukti layering
    // referensi tetap terbaca untuk pasangan host yang sama.
    const normalizeLayerId = (id: string): string => id.replace(/__(content|poster)$/, '');
    // Tahap 7.3: identitas collision = PASANGAN logical media (id kedua node
    // ikut menjadi bagian target), bukan hanya node pertama.
    const pairKey = (a: { tag: string; id: string }, b: { tag: string; id: string }): string => {
      const left = `${a.tag}#${a.id}`;
      const right = `${b.tag}#${b.id}`;
      return [left, right].sort().join('+');
    };
    for (const { a, b, overlap } of collisions) {
      const key = pairKey(a, b);
      if (reported.has(key)) continue;
      reported.add(key);
      if (normalizeLayerId(a.id) === normalizeLayerId(b.id)) continue; // satu logical media
      const refA = refMediaById.get(a.id) ?? refMediaById.get(normalizeLayerId(a.id));
      const refB = refMediaById.get(b.id) ?? refMediaById.get(normalizeLayerId(b.id));
      // Layering yang memang dilakukan referensi (ambang longgar 0,6, bukan
      // 0,85) bukan defek sintesis — dua gambar parallax yang sah bisa
      // tumpang-tindih 0,7–0,8 di referensi.
      const expectedInReference = Boolean(
        refA && refB && mediaOverlapOverMin(refA, refB) >= MEDIA_COLLISION_REFERENCE_OVERLAP,
      );
      if (expectedInReference) continue;
      topoViolations.push({
        type: 'COMPOUND_MEDIA_COLLISION',
        target: pairKey(a, b),
        expected: 'one canonical media node per visual box (poster merged into <video poster>)',
        actual: `${a.tag}#${a.id} @y=${Math.round(a.y)} and ${b.tag}#${b.id} @y=${Math.round(b.y)} overlap ${Math.round(overlap * 100)}% of the smaller box`,
        diagnosis: 'Compound media layers are stacked at the same coordinates (collapsed shadow/fallback nodes leaked into the render).',
        severity: 'HIGH',
      });
      if (reported.size >= 5) break;
    }
  }

  // Pilar 4 · FROZEN_REVEAL_ANOMALY: referensi membuka clip-path (Δ reveal >
  // 10%), sintesis membekukannya. Kanal reveal harus dibawa kedua trajektori.
  for (const [targetId, rTraj] of rTrajByTarget.entries()) {
    const gTraj = gTrajByTarget.get(targetId);
    if (!gTraj || rTraj.length < 4 || gTraj.length < 4) continue;
    const rScrollSpan = spanOf(rTraj.map((s) => s.scrollProgress));
    if (rScrollSpan < 0.2) continue;
    const refReveals = rTraj
      .map((s) => s.vector.clipReveal)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    const genReveals = gTraj
      .map((s) => s.vector.clipReveal)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (refReveals.length < 3 || genReveals.length < 3) continue;
    const refSpan = spanOf(refReveals);
    const genSpan = spanOf(genReveals);
    if (refSpan > 0.1 && genSpan < 0.02) {
      kinViolations.push({
        type: 'FROZEN_REVEAL_ANOMALY',
        target: targetId,
        expected: `clip-path reveal animates over ${Math.round(refSpan * 100)}% of the box area`,
        actual: `clip-path static (Δ reveal ${Math.round(genSpan * 1000) / 10}%)`,
        diagnosis: 'Scroll-driven clip-path reveal was frozen into a static visual value (Pilar 3 channel missing at lowering).',
        severity: 'HIGH',
      });
    }
  }

  // Pilar 4 · VIEWPORT_ANCHOR_INVERSION: referensi jangkar-viewport (Δy ≈ 0)
  // tetapi sintesis mentranslasikannya secara absolut — atau sebaliknya.
  for (const [targetId, rTraj] of rTrajByTarget.entries()) {
    const gTraj = gTrajByTarget.get(targetId);
    if (!gTraj || rTraj.length < 4 || gTraj.length < 4) continue;
    const rScrollSpan = spanOf(rTraj.map((s) => s.scrollProgress));
    if (rScrollSpan < 0.3) continue;
    const finite = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value);
    const refViewport = rTraj.map((s) => s.viewportY).filter(finite);
    const genViewport = gTraj.map((s) => s.viewportY).filter(finite);
    if (refViewport.length < 4 || genViewport.length < 4) continue;
    const refSpan = spanOf(refViewport);
    const genSpan = spanOf(genViewport);
    const refAnchored = refSpan <= 8;
    const genAnchored = genSpan <= 8;
    if (refAnchored === genAnchored) continue;
    const refOwnTy = spanOf(rTraj.map((s) => s.vector.ty));
    const genOwnTy = spanOf(gTraj.map((s) => s.vector.ty));
    if (refAnchored && genOwnTy > 100) {
      kinViolations.push({
        type: 'VIEWPORT_ANCHOR_INVERSION',
        target: targetId,
        expected: 'viewport-anchored element (Δy_viewport ≈ 0; wrapper motion / position:fixed)',
        actual: `absolute translation track Δy=${Math.round(genOwnTy)}px (Δy_viewport=${Math.round(genSpan)}px)`,
        diagnosis: 'Reference element holds a stable viewport position while the synthesis translates it in document space.',
        severity: 'HIGH',
      });
    } else if (genAnchored && refOwnTy < 10 && refSpan > 100) {
      kinViolations.push({
        type: 'VIEWPORT_ANCHOR_INVERSION',
        target: targetId,
        expected: `element scrolls with the document (Δy_viewport=${Math.round(refSpan)}px)`,
        actual: 'generated element is viewport-locked (Δy_viewport ≈ 0) without reference motion',
        diagnosis: 'Synthesis pinned an element that the reference scrolls with the document.',
        severity: 'HIGH',
      });
    }
  }

  // Verdict: selain ambang skor, pelanggaran struktural HIGH (defek COLLINS
  // F1–F8 yang menjadi raison d'être evaluator v3) memblokir PASS — tanpa ini,
  // normalisasi DTW (§9g) membiarkan "skor tinggi + defek hadir" lolos,
  // mengulang mode kegagalan KVF lama.
  const mediaEval = params.media ? evaluateMediaChannel(params.media) : null;
  // Readiness referensi tak teramati → kanal media diagnostic-only (Tahap 6.1);
  // violation tetap dilaporkan, tetapi tidak memblokir PASS.
  const mediaGateViolations = mediaEval?.diagnostics.gate_eligible ? mediaEval.violations : [];
  const allViolations = [
    ...topoViolations,
    ...kinViolations,
    ...appViolations,
    ...mediaGateViolations,
  ];
  // Tahap 7.4: violation media pada pasangan yang readiness-nya tidak teramati
// tetap dilaporkan (ungated) tetapi tidak memblokir PASS.
  const hasFatal = allViolations.some((v) => v.severity === 'FATAL' && !v.ungated);
  const hasHigh = allViolations.some((v) => v.severity === 'HIGH' && !v.ungated);
  let verdict: EvaluationVerdict = fidelityScore >= 0.85 && !hasFatal && !hasHigh ? 'PASS' : 'FAIL';
  // Kanal horizontal wajib tetapi tak teramati: FAIL tetap sah (ada bukti
  // lain), PASS tidak boleh diklaim.
  if (verdict === 'PASS' && horizontal?.report.status === 'UNMEASURED') verdict = 'INCOMPLETE_OBSERVATION';

  return {
    fidelity_score: fidelityScore,
    topological_evaluation: {
      epr: eprResult.epr,
      total_edges: eprResult.totalRefEdges,
      preserved_edges: eprResult.preservedEdges,
      broken_count: eprResult.brokenEdges.length,
      violations: topoViolations,
      missing,
    },
    kinematic_evaluation: {
      dtw_cost: dtwResult.dtwCost,
      corridor_exceeded: dtwResult.corridorExceeded,
      violations: kinViolations,
      ...(horizontal ? { horizontal: horizontal.report } : {}),
    },
    appearance_evaluation: {
      color_fidelity: Math.round(colorFidelity * 1000) / 1000,
      typography_fidelity: Math.round(typoFidelity * 1000) / 1000,
      elements_evaluated: evaluatedNodeIds.size,
      violations: appViolations,
    },
    ...(mediaEval ? { media_evaluation: mediaEval } : {}),
    verdict,
  };
}

// ── 6. Kanal horizontal teramati (P3) ───────────────────────────────────────

/** x pada scrollLeft `sl` dari seri sparse [scrollLeft, x] (sample-and-hold). */
function xAtScroll(series: [number, number][], sl: number): number {
  let x = series[0]?.[1] ?? 0;
  for (const [left, value] of series) {
    if (left <= sl + 1e-6) x = value;
    else break;
  }
  return x;
}

/**
 * Seri referensi lama mencatat scrollLeft YANG DIMINTA (scrubH menggeser
 * sampai scrollWidth, bukan sampai rentang maks), jadi titik di atas rentang
 * adalah frame ter-clamp: clamp ke rentang lalu urutkan stabil.
 */
function clampSeries(series: [number, number][], range: number): [number, number][] {
  return series
    .map(([left, x], index) => ({ left: Math.min(left, range), x, index }))
    .sort((a, b) => a.left - b.left || a.index - b.index)
    .map(({ left, x }) => [left, x] as [number, number]);
}

export function evaluateHorizontalChannel(
  input: HorizontalChannelInput,
  weights: VectorWeights = DEFAULT_WEIGHTS,
  lambda = 0.5,
): { report: HorizontalChannelReport; violations: DiagnosticViolation[] } {
  const significant = input.scrollers.filter((scroller) => scroller.refRange > 100);
  if (significant.length === 0) {
    return { report: { status: 'NOT_APPLICABLE', stimulus_coverage: 1, scrollers: [] }, violations: [] };
  }
  if (!input.observed) {
    // F6 tidak dilaporkan sebelum H-pass dijalankan di kandidat.
    return {
      report: {
        status: 'UNMEASURED',
        stimulus_coverage: 0,
        scrollers: significant.map((scroller) => ({
          id: scroller.id, ref_range: scroller.refRange, gen_id: null, gen_range: null, elements_compared: 0, mean_abs_err_px: null,
        })),
      },
      violations: [],
    };
  }

  const violations: DiagnosticViolation[] = [];
  const perScroller: HorizontalChannelReport['scrollers'] = [];
  const scores: number[] = [];
  const step = Math.max(1, input.stepPx);

  for (const scroller of significant) {
    const genRange = scroller.genRange;
    if (genRange === null || genRange < 10) {
      violations.push({
        type: 'FROZEN_CONTAINER_F6',
        target: scroller.id,
        expected: `horizontal scroller with scrollLeft range ${Math.round(scroller.refRange)}px`,
        actual: genRange === null
          ? 'no horizontal scroller in the generated page (H-pass executed)'
          : `scrollLeft range ${Math.round(genRange)}px`,
        diagnosis: 'Horizontal shelf container cannot scroll under the same scrollLeft stimulus (COLLINS F6).',
        severity: 'FATAL',
      });
      perScroller.push({ id: scroller.id, ref_range: scroller.refRange, gen_id: scroller.genId, gen_range: genRange, elements_compared: 0, mean_abs_err_px: null });
      scores.push(0);
      continue;
    }

    const maxRange = Math.max(scroller.refRange, genRange);
    const errors: number[] = [];
    for (const element of scroller.elements) {
      if (element.ref.length === 0) continue;
      const ref = clampSeries(element.ref, scroller.refRange);
      // Simpul yang ada di kandidat tetapi tak bergerak = seri datar.
      const gen = element.gen && element.gen.length > 0 ? clampSeries(element.gen, genRange) : null;
      const ref0 = xAtScroll(ref, 0);
      const gen0 = gen ? xAtScroll(gen, 0) : 0;
      let sum = 0;
      let count = 0;
      for (let sl = 0; sl <= maxRange + 1e-6; sl += step) {
        const dRef = xAtScroll(ref, Math.min(sl, scroller.refRange)) - ref0;
        const dGen = gen ? xAtScroll(gen, Math.min(sl, genRange)) - gen0 : 0;
        sum += Math.abs(dRef - dGen);
        count += 1;
      }
      if (count > 0) errors.push(sum / count);
    }
    const meanErr = errors.length > 0 ? errors.reduce((a, b) => a + b, 0) / errors.length : null;
    const rangeScore = 1 - Math.min(1, Math.abs(scroller.refRange - genRange) / scroller.refRange);
    const score = meanErr === null
      ? rangeScore
      : Math.exp(-lambda * Math.sqrt(weights.w_hx) * (meanErr / weights.sigma_hx));
    scores.push(score);
    perScroller.push({
      id: scroller.id,
      ref_range: scroller.refRange,
      gen_id: scroller.genId,
      gen_range: genRange,
      elements_compared: errors.length,
      mean_abs_err_px: meanErr === null ? null : Math.round(meanErr * 10) / 10,
    });
    if (Math.abs(scroller.refRange - genRange) > Math.max(50, 0.1 * scroller.refRange)) {
      violations.push({
        type: 'HORIZONTAL_RANGE_MISMATCH',
        target: scroller.genId ?? scroller.id,
        expected: `scrollLeft range ${Math.round(scroller.refRange)}px`,
        actual: `scrollLeft range ${Math.round(genRange)}px`,
        diagnosis: 'Horizontal track length differs from the reference (card widths/gaps or track padding).',
        severity: 'MEDIUM',
      });
    }
  }

  const score = scores.reduce((a, b) => a + b, 0) / scores.length;
  return {
    report: {
      status: 'OBSERVED',
      stimulus_coverage: 1,
      score: Math.round(score * 1000) / 1000,
      scrollers: perScroller,
    },
    violations,
  };
}
