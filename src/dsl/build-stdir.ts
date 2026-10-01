import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseMatrix2D } from '../probe/matrix.js';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { clipRevealScalar } from './clip.js';
import { buildCanonicalMediaGraph } from './media-canonical.js';
import { familiesMatch, isGenericFamily, rankCapturedFamilies } from './font-family.js';
import type {
  STDIRLayout,
  STDIRNode,
  STDIRPivot,
  STDIRScrollTimeline,
  STDIRSpec,
  STDIRTheme,
  STDIRTrack,
  STDIRTrackProperty,
  STDIRTypography,
} from './types.js';
import { validateSTDIR, type ValidationResult } from './validate.js';

export interface BuildReport {
  nodeCount: number;
  depth: number;
  timelineCount: number;
  trackCount: number;
  typeScale: number[];
  scaleRange: number;
  m4Pass: boolean;
  capturedFamilies: string[];
  validation: ValidationResult;
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function expandHex(hex: string): [number, number, number] | null {
  if (!HEX_RE.test(hex)) return null;
  const body = hex.slice(1);
  const full = body.length === 3 ? body.split('').map((c) => c + c).join('') : body.slice(0, 6);
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function saturationOf(hex: string): number {
  const rgb = expandHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((channel) => channel / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

export function hexAlpha(hex: string): number {
  if (!HEX_RE.test(hex)) return 1;
  const body = hex.slice(1);
  if (body.length === 8) {
    return Number.parseInt(body.slice(6, 8), 16) / 255;
  }
  if (body.length === 4) {
    const a = body[3] ?? 'f';
    return Number.parseInt(a + a, 16) / 255;
  }
  return 1;
}

export function relativeLuminance(hex: string): number {
  const rgb = expandHex(hex);
  if (!rgb) return 0.5;
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  return sorted.length % 2 === 1 ? (upper ?? 0) : ((lower ?? 0) + (upper ?? 0)) / 2;
}

function modeOf(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildPivots(points: Array<{ progress: number; value: number }>, scrollScale = 1): STDIRPivot[] {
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
function buildStringPivots(points: Array<{ progress: number; value: string }>, scrollScale = 1): STDIRPivot[] {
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

/** Parameter 'terbuka' inset() ∈ [0,1]: 0 = tertutup penuh, 1 = terbuka. */
export { clipRevealScalar } from './clip.js';

/**
 * Reduksi keyframe clip esensial (Ramer–Douglas–Peucker atas kurva reveal).
 * Trajektori sensor punya ~30 sampel nyaris kolinear; RDP mempertahankan
 * titik balik/perubahan laju dan membuang sampel yang tak mengubah geometri.
 */
function simplifyClipPivots(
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

function mapRole(element: CompactElement, display: STDIRLayout['display']): STDIRNode['role'] {
  switch (element.role) {
    case 'button':
      return 'button';
    case 'media':
      return 'media';
    case 'card':
      return 'card';
    case 'heading':
    case 'typography':
      return 'text';
    default:
      return display === 'grid' ? 'grid' : 'section';
  }
}

function inferLayout(
  children: CompactElement[],
  parentRect: [number, number, number, number],
): STDIRLayout | undefined {
  if (children.length < 2) return undefined;
  const rects = children.map((child) => child.rect);
  const sortedByY = [...children].sort((a, b) => a.rect[1] - b.rect[1]);

  const bands: CompactElement[][] = [];
  for (const child of sortedByY) {
    const band = bands[bands.length - 1];
    const previous = band?.[band.length - 1];
    if (
      previous &&
      Math.abs(child.rect[1] + child.rect[3] / 2 - (previous.rect[1] + previous.rect[3] / 2)) <
        0.5 * Math.min(child.rect[3], previous.rect[3])
    ) {
      band.push(child);
    } else {
      bands.push([child]);
    }
  }

  const multiChildBands = bands.filter((band) => band.length >= 2).length;

  if (bands.length >= 2 && multiChildBands >= 2) {
    const columns = Math.max(...bands.map((band) => band.length));
    const horizontalGaps: number[] = [];
    for (const band of bands) {
      const row = [...band].sort((a, b) => a.rect[0] - b.rect[0]);
      for (let index = 1; index < row.length; index += 1) {
        horizontalGaps.push((row[index]?.rect[0] ?? 0) - ((row[index - 1]?.rect[0] ?? 0) + (row[index - 1]?.rect[2] ?? 0)));
      }
    }
    const gap = Math.round(Math.min(...horizontalGaps.filter((value) => value >= 0), 1e9));
    return { display: 'grid', direction: 'row', columns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${Math.max(0, gap)}px` };
  }

  if (bands.length >= 2) {
    const gaps: number[] = [];
    for (let index = 1; index < sortedByY.length; index += 1) {
      const previous = sortedByY[index - 1];
      const current = sortedByY[index];
      if (!previous || !current) continue;
      gaps.push(current.rect[1] - (previous.rect[1] + previous.rect[3]));
    }
    const gap = Math.round(median(gaps.filter((value) => value >= -2)));
    const lefts = rects.map(([x]) => x);
    const allLeftAligned = lefts.every((left) => Math.abs(left - (lefts[0] ?? 0)) < 8);
    return {
      display: 'flex',
      direction: 'col',
      gap: `${Math.max(0, gap)}px`,
      ...(allLeftAligned ? { align: 'start' as const } : {}),
    };
  }

  if (bands.length === 1 && children.length >= 2) {
    const row = [...children].sort((a, b) => a.rect[0] - b.rect[0]);
    const gaps: number[] = [];
    for (let index = 1; index < row.length; index += 1) {
      gaps.push((row[index]?.rect[0] ?? 0) - ((row[index - 1]?.rect[0] ?? 0) + (row[index - 1]?.rect[2] ?? 0)));
    }
    const gap = Math.round(median(gaps.filter((value) => value >= -2)));
    const first = row[0];
    const last = row[row.length - 1];
    let justify: STDIRLayout['justify'];
    if (first && last && Math.abs(first.rect[0] - parentRect[0]) < 8 && Math.abs(last.rect[0] + last.rect[2] - (parentRect[0] + parentRect[2])) < 8) {
      justify = 'between';
    }
    return { display: 'flex', direction: 'row', gap: `${Math.max(0, gap)}px`, ...(justify ? { justify } : {}) };
  }

  return { display: 'flow' };
}

export interface BuildSTDIROptions {
  /** Probe output dir containing `assets/manifest.json` (captured web fonts). */
  slugDir?: string;
  /**
   * 'measured' (default): sematkan posisi absolut dari rect trace yang diukur
   * (parent-relative) — menghilangkan galat layout flow yang menumpuk.
   * 'flow': perilaku lama (margin flow + inferensi).
   */
  layoutMode?: 'flow' | 'measured';
  /**
   * Viewport-anchor Fase D — dipromosikan ke DEFAULT (lock v10, held-out
   * vai-hold memenuhi §4: sensitivitas 100% subtree pinned, 0 FP baru,
   * determinisme identik, fidelity/EPR naik di mux-home + written-in-the-stars).
   * - fixedGuard 'strict' (default, TAK dipromosikan): menolak setiap t/ax.
   *   'allow-constant-transform' tetap opt-in — held-out menunjukkan churn
   *   klasifikasi (+174 fixed) tanpa manfaat geometri.
   *   'sensor-anchored' (KONTRAK A, opt-in, arm eksperimen — lihat
   *   docs/MEASUREMENT_CONTRACT.md §5): fakta anchoring sensor
   *   (`style.pos === 'fixed'`) menjadi syarat PERLU; transform TIDAK lagi
   *   menolak klasifikasi (anchoring dipisahkan dari animasi-visual;
   *   komposisi tepat sekali tetap ditangani pre-transform + root-only).
   *   Korroborasi trajektori (dy/dlm) TETAP dipakai selama rekaman belum
   *   membawa `cb` — tanpa identitas containing-block, pos='fixed' saja
   *   tak membedakan viewport-fixed dari fixed-di-dalam-leluhur-ber-transform
   *   (kasus q0.1.3 wits). Setelah sensor P5 merekam cb, korroborasi ini
   *   diganti keputusan cb (invarian I3).
   * - fixedSubtree 'root-only' (DEFAULT): keturunan sebuah fixed root TIDAK
   *   menjadi fixed root sendiri (tetap absolute terukur di dalam root).
   *   'per-element' = perilaku lama (opt-out eksplisit).
   * - measuredInset 'pre-transform' (DEFAULT): inset terukur dikurangi translasi
   *   matriks awal elemen sendiri bila `visual.transform` diemisikan.
   *   'post-transform' = perilaku lama (opt-out eksplisit).
   */
  fixedGuard?: 'strict' | 'allow-constant-transform' | 'sensor-anchored';
  fixedSubtree?: 'per-element' | 'root-only';
  measuredInset?: 'post-transform' | 'pre-transform';
  /**
   * Viewport-anchor Fase G — sticky (default 'detect'; dipromosikan lock v11,
   * held-out vai-hold §4: 148/149 inversi wits teratasi, paritas eksak di
   * mux/moremedia/wearecollins, determinisme 2x identik, npm test hijau).
   * - 'detect': elemen dengan trajektori flow → kunci-viewport (±8 px pada
   *   ≥30% rentang scroll) → lepas, tanpa transform sendiri, tanpa induk
   *   inline, tanpa saudara sebaris, dan tanpa kunci-warisan dari leluhur,
   *   diemisikan `position:sticky` + `top` terukur + kompensasi mt-/ml-.
   *   Hanya sticky terluar (keturunan mewarisi seperti DOM).
   *   Terkunci-penuh tanpa lepas tetap domain fixed (bukan sticky).
   * - 'off': opt-out eksplisit (perilaku pra-Fase G).
   */
  stickySupport?: 'off' | 'detect';
}

/** Read captured font families from the asset manifest, ranked by byte weight. */
export function loadCapturedFamilies(slugDir?: string): string[] {
  if (!slugDir) return [];
  const manifestPath = path.join(slugDir, 'assets', 'manifest.json');
  if (!existsSync(manifestPath)) return [];
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      fonts?: Array<{ family?: string; url?: string; bytes?: number }>;
    };
    return rankCapturedFamilies(manifest.fonts ?? []);
  } catch {
    return [];
  }
}

function deriveTheme(
  elements: CompactElement[],
  dominantFontFamily: string,
  viewportWidth: number,
  capturedFamilies: string[] = [],
): STDIRTheme {
  const textColors = elements
    .filter((element) => (element.role === 'heading' || element.role === 'typography') && element.style?.c)
    .map((element) => element.style?.c ?? '');
  const ink = modeOf(textColors) ?? modeOf(elements.map((element) => element.style?.c ?? '').filter(Boolean)) ?? '#111111';

  // Area-weighted spatial background energy (Gestalt Figure-Ground segregation):
  // Disenfranchise small leaf components (< 3% of viewport area) like buttons and chips from dictating canvas ground
  const minGroundArea = viewportWidth * 900 * 0.03;
  const bgWeights = new Map<string, number>();

  for (const element of elements) {
    const bg = element.style?.bg;
    if (!bg || !HEX_RE.test(bg)) continue;
    const area = (element.rect[2] ?? 0) * (element.rect[3] ?? 0);
    if (element.role === 'container' || element.role === 'card' || area >= minGroundArea) {
      bgWeights.set(bg, (bgWeights.get(bg) ?? 0) + area);
    }
  }

  const sortedBgs = [...bgWeights.entries()].sort((a, b) => b[1] - a[1]);
  // Kanvas = latar DOKUMEN (html/body), bukan mode area: pada halaman dengan
  // seksi gelap besar (COLLINS) mode area memilih seksi, bukan kanvas.
  const opaque = (color: string): boolean => {
    const rgba = /rgba?\(([^)]+)\)/.exec(color);
    if (rgba) {
      const parts = rgba[1]!.split(',').map((v) => Number.parseFloat(v.trim()));
      const alpha = parts.length > 3 ? parts[3]! : 1;
      return alpha >= 0.9;
    }
    return true; // hex
  };
  const isColor = (color: string): boolean => /^#|^rgb/.test(color);
  const docGround = (() => {
    // Utamakan html/body (id q0 / q0.1 di trace v3) — urutan elemen trace
    // dimulai dari shadow-DOM sehingga "yang lebar pertama" bisa seksi gelap.
    const body = elements.find((el) =>
      /^q0(\.\d+)?$/.test(el.id) && el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg));
    if (body?.style?.bg) return body.style.bg;
    return elements.find((el) =>
      el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg)
      && el.rect[2] >= viewportWidth * 0.9)?.style?.bg ?? null;
  })();
  let ground: string | null = docGround;

  for (const [candidate] of sortedBgs) {
    if (contrastRatio(candidate, ink) >= 2.5) {
      ground = candidate;
      break;
    }
  }

  // Bayesian prior fallback based on text ink luminance:
  // Dark text (ink < 0.45) requires light ground (#ffffff).
  // Light text (ink >= 0.45) requires dark ground (#0a0a0a).
  if (!ground) {
    ground = relativeLuminance(ink) < 0.45 ? '#ffffff' : '#0a0a0a';
  }

  const accentCandidates = new Map<string, number>();
  for (const element of elements) {
    const color = element.style?.c;
    if (!color || color === ink || !HEX_RE.test(color)) continue;
    if (saturationOf(color) < 0.25) continue;
    accentCandidates.set(color, (accentCandidates.get(color) ?? 0) + 1);
  }
  let accent = ink;
  let accentCount = 0;
  for (const [color, count] of accentCandidates) {
    if (count > accentCount) {
      accent = color;
      accentCount = count;
    }
  }

  const fontSizes = elements
    .map((element) => element.style?.fs)
    .filter((size): size is number => typeof size === 'number' && size > 0)
    .sort((a, b) => a - b);
  const clusters: number[] = [];
  for (const size of fontSizes) {
    const last = clusters[clusters.length - 1];
    if (last !== undefined && Math.abs(size - last) / last < 0.04) continue;
    clusters.push(round1(size));
  }
  const typeScale = clusters.slice(0, 10);
  const minScale = typeScale[0] ?? 0;
  const maxScale = typeScale[typeScale.length - 1] ?? 0;
  const scaleRange = minScale > 0 ? round1(maxScale / minScale) : 1;

  const bodyMedian = median(fontSizes);
  const families = elements.map((element) => element.style?.ff).filter((family): family is string => Boolean(family));
  const displayFamilies = elements
    .filter((element) => (element.style?.fs ?? 0) >= bodyMedian * 1.6)
    .map((element) => element.style?.ff ?? dominantFontFamily)
    .filter(Boolean);

  // Fase 4.5 Tahap 2: bind the theme to the authentic family that was actually
  // captured (asset manifest) whenever CSS metadata is generic or missing.
  const canonicalize = (name: string): string => {
    if (!name) return '';
    const match = capturedFamilies.find((family) => familiesMatch(name, family));
    return match ?? name;
  };
  const dominantCandidate = isGenericFamily(dominantFontFamily) ? '' : dominantFontFamily;
  const fallbackFamily = capturedFamilies[0] ?? dominantFontFamily ?? 'system-ui';
  // Display = keluarga elemen berukuran besar (judul) → referensi memakai
  // Portrait Text untuk headline dan Graphik untuk body. Dominan teks hanya
  // fallback display (kalau dipakai untuk keduanya, Portrait tak pernah termuat).
  const displayFamily = canonicalize(modeOf(displayFamilies) || dominantCandidate || fallbackFamily);
  const bodyFamily = canonicalize(dominantCandidate || modeOf(families) || fallbackFamily);

  return {
    colors: { ground, ink, accent },
    typography: { displayFamily, bodyFamily, typeScale },
    scaleRange,
  };
}

/**
 * Kanal properti yang akan ditangani oleh timeline trigger diskrit. Track scrub
 * untuk kanal yang sama WAJIB dibuang — kalau tidak, keduanya menimpa dan
 * trajektori keluar fase (terukur: hero cost 7,66 vs 0,15).
 */
function trigNowFromTo(element: CompactElement): Record<string, [number, number]> | undefined {
  return element.trig?.fromTo;
}

function triggerChannels(element: CompactElement): Set<string> {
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

function buildTracks(
  element: CompactElement,
  states: CompactElement['states'],
  totalScrollHeight: number,
  heroMedia?: CompactElement,
  heroAnchor?: CompactElement,
  hxOwners?: Set<string>,
  scrollScale = 1,
  fixedSubtreeIds?: Set<string>,
  stickyIds?: Set<string>,
): STDIRScrollTimeline | null {
  // Pivot dari trace dinormalisasi ke totalScrollHeight; GSAP men-scrub atas
  // rentang scroll (totalScrollHeight - viewportHeight). Tanpa koreksi ini
  // semua animasi maju ~18% terlalu awal (terukur pada kartu COLLINS).
  const makePivots = (points: Array<{ progress: number; value: number }>) => buildPivots(points, scrollScale);
  const matrixStates = states.map((state) => ({ state, matrix: parseMatrix2D(state.t ?? null) }));
  const hasOwnMotion = matrixStates.some(({ matrix }) => matrix !== null && (!matrix || matrix.e !== 0 || matrix.f !== 0 || Math.abs(matrix.a - 1) > 0.01 || Math.abs(matrix.d - 1) > 0.01 || Math.abs(matrix.b) > 0.01)) || states.some((state) => state.ax) || Boolean(element.hx);
  const hasOpacity = states.some((state) => state.o !== undefined && state.o < 0.99);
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
  const pinned =
    (element.role === 'container' || element.role === 'card') &&
    states.filter((state) => state.p === 1).length >= 3;
  const hasWrapperMotion = states.some((state) => state.lm && (Math.abs(state.lm[0]) > 1 || Math.abs(state.lm[1]) > 1));

  if (!hasOwnMotion && !hasOpacity && !hasClipMotion && !pinned && !hasWrapperMotion) return null;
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
      const translateYPoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix?.f ?? 0,
      }));
      if (translateYPoints.some((point) => Math.abs(point.value) > 1)) {
        tracks.push({ targetId: element.id, property: 'translateY', pivots: makePivots(translateYPoints) });
      }

      const translateXPoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix?.e ?? 0,
      }));
      if (translateXPoints.some((point) => Math.abs(point.value) > 1)) {
        tracks.push({ targetId: element.id, property: 'translateX', pivots: makePivots(translateXPoints) });
      }

      const scalePoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix ? Math.round((Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d)) / 2 * 1000) / 1000 : 1,
      }));
      if (scalePoints.some((point) => Math.abs(point.value - 1) > 0.01)) {
        tracks.push({ targetId: element.id, property: 'scale', pivots: makePivots(scalePoints) });
      }

      const rotatePoints = matrixStates.map(({ state, matrix }) => ({
        progress: state.s,
        value: matrix ? Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI * 10) / 10 : 0,
      }));
      if (rotatePoints.some((point) => Math.abs(point.value) > 0.5)) {
        tracks.push({ targetId: element.id, property: 'rotate', pivots: makePivots(rotatePoints) });
      }
    } else {
      // ax (matrix3d) processing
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
      if (rxPoints.some((p) => Math.abs(p.value) > 0.5)) tracks.push({ targetId: element.id, property: 'rotateX', pivots: makePivots(rxPoints) });
      const ryPoints = states.map((state) => ({ progress: state.s, value: state.ax?.r?.[1] ?? 0 }));
      if (ryPoints.some((p) => Math.abs(p.value) > 0.5)) tracks.push({ targetId: element.id, property: 'rotateY', pivots: makePivots(ryPoints) });
      const rzPoints = states.map((state) => ({ progress: state.s, value: state.ax?.r?.[2] ?? 0 }));
      if (rzPoints.some((p) => Math.abs(p.value) > 0.5)) tracks.push({ targetId: element.id, property: 'rotateZ', pivots: makePivots(rzPoints) });

      const kxPoints = states.map((state) => ({ progress: state.s, value: state.ax?.k?.[0] ?? 0 }));
      if (kxPoints.some((p) => Math.abs(p.value) > 0.01)) tracks.push({ targetId: element.id, property: 'skewX', pivots: makePivots(kxPoints) });
      const kyPoints = states.map((state) => ({ progress: state.s, value: state.ax?.k?.[1] ?? 0 }));
      if (kyPoints.some((p) => Math.abs(p.value) > 0.01)) tracks.push({ targetId: element.id, property: 'skewY', pivots: makePivots(kyPoints) });
    }
  }

  const opacityPoints = states.map((state) => ({ progress: state.s, value: state.o ?? 1 }));
  if (hasOpacity && !isTransformTrigger) {
    tracks.push({ targetId: element.id, property: 'opacity', pivots: makePivots(opacityPoints) });
  }

  // warna teks beranimasi (kanvas menggelap → teks menerang)
  {
    const initialColor = element.style?.c;
    const colorPivots: STDIRPivot[] = [];
    if (initialColor) colorPivots.push({ progress: 0, value: initialColor });
    for (const state of states) {
      const col = (state as { col?: string }).col;
      if (col && colorPivots[colorPivots.length - 1]?.value !== col) {
        colorPivots.push({ progress: Math.round(state.s * 1000) / 1000, value: col });
      }
    }
    if (colorPivots.length > 1) {
      tracks.push({ targetId: element.id, property: 'color', pivots: colorPivots });
    }
  }

  // latar beranimasi (kanvas): html COLLINS terang → rgb(20,7,0) saat masuk
  // seksi gelap. GSAP men-tween backgroundColor secara native.
  {
    const initialBg = element.style?.bg;
    const bgPivots: STDIRPivot[] = [];
    if (initialBg) bgPivots.push({ progress: 0, value: initialBg });
    for (const state of states) {
      const bg = (state as { bg?: string }).bg;
      if (bg && bgPivots[bgPivots.length - 1]?.value !== bg) {
        bgPivots.push({ progress: Math.round(state.s * 1000) / 1000, value: bg });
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
  if (hasWrapperMotion && !fixedSubtreeIds?.has(element.id) && !stickyIds?.has(element.id)) {
    const wrapperY = states.map((state) => ({ progress: state.s, value: state.lm?.[1] ?? 0 }));
    if (wrapperY.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: `${element.id}__wrap`, property: 'translateY', pivots: makePivots(wrapperY) });
    }
    const wrapperX = states.map((state) => ({ progress: state.s, value: state.lm?.[0] ?? 0 }));
    if (wrapperX.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: `${element.id}__wrap`, property: 'translateX', pivots: makePivots(wrapperX) });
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

// Transisi terpicu (F5): satu timeline non-scrub dari data `element.trig`.
// clipTo = kembaran terbuka inset (bridge menjamin strukturnya sama) supaya
// GSAP benar-benar menginterpolasi, bukan snap.
function buildTriggerTimeline(element: CompactElement, scrollScale = 1): STDIRScrollTimeline[] {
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

function countNodes(node: STDIRNode): { count: number; depth: number } {
  if (node.children.length === 0) return { count: 1, depth: 1 };
  let count = 1;
  let depth = 1;
  for (const child of node.children) {
    const nested = countNodes(child);
    count += nested.count;
    depth = Math.max(depth, nested.depth + 1);
  }
  return { count, depth };
}

export function buildSTDIR(trace: ProbeOutput, options: BuildSTDIROptions = {}): { spec: STDIRSpec; report: BuildReport } {
  const elements = trace.elements;
  const capturedFamilies = loadCapturedFamilies(options.slugDir);
  const byId = new Map<string, CompactElement>();

  const layoutMode = options.layoutMode ?? 'measured';
  const viewportHeight = trace.metadata.viewport?.[1] ?? 900;
  const scrollScale = trace.metadata.totalScrollHeight
    ? trace.metadata.totalScrollHeight / Math.max(1, trace.metadata.totalScrollHeight - viewportHeight)
    : 1;
  /** Rect "desain": posisi settle (delta lm terakhir) + ukuran maksimum antar-state. */
  const designRect = (el: CompactElement): [number, number, number, number] => {
    let maxW = el.rect[2];
    let maxH = el.rect[3];
    for (const state of el.states) {
      if (state.sz) {
        maxW = Math.max(maxW, state.sz[0]);
        maxH = Math.max(maxH, state.sz[1]);
      }
    }
    // Posisi statis = rect AWAL. Delta `lm` (gerak wrapper) sudah direproduksi
    // oleh track translate — menambahkannya di sini membuat offset saling
    // meniadakan (drift 63,5 px pada hero COLLINS, 12 diagnosis F1).
    return [el.rect[0], el.rect[1], maxW, maxH];
  };
  const measuredInset = (el: CompactElement): string | null => {
    const parent = el.p ? byId.get(el.p) : undefined;
    const rect = designRect(el);
    const parentRect: [number, number, number, number] = parent
      ? designRect(parent)
      : [0, 0, 0, 0];
    // Fase D arm 'pre-transform': rect sensor = kotak PASCA-transform, sementara
    // compiler mengemisikan `visual.transform` dari ax0 → translasi konstan
    // terpasang dua kali. Kurangi translasi matriks awal elemen sendiri.
    // BATAS: hanya aktif bila state pertama adalah s === 0 (sama dengan cabang
    // depth-1 di bawah); trace bridge v3 selalu memulai di y=0, trace tanpa
    // state awal tidak dikoreksi (dicatat di runs/vai-track/notes.md).
    // Promosi lock v10: pre-transform adalah DEFAULT (opt-out eksplisit
    // 'post-transform' mengembalikan perilaku lama).
    const m0 = (options.measuredInset ?? 'pre-transform') === 'pre-transform' && el.states[0]?.s === 0
      ? parseMatrix2D(el.states[0]?.t ?? null)
      : null;
    const dx = Math.round(rect[0] - parentRect[0] - (m0?.e ?? 0));
    const dy = Math.round(rect[1] - parentRect[1] - (m0?.f ?? 0));
    // offset negatif SAH: hero COLLINS mulai di x=-63,5 (gambar "cover" yang
    // meluber simetris). Klamp ke >=0 menyebabkan drift ~60 px (F1).
    return `left-[${dx}px] top-[${dy}px]`;
  };

  for (const element of elements) byId.set(element.id, element);

  const childrenOf = new Map<string, CompactElement[]>();
  const roots: CompactElement[] = [];
  for (const element of elements) {
    const parentId = element.p;
    if (parentId && byId.has(parentId)) {
      const siblings = childrenOf.get(parentId) ?? [];
      siblings.push(element);
      childrenOf.set(parentId, siblings);
    } else {
      roots.push(element);
    }
  }

  // ── Pilar 2: koalesensi Atomic Compound Media ──────────────────────────────
  // Sensor v3 menandai pemutar ber-shadow video sebagai batas atomik, tetapi
  // trace lama / mutasi DOM pra-hidrasi masih bisa membawa beberapa node media
  // bertumpuk (fallback <img>, media-poster-image, mux-video internal) yang
  // dirender sebagai layer terpisah (poster 90px di atas <video>). Kontrak AST:
  // satu kotak media visual = satu simpul kanonik. Aturan yang sama dipakai
  // adapter evaluator (lihat media-coalesce.ts) agar graf referensi sepadan.
  const isShadowId = (id: string): boolean =>
    id.replace(/^q/, '').split('.').some((seg) => /^\d+s$/.test(seg));
  const carriesVideo = (el: CompactElement): boolean =>
    el.tag === 'video' || el.tag === 'mux-video' || el.tag === 'mux-player' ||
    el.mediaType === 'video' ||
    (childrenOf.get(el.id) ?? []).some(carriesVideo);

  // Tahap 3: graf media kanonik (peran + geometri per-fase per-slot).
  // `ready` adalah otoritas layout; `loading` hanya bukti paint. Konsumen
  // evaluator memakai hasil koalesensi yang sama (`atomic`) agar simetris.
  const mediaGraph = buildCanonicalMediaGraph(elements);
  const canonicalByHost = new Map(mediaGraph.media.map((entry) => [entry.hostId, entry]));

  const pruneElements = (ids: Set<string>): void => {
    if (ids.size === 0) return;
    for (const [parent, kids] of childrenOf) {
      childrenOf.set(parent, kids.filter((kid) => !ids.has(kid.id)));
    }
    for (let i = roots.length - 1; i >= 0; i -= 1) {
      if (ids.has(roots[i]!.id)) roots.splice(i, 1);
    }
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      if (ids.has(elements[i]!.id)) elements.splice(i, 1);
    }
  };
  pruneElements(mediaGraph.droppedIds);

  // Kolaps internal shadow-root pemutar media (mux-player). Sensor menembus
  // element.shadowRoot demi menangkap src video (docs/07 §9k), tetapi chrome
  // internalnya (media-theme, media-controller, track, dan terutama
  // media-poster-image ber-gradient z-10) tidak boleh ikut dirender: poster
  // tiruan itulah yang menutupi <video> asli (bukti: proof/wave1-gen-showreel.png).
  // Pertahankan hanya jalur yang membawa video sungguhan; poster resmi
  // disintesis ulang react-generator dari muxId.
  const droppedShadow = new Set<string>();
  for (const element of elements) {
    if (isShadowId(element.id) && !carriesVideo(element)) droppedShadow.add(element.id);
  }
  pruneElements(droppedShadow);

  // Elemen FIXED (navbar/kepala halaman): states `lm[1]` berbanding lurus
  // dengan posisi scroll (elemen viewport-stabil tercatat "bergerak" dalam
  // koordinat halaman) tanpa transform sendiri. Simulasi lama — track
  // translateY pembalik-scroll — salah arsitektur di mode measured (parent
  // absolut → pembalikan menumpuk: logo meluncur 2,9× kecepatan scroll).
  // Kini: position:fixed CSS native, track lm dibuang untuk seluruh subtree.
  const isFixedElement = (el: CompactElement): boolean => {
    const sts = el.states;
    if (sts.length < 50) return false;
    const withLm = sts.filter((st) => st.lm && st.y !== undefined);
    if (withLm.length < 50) return false;
    const first = withLm[0]!;
    const last = withLm[withLm.length - 1]!;
    const dy = (last.y ?? 0) - (first.y ?? 0);
    const dlm = (last.lm?.[1] ?? 0) - (first.lm?.[1] ?? 0);
    if (dy < 500 || dlm <= 0) return false;
    if (options.fixedGuard === 'sensor-anchored') {
      // Kontrak A: fakta anchoring sensor = syarat perlu; transform
      // (konstan/berubah) diizinkan sebagai animasi di atas jangkar.
      if (el.style?.pos !== 'fixed') return false;
    } else if (options.fixedGuard === 'allow-constant-transform') {
      // Fase D arm: transform boleh ada asal KONSTAN (identik di semua state).
      if (new Set(sts.map((st) => st.t ?? '')).size > 1) return false;
    } else if (!sts.every((st) => !st.t && !st.ax)) return false;
    // bergerak mengikuti scroll (rasio besar — parallax biasanya < 0,5×)
    // dan jauh melebihi tinggi elemen sendiri; kurva boleh tak linear
    // (nav asli menyisipkan slide hide-on-scroll ke dalam lm).
    return dlm / dy > 0.5 && dlm > el.rect[3] * 2;
  };
  const fixedRootIds = new Set(elements.filter(isFixedElement).map((el) => el.id));
  // Promosi lock v10: root-only adalah DEFAULT (opt-out eksplisit
  // 'per-element' mengembalikan fixed bersarang per-elemen).
  if ((options.fixedSubtree ?? 'root-only') === 'root-only') {
    // Fase D arm: hanya root terluar yang fixed; keturunannya tetap absolute
    // terukur di dalam root (lm track-nya sudah dibuang via fixedSubtreeIds).
    for (const id of [...fixedRootIds]) {
      let ancestor = byId.get(id)?.p;
      while (ancestor) {
        if (fixedRootIds.has(ancestor)) { fixedRootIds.delete(id); break; }
        ancestor = byId.get(ancestor)?.p;
      }
    }
  }
  const fixedSubtreeIds = new Set<string>();
  // Fase G: deteksi sticky dari bentuk trajektori (flow → kunci ±8 px pada
  // ≥30% rentang → lepas). Sticky menang atas fixed: pin permanen salah di
  // zona lepas, flow salah di zona kunci (wits q0.1.4: 146 absolute + 2 fixed
  // dari 149 inversi). Keturunan sticky tetap absolute (mewarisi kekakuan
  // dari leluhur, seperti DOM asli) — hanya akarnya yang diemisikan sticky.
  // Tag inline (phrasing content): bukan containing block yang stabil
  // untuk sticky (lihat pengecualian detektor Fase G).
  const INLINE_TAGS = new Set(['span', 'a', 'em', 'strong', 'i', 'b', 'u', 's', 'small', 'label', 'code']);
  const stickyInfo = new Map<string, { top: number }>();
  const stickyMt = new Map<string, number>();
  if ((options.stickySupport ?? 'detect') === 'detect') {
    const stickyVy = (el: CompactElement, st: { lm?: [number, number]; ax?: { t?: [number, number, number] }; y?: number }): number => {
      const axt = st.ax?.t?.[1] ?? 0;
      return el.rect[1] + (st.lm?.[1] ?? 0) + axt - (st.y ?? 0);
    };
    for (const el of elements) {
      if (el.rect[2] <= 0 || el.rect[3] <= 0) continue;
      // Sticky CSS murni digerakkan scroll (tanpa transform sendiri); elemen
      // ber-transform (widget fixed dengan animasi keluar, parallax) memakai
      // jalur fixed/trigger. Tanpa pengecualian ini q0.1.20 moremedia
      // (t/ax di 256/271 state) terdeteksi palsu dan menggeser 15 simpul.
      if (el.states.some((st) => st.t || st.ax)) continue;
      // Sticky butuh containing block yang stabil: bukan induk inline
      // (span/a/… — posisi statis tak terdefinisi; wits q0.1.4.5.0.1.0.0.0
      // meleset 87 px) dan bukan baris flex (saudara sejalur horizontal:
      // anak sticky menjadi flex-item justify:between — q0.1.20 moremedia
      // terlempar +136 px). Deteksi baris dari geometri trace.
      const parentEl = el.p ? byId.get(el.p) : undefined;
      if (parentEl && INLINE_TAGS.has(parentEl.tag)) continue;
      const siblings = el.p ? (childrenOf.get(el.p) ?? []) : [];
      const band = (r: [number, number, number, number]): [number, number] => [r[1], r[1] + r[3]];
      const [y0, y1] = band(el.rect);
      const rowSibling = siblings.some((sib) => {
        if (sib.id === el.id) return false;
        const [a, b] = band(sib.rect);
        const overlap = Math.min(y1, b) - Math.max(y0, a);
        if (overlap < Math.min(el.rect[3], sib.rect[3]) * 0.5) return false;
        return Math.abs(sib.rect[0] - el.rect[0]) > 10;
      });
      if (rowSibling) continue;
      // Kunci warisan bukan kunci sendiri: lewati bila leluhur mengunci
      // (sticky terdeteksi / fixed / ber-transform — mis. anak widget fixed
      // q0.1.20 moremedia mewarisi trajektori kunci lalu lolos saat induknya
      // dikecualikan). Hanya sumber-kunci terluar yang dimodelkan; keturunan
      // mewarisi secara alami seperti DOM.
      let inherited = false;
      let cursor: string | undefined = el.p;
      while (cursor) {
        const anc = byId.get(cursor);
        if (!anc) break;
        if (stickyInfo.has(cursor) || fixedRootIds.has(cursor) || anc.states.some((st) => st.t || st.ax)) { inherited = true; break; }
        cursor = anc.p;
      }
      if (inherited) continue;
      const sts = el.states.filter((st) => typeof st.y === 'number');
      if (sts.length < 50) continue;
      const total = (sts[sts.length - 1]!.y ?? 0) - (sts[0]!.y ?? 0);
      if (total < 500) continue;
      const vys = sts.map((st) => stickyVy(el, st));
      const sorted = [...vys].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1]!;
      let best = 0; let bestI = 0; let bestJ = 0;
      let runI = 0;
      for (let k = 0; k <= vys.length; k++) {
        if (k < vys.length && Math.abs(vys[k]! - med) <= 8) continue;
        if (k - runI > best) { best = k - runI; bestI = runI; bestJ = k - 1; }
        runI = k + 1;
      }
      if (best < 2) continue;
      const lockSpan = (sts[bestJ]!.y ?? 0) - (sts[bestI]!.y ?? 0);
      if (lockSpan / total < 0.3) continue;
      const released = vys.some((v, idx) => (idx < bestI || idx > bestJ) && Math.abs(v - med) > 8);
      if (!released) continue; // terkunci penuh tanpa lepas = domain fixed
      stickyInfo.set(el.id, { top: Math.round(med) });
    }
    for (const id of stickyInfo.keys()) fixedRootIds.delete(id);
    // Seperti root-only pada fixed: hanya sticky TERLUAR yang diemisikan.
    // Keturunan mewarisi kekakuan dari leluhur yang menempel (semantik DOM);
    // men-sticky-kan semuanya mengembalikan 194 simpul ke dalam flow
    // (reflow dokumen: drift 22→266, fidelity 0,988→0,73 pada validasi awal).
    for (const id of [...stickyInfo.keys()]) {
      let ancestor = byId.get(id)?.p;
      while (ancestor) {
        if (stickyInfo.has(ancestor)) { stickyInfo.delete(id); break; }
        ancestor = byId.get(ancestor)?.p;
      }
    }
    // Kompensasi margin-top sticky: posisi statis elemen = atas-konten induk
    // + tinggi saudara sticky yang mendahului (mereka kembali in-flow).
    // Tanpa koreksi kursor, mt dihitung dari atas induk dan meleset setinggi
    // saudara sticky di atasnya (q0.1.4.1: +880 px karena hero sticky 880 px).
    // Induk absolute/sticky selalu tepat di posisi dokumen (induksi), jadi
    // satu level sudah eksak untuk layout blok/flex-col.
    stickyMt.clear();
    const stickyGroups: CompactElement[][] = [...childrenOf.values(), roots];
    for (const group of stickyGroups) {
      if (!group.some((el) => stickyInfo.has(el.id))) continue;
      const first = group[0]!;
      const parent = first.p ? byId.get(first.p) : undefined;
      const parentDocY = parent ? designRect(parent)[1] : 0;
      let cursor = 0;
      for (const el of group) {
        if (!stickyInfo.has(el.id)) continue;
        const rect = designRect(el);
        const mt = Math.round(rect[1] - (parentDocY + cursor));
        stickyMt.set(el.id, mt);
        cursor += mt + rect[3];
      }
    }
  }
  if (fixedRootIds.size > 0) {
    const markDescendants = (id: string): void => {
      fixedSubtreeIds.add(id);
      for (const kid of childrenOf.get(id) ?? []) markDescendants(kid.id);
    };
    for (const id of fixedRootIds) markDescendants(id);
  }

  const viewportWidth = trace.metadata.viewport[0] ?? 1440;
  // Bingkai penjangkaran absolut/fixed = lebar LAYOUT (clientWidth), bukan
  // innerWidth. Referensi dengan scrollbar klasik punya innerWidth 1911 tetapi
  // blok penampung 1896: `right-[1911 − (x + w)]` menggeser akar selebar-layout
  // 15 px ke kiri (x=−15) dan menyeret seluruh halaman (COLLINS P4).
  const frameWidth = trace.metadata.environment?.layoutWidth
    ?? trace.elements.find((el) => el.tag === 'html')?.rect[2]
    ?? viewportWidth;
  const frameHeight = trace.metadata.environment?.viewport?.[1]
    ?? trace.metadata.viewport?.[1]
    ?? 900;
  const theme = deriveTheme(elements, trace.metadata.dominantFontFamily ?? '', viewportWidth, capturedFamilies);
  const canonicalFamily = (family: string): string => {
    if (!family) return theme.typography.bodyFamily;
    return capturedFamilies.find((captured) => familiesMatch(family, captured)) ?? family;
  };
  const bodyThreshold = theme.typography.typeScale.length >= 2
    ? theme.typography.typeScale[Math.max(0, Math.floor(theme.typography.typeScale.length / 2) - 1)] ?? 16
    : 16;

  const heroMedia = elements.find(
    (el) =>
      el.role === 'media' &&
      el.rect[2] >= viewportWidth * 0.7 &&
      el.rect[3] >= 450 &&
      el.rect[1] <= 60,
  );

  const heroAnchor = !heroMedia
    ? roots.find(
        (el) =>
          (el.role === 'heading' || el.role === 'container' || el.role === 'typography') &&
          el.rect[2] >= viewportWidth * 0.7 &&
          el.rect[1] <= 200 &&
          el.rect[3] >= 300,
      )
    : undefined;

  const isOutOfFlowElement = (el: CompactElement, depth: number): boolean => {
    if (el.states.length > 0 && el.states.every((s) => s.p === 1)) return true;
    if (
      heroMedia &&
      el.id !== heroMedia.id &&
      !el.p &&
      el.rect[1] < heroMedia.rect[1] + heroMedia.rect[3] &&
      el.rect[1] < 850
    ) {
      return true;
    }
    if (
      heroAnchor &&
      el.id !== heroAnchor.id &&
      !el.p &&
      el.rect[1] < 850 &&
      el.rect[3] < 500 &&
      (el.role === 'media' || el.role === 'card' || el.role === 'button')
    ) {
      return true;
    }
    return false;
  };

  const toNode = (element: CompactElement, depth: number): STDIRNode => {
    const childElements = childrenOf.get(element.id) ?? [];
    const inFlowChildren = childElements.filter((child) => !isOutOfFlowElement(child, depth + 1));
    const layout = inFlowChildren.length >= 2 ? inferLayout(inFlowChildren, element.rect) : undefined;
    const display = layout?.display;
    const role = mapRole(element, display);
    const isTextual = element.role === 'heading' || element.role === 'typography' || element.role === 'button' || Boolean(element.text);
    // `style.ff` is omitted by the compact trace when it equals the dominant
    // family.  Reconstruct the effective family explicitly on every text node;
    // otherwise a text child inherits a display face from an animated parent.
    // Canonicalize CSS aliases (e.g. "Portrait Text") to the captured @font-face
    // family (e.g. "Portrait") so the emitted font actually loads.
    const fontFamily = canonicalFamily(element.style?.ff ?? trace.metadata.dominantFontFamily ?? theme.typography.bodyFamily);

    const fontSize = element.style?.fs;
    const fontRole: 'display' | 'body' | 'mono' =
      element.style?.ff?.toLowerCase().includes('mono')
        ? 'mono'
        : (fontSize ?? 0) >= Math.max(bodyThreshold, 24)
          ? 'display'
          : 'body';

    // Fase 4.6: letter-spacing is captured in px but carried as em so it scales
    // with the fluid clamp and survives font substitution. Text-transform is
    // captured for CSS-semantic fidelity (innerText already bakes the rendered
    // case, so emission is idempotent for the modelled text).
    const trackingEm = (() => {
      const ls = element.style?.ls;
      if (ls === undefined || !fontSize || Math.abs(ls) < 0.01) return undefined;
      return Math.round((ls / fontSize) * 10000) / 10000;
    })();
    const textTransform: STDIRTypography['textTransform'] =
      element.style?.tt === 'upper' ? 'uppercase'
        : element.style?.tt === 'lower' ? 'lowercase'
          : element.style?.tt === 'cap' ? 'capitalize'
            : undefined;
    const trackingFields: Pick<STDIRTypography, 'letterSpacing' | 'textTransform' | 'textAlign'> = {
      ...(trackingEm !== undefined ? { letterSpacing: trackingEm } : {}),
      ...(textTransform ? { textTransform } : {}),
      ...(element.ta ? { textAlign: element.ta } : {}),
    };

    const [x, y, width, height] = element.rect;
    const isPinnedFixed = element.states.length > 0 && element.states.every((s) => s.p === 1);
    const isHeroCanvas = Boolean(heroMedia && element.id === heroMedia.id);
    const isHeroAnchor = Boolean(heroAnchor && element.id === heroAnchor.id);

    const isHeroForeground = Boolean(
      heroMedia &&
      !isPinnedFixed &&
      element.id !== heroMedia.id &&
      !element.p &&
      y < heroMedia.rect[1] + heroMedia.rect[3] &&
      y < 850,
    );

    const isHeroFloating = Boolean(
      heroAnchor &&
      !isPinnedFixed &&
      element.id !== heroAnchor.id &&
      !element.p &&
      y < 850 &&
      height < 500 &&
      (element.role === 'media' || element.role === 'card' || element.role === 'button'),
    );

    const typography: STDIRNode['typography'] | undefined = isTextual
      ? (() => {
          let lineHeight: number | undefined;
          if (fontSize && fontSize >= 24 && height > 0) {
            const estimatedLines = Math.max(1, Math.round(height / fontSize));
            const rawLh = Math.round((height / (estimatedLines * fontSize)) * 100) / 100;
            lineHeight = Math.min(1.4, Math.max(0.75, rawLh));
          }
          return {
            fontRole,
            fontFamily,
            fontWeight: element.style?.fw ?? 400,
            ...(fontSize
              ? {
                  fluidClamp: `clamp(${Math.round(fontSize * 0.8)}px, ${((fontSize / viewportWidth) * 100).toFixed(2)}vw, ${Math.round(fontSize)}px)`,
                }
              : {}),
            ...(lineHeight !== undefined ? { lineHeight } : {}),
            ...trackingFields,
          };
        })()
        : element.text && (trackingEm !== undefined || textTransform !== undefined)
        ? { fontFamily, ...trackingFields }
        // text-align pada KONTAINER tanpa teks sendiri tetap semantik:
        // ia mewarisi ke anak (cara centering strip awards COLLINS bekerja —
        // tanpa ini evaluator F1 melaporkan ALIGNMENT_INVERSION).
        : element.ta
          ? { textAlign: element.ta }
          : undefined;

    const nodeLayout: STDIRLayout | undefined = (() => {
      if (isPinnedFixed) {
        const right = Math.max(0, Math.round(frameWidth - (x + width)));
        const bottom = Math.max(0, Math.round(frameHeight - (y + height)));
        return {
          position: 'fixed',
          inset: `bottom-[${bottom}px] right-[${right}px]`,
          zIndex: 50,
          ...(layout ?? {}),
        };
      }
      if (depth === 1) {
        const firstState = element.states[0];
        const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
        const layoutX = Math.round(x - (m0?.e ?? 0));
        const layoutYRaw = Math.round(y - (m0?.f ?? 0));
        // Bedah shelf mux (lock v14): inset di sini adalah kotak PRA-transform
        // (M2 mengurangi translasi awal). Clamp `docH − height` dan
        // right-anchor ditulis untuk kotak pasca-transform — untuk elemen
        // ber-transform keduanya salah: clamp memenggal kolom 2728 px
        // sebesar 557 px (4636 → 4079); right-anchor melempar strip 19880 px
        // ke luar layar (left-949 tepat → right-0 salah). Elemen
        // ber-transform (|e|>0,5 atau |f|>0,5) memakai inset mentah
        // (render = inset + transform = posisi dokumen eksak); sisanya
        // berperilaku lama (nol perubahan di luar kasus ini).
        const hasOwnTransform = Boolean(m0 && (Math.abs(m0.e) > 0.5 || Math.abs(m0.f) > 0.5));
        // STAGE74: VALIDASI TINGGI — bila tinggi dokumen referensi ≈ viewport
        // (indikasi scroll-container tidak terdeteksi → probe mengukur posisi
        // sama sepanjang sweep), JANGAN clamp koordinat. Clamp pada tinggi
        // yang salah memampatkan seluruh layout (kasus Lenis: docH=900,
        // elemen asli 2.470–8.183px dipaksa ke 660–708px → teks bertumpuk).
        const docHeight = trace.metadata.totalScrollHeight;
        const viewportH = trace.metadata.viewport?.[1] ?? 900;
        const heightSuspicious = docHeight > 0 && docHeight <= viewportH * 1.2;
        const maxLayoutY = heightSuspicious ? Infinity : Math.max(0, docHeight - height);
        const layoutY = hasOwnTransform
          ? Math.max(0, layoutYRaw)
          : Math.min(Math.max(0, layoutYRaw), maxLayoutY);
        // Catat bila clamp dilewati karena tinggi mencurigakan.
        if (heightSuspicious && layoutYRaw > docHeight) {
          console.warn(`[build-stdir] PERINGATAN: docH=${docHeight} ≈ viewport (${viewportH}); elemen y=${layoutYRaw} TIDAK di-clamp (kemungkinan scroll-container tidak terdeteksi oleh probe)`);
        }
        // Kotak yang berawal di tepi kiri tetap dijangkar kiri: kotak full-bleed
        // (100vw > lebar layout) dijangkar kanan akan keluar ke x negatif.
        // (Elemen ber-transform dikecualikan — lihat komentar clamp di atas.)
        const isRightAligned = !hasOwnTransform && layoutX > 0 && layoutX + width >= frameWidth - 100;
        const topInset = `top-[${Math.max(0, layoutY)}px]`;
        const horizInset = isRightAligned
          ? `right-[${Math.max(0, frameWidth - (layoutX + width))}px]`
          : `left-[${Math.max(0, layoutX)}px]`;
        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: element.role === 'button' ? 20 : isHeroCanvas || isHeroAnchor ? 0 : 10,
          ...(layout ?? {}),
        };
      }
      if (isHeroCanvas || isHeroAnchor) {
        return {
          position: 'relative',
          zIndex: 0,
          ...(layout ?? {}),
        };
      }
      if (isHeroForeground || isHeroFloating) {
        const firstState = element.states[0];
        const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
        const layoutX = Math.round(x - (m0?.e ?? 0));
        const layoutY = Math.round(y - (m0?.f ?? 0));

        // Kotak yang berawal di tepi kiri tetap dijangkar kiri: kotak full-bleed
        // (100vw > lebar layout) dijangkar kanan akan keluar ke x negatif.
        const isRightAligned = layoutX > 0 && layoutX + width >= frameWidth - 100;
        const topInset = `top-[${Math.max(0, layoutY)}px]`;
        const horizInset = isRightAligned
          ? `right-[${Math.max(0, frameWidth - (layoutX + width))}px]`
          : `left-[${Math.max(0, layoutX)}px]`;

        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: element.role === 'button' ? 20 : 10,
          ...(layout ?? {}),
        };
      }
      if (layoutMode === 'measured' && (width > 0 || height > 0)) {
        return {
          position: 'absolute',
          inset: measuredInset(element) ?? undefined,
          ...(layout ?? {}),
        };
      }
      return layout;
    })();

    const sizing: STDIRNode['sizing'] | undefined = (() => {
      if (layoutMode === 'measured' && (width > 0 || height > 0)) {
        const rect = designRect(element);
        // Fase G sticky: kompensasi posisi statis (atas-konten induk + saudara
        // sticky sebelumnya, pra-hitung di stickyMt) ke posisi dokumen agar
        // fase pra-kunci tepat; `top` inset = level kunci.
        let stickyOffY: string | undefined;
        let stickyOffX: string | undefined;
        if (stickyInfo.has(element.id)) {
          const parent = element.p ? byId.get(element.p) : undefined;
          const parentRect: [number, number, number, number] = parent ? designRect(parent) : [0, 0, 0, 0];
          const offY = stickyMt.get(element.id) ?? Math.round(rect[1] - parentRect[1]);
          const offX = Math.round(rect[0] - parentRect[0]);
          if (offY !== 0) stickyOffY = `${offY}px`;
          if (offX !== 0) stickyOffX = `${offX}px`;
        }
        return {
          ...(rect[2] > 0 ? { width: `${rect[2]}px` } : {}),
          ...(rect[3] > 0 ? { minHeight: `${rect[3]}px` } : {}),
          ...(element.hscroll && element.hscroll.sw > rect[2]
            ? { scrollExtent: `${Math.round(element.hscroll.sw * 10) / 10}px` }
            : {}),
          ...(stickyOffY ? { offsetY: stickyOffY } : {}),
          ...(stickyOffX ? { offsetX: stickyOffX } : {}),
        };
      }
      if (isHeroForeground || isHeroFloating) {
        return {
          width: `${width}px`,
          ...(height ? { minHeight: `${height}px` } : {}),
        };
      }
      if (isHeroCanvas) {
        return {
          width: `${width}px`,
          minHeight: `${height}px`,
          ...(x > 0 ? { offsetX: `${x}px` } : {}),
          ...(y > 0 ? { offsetY: `${y}px` } : {}),
        };
      }
      let offsetY: string | undefined;
      const siblings = element.p ? (childrenOf.get(element.p) ?? []) : roots;
      const index = siblings.indexOf(element);
      const parent = element.p ? byId.get(element.p) : undefined;
      if (index === 0 && parent) {
        const relativeOffsetY = Math.round(y - parent.rect[1]);
        if (relativeOffsetY >= 30) {
          offsetY = `${relativeOffsetY}px`;
        }
      } else if (index > 0 && depth > 1) {
        const prev = siblings[index - 1];
        if (prev) {
          const prevBottom = prev.rect[1] + prev.rect[3];
          const naturalGap = Math.round(y - prevBottom);
          if (naturalGap >= 40) {
            offsetY = `${naturalGap}px`;
          }
        }
      }

      if (childElements.length === 0) {
        const base =
          element.role === 'media' || element.role === 'card'
            ? { width: `${width}px`, minHeight: `${height}px` }
            : { width: `${width}px` };
        return offsetY ? { ...base, offsetY } : base;
      }
      const sizing: STDIRNode['sizing'] = {};
      if (depth <= 1 || nodeLayout?.position === 'absolute') {
        sizing.minHeight = `${height}px`;
        sizing.width = `${width}px`;
      } else if (width < viewportWidth - 16) {
        sizing.maxWidth = `${width}px`;
        sizing.containerType = 'inline-size';
      }
      if (offsetY) sizing.offsetY = offsetY;
      return Object.keys(sizing).length > 0 ? sizing : undefined;
    })();

    const trigCoversOpacity = (() => {
      const trig = element.trig;
      if (!trig) return false;
      return trig.prop === 'all' || trig.prop.includes('opacity') || Boolean(trig.props?.['opacity']);
    })();
    const visual: STDIRNode['visual'] | undefined = (() => {
      let color = element.style?.c;
      const background = element.style?.bg;
      const mediaVisual = element.role === 'media' ||
        ['img', 'video', 'picture', 'svg', 'canvas', 'model-viewer', 'mux-player', 'mux-video'].includes(element.tag.toLowerCase());
      // Computed `color` on media/SVG hosts is normally inherited CSS state,
      // not painted pixels.  Carry an explicit suppression bit so the compiler
      // does not turn an inherited arrow color into a text-color utility.
      if (mediaVisual) color = undefined;
      const ax0 = element.states[0]?.ax;
      const initialTransform = (() => {
        if (!ax0) return undefined;
        const parts: string[] = [];
        if (ax0.t && ax0.t.some((v) => Math.abs(v) > 0.01)) parts.push(`translate3d(${ax0.t[0]}px, ${ax0.t[1]}px, ${ax0.t[2]}px)`);
        if (ax0.s && ax0.s.some((v) => Math.abs(v - 1) > 0.001)) parts.push(`scale3d(${ax0.s[0]}, ${ax0.s[1]}, ${ax0.s[2]})`);
        if (ax0.r && ax0.r.some((v) => Math.abs(v) > 0.01)) parts.push(`rotateX(${ax0.r[0]}deg) rotateY(${ax0.r[1]}deg) rotateZ(${ax0.r[2]}deg)`);
        if (ax0.k && ax0.k.some((v) => Math.abs(v) > 0.001)) parts.push(`skew(${ax0.k[0]}deg, ${ax0.k[1]}deg)`);
        return parts.length > 0 ? parts.join(' ') : undefined;
      })();

      // Figure-ground contrast guard for hero foreground over hero media canvas:
      if (isHeroForeground && heroMedia) {
        const hasOpaqueBg = background && HEX_RE.test(background) && hexAlpha(background) >= 0.5;
        if (!hasOpaqueBg) {
          if (!color || relativeLuminance(color) < 0.4) {
            color = '#ffffff';
          }
        }
      }

      if (color && background && HEX_RE.test(color) && HEX_RE.test(background)) {
        const alpha = hexAlpha(background);
        if (alpha >= 0.5 && contrastRatio(color, background) < 2.0) {
          color = relativeLuminance(background) > 0.5 ? theme.colors.ink : '#ffffff';
        }
      }

      const visual: STDIRNode['visual'] = {};
      if (color) visual.color = color;
      if (background) visual.background = background;
      if (mediaVisual) visual.suppressColor = true;
      if (element.clip) visual.clipPath = element.clip;
      // KANAL BER-TRIGGER: nilai statis DIPERTAHANKAN — referensi MENAHAN
      // keadaan awal (rotateX 50°, opacity 0,044) sampai reveal; trigger lalu
      // menganimasikannya ke nilai akhir. immediateRender:false di runtime
      // mencegah GSAP menimpa sebelum picu (uji fisika: hero 1,0665@f=0,10 ✓).
      if (initialTransform) visual.transform = initialTransform;
      if (trigCoversOpacity) {
        const fromO = trigNowFromTo(element)?.['opacity']?.[0] ?? element.states[0]?.o;
        if (fromO !== undefined && Math.abs(fromO - 1) > 0.01) visual.opacity = fromO;
      }
      // buang descriptor srcset ("... 525w") — URL mentah di src memicu 404
      if (element.src) visual.src = element.src.trim().split(/\s+/)[0]!;
      // F2/F3: svg inline → data-URI. xmlns wajib (tanpanya <img> menolak
      // memuat), width/height wajib (tanpanya naturalWidth = 0).
      if (element.svg && !element.src) {
        const head = element.svg.split('>', 1)[0] ?? '';
        let body = element.svg;
        if (!/\sxmlns=/.test(head)) body = body.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        if (!/\swidth=/.test(head)) {
          body = body.replace('<svg', `<svg width="${Math.round(element.rect[2] * 100) / 100}" height="${Math.round(element.rect[3] * 100) / 100}"`);
        }
        visual.src = 'data:image/svg+xml,' + encodeURIComponent(body);
      }
      if (element.mediaType) visual.mediaType = element.mediaType;
      if (element.style?.of) visual.objectFit = element.style.of;
      if (element.poster) visual.poster = element.poster.trim().split(/\s+/)[0]!;
      // Tahap 4: kontrak lifecycle eksplisit dari graf kanonik. Host
      // menentukan posisi & clip; layer hanya paint. `mediaPhases` menyimpan
      // bukti geometri per-fase (loading vs ready) supaya hilir tidak pernah
      // mencampur keduanya (koreksi 84 px/11 px COLLINS).
      const canonicalMedia = canonicalByHost.get(element.id);
      if (canonicalMedia?.lifecycle) {
        visual.mediaHost = true;
        visual.mediaLifecycle = canonicalMedia.lifecycle;
        visual.mediaPhases = canonicalMedia.phases;
        const layerIds: { poster?: string; content?: string } = {};
        if (canonicalMedia.poster) layerIds.poster = canonicalMedia.poster.nodeId;
        if (canonicalMedia.content) layerIds.content = canonicalMedia.content.nodeId;
        if (Object.keys(layerIds).length > 0) visual.mediaLayerIds = layerIds;
      }
      return Object.keys(visual).length > 0 ? visual : undefined;
    })();

    const children = childElements.map((child) => toNode(child, depth + 1));
    const hasChildText = childElements.some((c) => Boolean(c.text));
    const content = element.text && (!hasChildText || childElements.length === 0) ? element.text : undefined;

    // Kontainer scroll horizontal native (h-pass): shelf terlepas dari scroll
    // vertikal — jangan digandakan menjadi scrub translateX; biarkan pengguna
    // menscrollnya secara horizontal (paritas perilaku dengan referensi, F6).
    if (element.hscroll && nodeLayout) nodeLayout.overflowX = 'auto';

    // Elemen fixed (navbar): kunci viewport secara native + z agar menimpa
    // konten yang discroll di bawahnya (paritas header situs referensi).
    if (fixedRootIds.has(element.id) && nodeLayout) {
      nodeLayout.position = 'fixed';
      nodeLayout.zIndex = 30;
    }

    // Elemen sticky Fase G: kunci-viewport bersyarat native. `top` = level
    // kunci terukur; penempatan pra-kunci dikembalikan ke posisi dokumen via
    // mt-/ml- (sizing.offsetY/offsetX di bawah) karena posisi statis sticky =
    // atas induk, bukan rect dokumen.
    const stickyTop = stickyInfo.get(element.id)?.top;
    if (stickyTop !== undefined && nodeLayout) {
      nodeLayout.position = 'sticky';
      nodeLayout.inset = `left-[0px] top-[${stickyTop}px]`;
      nodeLayout.zIndex = 30;
    }

    return {
      id: element.id,
      tag: element.tag,
      kind: children.length > 0 ? 'container' : 'leaf',
      role,
      ...(visual ? { visual } : {}),
      ...(nodeLayout ? { layout: nodeLayout } : {}),
      ...(sizing ? { sizing } : {}),
      ...(typography ? { typography } : {}),
      ...(content ? { content } : {}),
      ...(element.trig ? { trigger: element.trig } : {}),
      children,
    };
  };

  const inFlowRoots = roots.filter((child) => !isOutOfFlowElement(child, 1));
  const rootNode: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    layout: inFlowRoots.length >= 2 ? inferLayout(inFlowRoots, [0, 0, viewportWidth, trace.metadata.totalScrollHeight]) : undefined,
    children: roots.map((element) => toNode(element, 1)),
  };

  const kinetics: STDIRScrollTimeline[] = [];
  const parentOf = new Map<string, string | undefined>();
  // hx kosong ({}) boleh ter-emit bridge bila semua seri tersaring — jangan
  // biarkan ia meracuni kepemilikan (bug: hx {} pada q0/html membuat SEMUA
  // keturunan kehilangan track shelf; kartu mux lolos hanya karena rantai
  // orang tuanya putus — defek #3).
  const hasUsableHx = (el: CompactElement): boolean =>
    Boolean(el.hx) && Object.values(el.hx!).some((series) => series.length > 1);
  const withHx = new Set(elements.filter(hasUsableHx).map((item) => item.id));
  for (const element of elements) parentOf.set(element.id, element.p);
  const hxOwners = new Set<string>();
  for (const element of elements) {
    if (!hasUsableHx(element)) continue;
    let cursor: string | undefined = parentOf.get(element.id);
    let owned = true;
    while (cursor) {
      if (withHx.has(cursor)) { owned = false; break; }
      cursor = parentOf.get(cursor);
    }
    if (owned) hxOwners.add(element.id);
  }

  for (const element of elements) {
    if (element.states.length === 0) continue;
    const timeline = buildTracks(element, element.states, trace.metadata.totalScrollHeight, heroMedia, heroAnchor, hxOwners, scrollScale, fixedSubtreeIds, new Set(stickyInfo.keys()));
    if (timeline) kinetics.push(timeline);
    for (const triggerTimeline of buildTriggerTimeline(element, scrollScale)) kinetics.push(triggerTimeline);
  }

  // Pilar 2: track yang menargetkan simpul media ter-koalesensi (atau simpul
  // shadow ter-prune) tidak boleh ikut: target tak ada di pohon → GSAP diam,
  // tetapi validasi ST-DIR gagal karena targetId tak resolve. Sanitasi di
  // sumber, bukan tambalan runtime.
  const treeIds = new Set<string>();
  const collectTreeIds = (node: STDIRNode): void => {
    treeIds.add(node.id);
    for (const child of node.children) collectTreeIds(child);
  };
  collectTreeIds(rootNode);
  const sanitizedKinetics = kinetics
    .map((timeline) => ({
      ...timeline,
      tracks: timeline.tracks.filter((track) =>
        treeIds.has(track.targetId.replace(/__wrap$/, ''))),
    }))
    .filter((timeline) => timeline.tracks.length > 0);

  // Rail #5: setelah kanonikalisasi tidak boleh ada track yang menunjuk id
  // terbuang. Assertion di sumber — target media harus host kanonik, shadow
  // internal tidak dirender dan tidak dianimasikan.
  const droppedTrackTargets = new Set<string>();
  for (const timeline of sanitizedKinetics) {
    for (const track of timeline.tracks) {
      const targetId = track.targetId.replace(/__wrap$/, '');
      if (mediaGraph.droppedIds.has(targetId)) droppedTrackTargets.add(targetId);
    }
  }
  if (droppedTrackTargets.size > 0) {
    throw new Error(
      `[stdir] target kinetics menunjuk id yang dibuang kanonikalisasi: ${[...droppedTrackTargets].join(', ')}`,
    );
  }

  // Mode measured: pastikan setiap induk dari anak absolute terposisi,
  // supaya koordinat parent-relative tidak melompat ke leluhur lain.
  const ensurePositioned = (node: STDIRNode): void => {
    if (node.children.some((child) => child.layout?.position === 'absolute') && !node.layout?.position) {
      node.layout = { ...(node.layout ?? {}), position: 'relative' };
    }
    for (const child of node.children) ensurePositioned(child);
  };
  ensurePositioned(rootNode);

  const spec: STDIRSpec = {
    version: '2.0',
    theme,
    root: rootNode,
    kinetics: sanitizedKinetics,
    metadata: {
      title: trace.metadata.title,
      url: trace.metadata.url,
      viewport: trace.metadata.viewport,
      totalScrollHeight: trace.metadata.totalScrollHeight,
      renderingParadigm: trace.metadata.renderingParadigm,
      layoutMode,
      sampledAt: trace.metadata.sampledAt,
      generatedBy: 'deterministic',
    },
  };

  const validation = validateSTDIR(spec);
  const { count, depth } = countNodes(rootNode);

  const report: BuildReport = {
    nodeCount: count,
    depth,
    timelineCount: sanitizedKinetics.length,
    trackCount: sanitizedKinetics.reduce((sum, timeline) => sum + timeline.tracks.length, 0),
    typeScale: theme.typography.typeScale,
    scaleRange: theme.scaleRange,
    m4Pass: theme.scaleRange >= 10,
    capturedFamilies,
    validation,
  };

  return { spec, report };
}
