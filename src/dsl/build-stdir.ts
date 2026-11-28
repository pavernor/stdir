import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { parseMatrix2D, type Mat2D } from '../probe/matrix.js';
import { applyMeasuredPinRange } from './pin-range.js';
import type { CompactElement, CompactScrollState, CompactStyle, ProbeOutput, SettledGeometrySample } from '../probe/types.js';
import { clipRevealScalar } from './clip.js';
import { deriveObservedTimeTracks } from './observed-time.js';
import { buildCanonicalMediaGraph } from './media-canonical.js';
import { isGenericFamily, rankCapturedFamilies, resolveCapturedFamily } from './font-family.js';
import type {
  STDIRLayout,
  STDIRNode,
  STDIRPivot,
  STDIRScrollTimeline,
  STDIRSpec,
  STDIRTheme,
  STDIRTimeTrack,
  STDIRTrack,
  STDIRTrackProperty,
  STDIRTypography,
} from './types.js';
import { validateSTDIR, type ValidationResult } from './validate.js';

const TEXT_RUN_STYLE_KEYS = [
  'va', 'fk', 'lh', 'fs', 'fw', 'c', 'ff', 'ls', 'tt', 'fvs', 'wsp', 'wspace', 'ow', 'hy', 'tw', 'tsw', 'tsc', 'tfc',
] as const satisfies readonly (keyof CompactStyle)[];

/**
 * A synthesized text-run sibling inherits the parent's type, not its box.
 * Copying the whole style paints the parent's dashed rule (and background)
 * onto the tail, so the line appears on the wrong sibling.
 */
export function styleForTextRun(style: CompactStyle | undefined): CompactStyle | undefined {
  if (!style) return undefined;
  const out: CompactStyle = {};
  for (const key of TEXT_RUN_STYLE_KEYS) {
    const value = style[key];
    if (value !== undefined) Object.assign(out, { [key]: value });
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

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
  /** Trek kompensasi scroll yang masih menumpang pada simpul terkunci viewport. */
  lockedCompensationTracks?: string[];
  /** Host yang kontennya tersusun penuh oleh turunannya — tanda duplikat render. */
  duplicateTextNodes?: string[];
  /** Host glyph inline: huruf statis dialirkan inline, salinan host disupresi. */
  inlineGlyphHosts?: string[];
  /** Host yang segmen inline-nya disintesis dari bukti penanda (emoji ikon). */
  synthesizedSegmentHosts?: string[];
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

/** Luminance relatif dari berbagai format CSS (hex, rgb[a], oklch) — ink
 *  Mistral ber-`oklch`, dan fallback buta-format membuat krem gagal uji
 *  kontras dan seksi merah menjadi "ground" halaman. */
function cssLuminance(color: string): number | null {
  const hex = expandHex(color);
  if (hex) {
    const channels = hex.map((channel) => {
      const s = channel / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }) as [number, number, number];
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  const rgb = /rgba?\(([^)]+)\)/i.exec(color);
  if (rgb) {
    const parts = rgb[1]!.split(/[\s,/]+/).filter(Boolean).map(Number.parseFloat);
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      const channels = parts.slice(0, 3).map((channel) => {
        const s = Math.min(255, Math.max(0, channel)) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      }) as [number, number, number];
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }
    return null;
  }
  const oklch = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)(%?)\s+([\d.]+)/i.exec(color);
  if (oklch) {
    let l = Number.parseFloat(oklch[1]!);
    if (oklch[2] === '%') l /= 100;
    let c = Number.parseFloat(oklch[3]!);
    if (oklch[4] === '%') c = (c / 100) * 0.4; // 100% ≡ 0.4 (CSS Color 4)
    const hue = Number.parseFloat(oklch[5]!);
    const radians = (hue * Math.PI) / 180;
    const a = c * Math.cos(radians);
    const b = c * Math.sin(radians);
    // oklab → linear sRGB (Björn Ottosson).
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.291485548 * b;
    const l3 = l_ * l_ * l_, m3 = m_ * m_ * m_, s3 = s_ * s_ * s_;
    const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    const blue = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
    const clamp = (value: number): number => Math.min(1, Math.max(0, value));
    return 0.2126 * clamp(r) + 0.7152 * clamp(g) + 0.0722 * clamp(blue);
  }
  return null;
}

export function relativeLuminance(color: string): number {
  return cssLuminance(color) ?? 0.5;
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

/** Rejoin per-glyph probe text ("K\\no\\nr…") into a normal inline word. */
function collapseInlineLetterSplit(text: string): string {
  const lines = text.split('\n');
  const nonempty = lines.filter((line) => line.length > 0);
  if (nonempty.length >= 2 && nonempty.every((line) => [...line].length <= 1)) {
    return lines.map((line) => (line.length === 0 ? ' ' : line)).join('').replace(/ +/g, ' ').trim();
  }
  // Spasi tepi adalah PEMISAH antar segmen inline: span teks bold situs nyata
  // membawa spasi di dalamnya (' Playback' — howvideo; margin nol). Trim
  // menghapusnya → kata bergabung ('toPlayback'). Pertahankan satu spasi
  // tepi bila aslinya ber-whitespace; runtuhkan sisanya.
  const lead = /^\s/.test(text) ? ' ' : '';
  const trail = /\s$/.test(text) ? ' ' : '';
  return lead + text.replace(/\n+/g, ' ').replace(/ +/g, ' ').trim() + trail;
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
  fixedGuard?: 'strict' | 'allow-constant-transform' | 'sensor-anchored' | 'cb-aware';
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

/**
 * STAGE114 — apakah dua media seganti rect BERBEDA paint pada sampel scroll yang
 * sama? Signature paint = visibilitas + opasitas + clip-path. Dua media yang
 * "terlihat bersamaan dengan clip berbeda" (tumpukan reveal) mengembalikan true
 * dan tidak boleh digabung sebagai duplikat hover-swap; pasangan tanpa state,
 * atau tanpa sampel bersama, mengembalikan false (bukti positif diperlukan).
 */
export function mediaDivergesPerSample(a: CompactElement, b: CompactElement): boolean {
  const round2 = (value: number): number => Math.round(value * 100) / 100;
  const round4 = (value: number): number => Math.round(value * 10000) / 10000;
  const paintSignature = (state: CompactScrollState): string =>
    `${state.v ?? 1}|${round2(state.o ?? 1)}|${String(state.clip ?? '').replace(/\s+/g, '')}`;
  const byProgress = new Map(b.states.map((state) => [round4(state.s), state]));
  return a.states.some((state) => {
    const other = byProgress.get(round4(state.s));
    return other !== undefined && paintSignature(state) !== paintSignature(other);
  });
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
function interpolatePivots(pivots: STDIRPivot[], at: number): number | null {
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
 * Pure-Node PNG pixel check for cleared / alpha-lost WebGL drawing buffers
 * (`preserveDrawingBuffer: false` or `alpha: false` WebGL backing store over a light page).
 *
 * By default returns true iff 100% of pixels are solid opaque black (`R=G=B=0`, `A >= 250`).
 * When `allowAlphaLostBlackCanvas: true` (light ground + `<canvas>` with no CSS background),
 * also returns true if an RGBA PNG has lost alpha transparency (`transpRatio < 0.02`),
 * all 4 corners are opaque pure-black (`R,G,B <= 4, A >= 245`), and at least 80% of all
 * pixels are opaque pure-black (classic WebGL black clear-buffer artifact painted over white).
 */
export function isClearedOpaqueBlackPng(
  absPath: string,
  options?: { allowAlphaLostBlackCanvas?: boolean },
): boolean {
  try {
    if (!existsSync(absPath)) return false;
    const buf = readFileSync(absPath);
    if (buf.length < 33) return false;
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
      buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
    ) {
      return false;
    }
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = -1;
    let interlace = 0;
    const idats: Buffer[] = [];
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buf.length) break;
      if (type === 'IHDR' && length >= 13) {
        width = buf.readUInt32BE(dataStart);
        height = buf.readUInt32BE(dataStart + 4);
        bitDepth = buf[dataStart + 8]!;
        colorType = buf[dataStart + 9]!;
        interlace = buf[dataStart + 12]!;
      } else if (type === 'IDAT') {
        idats.push(buf.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }
    if (width <= 0 || height <= 0 || width * height > 8_000_000) return false;
    if (bitDepth !== 8 || interlace !== 0) return false;
    const bpp = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : 0;
    if (bpp === 0 || idats.length === 0) return false;

    const raw = inflateSync(Buffer.concat(idats));
    const rowBytes = width * bpp;
    const stride = rowBytes + 1;
    if (raw.length < height * stride) return false;

    const checkAlphaLost = Boolean(options?.allowAlphaLostBlackCanvas && (colorType === 6 || colorType === 2));
    let allPureBlack = true;
    let opaqueBlackPixels = 0;
    let transparentPixels = 0;
    let cornersOpaqueBlack = true;
    const totalPixels = width * height;

    let prev = new Uint8Array(rowBytes);
    let curr = new Uint8Array(rowBytes);
    const paeth = (a: number, b: number, c: number): number => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };

    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * stride;
      const filter = raw[rowOffset]!;
      for (let i = 0; i < rowBytes; i += 1) {
        const x = raw[rowOffset + 1 + i]!;
        const a = i >= bpp ? curr[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        let recon = x;
        if (filter === 1) recon = (x + a) & 0xff;
        else if (filter === 2) recon = (x + b) & 0xff;
        else if (filter === 3) recon = (x + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) recon = (x + paeth(a, b, c)) & 0xff;
        else if (filter !== 0) return false;
        curr[i] = recon;
      }
      const isCornerRow = y === 0 || y === height - 1;
      if (colorType === 2) {
        for (let i = 0; i < rowBytes; i += 3) {
          const r = curr[i]!;
          const g = curr[i + 1]!;
          const b = curr[i + 2]!;
          if (r !== 0 || g !== 0 || b !== 0) {
            allPureBlack = false;
            if (!checkAlphaLost) return false;
          }
          if (checkAlphaLost) {
            const nearBlack = r <= 4 && g <= 4 && b <= 4;
            if (nearBlack) opaqueBlackPixels += 1;
            if (isCornerRow && (i === 0 || i === rowBytes - 3) && !nearBlack) {
              cornersOpaqueBlack = false;
            }
          }
        }
      } else if (colorType === 6) {
        for (let i = 0; i < rowBytes; i += 4) {
          const r = curr[i]!;
          const g = curr[i + 1]!;
          const b = curr[i + 2]!;
          const a = curr[i + 3]!;
          if (r !== 0 || g !== 0 || b !== 0 || a < 250) {
            allPureBlack = false;
            if (!checkAlphaLost) return false;
          }
          if (checkAlphaLost) {
            if (a < 245) {
              transparentPixels += 1;
              if (isCornerRow && (i === 0 || i === rowBytes - 4)) cornersOpaqueBlack = false;
            } else {
              const nearBlack = r <= 4 && g <= 4 && b <= 4;
              if (nearBlack) opaqueBlackPixels += 1;
              if (isCornerRow && (i === 0 || i === rowBytes - 4) && !nearBlack) {
                cornersOpaqueBlack = false;
              }
            }
          }
        }
      } else {
        for (let i = 0; i < rowBytes; i += 1) {
          if (curr[i] !== 0) return false;
        }
      }
      const swap = prev;
      prev = curr;
      curr = swap;
    }
    if (allPureBlack) return true;
    if (
      checkAlphaLost &&
      cornersOpaqueBlack &&
      transparentPixels / totalPixels < 0.02 &&
      opaqueBlackPixels / totalPixels >= 0.8
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Index content-addressed media files (`<sha256[:12]>_<name>`) already saved in
 * `assets/media/` so captured assets still resolve offline even when a lazy load
 * arrived after `assets/manifest.json` was written.
 */
export function loadCapturedMediaByHash(slugDir?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!slugDir) return out;
  const mediaDir = path.join(slugDir, 'assets', 'media');
  if (!existsSync(mediaDir)) return out;
  try {
    for (const file of readdirSync(mediaDir)) {
      const m = /^([0-9a-f]{12})_/i.exec(file);
      if (m) out.set(m[1]!.toLowerCase(), file);
    }
  } catch {
    /* unreadable media dir must not block the builder */
  }
  return out;
}

/** Map absolute media URLs to captured local file names from the asset manifest. */
export function loadCapturedMedia(slugDir?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!slugDir) return out;
  const manifestPath = path.join(slugDir, 'assets', 'manifest.json');
  if (!existsSync(manifestPath)) return out;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      media?: Array<{ url?: string; path?: string }>;
    };
    for (const entry of manifest.media ?? []) {
      if (typeof entry.url !== 'string' || typeof entry.path !== 'string') continue;
      const base = path.basename(entry.path);
      out.set(entry.url, base);
      const withoutQuery = entry.url.split('?')[0];
      if (withoutQuery) out.set(withoutQuery, base);
    }
  } catch {
    /* corrupted manifest must not block the builder */
  }
  return out;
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
  // STAGE106: "kanvas" harus page-scale — bar header 1440x36 (stripe: aside gelap elem_0)
  // tidak boleh mendikte ground (membuat seluruh kandidat gelap POLARITY_INVERTED).
  // body/html selalu dihitung sebagai kanvas walau tinggi terekam pendek.
  const isPageCanvas = (el: CompactElement): boolean =>
    el.tag === 'body' || el.tag === 'html' ||
    (el.rect[2] >= viewportWidth * 0.9 && el.rect[3] >= 900 * 0.5);
  const docGround = (() => {
    // Utamakan html/body — id q0 (trace v3) atau elem_0 (trace elem-N):
    // urutan elemen trace dimulai dari shadow-DOM sehingga "yang lebar
    // pertama" bisa seksi gelap. STAGE106: tetap harus page-scale.
    const body = elements.find((el) =>
      (/^(q0(\.\d+)?|elem_0)$/.test(el.id) || (el.d === 0 && el.tag === 'body')) && el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg) && isPageCanvas(el));
    if (body?.style?.bg) return body.style.bg;
    return elements.find((el) =>
      el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg)
      && isPageCanvas(el))?.style?.bg ?? null;
  })();
  let ground: string | null = null;
  const bodyCanvas = elements.find((el) =>
    el.tag === 'body' && el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg));
  const hasWideOpaqueCanvas = elements.some((el) =>
    el.style?.bg && isColor(el.style.bg) && opaque(el.style.bg) && isPageCanvas(el));
  if (bodyCanvas) {
    // Kanvas body OPAK tercatat: keputusan = AREA TERBOBOT — wrapper/blok
    // besar bisa menutupi body (dua26: body #f8eee8 tertutup wrapper
    // #fffff1; COLLINS: seksi gelap besar). Loop memilih yang terlihat
    // dominan di beranda.
    for (const [candidate] of sortedBgs) {
      if (contrastRatio(candidate, ink) >= 2.5) {
        ground = candidate;
        break;
      }
    }
    if (!ground) ground = bodyCanvas.style!.bg ?? null;
  } else if (hasWideOpaqueCanvas) {
    // Tanpa kanvas body (transparan/tidak direkam): elemen selebar ≥90% opak
    // adalah kanvas efektif (nav putih howvideo — latar live putih).
    ground = docGround;
  } else {
    // Kanvas transparan = putih browser: tint blok berulang (blockquote
    // howvideo #bedcf2) bukan kanvas — tanpa guard ini halaman jadi biru.
    ground = '#ffffff';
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
  // M4 (skala tipografi ≥ 10×) dihitung dari RENTANG PENUH klaster. slice(0,10)
  // lama memotong klaster ekstrem pada trace padat — dua26: 12 klaster
  // [11.9 … 128] terpotong di 80 → 6.7 (false FAIL); rentang aslinya
  // 128/11.9 = 10.8 (PASS). typeScale tetap ≤10 entri tapi ekstrem
  // dipertahankan (8 pertama + 2 terakhir) karena fontRole/klaunp turunannya
  // membaca ujung skala.
  const typeScale =
    clusters.length > 10 ? [...clusters.slice(0, 8), ...clusters.slice(-2)] : clusters;
  const minScale = clusters[0] ?? 0;
  const maxScale = clusters[clusters.length - 1] ?? 0;
  const scaleRange = minScale > 0 ? round1(maxScale / minScale) : 1;

  const bodyMedian = median(fontSizes);
  const families = elements.map((element) => element.style?.ff).filter((family): family is string => Boolean(family));
  const displayFamilies = elements
    .filter((element) => (element.style?.fs ?? 0) >= bodyMedian * 1.6)
    .map((element) => element.style?.ff ?? dominantFontFamily)
    .filter(Boolean);

  // Fase 4.5 Tahap 2: bind the theme to the authentic family that was actually
  // captured (asset manifest) whenever CSS metadata is generic or missing.
  // STAGE114: pencocokan longgar hanya untuk kualifikasi gaya/bobot/format generik
  // (lihat familiesMatch) dan identik ternormalisasi selalu didahulukan —
  // "KTF Metro Blueline" tidak lagi jatuh ke "KTF Metro Roman".
  const canonicalize = (name: string): string => {
    if (!name) return '';
    const match = resolveCapturedFamily(name, capturedFamilies);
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

function normalizeCssColorValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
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
  return trimmed;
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
  const pinned =
    element.style?.pos !== 'fixed' &&
    element.style?.pos !== 'sticky' &&
    !fixedSubtreeIds?.has(element.id) &&
    !stickyIds?.has(element.id) &&
    !stickySubtreeIds?.has(element.id) &&
    (element.role === 'container' || element.role === 'card') &&
    states.filter((state) => state.p === 1).length >= 3;
  const hasWrapperMotion = states.some((state) => state.lm && (Math.abs(state.lm[0]) > 1 || Math.abs(state.lm[1]) > 1));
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
  const inertSticky = Boolean(inertStickyIds?.has(element.id));
  // `pinnedEmissionIds`: elemen yang toNode akan emisi `position:fixed` lewat
  // cabang p===1. Kunci CSS SUDAH memiliki posisi viewport-nya — trek
  // kompensasi `lm` di atasnya adalah penghitungan ganda (locomotive elem_7:
  // stage "fixed" membawa wrapper +5698px = maxScroll → ikut wrapper
  // tergeser sejauh scroll penuh, menghilang dari viewport).
  // STAGE108: pada driver transform-scroll, gerak lm (pembalik-scroll horizontal/vertikal
  // hasil translate shelf) adalah gerak NYATA elemen relatif panggung fixed — pancarkan sebagai
  // track pada elemen itu sendiri (progress dokumen 0..1), tanpa menimpa scale/transform lain
  // (GSAP menggabungkan property terpisah). Supresi fixed/sticky/pinned sengaja dilewati.
  if (hasWrapperMotion && !unreliableLmIds?.has(element.id) && (transformScroll || inertSticky || (!fixedSubtreeIds?.has(element.id) && !stickyIds?.has(element.id) && !pinnedEmissionIds?.has(element.id)))) {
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
function applySettledGeometryTracks(
  timeline: STDIRScrollTimeline | null,
  element: CompactElement,
  parent: CompactElement | undefined,
  samples: SettledGeometrySample[],
  totalScrollHeight: number,
  viewportHeight: number,
  overridden: boolean,
  staticTranslate: [number, number] | null = null,
  staticSubtractedByPose = false,
): STDIRScrollTimeline | null {
  if (samples.length < 2 || !parent || element.pin) return timeline;
  const referenceMax = Math.max(totalScrollHeight - viewportHeight, ...samples.map((sample) => sample.scrollY), 1);
  // Basis pivot: simpul yang inset-nya DIKUNCI ke pose settle memakai offset
  // lokal stop terakhir sebagai basis; simpul ber-inset rect s=0 memakai
  // rect(anak) − rect(induk) seperti semula.
  const locals: Array<{ progress: number; x: number; y: number }> = [];
  for (const sample of samples) {
    const box = sample.boxes[element.id];
    const parentBox = sample.boxes[parent.id];
    if (!box || !parentBox) continue;
    const expectedY = sample.progress * referenceMax;
    if (Math.abs(sample.scrollY - expectedY) > 8) continue;
    locals.push({
      progress: sample.progress,
      x: box.rendered[0] - parentBox.rendered[0],
      y: box.rendered[1] - parentBox.rendered[1],
    });
  }
  const last = locals[locals.length - 1];
  // STAGE112A: basis drift = pose STATIS simpul (apa yang dirender sebelum GSAP
  // menyentuhnya), bukan rect pasca-transform. Bila inset dikurangi translasi
  // awal matriks sendiri (arm pra-transform, default) maka pose statisnya
  // rect − translasi; GSAP menimpa translasi statis dengan nilai track, jadi
  // pivot = lokal − (rect − translasi) membuat render = lokal terukur.
  // Tanpa koreksi ini footer reveal (translateY −225 → 0) menerima drift +225
  // pada stop akhir — persis translasi yang sudah dibawa inset.
  // Untuk simpul yang inset-nya DIKUNCI pose settle: applySettledPose hanya
  // mengurangi translasi statis bila ia murni & konstan (`staticSubtractedByPose`).
  const subtractX = staticTranslate && (!overridden || staticSubtractedByPose) ? staticTranslate[0] : 0;
  const subtractY = staticTranslate && (!overridden || staticSubtractedByPose) ? staticTranslate[1] : 0;
  const baseX = (overridden && last ? last.x : element.rect[0] - parent.rect[0]) - subtractX;
  const baseY = (overridden && last ? last.y : element.rect[1] - parent.rect[1]) - subtractY;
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
  const capturedMedia = loadCapturedMedia(options.slugDir);
  const capturedMediaByHash = loadCapturedMediaByHash(options.slugDir);
  /**
   * Origin situs target — dipakai untuk (a) mencocokkan src root-relative
   * (`/_astro/x.webp`) terhadap kunci manifest absolut, dan (b) mengabsolutkan
   * media yang tak tertangkap. URL root-relative yang dibiarkan apa adanya
   * akan di-resolve ke origin SERVER DEMO → 404 → SPA-fallback text/html
   * (kelas bug "gambar jadi dokumen HTML" pada carousel mistral).
   */
  const siteOrigin = (() => {
    try {
      return new URL(trace.metadata.url ?? '').origin;
    } catch {
      return '';
    }
  })();
  const byId = new Map<string, CompactElement>();

  const layoutMode = options.layoutMode ?? 'measured';
  const viewportHeight = trace.metadata.viewport?.[1] ?? 900;
  // Konvensi `s` menentukan koreksi: trace bertanda 'maxScroll' (probe kini)
  // memakai progress runtime langsung → skala 1. Trace lama tanpa penanda
  // memakai fraksi totalScrollHeight → skala total/(total−viewport).
  const scrollScale = (() => {
    if (trace.metadata.scrollProgressMode === 'maxScroll') return 1;
    return trace.metadata.totalScrollHeight
      ? trace.metadata.totalScrollHeight / Math.max(1, trace.metadata.totalScrollHeight - viewportHeight)
      : 1;
  })();
  // Offset `lm` yang KONSTAN antar-state bukan gerak: itu koreksi posisi
  // terukur (rect snapshot prune vs posisi settle). Ia hanya dibakar ke layout
  // bila track translate pembalik-scroll-nya PASTI tidak diemit — yaitu di
  // dalam subtree fixed/sticky root (lihat buildTracks). Di luar itu ia tetap
  // direproduksi oleh track, agar tidak terpasang dua kali (drift 63,5px
  // hero COLLINS). Peta ini diisi setelah fixed/sticky diketahui; panggilan
  // designRect sebelum itu berperilaku lama.
  const bakedLm = new Map<string, [number, number]>();
  /** Koordinat dokumen elemen, termasuk koreksi `lm` yang dibakar (bila ada). */
  const designOrigin = (el: CompactElement): [number, number] => {
    const bake = bakedLm.get(el.id);
    return bake ? [el.rect[0] + bake[0], el.rect[1] + bake[1]] : [el.rect[0], el.rect[1]];
  };
  /** Rect "desain": posisi settle (delta lm terakhir) + ukuran maksimum antar-state. */
  const designRect = (el: CompactElement): [number, number, number, number] => {
    if (el.paint) {
      // Kotak jangkar = rect getBoundingClientRect (sumber kontrak layout).
      // Bila transform awal identik (tanpa skala) dan paint.size menyimpang
      // dari rect (>2px — snapshot prune di momen layout berbeda: font settle,
      // svg menyusut), rect yang benar (pudding elem_2 svg: rect 284×88 vs
      // paint 280×68,25 → layout strict −4px). Elemen BERPUTAR (diamond 45°):
      // rect = AABB rotasi — ukuran CSS dari paint tetap yang benar.
      const m0 = el.states[0]?.s === 0 ? parseMatrix2D(el.states[0]?.t ?? null) : null;
      const pm = parseMatrix2D(el.paint.transform ?? null);
      const nearIdentity = (m: ReturnType<typeof parseMatrix2D> | null): boolean =>
        !m || (Math.abs(m.b) <= 0.01 && Math.abs(m.c) <= 0.01 && Math.abs(m.a - 1) <= 0.02 && Math.abs(m.d - 1) <= 0.02);
      const identityScale = nearIdentity(m0) && nearIdentity(pm);
      const dw = Math.abs(el.paint.size[0] - el.rect[2]);
      const dh = Math.abs(el.paint.size[1] - el.rect[3]);
      if (identityScale && (dw > 2 || dh > 2)) return [...designOrigin(el), el.rect[2], el.rect[3]];
      return [...designOrigin(el), ...el.paint.size];
    }
    let maxW = el.rect[2];
    let maxH = el.rect[3];
    for (const state of el.states) {
      if (state.sz) {
        maxW = Math.max(maxW, state.sz[0]);
        maxH = Math.max(maxH, state.sz[1]);
      }
    }
    // Bila !el.paint dan state awal punya matriks skala murni (tanpa rotasi),
    // el.rect[2..3] dari getBoundingClientRect() sudah mengandung skala awal
    // tersebut. Kembalikan ke kotak pra-transform agar emisi visual.transform
    // / track scale tidak mengecilkan/membesarkan elemen dua kali (elem_196).
    const m0 = el.states[0]?.s === 0 ? parseMatrix2D(el.states[0]?.t ?? null) : null;
    if (m0 && Math.abs(m0.b) <= 0.01 && Math.abs(m0.c) <= 0.01) {
      const sx = Math.abs(m0.a);
      const sy = Math.abs(m0.d);
      if (sx > 0.02 && sy > 0.02 && (Math.abs(sx - 1) > 0.02 || Math.abs(sy - 1) > 0.02)) {
        maxW = Math.round(maxW / sx);
        maxH = Math.round(maxH / sy);
      }
    }
    // Posisi statis = rect AWAL + koreksi `lm` yang dibakar (bila track-nya
    // tidak diemit). Di luar itu, delta `lm` (gerak wrapper) sudah direproduksi
    // oleh track translate — menambahkannya di sini membuat offset saling
    // meniadakan (drift 63,5 px pada hero COLLINS, 12 diagnosis F1).
    return [...designOrigin(el), maxW, maxH];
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
    const dx = Math.round((rect[0] - parentRect[0] - (el.paint?.offset[0] ?? m0?.e ?? 0)) * 10000) / 10000;
    const dy = Math.round((rect[1] - parentRect[1] - (el.paint?.offset[1] ?? m0?.f ?? 0)) * 10000) / 10000;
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

  // STAGE104: media duplikat rect-identik (hover-swap) disembunyikan, bukan dihapus
  // (node harus tetap ada untuk kontrak layout evaluator — pola counterHiddenIds).
  const dupMediaHiddenIds = new Set<string>();

  // STAGE113: pasangan crossfade — dua media rect-identik (per sisi ±4px), parent
  // sama, MASING-MASING punya ≥1 state dengan opacity < 0.05 (hidden di sebagian
  // stop) dan ≥1 state terlihat (v=1). Keduanya dirender → gambar saling
  // menumpuk (terukur: shopify-winter2026 elem_438/439, 442/443, 449/450 di
  // rect 554×421/554×379; kartu "ACH payments for B2B" di stop 0.75). Aturan
  // STAGE104 di atas hanya menggabungkan media rect-identik TANPA state
  // (hover-swap), jadi pasangan ini lolos dan menumpuk. Kanonik = kemunculan
  // pertama per parent+rect; sisanya disembunyikan (opacity 0, node tetap ada).
  const crossfadePairHiddenIds = new Set<string>();
  {
    const MEDIA_TAGS = new Set(['img', 'video', 'picture']);
    const seenByParentRect = new Map<string, CompactElement[]>();
    for (const el of elements) {
      const tag = (el.tag ?? '').toLowerCase();
      if (!MEDIA_TAGS.has(tag)) continue;
      if (el.link) continue;
      if (!el.src && !el.shot && !el.poster && !(el.canvasFrames?.length)) continue;
      const states = el.states ?? [];
      if (states.length < 2) continue;
      const hasHidden = states.some((st) => (st.o ?? 1) < 0.05);
      const hasVisible = states.some((st) => st.v === 1);
      if (!hasHidden || !hasVisible) continue;
      const parentKey = el.p ?? '__root__';
      const rectKey = el.rect.map((v) => Math.round(v)).join(',');
      const prevs = seenByParentRect.get(`${parentKey}|${rectKey}`) ?? [];
      if (prevs.length > 0) crossfadePairHiddenIds.add(el.id); // kemunculan pertama jadi kanonik
      prevs.push(el);
      seenByParentRect.set(`${parentKey}|${rectKey}`, prevs);
    }
  }

  // STAGE104: coalescing media duplikat rect-identik — pasangan hover-swap
  // (dua <img> berbeda, rect sama, tanpa state) bila dirender bersama menumpuk
  // menjadi satu lapisan dan bisa menutupi teks (occlusion:1.00 ottoobjects
  // elem_79/80 menutupi kartu elem_81). Pertahankan media pertama menurut urutan
  // DOM; sisanya di-drop lewat pruneElements. Guard: hanya media murni (tanpa
  // teks/link, dengan src/shot/poster), rect sama per sisi ±4px, dan jumlah
  // canvasFrames/shots sama.
  {
    // Hanya img/video/picture — pasangan hover-swap berupa gambar. Canvas dengan
    // rect sama sengaja TIDAK digabung (bisa layer WebGL/fallback yang disengaja).
    // Alt text (`el.text` pada <img>) wajar ada dan TIDAK menghalangi coalescing.
    const MEDIA_TAGS = new Set(['img', 'video', 'picture']);
    // List per parent: bandingkan dengan SEMUA media sebelumnya (bukan hanya
    // yang pertama — pasangan duplikat bisa muncul setelah media lain).
    const seenByParent = new Map<string, CompactElement[]>();
    const dupMediaDropped = new Set<string>();
    // STAGE114: duplikat SAH bila EKUIVALEN per sampel. Hover-swap = dua media
    // pada slot yang sama tanpa perbedaan paint lintas scroll. Tumpukan reveal
    // (deck slide floema elem_29/49/59/69/80: rect [0,810,1440,1089] identik,
    // satu induk) justru BERBEDA pada sampel yang sama — `clip-path` tiap slide
    // berbeda pada `s` yang sama — dan digambar BERSAMAAN (slide aktif penuh +
    // slide berikutnya terungkap dari bawah). Menggabungkannya menyembunyikan
    // 4/5 slide (terukur: visual 0.25 0,7426 → 0,958 bila slide dipulihkan).
    // Bukti POSITIF diperlukan: hanya sampel bersama dengan paint (v, o, clip)
    // berbeda yang membatalkan coalescing; pasangan tanpa state atau tanpa
    // sampel bersama tetap duplikat (perilaku STAGE104 lama, ottoobjects 79/80).
    for (const el of elements) {
      const tag = (el.tag ?? '').toLowerCase();
      if (!MEDIA_TAGS.has(tag)) continue;
      if (el.link) continue;
      if (!el.src && !el.shot && !el.poster && !(el.canvasFrames?.length) && !(el.shots?.length)) continue;
      const parentKey = el.p ?? '__root__';
      const prevs = seenByParent.get(parentKey) ?? [];
      let dup = false;
      for (const prev of prevs) {
        // rect sama PER SISI ±4px (bukan jumlah — beda 10px di satu sisi bukan duplikat)
        const sameRect =
          Math.abs(prev.rect[0] - el.rect[0]) <= 4 &&
          Math.abs(prev.rect[1] - el.rect[1]) <= 4 &&
          Math.abs(prev.rect[2] - el.rect[2]) <= 4 &&
          Math.abs(prev.rect[3] - el.rect[3]) <= 4;
        const sameFrames =
          (prev.canvasFrames?.length ?? 0) === (el.canvasFrames?.length ?? 0) &&
          (prev.shots?.length ?? 0) === (el.shots?.length ?? 0);
        if (sameRect && sameFrames && !mediaDivergesPerSample(prev, el)) { dup = true; break; }
      }
      if (dup) dupMediaDropped.add(el.id); // pertahankan kemunculan pertama sebagai kanonik
      prevs.push(el);
      seenByParent.set(parentKey, prevs);
    }
    // Jangan pruneElements (node dihapus → layout:elem_N MISSING di evaluator).
    // Sembunyikan saja seperti counterHiddenIds: node tetap ada di DOM (kontrak
    // layout terpenuhi), tapi tidak menggambar (opacity 0 → dikecualikan check
    // occlusion yang mengabaikan opacity <= 0.45).
    for (const id of dupMediaDropped) dupMediaHiddenIds.add(id);
  }

  // Elemen FIXED (navbar/kepala halaman): states `lm[1]` berbanding lurus
  // dengan posisi scroll (elemen viewport-stabil tercatat "bergerak" dalam
  // koordinat halaman) tanpa transform sendiri. Simulasi lama — track
  // translateY pembalik-scroll — salah arsitektur di mode measured (parent
  // absolut → pembalikan menumpuk: logo meluncur 2,9× kecepatan scroll).
  // Kini: position:fixed CSS native, track lm dibuang untuk seluruh subtree.
  // STAGE88: keluar dari shadow-mode — bila sensor sudah merekam containing-block
  // (`observability.containingBlock === 'explicit'`) dan pemanggil tidak
  // meminta opt-out `'strict'`, aktifkan klasifikasi `cb`-aware (Invarian I3):
  //   - `pos === 'fixed'` + `cb` ada → menempel leluhur ber-transform, BUKAN viewport!
  //   - `pos === 'fixed'` + `!cb` + tanpa `ps` switch + tanpa `pfc` kontradiktif
  //     → viewport-fixed meski ber-animasi transform (`fixed + slide-in`).
  // Trace lama tanpa `containingBlock: 'explicit'` tetap 100% jalur legacy (nol delta).
  const cbRecorded = trace.metadata?.observability?.containingBlock === 'explicit';
  const cbAwareActive =
    options.fixedGuard === 'cb-aware' ||
    (cbRecorded && options.fixedGuard === undefined);
  const hasNonViewportFixedCb = (el: CompactElement): boolean =>
    el.style?.pos === 'fixed' && Boolean(el.cb);

  const isFixedElement = (el: CompactElement): boolean => {
    // Invarian I3: elemen fixed di dalam leluhur ber-transform/filter/contain
    // tidak pernah menjadi viewport-fixed.
    if (hasNonViewportFixedCb(el)) return false;
    const sts = el.states;
    if (cbAwareActive) {
      if (el.style?.pos === 'fixed' && !el.cb) {
        const switchedPos = sts.some((st) => st.ps !== undefined && st.ps !== 'fixed');
        const contradicted = (el.pfc?.length ?? 0) > 0;
        if (!switchedPos && !contradicted) {
          if ((el.pvc?.length ?? 0) > 0) return true;
          const pvo = el.pvo ?? [];
          if (pvo.length > 0 && pvo.every((span) => span[3] - span[2] <= 2)) return true;
          const withLm = sts.filter((st) => st.lm && st.y !== undefined);
          if (withLm.length >= 2) {
            const dy = (withLm[withLm.length - 1]!.y ?? 0) - (withLm[0]!.y ?? 0);
            const dlm = (withLm[withLm.length - 1]!.lm?.[1] ?? 0) - (withLm[0]!.lm?.[1] ?? 0);
            if (dy >= 200 && dlm > 0 && dlm / dy > 0.5) return true;
          }
          // Jika halaman memang pendek/sparse tetapi `pos='fixed'` murni tanpa cb & tanpa pfc:
          if (sts.length >= 2 && sts.every((st) => st.p === 1)) return true;
        }
      }
      // Elemen non-fixed pada trace cb-recorded tetap tunduk pada guard ketat
      // (kecuali bukti pvo/pvc di jalur evidenceFixedIds di bawah).
      if (el.style?.pos && el.style.pos !== 'fixed') return false;
    }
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
  // STAGE108: driver transform-scroll (halaman 100vh yang di-scroll via translate elemen).
  // Panggung full-viewport (elem yang menutupi ≥90% lebar & ≥80% tinggi viewport) harus di-pin
  // fixed agar tidak hanyut saat window di-scroll; root tetap minHeight=totalScrollHeight.
  const isTransformScroll = trace.metadata.scrollDriver?.driver === 'transform';
  const transformStageIds = new Set<string>();
  if (isTransformScroll) {
    const vwT = trace.metadata.viewport?.[0] ?? 1440;
    const vhT = trace.metadata.viewport?.[1] ?? 900;
    for (const el of elements) {
      // Panggung 100vh: selebar viewport DAN tingginya ≈ viewport (0.8–1.2×vh) — elemen
      // setinggi dokumen (body pembawa spacer scroll) bukan panggung dan tidak boleh di-pin.
      if (el.rect[2] >= vwT * 0.9 && el.rect[3] >= vhT * 0.8 && el.rect[3] <= vhT * 1.2) transformStageIds.add(el.id);
    }
    // Pin HANYA elemen terluar. Setiap position:fixed membentuk stacking context yang
    // MENGISOLASI mix-blend-mode descendant dari latar yang dilukis di luar konteks itu
    // (dixonbaxi: h1 "Ask us anything." = teks terang + blend difference terhadap latar
    // <main>; saat main dan div panggung di-pin terpisah, h1 hanya me-blend latar transparan
    // induknya → teks putih di atas latar terang = hilang). Satu konteks terluar memuat
    // latar + teks, dan seluruh isi panggung tetap terkunci viewport lewat leluhur itu.
    for (const id of [...transformStageIds]) {
      let cursor = byId.get(id)?.p;
      while (cursor) {
        if (transformStageIds.has(cursor)) {
          transformStageIds.delete(id);
          break;
        }
        cursor = byId.get(cursor)?.p;
      }
    }
  }
  // Bukti jangkar (pvo/pvc): elemen yang viewportY-nya TERVERIFIKASI stabil
  // melintasi ≥60% rentang scroll adalah fixed — meski klaim CSS-nya tak
  // terlihat (mis. anak leluhur fixed yang tak lolos prune: tombol Menu,
  // dialog cookie). Tanpa jalur ini mereka diemit absolute dan ikut hanyut.
  const evidenceFixedIds = new Set<string>();
  const evidenceFixedY = new Map<string, number>();
  const fixedHideIds = new Set<string>();
  // Anak leluhur terkunci (mis. konten nav fixed) yang menyembunyikan diri
  // dengan translasi lokal: tetap absolute di dalam leluhur, hanya butuh
  // track translateY (bukan posisi fixed).
  const childHideIds = new Set<string>();
  {
    const maxScroll = Math.max(0, trace.metadata.totalScrollHeight - (trace.metadata.viewport?.[1] ?? 900));
    if (maxScroll > 0) {
      for (const el of elements) {
        if (fixedRootIds.has(el.id)) continue;
        if (hasNonViewportFixedCb(el)) continue;
        const spans = el.pvo && el.pvo.length > 0 ? el.pvo : el.pvc ?? [];
        if (spans.length > 0) {
          const covered = spans.reduce((sum, span) => sum + Math.max(0, span[1] - span[0]), 0);
          // Tuple = [scrollStart, scrollEnd, anchorYMin, anchorYMax]: kunci
          // sejati butuh ENVELOPE sempit (yMax−yMin ≤ 2), bukan sekadar
          // cover ≥ 0,6 — figur fixture punya interval panjang ber-envelope
          // lebar (−512..735) dan sempat salah dipromosikan fixed.
          const narrow = spans.every((span) => span[3] - span[2] <= 2);
          if (narrow && covered / maxScroll >= 0.6) {
            const ys = spans.map((span) => span[2]);
            if (Math.max(...ys) - Math.min(...ys) <= 2) {
              evidenceFixedIds.add(el.id);
              evidenceFixedY.set(el.id, ys[0] ?? 0);
              continue;
            }
          }
        }
        // Jalur states: viewportY konstan pada ≥60% sampel juga berarti
        // terkunci — pvo mensyaratkan elemen TERLIHAT, jadi elemen terkunci
        // di luar viewport (menu tertutup di y=-259, logo di y=-48) tak
        // pernah terverifikasi padahal trajektorinya membuktikan lock.
        const ys = (el.states ?? [])
          .map((st) => st.y)
          .filter((y): y is number => typeof y === 'number');
        // Tanpa states & tanpa induk: elemen di atas origin dokumen (y<0)
        // adalah overlay terkunci (menu tertutup) — rect-nya sudah posisi
        // viewport, dan clamp top-0 akan menampakkan isi menu di hero.
        const tagName = (el.tag ?? '').toLowerCase();
        const isStructural =
          tagName === 'section' || tagName === 'main' || tagName === 'article' ||
          tagName === 'header' || tagName === 'footer' || tagName === 'video' || tagName === 'canvas';
        if (!el.p && !isStructural && ys.length === 0 && el.rect[1] < -8) {
          evidenceFixedIds.add(el.id);
          evidenceFixedY.set(el.id, el.rect[1]);
          continue;
        }
        if (ys.length < 8) continue;
        const buckets = new Map<number, number>();
        for (const y of ys) {
          const key = Math.round(y / 2) * 2;
          buckets.set(key, (buckets.get(key) ?? 0) + 1);
        }
        let bestKey = 0;
        let bestCount = 0;
        for (const [key, count] of buckets) {
          if (count > bestCount) {
            bestCount = count;
            bestKey = key;
          }
        }
        if (bestCount / ys.length >= 0.6) {
          const viewportH = trace.metadata.viewport?.[1] ?? 900;
          const lockedOutside = bestKey + el.rect[3] < 4 || bestKey > viewportH - 4;
          const lockedFromStart = bestCount === ys.length;
          evidenceFixedIds.add(el.id);
          if (lockedOutside && !lockedFromStart) {
            // Pola nav-hide: mulai di posisi dokumen (terlihat), lalu terkunci
            // DI LUAR viewport. Fixed pada posisi awal + track translateY
            // menutup jurangnya (sticky native mati di wrapper harness yang
            // ber-overflow-hidden, dan fixed di level kunci menghilangkan
            // keadaan awal yang benar).
            fixedHideIds.add(el.id);
            evidenceFixedY.set(el.id, el.rect[1]);
          } else {
            evidenceFixedY.set(el.id, bestKey);
          }
          continue;
        }
      }
      for (const id of evidenceFixedIds) fixedRootIds.add(id);
    }
  }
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
  // Sinkronkan: keturunan yang gugur dari root-only tidak boleh diemit fixed.
  for (const id of [...evidenceFixedIds]) {
    if (!fixedRootIds.has(id)) evidenceFixedIds.delete(id);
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
  // STAGE114: akar sticky natif (bukti CSS + fase kunci terverifikasi) yang juga
  // membawa transform non-translasi sendiri — residual `lm` seluruh subtree-nya
  // adalah artefak skala (lihat `unreliableLmIds`).
  const nativeScaledStickyRoots: string[] = [];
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
      // STAGE103: invarian containing-block top — kotak CSS sticky tidak pernah bisa
      // berada di atas tepi atas containing block-nya sendiri pada s=0 (spesifikasi
      // CSS). Bila el.rect[1] < parentEl.rect[1] - 4, el BUKAN sticky murni di dalam
      // parent (kasus ottoobjects: anak elem_76/93..97 di rect[1]=121..381 dengan
      // parent di 1089px terdorong turun +1088.5px saat dipromosikan).
      if (parentEl && el.rect[1] < parentEl.rect[1] - 4) continue;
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
    // Pola nav-hide: fase flow singkat lalu ekor terkunci panjang dengan
    // viewportY konstan. Detektor utama mensyaratkan lockSpan/total ≥ 0,3 —
    // pada data nyata viewportY saat kunci itu KONSTAN (lockSpan ≈ 0), jadi
    // pola paling umum di web lolos. Di sini `top` = level kunci langsung
    // (viewportY konstan), bukan med stickyVy.
    for (const el of elements) {
      if (stickyInfo.has(el.id)) continue;
      if (fixedHideIds.has(el.id)) continue;
      if (fixedRootIds.has(el.id) && !evidenceFixedIds.has(el.id)) continue;
      if (el.states.some((st) => st.t || st.ax)) continue;
      const parentEl = el.p ? byId.get(el.p) : undefined;
      if (parentEl && INLINE_TAGS.has(parentEl.tag)) continue;
      // STAGE103: invarian containing-block top — kotak CSS sticky tidak pernah bisa
      // berada di atas tepi atas containing block-nya sendiri pada s=0 (spesifikasi
      // CSS). Bila el.rect[1] < parentEl.rect[1] - 4, el BUKAN sticky murni di dalam
      // parent (kasus ottoobjects: anak elem_76/93..97 di rect[1]=121..381 dengan
      // parent di 1089px terdorong turun +1088.5px saat dipromosikan).
      if (parentEl && el.rect[1] < parentEl.rect[1] - 4) continue;
      let inherited = false;
      let cursor: string | undefined = el.p;
      while (cursor) {
        const anc = byId.get(cursor);
        if (!anc) break;
        if (stickyInfo.has(cursor) || anc.states.some((st) => st.t || st.ax) || (fixedRootIds.has(cursor) && !evidenceFixedIds.has(cursor))) {
          inherited = true;
          break;
        }
        cursor = anc.p;
      }
      if (inherited) continue;
      const ys = el.states.map((st) => st.y).filter((y): y is number => typeof y === 'number');
      if (ys.length < 8) continue;
      const buckets = new Map<number, number>();
      for (const y of ys) {
        const key = Math.round(y);
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
      let lockY = 0;
      let lockCount = 0;
      for (const [key, count] of buckets) {
        if (count > lockCount) {
          lockCount = count;
          lockY = key;
        }
      }
      if (lockCount / ys.length < 0.5) continue;
      // Harus ada fase flow (bergerak): terkunci-dari-awal = domain fixed.
      if (!ys.some((y) => Math.abs(y - lockY) > 8)) continue;
      stickyInfo.set(el.id, { top: lockY });
    }

    // STAGE114 — bukti sticky NATIF. Detektor trajektori di atas sengaja menolak
    // elemen yang membawa transform sendiri dan mensyaratkan ≥50 state; keduanya
    // bukan alasan mengabaikan klaim CSS `position: sticky` dari sensor ketika
    // fase kunci TERVERIFIKASI (`pin`). Terukur di sondaven elem_30 (panggung hero
    // 1408×900 di induk 3600 px, scale 1→0.3 sambil menempel): tak
    // terdeteksi → keturunannya (elem_31/39/45/48/50) di-pin GSAP masing-masing
    // di dalam wrapper ber-transform → origin containing-block dihitung dua kali
    // (layout elem_46 +112/+610, elem_49 +1400/+1856, elem_51/52/34 +16).
    // Syarat: induk ter-retensi harus plausibel containing block sejati — ruang
    // sticky (tinggi induk − offset statis − tinggi elemen) ≈ rentang kunci
    // terukur; induk body yang terlalu tinggi (intermediat ter-prune) ditolak.
    const maxScrollPx = Math.max(1, (trace.metadata.totalScrollHeight ?? 0) - (trace.metadata.viewport?.[1] ?? 900));
    const coarseStepPx = trace.metadata.denseAdaptive?.coarseStepPx ?? 100;
    for (const el of elements) {
      if (el.style?.pos !== 'sticky') continue;
      if (stickyInfo.has(el.id) || fixedRootIds.has(el.id)) continue;
      if (el.rect[2] <= 0 || el.rect[3] <= 0) continue;
      const parentEl = el.p ? byId.get(el.p) : undefined;
      if (!parentEl || INLINE_TAGS.has(parentEl.tag)) continue;
      if (el.rect[1] < parentEl.rect[1] - 4) continue;
      const siblings = childrenOf.get(el.p!) ?? [];
      const [y0, y1] = [el.rect[1], el.rect[1] + el.rect[3]];
      const rowSibling = siblings.some((sib) => {
        if (sib.id === el.id) return false;
        const [a, b] = [sib.rect[1], sib.rect[1] + sib.rect[3]];
        const overlap = Math.min(y1, b) - Math.max(y0, a);
        if (overlap < Math.min(el.rect[3], sib.rect[3]) * 0.5) return false;
        return Math.abs(sib.rect[0] - el.rect[0]) > 10;
      });
      if (rowSibling) continue;
      let inherited = false;
      for (let cursor = el.p; cursor; cursor = byId.get(cursor)?.p) {
        const anc = byId.get(cursor);
        if (!anc) break;
        if (stickyInfo.has(cursor) || fixedRootIds.has(cursor) || anc.states.some((st) => st.t || st.ax)) { inherited = true; break; }
      }
      if (inherited) continue;
      const evidence = nativeStickyEvidence(el, parentEl, { maxScrollPx, coarseStepPx });
      if (!evidence) continue;
      stickyInfo.set(el.id, { top: evidence.top });
      if (el.states.some((st) => st.t || st.ax)) nativeScaledStickyRoots.push(el.id);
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
        const raw = Math.round(rect[1] - (parentDocY + cursor));
        // Tumpang-tindih saudara (varian duplikat di posisi sama): kursor
        // menghasilkan mt negatif — jatuh kembali ke posisi dokumen sendiri.
        const mt = raw < 0 ? Math.round(rect[1] - parentDocY) : raw;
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
  const stickySubtreeIds = new Set<string>();
  if (stickyInfo.size > 0) {
    const markStickyDescendants = (id: string): void => {
      stickySubtreeIds.add(id);
      for (const kid of childrenOf.get(id) ?? []) markStickyDescendants(kid.id);
    };
    for (const id of stickyInfo.keys()) markStickyDescendants(id);
  }

  // ── Sticky yang INERT di dalam panggung fixed ────────────────────────────
  // `position: sticky` menempel ke scroll container terdekat. Leluhur
  // `position: fixed` bukan scroll container yang bergerak bersama dokumen,
  // jadi sticky di dalamnya TIDAK PERNAH menempel: elemen tinggal di posisi
  // statis lalu lolos dari layar. two26 (body fixed + overflow hidden):
  // "A BIT ABOUT US" diemisikan `sticky top-[164px]`, tetap di y=1507 dan
  // melar setinggi induk (10.696px), sehingga stop 0.25 menampilkan hero,
  // bukan bagian about. Fallback: jangan emit sticky — pegang lewat track
  // `lm` terukur (lihat buildTracks) yang memang menahan elemen di viewport.
  const stickyInertIds = new Set<string>();
  for (const id of stickyInfo.keys()) {
    let ancestor = byId.get(id)?.p;
    while (ancestor) {
      if (fixedRootIds.has(ancestor)) { stickyInertIds.add(id); break; }
      ancestor = byId.get(ancestor)?.p;
    }
  }

  // STAGE114: residual `lm` keturunan panggung sticky natif BER-SCALE bukan gerak.
  // Sensor mengukur `lm` = offset lokal (anak − induk) dikurangi offset lokal s=0,
  // tanpa menormalkan skala leluhur; saat panggung menskala setelah s=0, setiap
  // keturunan tampak "bergeser" sebesar perubahan offset-lokal akibat skala
  // (terukur: sondaven elem_50 lm=(−704,−450) = −origin panggung 1408×900;
  // elem_39 lm.y=−427 = 610×0,3−610). Track wrapper dari residual itu melontarkan
  // isi hero ratusan px di zona transisi. Kekakuan kandidat datang dari
  // `position: sticky` natif + track scale akar, jadi residual subtree dibuang.
  const unreliableLmIds = new Set<string>();
  for (const rootId of nativeScaledStickyRoots) {
    if (stickyInertIds.has(rootId)) continue;
    const markUnreliable = (id: string): void => {
      for (const kid of childrenOf.get(id) ?? []) {
        unreliableLmIds.add(kid.id);
        markUnreliable(kid.id);
      }
    };
    markUnreliable(rootId);
  }

  // ── Koreksi `lm` KONSTAN yang track-nya pasti dibuang ────────────────────
  // buildTracks men-suppress track wrapper untuk seluruh isi subtree fixed dan
  // untuk root sticky. Bila `lm` konstan (bukan gerak), posisi terukurnya hilang
  // tanpa jejak: pada situs dengan `body { position: fixed }` + scroller
  // internal, itu berarti SELURUH dokumen kehilangan offset — kartu two26
  // bergeser (−164, 0) dan judul klien turun +320px, lalu tertimbun gambar
  // (oklusi palsu). Delta konstan dibakar ke layout dengan predikat yang sama
  // persis dengan predikat suppression, agar tidak pernah terpasang dua kali.
  for (const el of elements) {
    if (!fixedSubtreeIds.has(el.id) && !stickyInfo.has(el.id)) continue;
    // Sticky inert memakai track `lm`, bukan layout: jangan dibakar dua kali.
    if (stickyInertIds.has(el.id)) continue;
    const withLm = el.states.filter((state) => state.lm);
    // Satu state ber-`lm` tidak membuktikan apa pun: pada `main` di situs
    // scroll-container, satu-satunya lm adalah offset scroll penuh (−12203) —
    // membakarnya memindahkan seluruh halaman. Konstanta harus DIBUKTIKAN oleh
    // ≥2 state yang sepakat.
    if (withLm.length < 2) continue;
    const xs = withLm.map((state) => state.lm![0]);
    const ys = withLm.map((state) => state.lm![1]);
    if (Math.max(...xs) - Math.min(...xs) > 1) continue;
    if (Math.max(...ys) - Math.min(...ys) > 1) continue;
    if (Math.abs(xs[0]!) < 0.5 && Math.abs(ys[0]!) < 0.5) continue;
    bakedLm.set(el.id, [xs[0]!, ys[0]!]);
  }

  // Anak dari leluhur terkunci yang "kabur ke atas" (konten nav yang
  // menyembunyikan diri saat scroll): trajektori y turun dari terlihat ke
  // luar viewport TANPA gerak flow (leluhurnya fixed) → butuh track hide.
  {
    const viewportH = trace.metadata.viewport?.[1] ?? 900;
    for (const el of elements) {
      if (fixedRootIds.has(el.id) || fixedHideIds.has(el.id) || stickyInfo.has(el.id) || stickySubtreeIds.has(el.id)) continue;
      const sts = (el.states ?? []).filter((st) => typeof st.y === 'number');
      if (sts.length < 2) continue;
      const firstY = sts[0]!.y ?? 0;
      const lastY = sts[sts.length - 1]!.y ?? 0;
      if (lastY >= firstY - 8) continue;
      if (firstY + el.rect[3] < 4) continue;
      if (lastY + el.rect[3] > 4) continue;
      let pinnedAncestor = false;
      let cursor: string | undefined = el.p;
      while (cursor) {
        if (fixedRootIds.has(cursor) || evidenceFixedIds.has(cursor)) {
          pinnedAncestor = true;
          break;
        }
        cursor = byId.get(cursor)?.p;
      }
      if (!pinnedAncestor) continue;
      // Gerak harus berupa hide lokal, bukan keluar-viewport alami: y akhir
      // tetap di atas viewport walau dokumen terus bergulir.
      if (lastY > viewportH * 0.5) continue;
      // ...dan gerak itu harus LOKAL terhadap induk yang dipertahankan.
      // Tanpa syarat ini, elemen yang hanya ikut scroll (mis. kartu marquee
      // two26: y 5473 → −727 tepat sebesar offset dokumen, `lm` nol) dianggap
      // "kabur ke atas" lalu diberi track translateY sebesar −offset penuh —
      // kartu terlempar dua kali lipat dan stop 0.5 kosong. `lm` adalah
      // residual terukur terhadap induk; nol berarti tidak ada hide.
      if (!sts.some((st) => Math.abs(st.lm?.[1] ?? 0) > 4)) continue;
      childHideIds.add(el.id);
    }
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
  // STAGE112B: akar kandidat = warna KANVAS terukur (bukan "ground" tema, yang
  // adalah latar seksi dominan). Gutter scrollbar klasik (layout 1425 vs
  // viewport 1440) menampakkan akar: polpharmabiologics stop 0.25 kehilangan
  // kanal edge (0,84) hanya karena strip `#005453` 15px di tepi kanan.
  if (trace.metadata.canvasBackground) theme.colors.canvas = trace.metadata.canvasBackground;
  const canonicalFamily = (family: string): string => {
    if (!family) return theme.typography.bodyFamily;
    // STAGE114: identik ternormalisasi menang atas kecocokan longgar (urutan
    // peringkat byte tidak boleh melompatkan sub-keluarga: "Commit Mono Website"
    // → "Inter Website", "NeueMontreal-Regular" → "NeueMontreal-Bold").
    return resolveCapturedFamily(family, capturedFamilies) ?? family;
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

  const INLINE_EMPHASIS_TAGS = new Set(['em', 'strong', 'i', 'b', 'u', 's', 'span', 'a', 'sup', 'sub', 'mark', 'small']);
  // Anak digit di dalam kotak snapshot counter: TETAP diemit (evaluator
  // memeriksa keberadaan simpul — menghapusnya = MISSING_SEMANTIC_NODE)
  // tetapi dibuat transparan agar tidak menggambar ganda di atas snapshot.
  const counterHiddenIds = new Set<string>();
  // STAGE97: kontainer denseRaster yang berhasil mengikat raster `shot`-nya
  // (file benar ada di disk) — seluruh descendant parsial di bawahnya
  // di-suppress agar tidak double-paint di atas raster. Bila `shot` gagal
  // direkam/hilang di disk → fallback jujur: perilaku DOM lama (child tetap
  // dirender normal, tidak ada yang hilang).
  const denseBoundIds = new Set<string>();
  for (const el of elements) {
    if (!el.denseRaster || !el.shot || el.src) continue;
    if (options.slugDir && !existsSync(path.resolve(options.slugDir, el.shot))) continue;
    denseBoundIds.add(el.id);
  }
  const denseHiddenIds = new Set<string>();
  const markDenseDescendants = (id: string): void => {
    for (const kid of childrenOf.get(id) ?? []) {
      denseHiddenIds.add(kid.id);
      markDenseDescendants(kid.id);
    }
  };
  for (const id of denseBoundIds) markDenseDescendants(id);
  // STAGE112B: sub-pohon TERSEMBUNYI GAYA sepanjang sweep (`hid` = visibility
  // hidden / display:none pada semua sampel: konten hover-only, varian
  // tersembunyi). Sebelumnya kandidat merendernya tampak (opacity 1) — stack
  // thumbnail hover garonzi1925 terlihat di semua stop padahal referensi
  // tidak pernah memampakannya. Sembunyikan HANYA bila tidak ada turunan yang
  // pernah terlihat (v=1 di state mana pun): pola leluhur `visibility:hidden`
  // dengan anak yang menimpa `visibility:visible` tidak disentuh.
  const styleHiddenIds = new Set<string>();
  {
    const subtreeEverVisible = (id: string): boolean => {
      const el = byId.get(id);
      if (!el) return false;
      if (el.states.some((st) => st.v === 1)) return true;
      return (childrenOf.get(id) ?? []).some((kid) => subtreeEverVisible(kid.id));
    };
    const everVisible = elements.filter((el) => el.states.some((st) => st.v === 1));
    // Kembar terlihat pada rect yang sama (±4px per sisi) yang BUKAN leluhur:
    // proxy `visibility:hidden` (data-ghost-image / tekstur) adalah stand-in
    // yang kandidat butuhkan bila snapshot WebGL-nya tak terpakai — jangan
    // sembunyikan. Leluhur ber-rect sama hanya pembungkus transparan (item
    // galeri `div.media` di atas <img> tersembunyi) — bukan kembar.
    const hasVisibleRectTwin = (el: CompactElement): boolean => {
      const ancestors = new Set<string>();
      for (let cursor = el.p; cursor; cursor = byId.get(cursor)?.p) ancestors.add(cursor);
      return everVisible.some((o) =>
        !ancestors.has(o.id) &&
        Math.abs(o.rect[0] - el.rect[0]) <= 4 && Math.abs(o.rect[1] - el.rect[1]) <= 4 &&
        Math.abs(o.rect[2] - el.rect[2]) <= 4 && Math.abs(o.rect[3] - el.rect[3]) <= 4);
    };
    for (const el of elements) {
      if (el.hid !== 1) continue;
      // STAGE115: `<canvas>` tersembunyi sepanjang halaman (`hid: 1`) BUKAN proxy
      // tekstur `<img>` untuk WebGL — jangan dikecualikan hanya karena berbagi
      // kotak 100vw×100vh dengan `<main>`/`<section>` terlihat.
      if (subtreeEverVisible(el.id) || (el.tag !== 'canvas' && hasVisibleRectTwin(el))) continue;
      styleHiddenIds.add(el.id);
    }
  }
  const subtreeHasCanvas = (el: CompactElement): boolean =>
    (el.tag ?? '').toLowerCase() === 'canvas' ||
    (childrenOf.get(el.id) ?? []).some(subtreeHasCanvas);
  const subtreeHasForegroundSemantics = (el: CompactElement): boolean =>
    Boolean((el.text ?? '').trim()) ||
    Boolean(el.link) ||
    el.role === 'button' ||
    el.role === 'heading' ||
    el.role === 'typography' ||
    (childrenOf.get(el.id) ?? []).some(subtreeHasForegroundSemantics);
  const isBackgroundFixedCanvasEl = (el: CompactElement): boolean => {
    // STAGE104: canvas full-viewport dengan pointer-events:none adalah latar
    // (by definition tidak bisa di-interaksi) — walau trace tidak merekam state
    // pin (states kosong pada canvas hero), ia harus diklasifikasikan background
    // agar tidak menutupi teks (occlusion:1.00 ottoobjects elem_109, zi=5, pe=none).
    const fullViewport = el.rect[2] >= frameWidth * 0.8 && el.rect[3] >= frameHeight * 0.8;
    const pinned =
      el.style?.pos === 'fixed' ||
      (el.states.length > 0 && el.states.every((s) => s.p === 1)) ||
      evidenceFixedIds.has(el.id) ||
      (fullViewport && el.style?.pe === 'none');
    if (!pinned) return false;
    return (
      el.rect[2] >= frameWidth * 0.8 &&
      el.rect[3] >= frameHeight * 0.8 &&
      !subtreeHasForegroundSemantics(el) &&
      (el.style?.zi === undefined ||
        el.style.zi <= 0 ||
        (subtreeHasCanvas(el) && el.style?.pe === 'none' && el.style.zi < 10)) &&
      (subtreeHasCanvas(el) || el.style?.zi !== undefined || el.style?.pe === 'none')
    );
  };
  const hasBackgroundFixedCanvas = elements.some(isBackgroundFixedCanvasEl);
  // Host split-text yang salinan teksnya dibuang karena tersusun penuh oleh
  // anak-anaknya (provenance, lihat composedByChildren di toNode).
  const duplicateTextSuppressed: string[] = [];
  // Host glyph inline: huruf statis terbukti satu baris → dialirkan inline.
  const inlineGlyphHosts: string[] = [];
  // Host yang segmen inline-nya DISINTESIS dari bukti penanda (emoji ikon-font)
  // — tanpa kanal sensor `inline` (locomotive elem_186).
  const synthesizedSegmentHosts: string[] = [];
  const toNode = (element: CompactElement, depth: number): STDIRNode => {
    // Anak inline yang teksnya ada DI TENGAH induk ("Kiln & Co."): anak tetap
    // menjadi simpul sendiri (gaya aksennya utuh), dan penggal teks SETELAH
    // anak disintesis menjadi node "tail" dari rect text-run TERUKUR — tanpa
    // ini teks ekor induk ("Co.") tumpang tindih dengan anak absolut.
    // Anak di EKOR induk sudah benar apa adanya (hero "yang diingat").
    const parentText = (element.text ?? '').trim();
    const runs = element.runs ?? [];
    const syntheticTails: CompactElement[] = [];
    const childElements = (childrenOf.get(element.id) ?? []).filter((child) => {
      if (element.inline) return true;
      const childText = (child.text ?? '').trim();
      if (!childText || !INLINE_EMPHASIS_TAGS.has((child.tag ?? '').toLowerCase())) return true;
      if (!parentText.includes(childText) || parentText.endsWith(childText)) return true;
      const childRight = child.rect[0] + child.rect[2];
      for (const run of runs) {
        const runText = run.t.trim();
        if (!runText || !parentText.includes(runText)) continue;
        if (run.x < childRight - 2) continue; // hanya penggal SETELAH anak
        const runStyle = styleForTextRun(element.style);
        syntheticTails.push({
          id: `${element.id}__tail${syntheticTails.length}`,
          tag: 'span',
          role: 'typography',
          text: runText,
          rect: [run.x, run.y, run.w, run.h],
          p: element.id,
          states: [],
          ...(runStyle ? { style: runStyle } : {}),
        });
      }
      return true;
    });
    // Kontainer counter/odometer: animasi hitung berbasis WAKTU (bukan scrub) —
    // snapshot statis pada state settle menggantikannya. Anak digit di dalam
    // kotak snapshot disaring agar tidak menggambar ganda dengan gambarnya.
    const counterShots = element.shots ?? [];
    if (counterShots.length > 0) {
      const insideBox = (kid: CompactElement): boolean => {
        const cx = kid.rect[0] + kid.rect[2] / 2;
        const cy = kid.rect[1] + kid.rect[3] / 2;
        return counterShots.some((b) => cx >= b.x - 12 && cx <= b.x + b.w + 12 && cy >= b.y - 12 && cy <= b.y + b.h + 12);
      };
      // Strip digit ("0\n1\n…") panjangnya puluhan karakter — saring lewat
      // pola, bukan panjang; simbol pendek ("+", ".") lewat fallback panjang.
      const isDigitStrip = (kid: CompactElement): boolean => {
        const text = (kid.text ?? '').trim();
        if (text.length === 0) return false;
        if (/^[\d\n.,+%]+$/.test(text)) return true;
        return text.length <= 16;
      };
      for (const kid of childElements) {
        if (insideBox(kid) && isDigitStrip(kid)) counterHiddenIds.add(kid.id);
      }
      counterShots.forEach((shot, index) => {
        childElements.push({
          id: `${element.id}__counter${index}`,
          tag: 'img',
          role: 'media',
          rect: [shot.x, shot.y, shot.w, shot.h],
          src: shot.path,
          p: element.id,
          states: [],
        });
      });
    }
    const ownChildren = [...childElements, ...syntheticTails];
    const inFlowChildren = childElements.filter((child) => !isOutOfFlowElement(child, depth + 1));
    // Inline text runs (`element.inline` with childId) keep children in glyph
    // order via contentSegments. Inferring flex/grid from those children
    // forces them into a column/row and destroys wrapping (Brittany about:
    // "Klaviyo"/"Composer" stacked; layout Δh +76/+260).
    const hasInlineFlowChildren = Boolean(
      element.inline?.some((segment) => 'childId' in segment),
    );
    const layout = !hasInlineFlowChildren && inFlowChildren.length >= 2
      ? inferLayout(inFlowChildren, element.rect)
      : undefined;
    const display = layout?.display;
    const role = mapRole(element, display);
    // Pembawa tipografi: teks sendiri, anak ber-teks, ATAU metrik non-default
    // terukur (fs ≠ 16 / fw ≠ 400). Kasus superhuge: p/a/span kontainer tanpa
    // anak ber-teks langsung (teks lebih dalam / glyph di pseudo) tetap harus
    // mewariskan font-size/weight terukurnya (24px/500) — tanpa ini pewarisan
    // jatuh ke default 16px/400 (45 TYPOGRAPHY_MISMATCH).
    const isTextual =
      element.role === 'heading' ||
      element.role === 'typography' ||
      element.role === 'button' ||
      Boolean(element.text) ||
      childElements.some((child) => Boolean((child.text ?? '').trim())) ||
      (element.style?.fs !== undefined && Math.abs(element.style.fs - 16) > 0.01) ||
      (element.style?.fw !== undefined && element.style.fw !== 400);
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
    // Properti wrap/teks tambahan: hanya nilai aman yang diteruskan.
    const wrapFields: Pick<
      STDIRTypography,
      'fontVariationSettings' | 'wordSpacing' | 'whiteSpace' | 'overflowWrap' | 'hyphens' | 'textWrap'
    > = {};
    const fvs = (element.style?.fvs ?? '').trim();
    if (fvs && fvs !== 'normal' && /^[\w\-,."'\s%()]+$/.test(fvs) && fvs.length <= 200) {
      wrapFields.fontVariationSettings = fvs;
    }
    if (element.style?.wsp !== undefined && Number.isFinite(element.style.wsp)) {
      wrapFields.wordSpacing = element.style.wsp;
    }
    const cleanEnum = (value: string | undefined, allowed: RegExp, max: number): string | undefined => {
      const v = (value ?? '').trim();
      return v && allowed.test(v) && v.length <= max ? v : undefined;
    };
    const whiteSpace = cleanEnum(element.style?.wspace, /^(nowrap|pre|pre-wrap|pre-line|break-spaces)$/, 20);
    if (whiteSpace) wrapFields.whiteSpace = whiteSpace;
    const lhRaw = element.style?.lh;
    const linePxForWrap =
      typeof lhRaw === 'number'
        ? lhRaw * (fontSize ?? 16)
        : typeof lhRaw === 'string' && lhRaw.endsWith('px')
          ? Number.parseFloat(lhRaw)
          : (fontSize ?? 16) * 1.25;
    if (
      !wrapFields.whiteSpace &&
      (childrenOf.get(element.id) ?? []).length === 0 &&
      Boolean(element.text && !element.text.includes('\n')) &&
      element.rect[3] > 0 &&
      Number.isFinite(linePxForWrap) &&
      element.rect[3] <= linePxForWrap * 1.35
    ) {
      wrapFields.whiteSpace = 'nowrap';
    }
    const overflowWrap = cleanEnum(element.style?.ow, /^(break-word|anywhere)$/, 20);
    if (overflowWrap) wrapFields.overflowWrap = overflowWrap;
    const hyphens = cleanEnum(element.style?.hy, /^(auto)$/, 10);
    if (hyphens) wrapFields.hyphens = hyphens;
    const textWrap = cleanEnum(element.style?.tw, /^(nowrap|balance|pretty|stable)$/, 20);
    if (textWrap) wrapFields.textWrap = textWrap;
    const trackingFields: Pick<
      STDIRTypography,
      | 'letterSpacing' | 'textTransform' | 'textAlign'
      | 'fontVariationSettings' | 'wordSpacing' | 'whiteSpace' | 'overflowWrap' | 'hyphens' | 'textWrap'
    > = {
      ...(trackingEm !== undefined ? { letterSpacing: trackingEm } : {}),
      ...(textTransform ? { textTransform } : {}),
      ...(element.ta ? { textAlign: element.ta } : {}),
      ...wrapFields,
    };

    const [x, y, width, height] = element.rect;
    const isPinnedFixed =
      !hasNonViewportFixedCb(element) &&
      ((element.style?.pos !== 'sticky' &&
        element.states.length > 0 &&
        (element.states.length >= 2 || element.style?.pos === 'fixed') &&
        element.states.every((s) => s.p === 1)) ||
        evidenceFixedIds.has(element.id) ||
        (cbAwareActive && fixedRootIds.has(element.id)));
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
          const rawEffectiveLh = element.style?.lh ?? lineHeight;
          const numericLh = typeof rawEffectiveLh === 'number' ? rawEffectiveLh : undefined;
          // STAGE95: single-line inline links/labels (e.g. display:inline <a> with
          // rect.height=26px, fs=26px, lh=1.2 -> 31.2px) become block formatting
          // contexts under position:absolute, inflating box height by +5px. Cap
          // lineHeight to measured rect.height/fontSize when it clearly overshoots
          // a single-line box by > 2px.
          const isSingleLineLeaf =
            Boolean(fontSize && height > 0 && height <= fontSize * 1.35) &&
            !(element.inline && element.inline.length > 0) &&
            Boolean(element.text && !element.text.includes('\n'));
          const effectiveLh =
            isSingleLineLeaf &&
            fontSize &&
            numericLh !== undefined &&
            fontSize * numericLh > height + 2
              ? Math.max(0.85, Math.round((height / fontSize) * 100) / 100)
              : rawEffectiveLh;
          return {
            fontRole,
            fontFamily,
            fontWeight: element.style?.fw ?? 400,
            ...(fontSize
              ? {
                  // STAGE112B: titik tengah 4 desimal — pada lebar viewport probe
                  // nilai ini HARUS mereproduksi font-size terukur (0,83vw dari
                  // 12px/1440 = 11,952px: teks monospace di tepi lebarnya patah).
                  fluidClamp: `clamp(${Math.round(fontSize * 0.8)}px, ${((fontSize / viewportWidth) * 100).toFixed(4)}vw, ${Math.round(fontSize)}px)`,
                }
              : {}),
            ...(effectiveLh !== undefined ? { lineHeight: effectiveLh } : {}),
            ...(element.style?.fk ? { fontKerning: element.style.fk } : {}),
            ...(element.style?.ffs ? { fontFeatureSettings: element.style.ffs } : {}),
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

    // STAGE112A: matriks awal milik elemen sendiri yang translasinya DIKURANGKAN
    // dari inset (arm pra-transform) pada simpul TANPA `paint` (kontainer).
    // Simpul ber-`paint` sudah membawa `paint.transform` statis; kontainer
    // translasi-murni (translateX kolom 248px garonzi, translateY −450px
    // pembungkus kanvas hero polpharmabiologics) sebelumnya hanya bergantung
    // pada track scrub — yang butuh ≥2 state dan tidak dirender pada playhead 0.
    let insetOwnTranslate: Mat2D | null = null;

    const nodeLayout: STDIRLayout | undefined = (() => {
      if (isPinnedFixed) {
        // Y terkunci dari bukti (pvo/states) — rect[1] hanya posisi s=0, dan
        // untuk elemen yang terkunci DI LUAR viewport (menu tertutup, logo
        // tersembunyi) nilainya berbeda (rect −259 vs lock −260, dst.).
        // STAGE115: bila `element.paint` membawa offset translasi non-nol,
        // `visual.transform` akan SELALU mengemisikan `element.paint.transform` —
        // kurangkan `paint.offset` dari inset meski `evidenceFixedY` aktif agar
        // translasi tidak terjumlah dua kali (studioblunt elem_108: [8,40] vs [4,20]).
        const hasPaintTranslate = Boolean(
          element.paint &&
            (Math.abs(element.paint.offset[0]) > 1 || Math.abs(element.paint.offset[1]) > 1),
        );
        const m0Fixed =
          (!evidenceFixedY.has(element.id) || hasPaintTranslate) &&
          (!fixedSubtreeIds.has(element.id) || (cbAwareActive && fixedRootIds.has(element.id))) &&
          element.states[0]?.s === 0
            ? parseMatrix2D(element.states[0]?.t ?? null)
            : null;
        const hasOwnMatrixTranslate = Boolean(
          hasPaintTranslate || (m0Fixed && (Math.abs(m0Fixed.e) > 1 || Math.abs(m0Fixed.f) > 1)),
        );
        const lockedY = evidenceFixedY.get(element.id) ?? y;
        const right = Math.max(0, Math.round(frameWidth - (x + width)));
        const bottom = Math.max(0, Math.round(frameHeight - (lockedY + height)));
        // Fase 4.7: elemen terkunci di TEPI ATAS (nav) di-anchor `top` —
        // anchoring `bottom` hanya benar pada tinggi viewport trace dan
        // melayang salah pada viewport lain (RCI height-sweep). Tinggi
        // dikunci + clip: child in-flow ber-tinggi dokumen dapat men-stretch
        // nav fixed hingga menutupi seluruh halaman (terukur: 6330px).
        // Bila elemen fixed digerakkan oleh matriks transform-nya sendiri
        // (mis. elem_196 ber-translateY 16965→710), jangkarkan di titik asal
        // pra-transform agar translasi tidak terjumlah di atas bottom-[0px].
        const preX = hasPaintTranslate || m0Fixed ? Math.max(0, Math.round(x - (element.paint?.offset[0] ?? m0Fixed?.e ?? 0))) : 0;
        const preY = hasPaintTranslate || m0Fixed ? Math.max(0, Math.round(lockedY - (element.paint?.offset[1] ?? m0Fixed?.f ?? 0))) : 0;
        // STAGE113: klip kotak menjaga turunan in-flow agar tidak meluber ke bawah
        // nav. Tetapi bila ada turunan ter-retensi yang TERUKUR di luar kotak
        // secara HORIZONTAL, sumber asli tidak mengklip (aside 288px dengan kartu
        // nav di x=550 — shopify-winter2026 elem_27): klip justru menghilangkan
        // elemen yang terlihat di referensi. Bukti VERTIKAL tidak mengubah apa
        // pun (konten dokumen di bawah panggung fixed two26, panel howvideo) —
        // klip tetap, tinggi tetap dikunci.
        const spillsHorizontally = (childrenOf.get(element.id) ?? []).some(
          (kid) => kid.rect[0] < x - 1 || kid.rect[0] + kid.rect[2] > x + width + 1,
        );
        const inset = hasOwnMatrixTranslate
          ? `top-[${preY}px] left-[${preX}px]`
          : lockedY < -1
            // STAGE115: elemen fixed yang memang terkunci di koordinat negatif (mis.
            // kursor kustom ber-margin negatif pada [-38, -38]) tidak boleh di-clamp
            // ke top-[0px] left-[0px] (drift pin 38px).
            ? `top-[${Math.round(lockedY)}px] left-[${Math.round(x)}px] h-[${Math.round(height)}px]${spillsHorizontally ? '' : ' overflow-hidden'}`
            : lockedY <= 1
              ? `top-[0px] left-[${Math.max(0, Math.round(x))}px] h-[${Math.round(height)}px]${spillsHorizontally ? '' : ' overflow-hidden'}`
            // Elemen terkunci di PITA ATAS viewport (logo/nav child, APC
            // elem_2 y=31 h=41): anchor TOP, bukan bottom. `bottom-[828px]`
            // hanya benar bila containing block = viewport trace; di dalam
            // induk fixed ber-transform (`transform-gpu`) — yang menjadi
            // containing block `position:fixed` descendant — bottom diukur
            // dari kotak INDUK (nav 80px) → logo melayang −820px di atas
            // layar. `top-[lockedY]` benar pada kedua jenis containing block
            // dan pada viewport lain (argumen RCI yang sama dengan cabang
            // tepi-atas di atas).
            : lockedY + height <= frameHeight / 2
              ? `top-[${Math.max(0, Math.round(lockedY))}px] left-[${Math.max(0, Math.round(x))}px]`
              : `bottom-[${bottom}px] right-[${right}px]`;
        // STAGE112A: hanya cabang preX/preY yang mengurangi translasi awal — dan
        // hanya bila TANPA clamp (inset ter-clamp ≠ rect − translasi → statis
        // tidak boleh ditambahkan; perilaku lama dipertahankan di kasus itu).
        if (hasOwnMatrixTranslate && !element.paint && m0Fixed
          && preX === Math.round(x - m0Fixed.e) && preY === Math.round(y - m0Fixed.f)) {
          insetOwnTranslate = m0Fixed;
        }
        const isBgCanvas = isBackgroundFixedCanvasEl(element);
        const fixedZ = isBgCanvas
          ? (depth > 1 ? -1 : Math.max(0, Math.min(9, element.style?.zi ?? 0)))
          : element.style?.zi !== undefined && element.style.zi > 0
            ? Math.max(30, Math.min(999, element.style.zi))
            : 50;
        return {
          position: 'fixed',
          inset,
          zIndex: fixedZ,
          ...(layout ?? {}),
        };
      }
      if (depth === 1) {
        const firstState = element.states[0];
        const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
        const layoutX = Math.round(x - (element.paint?.offset[0] ?? m0?.e ?? 0));
        const layoutYRaw = Math.round(y - (element.paint?.offset[1] ?? m0?.f ?? 0));
        // Bedah shelf mux (lock v14): inset di sini adalah kotak PRA-transform
        // (M2 mengurangi translasi awal). Clamp `docH − height` dan
        // right-anchor ditulis untuk kotak pasca-transform — untuk elemen
        // ber-transform keduanya salah: clamp memenggal kolom 2728 px
        // sebesar 557 px (4636 → 4079); right-anchor melempar strip 19880 px
        // ke luar layar (left-949 tepat → right-0 salah). Elemen
        // ber-transform (|e|>0,5 atau |f|>0,5) memakai inset mentah
        // (render = inset + transform = posisi dokumen eksak); sisanya
        // berperilaku lama (nol perubahan di luar kasus ini).
        const hasOwnTransform = element.paint
          ? element.paint.offset.some(value => Math.abs(value) > 0.01)
          : Boolean(m0 && (Math.abs(m0.e) > 0.5 || Math.abs(m0.f) > 0.5));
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
        // STAGE112A: layoutX/layoutY di sini pra-transform (mengurangi paint.offset
        // / translasi matriks awal) → kontainer tanpa paint membutuhkan transform
        // statis agar pose s=0 tidak melor. Hanya bila inset TIDAK ter-clamp
        // (clamp membuat inset ≠ rect − translasi; di sana perilaku lama dipertahankan).
        if (!element.paint && layoutX >= 0 && layoutY === layoutYRaw) insetOwnTranslate = m0;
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
        // Kontainer halaman (main/wrapper setinggi dokumen) tidak boleh z-10
        // pada situs tanpa kanvas latar fixed (agar tak menutupi nav non-fixed),
        // TETAPI bila ada kanvas latar fixed layar penuh (z-0), kontainer
        // halaman WAJIB z-10 supaya teks/interaksi berada DI ATAS kanvas latar
        // namun tetap DI BAWAH nav fixed (z-50).
        const isPageContainer =
          width >= frameWidth * 0.8 && height >= (trace.metadata.totalScrollHeight ?? 0) * 0.8;
        const pageContainerZ = hasBackgroundFixedCanvas ? 10 : 0;
        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: isPageContainer
            ? pageContainerZ
            : element.role === 'button'
              ? 20
              : isHeroCanvas || isHeroAnchor
                ? 0
                : element.style?.zi !== undefined && element.style.zi >= 0
                  ? Math.min(40, Math.max(hasBackgroundFixedCanvas ? 10 : 0, element.style.zi))
                  : 10,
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
        // STAGE112A: inset pra-transform (mengurangi translasi matriks awal) —
        // hanya bila tidak ter-clamp ke 0 (lihat cabang depth-1).
        if (!element.paint && layoutX >= 0 && layoutY >= 0) insetOwnTranslate = m0;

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
      // STAGE108: panggung full-viewport pada driver transform-scroll di-pin ke viewport
      // + overflow-x hidden (kartu off-screen tidak men-spill). Root tetap minHeight
      // = totalScrollHeight (lantai dokumen STAGE101) sehingga window.scrollY penuh.
      if (transformStageIds.has(element.id)) {
        return {
          ...(layout ?? {}),
          position: 'fixed',
          inset: 'left-[0px] top-[0px]',
          overflowX: 'hidden',
          zIndex: element.style?.zi ?? 0,
        };
      }
      if (layoutMode === 'measured' && (width > 0 || height > 0)) {
        const isStickyStageCurtain =
          element.style?.zi === undefined &&
          Boolean(element.p && stickyInfo.has(element.p)) &&
          width >= frameWidth * 0.8 &&
          height >= frameHeight * 0.8 &&
          element.states.some((s, i) => i > 0 && s.v === 0 && typeof s.y === 'number' && s.y >= 0 && s.y < 100);
        // STAGE112A: salin persis kondisi pengurangan di measuredInset (arm
        // pra-transform + state pertama s=0) agar statis dan inset seijinan.
        if (!element.paint) {
          insetOwnTranslate =
            (options.measuredInset ?? 'pre-transform') === 'pre-transform' && element.states[0]?.s === 0
              ? parseMatrix2D(element.states[0]?.t ?? null)
              : null;
        }
        return {
          position: 'absolute',
          inset: measuredInset(element) ?? undefined,
          ...(element.style?.zi !== undefined
            ? { zIndex: element.style.zi }
            : isStickyStageCurtain
              ? { zIndex: 40 }
              : {}),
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
        if (stickyInfo.has(element.id) && !stickyInertIds.has(element.id)) {
          const parent = element.p ? byId.get(element.p) : undefined;
          const parentRect: [number, number, number, number] = parent ? designRect(parent) : [0, 0, 0, 0];
          const offY = stickyMt.get(element.id) ?? Math.round(rect[1] - parentRect[1]);
          const offX = Math.round(rect[0] - parentRect[0]);
          if (offY !== 0) stickyOffY = `${offY}px`;
          if (offX !== 0) stickyOffX = `${offX}px`;
        }
        // Pruned SplitText / word-mask bleed recovery: an overflow-clip/hidden leaf
        // text span with symmetric negative bleed margins (-M on all 4 sides) and
        // no own padding had its inner positive-padding (+M) text wrapper pruned.
        // Restore border-box padding = |margin| when rect height accommodates 2*|mt|
        // so glyph baselines align with unpruned siblings without changing outer bbox.
        const bleedPadding = (() => {
          const st = element.style;
          if (!st || (childrenOf.get(element.id)?.length ?? 0) > 0 || !(element.text ?? '').trim()) return null;
          if (st.ov !== 'clip' && st.ov !== 'hidden') return null;
          if (st.pt || st.pb || st.pl || st.pr) return null;
          const parseNeg = (v?: string): number | null => {
            if (!v) return null;
            const n = Number.parseFloat(v);
            return Number.isFinite(n) && n < -1 ? Math.abs(n) : null;
          };
          const mt = parseNeg(st.mt);
          const mb = parseNeg(st.mb);
          const ml = parseNeg(st.ml);
          const mr = parseNeg(st.mr);
          if (mt === null || mb === null || ml === null || mr === null) return null;
          if (Math.abs(mt - mb) > 1 || Math.abs(ml - mr) > 1) return null;
          const lineH = typeof st.lh === 'number' ? (st.fs ?? 0) * st.lh : (Number.parseFloat(st.lh ?? '') || (st.fs ?? 0));
          if (lineH > 0 && rect[3] < lineH + mt + mb - 4) return null;
          return {
            paddingTop: `${Math.round(mt * 100) / 100}px`,
            paddingBottom: `${Math.round(mb * 100) / 100}px`,
            paddingLeft: `${Math.round(ml * 100) / 100}px`,
            paddingRight: `${Math.round(mr * 100) / 100}px`,
          };
        })();
        return {
          ...(rect[2] > 0 ? { width: `${rect[2]}px` } : {}),
          ...(rect[3] > 0 ? { minHeight: `${rect[3]}px` } : {}),
          // Padding terukur (border-box): inset konten di dalam kotak luar
          // terukur — chip inline px-2 = lebar teks + padding (linear
          // elem_93: 105px live vs 92,5px tanpa padding).
          ...(element.style?.pt ? { paddingTop: element.style.pt } : bleedPadding ? { paddingTop: bleedPadding.paddingTop } : {}),
          ...(element.style?.pb ? { paddingBottom: element.style.pb } : bleedPadding ? { paddingBottom: bleedPadding.paddingBottom } : {}),
          ...(element.style?.pl ? { paddingLeft: element.style.pl } : bleedPadding ? { paddingLeft: bleedPadding.paddingLeft } : {}),
          ...(element.style?.pr ? { paddingRight: element.style.pr } : bleedPadding ? { paddingRight: bleedPadding.paddingRight } : {}),
          ...(element.hscroll && element.hscroll.sw > rect[2]
            ? { scrollExtent: `${Math.round(element.hscroll.sw * 10) / 10}px` }
            : {}),
          ...(stickyOffY ? { offsetY: stickyOffY } : {}),
          ...(stickyOffX ? { offsetX: stickyOffX } : {}),
          // Margin TIDAK dipetakan di jalur absolut: kotak absolut ditempatkan
          // dari rect terukur — margin terukur sudah tercakup dalam offset
          // kompensasi; meng-emisi keduanya menggeser kotak sebanyak margin
          // (regresi brittany 62/1 → 58/5, lume 40/1 → 38/3). Margin mengalir
          // HANYA untuk anak inline (jalur inlineEmbed di bawah).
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
      const s0 = element.states[0]?.s === 0 ? element.states[0] : undefined;
      let color = normalizeCssColorValue(s0?.col ?? element.style?.c);
      const background = normalizeCssColorValue(s0?.bg ?? element.style?.bg);
      const mediaVisual = element.role === 'media' ||
        ['img', 'video', 'picture', 'svg', 'canvas', 'model-viewer', 'mux-player', 'mux-video'].includes(element.tag.toLowerCase());
      // Computed `color` on media/SVG hosts is normally inherited CSS state,
      // not painted pixels.  Carry an explicit suppression bit so the compiler
      // does not turn an inherited arrow color into a text-color utility.
      if (mediaVisual) color = undefined;
      const ax0 = element.states[0]?.ax;
      const initialTransform = (() => {
        // Snapshot matrix and border box belong to the SAME frame. Later
        // scroll samples may catch a different phase of an autonomous loop.
        if (element.paint) return element.paint.transform;
        if (ax0) {
          const parts: string[] = [];
          if (ax0.t && ax0.t.some((v) => Math.abs(v) > 0.01)) parts.push(`translate3d(${ax0.t[0]}px, ${ax0.t[1]}px, ${ax0.t[2]}px)`);
          if (ax0.s && ax0.s.some((v) => Math.abs(v - 1) > 0.001)) parts.push(`scale3d(${ax0.s[0]}, ${ax0.s[1]}, ${ax0.s[2]})`);
          if (ax0.r && ax0.r.some((v) => Math.abs(v) > 0.01)) parts.push(`rotateX(${ax0.r[0]}deg) rotateY(${ax0.r[1]}deg) rotateZ(${ax0.r[2]}deg)`);
          if (ax0.k && ax0.k.some((v) => Math.abs(v) > 0.001)) parts.push(`skew(${ax0.k[0]}deg, ${ax0.k[1]}deg)`);
          return parts.length > 0 ? parts.join(' ') : undefined;
        }
        // Rotasi/skala STATIS tanpa kanal anchor: blok warna hero yang di-rotate
        // (diamond `js-square`) hanya punya matriks di states[0]. Tanpa replay,
        // bentuknya kembali menjadi kotak — beda dari referensi.
        const staticMatrix = element.states[0]?.t ? parseMatrix2D(element.states[0]?.t ?? null) : null;
        if (
          staticMatrix &&
          (Math.abs(staticMatrix.a - 1) > 0.01 || Math.abs(staticMatrix.b) > 0.01 ||
            Math.abs(staticMatrix.c) > 0.01 || Math.abs(staticMatrix.d - 1) > 0.01)
        ) {
          return element.states[0]?.t ?? undefined;
        }
        return undefined;
      })();

      // TIDAK ada contrast guard di sini: warna terukur adalah kebenaran
      // rekonstruksi. Dua guard lama (hero-foreground → putih, dan
      // kontras-vs-bg-sendiri) terbukti merusak fidelity pada situs nyata:
      // teks nav #042a22 di atas langit terang dan teks dialog #333333 di
      // atas putih sama-sama ditulis ulang menjadi #ffffff (tak terbaca),
      // karena guard mengasumsikan foreground hero selalu di atas media gelap.
      // Warna terukur selalu menang; keterbacaan adalah keputusan desain
      // sumber, bukan rekayasa ulang pipeline.

      const visual: STDIRNode['visual'] = {};
      if (element.paint) {
        visual.transformOrigin = element.paint.origin;
      } else {
        const m0Scale = element.states[0]?.s === 0 ? parseMatrix2D(element.states[0]?.t ?? null) : null;
        if (
          m0Scale &&
          Math.abs(m0Scale.b) <= 0.01 &&
          Math.abs(m0Scale.c) <= 0.01 &&
          (Math.abs(Math.abs(m0Scale.a) - 1) > 0.02 || Math.abs(Math.abs(m0Scale.d) - 1) > 0.02)
        ) {
          visual.transformOrigin = '0px 0px';
        }
      }
      if (element.style?.va) visual.verticalAlign = element.style.va;
      if (element.style?.brw) visual.borderRightWidth = `${element.style.brw}px`;
      if (element.style?.brc) visual.borderRightColor = element.style.brc;
      if (element.style?.bbw) visual.borderBottomWidth = `${element.style.bbw}px`;
      if (element.style?.bbc) visual.borderBottomColor = element.style.bbc;
      if (element.style?.bgs) visual.backgroundSize = element.style.bgs;
      if (element.style?.bgp) visual.backgroundPosition = element.style.bgp;
      if (element.style?.bgr) visual.backgroundRepeat = element.style.bgr;
      if (color) visual.color = color;
      if (background) visual.background = background;
      // Teks outline terukur (marquee moremedia): stroke + fill transparan.
      // Tanpa ini glyph digambar solid dengan warna warisan induk.
      if (element.style?.tsw && element.style.tsc) {
        visual.textStroke = `${element.style.tsw}px ${element.style.tsc}`;
      }
      // STAGE115: `-webkit-text-fill-color: transparent` hanya valid bila disertai
      // `textStroke` (teks outline) ATAU `backgroundImage` (teks gradien `background-clip: text`).
      // Tanpa keduanya, browser merender teks 100% tak terlihat.
      if (element.style?.tfc === 'transparent' && (visual.textStroke || element.style?.bgi)) {
        visual.textFill = 'transparent';
      }
      // Kotak media terukur: kunci rasio agar <img> tidak melar mengikuti
      // rasio intrinsik berkas (superhuge: box 481×414 → render 481×1562).
      if (
        (element.role === 'media' || element.tag === 'canvas') &&
        element.rect[2] > 0 &&
        element.rect[3] > 0
      ) {
        visual.aspectRatio = `${Math.round(element.rect[2])} / ${Math.round(element.rect[3])}`;
      }
      if (mediaVisual) visual.suppressColor = true;
      const initialClip = element.clip ?? element.states[0]?.clip;
      if (initialClip) visual.clipPath = initialClip;
      // Aksen garis terukur (border-left/top solid): rule editorial & hairline
      // pemisah seksi; tanpa ini aksen referensi hilang di halaman generated.
      if (element.style?.blw) visual.borderLeftWidth = `${element.style.blw}px`;
      if (element.style?.blc) visual.borderLeftColor = element.style.blc;
      if (element.style?.blds) visual.borderLeftStyle = element.style.blds;
      if (element.style?.btw) visual.borderTopWidth = `${element.style.btw}px`;
      if (element.style?.btc) visual.borderTopColor = element.style.btc;
      if (element.style?.btds) visual.borderTopStyle = element.style.btds;
      if (element.style?.brds) visual.borderRightStyle = element.style.brds;
      if (element.style?.bbds) visual.borderBottomStyle = element.style.bbds;
      // buang descriptor srcset ("... 525w"); url absolut dipetakan ke aset
      // tertangkap (/assets/media/…) bila ada — foto ikut terekonstruksi offline.
      const localizeMediaUrl = (raw: string): string => {
        const url = raw.trim().split(/\s+/)[0]!;
        if (url.startsWith('data:')) return url;
        if (url.startsWith('assets/')) return `/${url}`;
        let resolved: string;
        try { resolved = new URL(url, trace.metadata.url).href; } catch { return url; }
        const exact = capturedMedia.get(url) ?? capturedMedia.get(url.split('?')[0] ?? url);
        // STAGE115: situs SPA dengan `<base href="/">` di rute dalam (mis. `/story/slug`)
        // sering menulis atribut relatif `media/t/foo.jpg` yang di browser resolve ke
        // `${siteOrigin}/media/t/foo.jpg`, bukan `${siteOrigin}/story/media/t/foo.jpg`.
        const originCandidate =
          !exact && siteOrigin && !/^https?:|^\/\//i.test(url)
            ? `${siteOrigin}${url.startsWith('/') ? url : `/${url}`}`
            : null;
        const byOrigin = originCandidate
          ? capturedMedia.get(originCandidate) ??
            capturedMedia.get(originCandidate.split('?')[0] ?? '')
          : undefined;
        const base = capturedMedia.get(resolved) ?? exact ?? byOrigin;
        if (base) return `/assets/media/${base}`;
        if (capturedMediaByHash.size > 0 && /^https?:/i.test(resolved)) {
          const hFull = createHash('sha256').update(resolved).digest('hex').slice(0, 12);
          const stripped = resolved.split('?')[0] ?? resolved;
          const hStrip = stripped !== resolved ? createHash('sha256').update(stripped).digest('hex').slice(0, 12) : '';
          const diskHit = capturedMediaByHash.get(hFull) ?? (hStrip ? capturedMediaByHash.get(hStrip) : undefined);
          if (diskHit) return `/assets/media/${diskHit}`;
        }
        // URL mutlak / data-URI lolos apa adanya.
        if (/^https?:/i.test(resolved)) return resolved;
        // Root-relative WAJIB diabsolutkan ke origin situs target: jika tidak,
        // ia di-resolve ke server demo dan 404 (SPA-fallback text/html).
        if (url.startsWith('/')) return siteOrigin ? `${siteOrigin}${url}` : url;
        // Path aset relatif hasil snapshot (assets/media/….png).
        if (url.startsWith('assets/')) return `/${url}`;
        return '';
      };
      // background-image terukur: gradient apa adanya; url() absolut/relatif
      // dipetakan lewat localizeMediaUrl ke /assets/media/… agar foto CSS
      // ikut terekonstruksi offline tanpa bergantung situs sumber.
      if (element.style?.bgi) {
        visual.backgroundImage = element.style.bgi.replace(
          /url\((["']?)([^"')]+)\1\)/g,
          (match: string, _quote: string, url: string) => {
            const localized = localizeMediaUrl(url);
            return localized && localized !== url ? `url('${localized}')` : match;
          },
        );
      }
      // Konten dclip terukur (figure memotong vessel yang lebih besar).
      // clip vs hidden dibedakan: clip tidak menciptakan scroll container,
      // sehingga sticky keturunannya tetap menempel ke viewport (pudding
      // elem_4: `clip` diratakan ke hidden dulu → sticky stage di-clamp,
      // konten bergeser +128px persis).
      if (element.style?.ov === 'clip') visual.overflowClip = true;
      else if (element.style?.ov === 'hidden') visual.overflowHidden = true;
      // Radius elips terukur (vessel) — bentuk ikut terekonstruksi.
      if (element.style?.brs) visual.borderRadius = element.style.brs;
      // Efek komposit terukur (glassmorphism backdrop-filter, blur filter, blend-mode, pointer-events, 3D):
      if (element.style?.flt) visual.filter = element.style.flt;
      if (element.style?.bflt) visual.backdropFilter = element.style.bflt;
      if (element.style?.bsh) visual.boxShadow = element.style.bsh;
      if (element.style?.tsh) visual.textShadow = element.style.tsh;
      // STAGE95: when a difference/exclusion header flips its own text color from
      // light (>0.7) to dark (<0.2) across scroll, keeping static mix-blend-mode:difference
      // mathematically inverts #000000 to invisible #ffffff over white sections.
      const startLum = element.style?.c ? relativeLuminance(element.style.c) : null;
      const hasLightToDarkColorFlip =
        (element.style?.mbm === 'difference' || element.style?.mbm === 'exclusion') &&
        startLum !== null &&
        startLum > 0.7 &&
        (element.states ?? []).some((s) => typeof s.col === 'string' && (relativeLuminance(s.col) ?? 1) < 0.2);
      if (element.style?.mbm && !hasLightToDarkColorFlip) visual.mixBlendMode = element.style.mbm;
      if (element.style?.pe === 'none' || isBackgroundFixedCanvasEl(element)) visual.pointerEvents = 'none';
      if (element.style?.persp) visual.perspective = element.style.persp;
      if (element.style?.tstyle === 'preserve-3d') visual.transformStyle = 'preserve-3d';
      // KANAL BER-TRIGGER: nilai statis DIPERTAHANKAN — referensi MENAHAN
      // keadaan awal (rotateX 50°, opacity 0,044) sampai reveal; trigger lalu
      // menganimasikannya ke nilai akhir. immediateRender:false di runtime
      // mencegah GSAP menimpa sebelum picu (uji fisika: hero 1,0665@f=0,10 ✓).
      if (initialTransform) visual.transform = initialTransform;
      else if (
        // STAGE112A: translasi-murni matriks awal yang dikurangkan dari inset.
        // Root sticky tidak disentuh: inset-nya ditimpa `top-[kunci]` +
        // kompensasi offsetY dari rect pasca-transform (translasi sudah
        // tercakup di sana).
        insetOwnTranslate &&
        !(stickyInfo.has(element.id) && !stickyInertIds.has(element.id))
      ) {
        const ownTranslate = staticTranslateOfTransform(element.states[0]?.t);
        if (ownTranslate) visual.transform = element.states[0]!.t;
      }
      if (trigCoversOpacity) {
        const fromO = trigNowFromTo(element)?.['opacity']?.[0] ?? element.states[0]?.o;
        if (fromO !== undefined && Math.abs(fromO - 1) > 0.01) visual.opacity = fromO;
      }
      // Varian tersembunyi (mis. logo is-light yang menunggu tema gelap):
      // opacity 0 sepanjang trajektori → render transparan, bukan tampak.
      // Catatan: st.o bernilai undefined ketika opacity = 1 (delta encoding),
      // sehingga seluruh element.states wajib diperiksa (bukan hanya st.o !== undefined).
      {
        if (element.states.length >= 2 && element.states.every((st) => (st.o ?? 1) < 0.05)) {
          visual.opacity = 0;
        }
      }
      // STAGE113: pasangan crossfade di rect identik (kedua sisi opacity 1 di
      // sebagian state, 0 di lainnya). Aturan STAGE104 coalescing hanya
      // menggabungkan media rect-identik TANPA state; pasangan ini punya
      // state → keduanya dirender dan saling menumpuk. Ambil kanonik =
      // kemunculan pertama (DOM order), sembunyikan sisanya (opacity 0, node
      // tetap ada untuk kontrak layout) — pola dupMediaHiddenIds.
      if (crossfadePairHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      const hasFixedAncestor = (() => {
        let cur: CompactElement | undefined = element;
        while (cur) {
          if (cur.style?.pos === 'fixed' || fixedSubtreeIds.has(cur.id)) return true;
          cur = cur.p ? byId.get(cur.p) : undefined;
        }
        return false;
      })();
      if (
        hasFixedAncestor &&
        elements.some((el) => el.states.length >= 3) &&
        ((element.states.length === 1 && element.states[0]?.s === 0 && !element.pvo && !element.pvc) ||
          (element.states.length > 0 && element.states.every((st) => st.v === 0 && (st.o ?? 1) < 0.05)))
      ) {
        visual.opacity = 0;
        visual.pointerEvents = 'none';
      }
      // Digit odometer yang digantikan snapshot counter: simpul tetap ada
      // (kontrak evaluator) tapi tidak menggambar.
      if (counterHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      // STAGE104: media duplikat rect-identik (hover-swap) — opacity 0, node tetap ada.
      if (dupMediaHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      // STAGE97: descendant parsial di bawah kontainer denseRaster yang
      // mengikat raster — tetap menjadi simpul (kontrak evaluator) tapi tidak
      // menggambar di atas snapshot (pola sama dengan counterHiddenIds: opacity
      // saja, pointer-events dipertahankan agar node interaktif tetap bisa diprobing).
      if (denseHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      // STAGE112B: sub-pohon tersembunyi-gaya — simpul tetap ada (kontrak
      // layout evaluator) tetapi tidak digambar, persis sumbernya.
      if (styleHiddenIds.has(element.id)) {
        visual.visibility = 'hidden';
      }
      // Snapshot canvas & svg-raster (konten dinamis JS/chart d3): dirender
      // sebagai <img>/latar statis dari snapshot terukur, atau multi-phase
      // crossfade bila kontennya berubah melintasi scroll (`canvasFrames`).
      // Svg besar tak ter-capture markup (batas 8KB) — raster-nya adalah
      // bukti terukurnya (pudding elem_148).
      if ((element.tag === 'canvas' || element.tag === 'svg' || denseBoundIds.has(element.id)) && element.shot && !element.src) {
        // Guard against cleared / alpha-lost WebGL drawing buffers (`preserveDrawingBuffer: false`
        // or opaque-black clear backing store with no CSS bg on a bright light page).
        const groundLuma = relativeLuminance(theme.colors.ground);
        const skipClearedCanvas =
          element.tag === 'canvas' &&
          Boolean(options.slugDir) &&
          groundLuma > 0.2 &&
          isClearedOpaqueBlackPng(path.resolve(options.slugDir!, element.shot), {
            allowAlphaLostBlackCanvas: !element.style?.bg && groundLuma > 0.7,
          });
        if (!skipClearedCanvas) {
          visual.src = localizeMediaUrl(element.shot);
          // STAGE114 (B4): crop dipertahankan apa adanya ke visual (diteruskan ke generator).
          if (element.shotCrop) visual.shotCrop = element.shotCrop;
        }
      }
      // STAGE109: kontainer denseRaster (showcase) boleh juga multi-phase — kontennya bisa
      // berubah fase antar stop (clerk); binding sama seperti canvas/svg.
      if ((element.tag === 'canvas' || element.tag === 'svg' || element.tag === 'video' || denseBoundIds.has(element.id)) && element.canvasFrames && element.canvasFrames.length >= 2) {
        const settledGeoms = trace.metadata.settledGeometry ?? [];
        const frameInViewport = (frameProgress: number): boolean => {
          // Only filter frames when measured settledGeometry proves the element
          // was outside the viewport at that scroll stop (zero guessing on legacy traces).
          if (settledGeoms.length < 2) return true;
          const matched = settledGeoms.find(
            (sample) =>
              (frameProgress > 1 && Math.abs(sample.scrollY - frameProgress) <= 120) ||
              (frameProgress <= 1 && Math.abs(sample.progress - frameProgress) <= 0.02),
          );
          const box = matched?.boxes?.[element.id]?.rendered;
          if (!box) return true;
          return box[1] + box[3] > 20 && box[1] < viewportHeight - 20;
        };
        const frames = element.canvasFrames
          .filter((frame) => frameInViewport(frame.progress))
          .map((frame) => ({
            progress: frame.progress,
            src: localizeMediaUrl(frame.path),
            // STAGE114 (B4): crop frame dipertahankan apa adanya.
            ...(frame.crop ? { crop: frame.crop } : {}),
          }))
          .filter((frame) => Boolean(frame.src));
        if (frames.length >= 2) {
          visual.canvasFrames = frames;
        } else if (frames.length === 1 && element.tag !== 'video') {
          // STAGE109: untuk denseRaster, satu frame terlihat = fase pada stop tersebut —
          // pakai sebagai src (posisi lain kontainer memang off-screen di kedua sisi).
          visual.src = frames[0]!.src;
        }
      }
      if (element.src) {
        const localized = localizeMediaUrl(element.src);
        if (localized) visual.src = localized;
      }
      // R-B: video yang sumbernya tetap intermediate (HLS/mov tidak
      // terlokalisasi ke aset mp4) = TIDAK decodable offline — deklarasikan
      // eksplisit (poster), jangan diam-diam mengikat URL eksternal.
      if (element.tag === 'video' && typeof visual.src === 'string' && /\.(m3u8|mov|ts)(?:[?#]|$)/i.test(visual.src)) {
        visual.mediaDecode = 'unsupported';
      }
      // F2/F3: svg inline → data-URI. xmlns wajib (tanpanya <img> menolak
      // memuat), width/height wajib (tanpanya naturalWidth = 0).
      if (element.svg && !element.src) {
        const head = element.svg.split('>', 1)[0] ?? '';
        let body = element.svg;
        // (1) Entitas HTML bernama ditolak parser XML image/svg+xml: &nbsp;
        // hasil serialisasi HTML membuat naturalWidth = 0 (marquee hero
        // two26). Petakan ke bentuk numerik; lima entitas XML inti dibiarkan.
        body = body.replace(/&([a-zA-Z]+);/g, (match: string, name: string) => {
          if (/^(amp|lt|gt|apos|quot)$/i.test(name)) return match;
          const named: Record<string, string> = {
            nbsp: '&#160;', copy: '&#169;', reg: '&#174;', trade: '&#8482;',
            mdash: '&#8212;', ndash: '&#8211;', hellip: '&#8230;',
            rsquo: '&#8217;', lsquo: '&#8216;', rdquo: '&#8221;', ldquo: '&#8220;',
          };
          return named[name.toLowerCase()] ?? match;
        });
        // (2) <image href="https://..."> di dalam <img src="data:image/svg+xml">
        // TIDAK PERNAH dimuat — SVG-in-img terisolasi dari subresource apa pun
        // (mask kartu two26: 6 hover jpeg tertangkap tapi tak ter-load).
        // Simpul ini dirender INLINE dengan href terlokalisi; lihat
        // svgInline di react-generator.
        const hasExternalSubresource = /<(?:xlink:)?image[^>]*href="https?:\/\//i.test(body);
        if (hasExternalSubresource) {
          body = body.replace(/((?:xlink:)?href=")(https?:\/\/[^"]+)(")/g, (match: string, pre: string, url: string, post: string) => {
            const localized = localizeMediaUrl(url);
            return localized.startsWith('/assets/media/') || localized.startsWith('data:') ? `${pre}${localized}${post}` : match;
          });
          visual.svgInline = body;
        } else {
          // Prefiks xlink tanpa deklarasi: parser HTML menoleransi, parser
          // XML image/svg+xml fatal ("Namespace prefix xlink is not
          // defined" — textPath marquee hero two26).
          if (/xlink:/.test(body) && !/xmlns:xlink=/.test(body)) {
            body = body.replace('<svg', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
          }
          if (!/\sxmlns\s*=/.test(head)) body = body.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
          if (!/\swidth\s*=/.test(head)) {
            body = body.replace('<svg', `<svg width="${Math.round(element.rect[2] * 100) / 100}"`);
          }
          if (!/\sheight\s*=/.test(head)) {
            body = body.replace('<svg', `<svg height="${Math.round(element.rect[3] * 100) / 100}"`);
          }
          visual.src = 'data:image/svg+xml,' + encodeURIComponent(body);
        }
      }
      // Kontrak videoFreeze (dimensi waktu): poster beku (frame @0.5 dtk dari
      // probe) adalah bingkai kanonik — dirender sebagai <img>; video hidup
      // autoplay-loop tidak dapat direkonstruksi secara deterministik
      // (cuberto: framenya berbeda antara lengan referensi dan kandidat).
      if (trace.metadata?.videoFreeze && (element.mediaType === 'video' || element.tag === 'video') && element.poster) {
        const frozenPoster = localizeMediaUrl(element.poster);
        if (frozenPoster && !(visual.canvasFrames && visual.canvasFrames.length >= 2)) {
          // Crossfade multi-fase menang bila tersedia; poster beku = fallback.
          visual.src = frozenPoster;
          visual.frozenPoster = true;
        }
      }
      if (element.mediaType && !(visual.frozenPoster || (visual.canvasFrames && visual.canvasFrames.length >= 2))) {
        visual.mediaType = element.mediaType;
      }
      if (element.link) visual.link = element.link;
      // STAGE112B: ikon ber-mask CSS (chevron dropdown, ikon kit) — bentuk dari
      // alfa mask, warna dari latar (track backgroundColor tetap berlaku).
      if (element.mask) {
        visual.maskImage = element.mask.image;
        if (element.mask.size) visual.maskSize = element.mask.size;
        if (element.mask.position) visual.maskPosition = element.mask.position;
        if (element.mask.repeat) visual.maskRepeat = element.mask.repeat;
      }
      if (element.style?.of) visual.objectFit = element.style.of;
      if (element.style?.op) visual.objectPosition = element.style.op;
      if (element.poster) {
        const localizedPoster = localizeMediaUrl(element.poster);
        if (localizedPoster) visual.poster = localizedPoster;
      }
      // Tahap 4: kontrak lifecycle eksplisit dari graf kanonik. Host
      // menentukan posisi & clip; layer hanya paint. `mediaPhases` menyimpan
      // bukti geometri per-fase (loading vs ready) supaya hilir tidak pernah
      // mencampur keduanya (koreksi 84 px/11 px COLLINS).
      const canonicalMedia = canonicalByHost.get(element.id);
      if (canonicalMedia?.lifecycle && !visual.frozenPoster && !(visual.canvasFrames && visual.canvasFrames.length >= 2)) {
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

    const children = ownChildren.map((child) => toNode(child, depth + 1));
    // Teks yang SUDAH dibawa simpul turunan yang dipertahankan — termasuk
    // cucu. Anak langsung sering kontainer kosong (li → div → h3/p); tanpa
    // turunan, innerText induk ("2024 — PRESENT\nSenior…\nBuild…") ikut
    // tercetak di atas anak absolutnya (Brittany, 26 simpul).
    const carriedTexts = (nodes: CompactElement[]): string[] => {
      const out: string[] = [];
      for (const node of nodes) {
        const text = (node.text ?? '').trim();
        if (text) out.push(text);
        out.push(...carriedTexts(childrenOf.get(node.id) ?? []));
      }
      return out;
    };
    const carriedDomOrder = carriedTexts(ownChildren);
    const carried = [...carriedDomOrder].sort((a, b) => b.length - a.length);
    const hasChildText = carried.length > 0;
    // Bukti komposisi penuh (provenance teks): bila gabungan teks turunan
    // yang dipertahankan — dalam urutan DOM — SAMA dengan teks host, host
    // tidak punya teks milik sendiri; `innerText`-nya dihitung dari anak
    // (split-text: <a>Lume</a> → span "L","u","m","e"). Tanpa aturan ini
    // salinan host tercetak di alur di samping huruf absolutnya (lume
    // elem_8 "LumeLume"; 144 host di kohort 7 situs). Pengurangan
    // batas-kata `ownText` sengaja TIDAK menyentuh kasus ini — huruf tunggal
    // 'L' tak berbatas kata di 'Lume' — jadi keduanya hidup berdampingan:
    // komposisi penuh → buang; parsial ('Wij' vs anak 'W','m') → kurang.
    const stripWs = (value: string): string => value.replace(/\s+/g, '');
    const hostFlat = stripWs(element.text ?? '');
    const carriedFlat = stripWs(carriedDomOrder.join(''));
    // Dua bukti komposisi: (a) teks host SAMA dengan gabungan teks turunan,
    // (b) teks host adalah PENGULANGAN teks turunan — lapisan hover/aria-hidden
    // (tombol "Try for free" dua div, "FAQs" di span + teks host) membuat
    // innerText host dua kali lipat. Keduanya berarti host tidak punya copy
    // sendiri; tanpa (b) salinan host tercetak di samping anak absolutnya.
    const repeatedCarried =
      carriedFlat.length >= 6 &&
      hostFlat.length > carriedFlat.length &&
      hostFlat.split(carriedFlat).join('') === '';
    // STAGE112B: agregat REVEAL. Kontainer yang ditandai `data-stdir-reveal` saat
    // pre-sweep (kolom arsip horizontal garonzi1925) membawa `textContent`
    // gabungan sub-pohon ("( N° 007 ) Close1990Stand Chesini…") — bukti (a)/(b)
    // gagal (duplikat bersarang button>span>div, beda case text-transform, teks
    // tanpa spasi) sehingga sisa `ownText` tercetak sebagai judul raksasa di atas
    // kolom. Bukti penanda: `agg` = teks bukan milik host. Tanpa penggal teks
    // langsung (`runs`/`inline` kosong — sensor mencatat SETIAP text-node
    // langsung berukuran >0) dan turunan terpelihara sudah membawa teks, host
    // tidak punya salinan untuk dicetak. Host yang punya penggal langsung tetap
    // pada jalur lama (ownText mengurangi teks anak).
    const revealAggregate =
      element.agg === 1 && runs.length === 0 && !(element.inline && element.inline.length > 0);
    const composedByChildren =
      hasChildText &&
      hostFlat.length > 0 &&
      (revealAggregate || carriedFlat === hostFlat || repeatedCarried) &&
      !['img', 'video', 'canvas', 'svg', 'input', 'textarea'].includes(element.tag);
    if (composedByChildren) duplicateTextSuppressed.push(element.id);
    // ── Bukti baris inline (provenance huruf, langkah 2) ────────────────────
    // Komposisi penuh + semua carrier: daun murni, tanpa gerak sendiri, bukan
    // tautan/media/form, dan SATU GARIS (y setia ±2px, tinggi setia ±2px,
    // x monotonik, di dalam kotak host). Maka huruf-huruf itu adalah
    // split-text presentasi (lume elem_8 "L","u","m","e") — emisikan sebagai
    // ALUR INLINE di host, bukan blok absolut: innerText menyusun kata utuh
    // ("Lume", bukan "L\nu\nm\ne") dan piksel mengikuti alur seperti situs
    // aslinya. Padding host = offset terukur origin → huruf pertama
    // (ikon absolute tidak mengalir, jadi offset itu harus dijaga).
    // Carrier bergerak / multi-baris / ber-tautan tetap blok absolut
    // (jalur supresi) — posisi terukurnya lebih penting daripada innerText.
    const inlineGlyphProof = (() => {
      if (!composedByChildren || revealAggregate) return null;
      const carriers = ownChildren.filter((child) => (child.text ?? '').trim());
      if (carriers.length === 0) return null;
      for (const child of carriers) {
        if ((childrenOf.get(child.id) ?? []).length > 0) return null;
        if (['a', 'img', 'video', 'svg', 'canvas', 'button', 'input', 'textarea', 'iframe'].includes(child.tag)) return null;
        const ys = new Set(child.states.map((state) => state.y));
        if (ys.size > 1) return null;
        if (!child.states.every((state) => !state.t && state.v === 1 && state.o === undefined && !state.clip && !state.ax)) return null;
      }
      const first = carriers[0]!;
      const top = first.rect[1];
      const height = first.rect[3];
      let cursorX = first.rect[0];
      for (const child of carriers) {
        if (Math.abs(child.rect[1] - top) > 2 || Math.abs(child.rect[3] - height) > 2) return null;
        if (child.rect[0] < cursorX - 2) return null;
        cursorX = child.rect[0] + child.rect[2];
      }
      const last = carriers[carriers.length - 1]!;
      if (first.rect[0] < element.rect[0] || last.rect[0] + last.rect[2] > element.rect[0] + element.rect[2] + 2) return null;
      // Komposisi glyph SUNGGUHAN: ≥2 carrier berukuran glyph (bukan satu
      // paragraf label — anchor CTA brittany: ikon + 1 label, bukan split-text;
      // melepas label dari kotaknya mengubah lebar 175→242), dan tak ada
      // saudara lain yang mengiris bbox carrier (ikon lume berada DI LUAR
      // span-x huruf; ikon flex CTA berada SEBANDUNG label).
      if (carriers.length < 2) return null;
      const maxH = Math.max(...carriers.map((child) => child.rect[3]));
      for (const child of carriers) {
        if (child.rect[2] > maxH * 1.6) return null;
      }
      const bbox = {
        x0: first.rect[0],
        y0: top,
        x1: last.rect[0] + last.rect[2],
        y1: top + height,
      };
      const intersects = (r: [number, number, number, number]): boolean =>
        r[0] < bbox.x1 && r[0] + r[2] > bbox.x0 && r[1] < bbox.y1 && r[1] + r[3] > bbox.y0;
      for (const sibling of ownChildren) {
        if ((sibling.text ?? '').trim() || sibling.id === first.id) continue;
        if (intersects(sibling.rect)) return null;
      }
      return {
        carriers,
        padLeft: Math.max(0, Math.round(first.rect[0] - element.rect[0])),
        padTop: Math.max(0, Math.round(first.rect[1] - element.rect[1])),
      };
    })();
    if (inlineGlyphProof) {
      inlineGlyphHosts.push(element.id);
      for (const child of inlineGlyphProof.carriers) {
        const nodeChild = children.find((candidate) => candidate.id === child.id);
        if (!nodeChild) continue;
        delete nodeChild.layout;
        if (nodeChild.sizing) {
          delete nodeChild.sizing.width;
          delete nodeChild.sizing.minHeight;
        }
        // Matriks identitas pada span inline diabaikan browser — buang agar
        // tidak menyesatkan pembaca spec.
        if (nodeChild.visual) delete nodeChild.visual.transform;
      }
      if (nodeLayout) {
        // flex/grid memaksa item jadi block-level → innerText meliputi baris;
        // alur inline butuh display blok polos.
        delete nodeLayout.display;
        delete nodeLayout.direction;
        delete nodeLayout.gap;
        delete nodeLayout.align;
        delete nodeLayout.justify;
        delete nodeLayout.columns;
        nodeLayout.paddingLeft = `${inlineGlyphProof.padLeft}px`;
        nodeLayout.paddingTop = `${inlineGlyphProof.padTop}px`;
      }
    }
    // Copy induk = teks langsungnya saja: buang bagian yang sudah dibawa anak
    // yang dipertahankan. Tanpa ini induk yang punya anak inline (<em>, <sup>)
    // kehilangan copy-nya ("yang diingat" -> '', "52" hilang) atau merender
    // dobel. Posisi absolut per simpul menyusun ulang barisnya dengan benar.
    const ownText = (full: string): string => {
      const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();
      const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let out = full;
      for (const kidText of carried) {
        if (!flat(out).includes(flat(kidText))) continue;
        // Frasa terpanjang dulu (urutan `carried`). Hapus HANYA kemunculan
        // berbatas kata, spasi boleh beda (\n vs spasi). `replace` buta
        // memotong kata induk: div per-karakter ("W","m") menghapus huruf
        // pertama "Wij" → "ij".
        const flexible = kidText.trim().split(/\s+/).map(escapeRe).join('\\s+');
        const re = new RegExp(`(^|[^\\p{L}\\p{N}])${flexible}(?![\\p{L}\\p{N}])`, 'u');
        out = out.replace(re, '$1');
      }
      // Baris eksplisit (<br>) dipertahankan; hanya spasi horizontal yang runtuh.
      return out
        .replace(/[ \t]+/g, ' ')
        .split('\n')
        .map((line) => line.trim())
        .join('\n')
        .replace(/^\n+|\n+$/g, '');
    };
    // STAGE111: pembungkus langsung kontainer `denseRaster` (mis. <button>
    // yang membungkus kartu showcase dense) membawa `innerText` seluruh UI
    // ter-prune di dalam anak dense tsb. Bila anak dense menutup ≥50% luas
    // induk, teks mentah induk yang tersisa adalah kebocoran isi raster dan
    // tidak boleh diemisikan ulang (anak non-dense tetap membawa teksnya sendiri).
    const elemArea = Math.max(1, element.rect[2] * element.rect[3]);
    const wrappedDenseChild = childElements.some(
      (kid) => denseBoundIds.has(kid.id) && (kid.rect[2] * kid.rect[3]) / elemArea >= 0.5,
    );
    const content = denseBoundIds.has(element.id) || wrappedDenseChild
      ? undefined // STAGE97/111: teks host/pembungkus kontainer denseRaster sudah tercakup di dalam raster `shot`
      : composedByChildren
        ? undefined
        : element.text
          ? hasChildText && childElements.length > 0
            ? ownText(element.text) || undefined
            : element.text
          : undefined;

    // DOM child order and whitespace are observed, never inferred from an
    // average glyph width. Older traces without this channel stay on the
    // measured layout path instead of receiving site-specific nudges.
    // Segmen teks inline yang isinya sudah dibawa anak (innerText host
    // mengulang teks anak: "FAQs" di span + segmen "\nFAQs") dibuang saat
    // komposisi penuh — anak tetap dirender di posisi absolutnya.
    const rawSegments = element.inline?.every(segment =>
      !('childId' in segment) || children.some(child => child.id === segment.childId))
      ? element.inline : [];
    const contentSegments = composedByChildren
      ? rawSegments.filter(segment =>
          'childId' in segment ||
          !carried.some(text => stripWs(text) === stripWs('text' in segment ? segment.text ?? '' : '')))
      : rawSegments;

    // ── Sintesis segmen dari bukti penanda (emoji ikon-font) ─────────────────
    // Host teks dengan anak ikon yang TANPA kanal `inline` (sensor hanya
    // merekam segmen bila teks langsung + semua anak phrasing — locomotive
    // elem_186: alamat = <address><a>…, teks tinggal di dalam <a>). Penanda
    // emoji di teks host ADALAH provenance posisi: karakter itu asli di DOM
    // (U+1F7E0 dst. digambar ikon font brand — sudah ter-capture), dan anak
    // yang teksnya muncul di teks host adalah anchor tempat ia menggantikan
    // dirinya sendiri. Sintesis: konsumsi teks berurutan, potong di tiap
    // anchor (urutan kemunculan HARUS cocok urutan geometri, jika tidak
    // abort), anak tanpa penanda disisipkan setelah ekor terurut (y,x).
    // Approximation terdokumentasi: koma di ekor bisa salah sisi ikon —
    // alur mengalir tetap jauh lebih dekat ke referensi daripada scramble
    // kotak absolut + teks blok dobel.
    const synthesizedSegments = (() => {
      if (contentSegments.length > 0 || !element.text || composedByChildren) return null;
      const flat = (v: string): string => (v ?? '').replace(/\s+/g, '');
      const text = element.text;
      const textFlat = flat(text);
      if (!textFlat) return null;
      // Semua anak WAJIB membawa teks: anak tanpa teks (svg ikon murni) tak
      // bisa ditempatkan dalam alur — ia tetap absolut dan menabrak teks yang
      // mengalir (lume elem_21: tombol Search icon+text+icon → visual
      // 0.2789→0.0899 saat guard ini belum ada).
      if (ownChildren.some((child) => !flat(child.text ?? '').length)) return null;
      // Teks terformat (`pre`/`code`) = whitespace adalah identitas — jalur
      // absolut per-token sudah piksel-setia (lume elem_68/77/91: blok kode
      // sintaks turun 0.86→0.19 saat mengalir).
      if (['pre', 'code', 'textarea'].includes(element.tag)) return null;
      const candidates = ownChildren
        .filter((child) => flat(child.text ?? '').length > 0)
        .map((child) => ({ child, token: flat(child.text ?? '') }));
      // Anchor inti: penanda non-ASCII (emoji/piktograf ikon-font) atau
      // multi-karakter. Bila host punya anchor inti, kata satu-karakter ASCII
      // ('&' span cuberto) juga sah sebagai anchor — menolaknya menghilangkan
      // anak dari segmen sementara anak tetap dirender → teks dobel.
      const isMarker = (token: string): boolean =>
        token.length > 1 || [...token].some((ch) => (ch.codePointAt(0) ?? 0) > 0x2000);
      const markerAnchors = candidates.filter((c) => isMarker(c.token) && textFlat.includes(c.token));
      if (markerAnchors.length === 0) return null;
      const anchors = candidates.filter((c) => textFlat.includes(c.token));
      if (anchors.length === 0) return null;
      // Konsumsi berurutan: posisi kemunculan tiap anchor dalam T harus
      // monotonik terhadap urutan geometri (y, x); bila silang → tak bisa
      // di-resolve, abort. Anchor yang punya anak ter-pertahankan juga
      // abort: menjadikannya inlineEmbed memindahkan titik koordinat anak
      // absolutnya (cuberto elem_7 '&' dengan elem_8 bersarang: elem_8
      // bergeser −274px).
      const geoOrder = [...anchors].sort((a, b) =>
        a.child.rect[1] - b.child.rect[1] || a.child.rect[0] - b.child.rect[0]);
      for (const anchor of geoOrder) {
        if ((childrenOf.get(anchor.child.id) ?? []).length > 0) return null;
      }
      let cursor = 0;
      const spans: Array<{ start: number; end: number; anchor: typeof anchors[number] }> = [];
      for (const anchor of geoOrder) {
        const at = textFlat.indexOf(anchor.token, cursor);
        if (at < 0) return null;
        spans.push({ start: at, end: at + anchor.token.length, anchor });
        cursor = at + anchor.token.length;
      }
      // Peta flat→raw index untuk memotong teks ASLI (dengan \n) apa adanya.
      const rawIndexOfFlat = (flatIdx: number): number => {
        let seen = 0;
        for (let i = 0; i < text.length; i += 1) {
          if (seen === flatIdx) return i;
          if (!/\s/.test(text[i]!)) seen += 1;
        }
        return text.length;
      };
      const segments: Array<{ text?: string; childId?: string; br?: boolean }> = [];
      let prevRawEnd = 0;
      let flatCursor = 0;
      const hostFs = element.style?.fs ?? 16;
      const colGapThreshold = Math.max(24, hostFs * 2);
      let prevAnchorRect: [number, number, number, number] | null = null;
      for (const span of spans) {
        const flatStart = textFlat.indexOf(span.anchor.token, flatCursor);
        if (flatStart < 0) return null;
        const flatEnd = flatStart + span.anchor.token.length;
        const rawStart = rawIndexOfFlat(flatStart);
        // Celah raw sejak akhir anchor sebelumnya (spasi antar kata WAJIB
        // terbawa — tanpa ini kata-kata bergabung: 'Digitaldesign').
        const gap = text.slice(prevRawEnd, rawStart);
        // STAGE115: dua anak sebaris TANPA teks host di antaranya (gap hanya spasi/kosong)
        // namun terpisah celah piksel besar (> 2em, mis. tabel 4-kolom "Collaborator" …
        // 122px … "Nama" … "↗") adalah baris kolom grid/flex, BUKAN prosa inline.
        const currRect = span.anchor.child.rect;
        if (
          prevAnchorRect &&
          gap.trim().length === 0 &&
          Math.abs(currRect[1] - prevAnchorRect[1]) <= Math.max(6, hostFs * 0.5) &&
          currRect[0] - (prevAnchorRect[0] + prevAnchorRect[2]) > colGapThreshold
        ) {
          return null;
        }
        prevAnchorRect = currRect;
        if (gap.length > 0) {
          segments.push({ text: gap.replace(/\n{2,}/g, '\n') });
        }
        segments.push({ childId: span.anchor.child.id });
        prevRawEnd = rawIndexOfFlat(flatEnd);
        flatCursor = flatEnd;
      }
      const tail = text.slice(prevRawEnd);
      if (tail.length > 0) {
        segments.push({ text: tail.replace(/\n{2,}/g, '\n') });
      }
      // Anak tanpa penanda (membawa teksnya sendiri, mis. 'Canada🦉H2R 1W1')
      // disisipkan setelah ekor, terurut (y, x) — approximasi terdokumentasi.
      const insertions = candidates
        .filter((c) => !textFlat.includes(c.token) && !anchors.some((a) => a.child.id === c.child.id))
        .sort((a, b) => a.child.rect[1] - b.child.rect[1] || a.child.rect[0] - b.child.rect[0]);
      for (const insertion of insertions) {
        segments.push({ childId: insertion.child.id });
      }
      // Validitas: semua childId harus anak ter-pertahankan.
      const ids = new Set(children.map((child) => child.id));
      if (!segments.every((segment) => !segment.childId || ids.has(segment.childId))) return null;
      // Host wajib menyumbang kata sendiri di antara anchor — kecuali saat
      // komposisi multi-anchor (≥2): headline cuberto 'Digital design &
      // development agency' tersusun penuh oleh 5 span kata + celah spasi —
      // segmennya justru alur yang benar. Degenerate = SATU anchor menelan
      // seluruh teks (elem_47 brittany) → abort.
      const hasOwnWords = segments.some((segment) => segment.text && segment.text.trim().length > 0);
      if (spans.length < 2 && !hasOwnWords) return null;
      synthesizedSegmentHosts.push(element.id);
      return segments;
    })();
    const effectiveSegments =
      contentSegments.length > 0
        ? contentSegments
        : synthesizedSegments && synthesizedSegments.length > 0
          ? (synthesizedSegments as typeof contentSegments)
          : [];

    // STAGE103: bila sisa teks host (`content` hasil ownText) adalah EKOR setelah
    // gabungan teks anak-berteks (anak = prefix dari element.text), jangan render
    // content sebelum children — tandai contentAfterChildren agar react-generator
    // merender children lebih dulu. Anak tetap di node.children (absolut, geometri
    // delta=[0,0,0,0] utuh — tidak diubah jadi inlineEmbed seperti contentSegments),
    // sehingga teks DOM menjadi "CHAIR U, COMING SOON", bukan "…, COMING SOONCHAIR U".
    const contentAfterChildren = (() => {
      if (!content || contentSegments.length > 0 || effectiveSegments.length > 0) return false;
      if (!hasChildText || childElements.length === 0) return false;
      const flatOf = (v: string) => v.replace(/\s+/g, '');
      const hostFlat = flatOf(element.text ?? '');
      const ownFlat = flatOf(content);
      // Teks anak pertama yang benar-benar berteks (carriedDomOrder bisa mengandung
      // duplikat teks wrapper bersarang — contoh ottoobjects elem_13/14 sama-sama
      // "CHAIR U" — jadi cukup cek prefiks dari kemunculan pertama).
      const firstChildText = carriedDomOrder.find((t) => flatOf(t).length > 0) ?? '';
      if (!hostFlat || !ownFlat || !firstChildText) return false;
      // Suffix murni: host diawali teks anak pertama dan diakhiri sisa teks host,
      // tanpa overlap (ownText sudah menghapus seluruh teks anak dari host).
      return (
        hostFlat.length > ownFlat.length &&
        hostFlat.startsWith(flatOf(firstChildText)) &&
        hostFlat.endsWith(ownFlat)
      );
    })();

    // Kontainer scroll horizontal native (h-pass): shelf terlepas dari scroll
    // vertikal — jangan digandakan menjadi scrub translateX; biarkan pengguna
    // menscrollnya secara horizontal (paritas perilaku dengan referensi, F6).
    if (element.hscroll && nodeLayout) nodeLayout.overflowX = 'auto';

    // Elemen fixed (navbar): kunci viewport secara native + z agar menimpa
    // konten yang discroll di bawahnya (paritas header situs referensi).
    // Pengecualian kritis: kanvas latar full-viewport (isBackgroundFixedCanvasEl)
    // WAJIB tetap di zIndex 0 agar tidak mengubur <main> (zIndex 10).
    if (fixedRootIds.has(element.id) && nodeLayout) {
      nodeLayout.position = 'fixed';
      if (isBackgroundFixedCanvasEl(element)) {
        nodeLayout.zIndex = depth > 1 ? -1 : 0;
      } else if (element.style?.zi !== undefined && element.style.zi > 0) {
        nodeLayout.zIndex = Math.max(30, Math.min(999, element.style.zi));
      } else {
        nodeLayout.zIndex = 30;
      }
    }

    // Elemen sticky Fase G: kunci-viewport bersyarat native. `top` = level
    // kunci terukur; penempatan pra-kunci dikembalikan ke posisi dokumen via
    // mt-/ml- (sizing.offsetY/offsetX di bawah) karena posisi statis sticky =
    // atas induk, bukan rect dokumen.
    const stickyTop = stickyInfo.get(element.id)?.top;
    if (stickyTop !== undefined && nodeLayout && !stickyInertIds.has(element.id)) {
      nodeLayout.position = 'sticky';
      nodeLayout.inset = `left-[0px] top-[${stickyTop}px]`;
      // STAGE91: preserve explicitly measured CSS z-index so sticky graphic
      // backdrops (z-index: 1) stay behind higher-z narrative cards (z-index: 2/3).
      nodeLayout.zIndex = element.style?.zi !== undefined ? element.style.zi : 30;
    }

    const node: STDIRNode = {
      id: element.id,
      tag: element.tag,
      kind: children.length > 0 ? 'container' : 'leaf',
      role,
      ...(visual ? { visual } : {}),
      ...(nodeLayout ? { layout: nodeLayout } : {}),
      ...(sizing ? { sizing } : {}),
      ...(typography ? { typography } : {}),
      ...(content && effectiveSegments.length === 0 ? { content } : {}),
      ...(contentAfterChildren ? { contentAfterChildren: true } : {}),
      ...(effectiveSegments.length > 0 ? { contentSegments: effectiveSegments } : {}),
      ...(element.trig ? { trigger: element.trig } : {}),
      children,
    };
    // Inline children keep their measured paint transform and flow in the
    // original text sequence. Preserve the source's wrapping policy.
    if (node.contentSegments) {
      for (const segment of node.contentSegments) {
        const childId = segment.childId ?? segment.imgId;
        if (!childId) continue;
        const child = node.children.find((candidate) => candidate.id === childId);
        if (!child) continue;
        child.visual = { ...(child.visual ?? {}), inlineEmbed: true };
        delete child.layout;
        // Margin terukur HANYA di jalur ini: anak mengalir inline sehingga
        // margin memengaruhi posisi render (panah ml-1 brittany = 4px dari
        // lebar host 120.42px). Anak absolut memperoleh margin lewat
        // kompensasi offset — meng-emisi keduanya menggeser dobel.
        const source = byId.get(childId);
        if (source?.style?.ml || source?.style?.mr || source?.style?.mt || source?.style?.mb) {
          child.sizing = { ...(child.sizing ?? {}) };
          if (source.style.ml) child.sizing.marginLeft = source.style.ml;
          if (source.style.mr) child.sizing.marginRight = source.style.mr;
          if (source.style.mt) child.sizing.marginTop = source.style.mt;
          if (source.style.mb) child.sizing.marginBottom = source.style.mb;
        }
        // Per-glyph split text often arrives as "K\no\nr\no\nk\n\ns…". jsxText
        // turns those newlines into <br/>, so an inline word becomes a vertical
        // column and blows the host height (Brittany "Korok seeds" Δh +260).
        if (child.content) child.content = collapseInlineLetterSplit(child.content);
        // Let inline text size from glyphs — locked box sizes fight the host
        // wrap and create baseline/x drift on links (Brittany Klaviyo/Composer).
        if (child.sizing && (child.role === 'text' || child.role === 'button' || child.tag === 'a' || child.tag === 'span')) {
          delete child.sizing.width;
          delete child.sizing.minHeight;
        }
      }
      // Defensive: never keep flex/grid on a contentSegments host — those
      // modes override inline wrapping even after children lose layout.
      if (node.layout) {
        delete node.layout.display;
        delete node.layout.direction;
        delete node.layout.gap;
        delete node.layout.align;
        delete node.layout.justify;
        delete node.layout.columns;
      }
    }
    return node;
  };

  const inFlowRoots = roots.filter((child) => !isOutOfFlowElement(child, 1));
  const rootNode: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    layout: inFlowRoots.length >= 2 ? inferLayout(inFlowRoots, [0, 0, viewportWidth, trace.metadata.totalScrollHeight]) : undefined,
    children: roots.map((element) => toNode(element, 1)),
  };

  // ── Slot-pin: sticky dibatasi fase pin terukurnya ──────────────────────────
  // Sticky yang fase kuncinya terverifikasi (element.pin ≥80px) berakhir JAUH
  // sebelum pelepasan alami CSS (dasar containing block) akan meleset
  // menutupi konten di bawahnya (pudding: elem_177 sticky top-45 meleset
  // 4.390px menutupi <summary> elem_215 → interaksi replay gagal klik).
  // Slot div seukuran fase = containing block sticky → lepas tepat pada
  // pelepasan terukur. pointer-events none: kartu live tidak mengintervensi
  // klik (terukur: elementFromPoint mengenai summary di situs asli).
  const wrapPinSlots = (node: STDIRNode): void => {
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i]!;
      const childEl = byId.get(child.id);
      let replaced = false;
      if (
        child.layout?.position === 'sticky' &&
        childEl?.pin?.length &&
        (childEl.states?.length ?? 0) >= 4
      ) {
        // Gabungkan fase pin beruntun (celah ≤250px): elem_177 = [12700→17100]
        // + [17126→19900] = satu masa pin 12700→19900.
        const phases = [...childEl.pin].sort((a, b) => a[0] - b[0]);
        let my0 = phases[0]![0];
        let my1 = phases[0]![1];
        for (const phase of phases.slice(1)) {
          if (phase[0] - my1 <= 250) my1 = Math.max(my1, phase[1]);
          else {
            my0 = phase[0];
            my1 = phase[1];
          }
        }
        // Run konstan-y states: bukti perilaku TERPANJANG (elem_147 ter-pin
        // hingga s≈0,93 — jauh melewati fase terverifikasi 11200px).
        const maxScroll = Math.max(1, trace.metadata.totalScrollHeight - (trace.metadata.viewport?.[1] ?? 900));
        const sts = childEl.states
          .filter((s) => typeof s.y === 'number' && typeof s.s === 'number')
          .sort((a, b) => a.s - b.s);
        let runRelease = 0;
        if (sts.length >= 4) {
          let runY = sts[0]!.y;
          let runLen = 1;
          const runs: Array<{ s: number; len: number }> = [];
          for (let k = 1; k <= sts.length; k += 1) {
            const s = sts[k];
            if (s && Math.abs(s.y - runY) <= 8) {
              runLen += 1;
            } else {
              runs.push({ s: sts[k - 1]!.s ?? 0, len: runLen });
              runY = s?.y ?? runY;
              runLen = 1;
            }
          }
          const longest = runs.sort((a, b) => b.len - a.len)[0];
          if (longest && longest.len >= 4) runRelease = longest.s * maxScroll;
        }
        let releaseScroll = Math.max(my1, runRelease);
        const parentEl = childEl.p ? byId.get(childEl.p) : undefined;
        const topInset = stickyInfo.get(child.id)?.top;
        const insetTopMatch = /top-\[(-?[\d.]+)px\]/.exec(child.layout.inset ?? '');
        const top = topInset ?? (insetTopMatch ? Number.parseFloat(insetTopMatch[1]!) : 0);
        // STAGE115: akhir pin hasil dense-scan terkuantisasi pada langkah kasar (~250px
        // pada halaman 50k px). Bila `settledGeometry` merekam elemen sticky (atau anak
        // langsungnya yang ikut terpin) sudah terlepas (renderedY < top - 4) pada stop
        // sesudah `releaseScroll`, hitung titik lepas presisi `scrollY + (renderedY - top)`
        // agar slot sticky tidak meleset satu langkah kasar di akhir dokumen.
        const settledForSlot = trace.metadata.settledGeometry ?? [];
        if (settledForSlot.length > 0 && releaseScroll < maxScroll - 4) {
          const probeIds = [
            child.id,
            ...(child.children ?? []).slice(0, 4).map((grand) => grand.id),
          ];
          const stepSlack = Math.max(200, (maxScroll / Math.max(1, trace.metadata.denseScanCount || 200)) * 2.5);
          for (const stop of settledForSlot) {
            if (stop.scrollY <= releaseScroll + 4) continue;
            let exact: number | null = null;
            for (const pid of probeIds) {
              const box = stop.boxes?.[pid]?.rendered;
              if (!box) continue;
              const elRef = byId.get(pid);
              const expectedTop = elRef ? top + (elRef.rect[1] - childEl.rect[1]) : top;
              if (box[1] < expectedTop - 4) {
                const candidateRelease = stop.scrollY + (box[1] - expectedTop);
                if (candidateRelease > 0 && Math.abs(candidateRelease - releaseScroll) <= stepSlack) {
                  exact = candidateRelease;
                  break;
                }
              }
            }
            if (exact !== null) {
              releaseScroll = exact;
              break;
            }
          }
        }
        const h = childEl.rect[3];
        const parentTop = parentEl ? parentEl.rect[1] : 0;
        const slotBottomAbs = releaseScroll + top + h;
        const slotH = Math.round(slotBottomAbs - parentTop);
        // Slot hanya memperpanjang masa pin (≥ elemen + 20%); pemisahan
        // pendek berarti fase selaras dengan pelepasan alami — biarkan.
        if (slotH > h * 1.2 && slotH > 200) {
          node.children[i] = {
            id: `${child.id}__slot`,
            tag: 'div',
            kind: 'container',
            role: 'section',
            layout: { position: 'absolute', inset: `left-[0px] top-[0px]` },
            sizing: { minHeight: `${slotH}px` },
            visual: { pointerEvents: 'none' },
            children: [child],
          };
          replaced = true;
        }
      }
      // Rekursi hanya ke anak TIDAK terbungkus: slot berisi sticky — membungkus
      // ulang menyebabkan rekursi tak berujung (slot di dalam slot).
      if (!replaced) wrapPinSlots(child);
    }
  };
  wrapPinSlots(rootNode);

  // ── AUDIT scroll-jack (cuberto): TIDAK diubah, dengan alasan terukur ───────
  // Situs scroll-jacked (cuberto) menyediakan ruang scroll lewat body yang
  // diperpanjang JS (live: docH 36052 vs rekonstruksi alami 13240).
  // Eksperimen memperpanjang minHeight body ke rentang live GAGAL TERUKUR:
  // 14 pemeriksaan kanal waktu (time:elem_XXX) berbalik gagal — geometri
  // scroll bergeser, konteks kedalaman rekaman kanal waktu tak lagi cocok.
  // Kelas ini butuh paradigma fixed-stage (panggung tetap + timeline replay),
  // bukan tambalan tinggi dokumen. Cuberto dipertahankan 88/4 jujur.

  // Document height floor: `totalScrollHeight` already equals `scrollHeight`
  // (`maxScroll + viewportHeight`), so never add an extra `+ viewportHeight`
  // (which inflated every page by +900px) and never stretch `fixed`/`sticky`
  // root chrome (like a 60px top navbar) to full document height.
  //
  // STAGE101: lantai tinggi dokumen dipasang pada ROOT node saja. Sebelumnya
  // loop ini meregangkan SEMUA anak lebar rootNode — pada situs tanpa <body>
  // hasil prune (mis. stripe: elem_0 <aside> banner 1440×36 bg:#0d1738) banner
  // ikut diregangkan menjadi 15521px dan meng-oklusi seluruh halaman
  // (occlusion:0.00/0.50 + POLARITY_INVERTED visual:0.00–0.50). Anak root kini
  // hanya boleh diregangkan bila benar-benar single document-root wrapper.
  const neededDocH = trace.metadata.totalScrollHeight;
  if (neededDocH > 0) {
    rootNode.sizing = { ...(rootNode.sizing ?? {}), minHeight: `${Math.round(neededDocH)}px` };
  }
  const CHROME_ROOT_TAGS = new Set(['aside', 'header', 'nav', 'footer']);
  const inFlowRootCount = inFlowRoots.length;
  for (const child of rootNode.children) {
    if (child.layout?.position === 'fixed' || child.layout?.position === 'sticky') continue;
    const el = byId.get(child.id);
    // Banner/chrome top-level (pengumuman, header, nav, footer) tidak pernah
    // diregangkan ke tinggi dokumen — pertahankan minHeight terukur aslinya.
    if (el && CHROME_ROOT_TAGS.has(el.tag)) continue;
    const wide = Number.parseFloat((child.sizing?.width ?? '0').replace('px', '')) || 0;
    if (wide < viewportWidth * 0.9 && child.children.length === 0) continue;
    const h = Number.parseFloat((child.sizing?.minHeight ?? '0').replace('px', '')) || 0;
    if (neededDocH <= h + 200) continue;
    // Hanya single document-root wrapper yang menerima floor: <body>, atau
    // satu-satunya anak in-flow non-chrome yang tingginya sudah
    // ≥ min(viewportHeight, neededDocH * 0.5).
    const isBodyWrapper = el?.tag === 'body';
    const isSingleWrapper = inFlowRootCount === 1 && h >= Math.min(viewportHeight, neededDocH * 0.5);
    if (!isBodyWrapper && !isSingleWrapper) continue;
    child.sizing = { ...(child.sizing ?? {}), minHeight: `${Math.round(neededDocH)}px` };
  }

  // ── Scroll-jack: tinggi seksi = rentang terlihat terukurnya ────────────────
  // Situs scroll-jacked memuai seksi-seksinya saat scroll (rentang scroll
  // live >> jumlah tinggi seksi pada s=0). Tanpa koreksi, kedalaman scroll
  // demo memetakan ke konten yang salah (cuberto stop 0,50: band hitam —
  // celah antara seksi pada layout ringkas). Tinggi tiap seksi root =
  // rentang scroll tempat kontennya terlihat (dari sampel settle
  // per-stop: stop dengan elemennya di viewport 0–900) + viewport.
  const settledSamplesJ = trace.metadata.settledGeometry ?? [];
  const totalRange = trace.metadata.totalScrollHeight ?? 0;
  const compactBottom = Math.max(
    ...elements.map((el) => el.rect[1] + el.rect[3]),
    0,
  );
  const jacked = totalRange - viewportHeight > compactBottom + 600 && settledSamplesJ.length >= 2;
  if (jacked) {
    for (const child of rootNode.children) {
      const el = byId.get(child.id);
      if (!el) continue;
      const elIds = new Set([el.id]);
      const collect = (e: CompactElement): void => {
        for (const k of elements) {
          if (k.p === e.id) {
            elIds.add(k.id);
            collect(k);
          }
        }
      };
      collect(el);
      const visibleScrolls: number[] = [];
      for (const sample of settledSamplesJ) {
        const boxes = sample.boxes ?? {};
        const inView = [...elIds].some((id) => {
          const b = boxes[id];
          return b && b.rendered[1] + b.rendered[3] > 0 && b.rendered[1] < viewportHeight;
        });
        if (inView) visibleScrolls.push(sample.scrollY);
      }
      if (visibleScrolls.length < 2) continue;
      const span = Math.max(...visibleScrolls) - Math.min(...visibleScrolls) + viewportHeight;
      const curH = Number.parseFloat((child.sizing?.minHeight ?? '0').replace('px', '')) || 0;
      if (span > curH + 400) {
        child.sizing = { ...(child.sizing ?? {}), minHeight: `${Math.round(span)}px` };
      }
    }
  }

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

  // Lengan geometri settle (urut progres) — hanya dipakai bila ≥2 stop.
  const settledSamples = (trace.metadata.settledGeometry ?? [])
    .slice()
    .sort((a, b) => a.progress - b.progress);
  const settledViewportHeight = trace.metadata.viewport?.[1] ?? 900;
  const settledUsable = settledSamples.length >= 2;
  // STAGE114A (A4): indeks opacity per stop dari lengan bersih (boxSampling pada
  // lengan referensi → metadata.expandedLayout). Hanya dipakai bila ada.
  const settledStopOpacity = new Map<string, Map<number, number>>();
  for (const sample of trace.metadata.expandedLayout ?? []) {
    for (const [id, box] of Object.entries(sample.boxes ?? {})) {
      if (box.opacity === undefined) continue;
      const value = Number.parseFloat(box.opacity);
      if (!Number.isFinite(value)) continue;
      const at = Math.round(sample.progress * 1000) / 1000;
      let byStop = settledStopOpacity.get(id);
      if (!byStop) settledStopOpacity.set(id, (byStop = new Map()));
      byStop.set(at, value);
    }
  }
  // Rentang scroll acuan stop settle (sama dengan applySettledGeometryTracks).
  const settledReferenceMax = Math.max(
    trace.metadata.totalScrollHeight - settledViewportHeight,
    ...settledSamples.map((sample) => sample.scrollY),
    1,
  );

  // ── Kunci geometri SETTLE: pose diam terakhir menggantikan pose masuk ──
  // Elemen ber-animasi masuk (ax) tercatat pada bbox pose masuk di s=0;
  // keadaan diam terukur (lengan settle, ≥2 stop terakhir sepakat) adalah
  // kotak yang dilihat pengguna dan yang difoto frame referensi. Simpul
  // absolute dikunci ke pose settle-nya (inset + size), dan pivot translate
  // hanya membawa drift antar stop relatif ke pose itu. Pin/sticky tidak
  // disentuh (mekanismenya sudah model lain, teruji di stop 0.25).
  const settledPose = new Map<string, { x: number; y: number; w: number; h: number }>();
  const settledOverridden = new Set<string>();
  // STAGE112A: simpul yang inset-nya dikunci ke pose settle DAN translasi
  // statisnya dikurangkan (staticPureTranslate) — konsumen drift perlu tahu
  // persis translasi mana yang sudah dibawa inset.
  const settledStaticSubtracted = new Set<string>();
  const lastSample = settledSamples[settledSamples.length - 1];
  const prevSample = settledSamples[settledSamples.length - 2];
  if (settledUsable && lastSample && prevSample) {
    // Stabilitas diukur pada offset LOKAL (relatif induk pada frame yang
    // sama) — kotak rendered selalu berbeda antar stop karena scroll ikut
    // memindahkan induknya; yang menentukan pose adalah posisi lokal + size.
    const localOf = (sample: SettledGeometrySample, id: string): [number, number, number, number] | null => {
      const box = sample.boxes[id];
      const parentId = byId.get(id)?.p;
      const parentBox = parentId ? sample.boxes[parentId] : undefined;
      if (!box || !parentBox) return null;
      return [box.rendered[0] - parentBox.rendered[0], box.rendered[1] - parentBox.rendered[1], box.rendered[2], box.rendered[3]];
    };
    const stableLocal = (id: string): boolean => {
      const a = localOf(lastSample, id);
      const b = localOf(prevSample, id);
      if (!a || !b) return false;
      return a.every((value, index) => Math.abs(value - b[index]!) <= 2);
    };
    for (const element of elements) {
      const parentId = element.p;
      if (!parentId || element.pin || stickyInfo.has(element.id)) continue;
      if (!stableLocal(element.id)) continue;
      const local = localOf(lastSample, element.id)!;
      // Kontrak layout s=0 mengukur viewport awal terhadap rect trace.
      // Elemen yang TERLIHAT di viewport awal tidak pernah dikunci: rect s=0
      // adalah klaim layoutnya, apa pun hasil pengukuran settle (elem_24/26
      // two26: paint.size 125.5×20 di dalam induk berotasi −7° — mengunci
      // AABB 127×35.1 lalu rotasi induk menerapkannya dua kali → delta h
      // +15.34). Di luar viewport awal tidak ada cek layout: kunci menang.
      const rect = element.rect;
      const vpWidth = trace.metadata.viewport?.[0] ?? 1440;
      const inInitialViewport = rect[1] < settledViewportHeight && rect[1] + rect[3] > 0 && rect[0] < vpWidth;
      if (inInitialViewport) continue;
      settledPose.set(element.id, {
        x: Math.round(local[0] * 10) / 10,
        y: Math.round(local[1] * 10) / 10,
        // Ukuran CSS pra-transform: offsetWidth/Height bebas rotasi. Kotak
        // rendered adalah AABB — menuliskannya sebagai width CSS pada simpul
        // di dalam induk berotasi memperbesar kotak dua kali (AABB → rotasi
        // lagi). Bila layout box tak tersedia, rendered tetap dipakai.
        w: lastSample.boxes[element.id]!.layout[2] > 0 ? lastSample.boxes[element.id]!.layout[2] : local[2],
        h: lastSample.boxes[element.id]!.layout[3] > 0 ? lastSample.boxes[element.id]!.layout[3] : local[3],
      });
    }
    const applySettledPose = (node: STDIRNode): void => {
      const pose = settledPose.get(node.id);
      const inset = node.layout?.inset;
      if (pose && node.layout?.position === 'absolute' && inset && /left-\[-?\d/.test(inset) && /top-\[-?\d/.test(inset)) {
        // STAGE111: pose.x/y dari settledGeometry adalah kotak PASCA-transform
        // (getBoundingClientRect). Bila simpul membawa transform statis 2D murni
        // dengan translasi (mis. translate(-50%,-50%) → matrix(1,0,0,1,-616,-266)),
        // menimpa inset tanpa mengurangi translasi tsb menerapkan translasi DUA KALI.
        const el = byId.get(node.id);
        const mStatic = node.visual?.transform ? parseMatrix2D(node.visual.transform) : null;
        const staticPureTranslate =
          mStatic !== null &&
          Math.abs(mStatic.a - 1) <= 0.02 &&
          Math.abs(mStatic.d - 1) <= 0.02 &&
          Math.abs(mStatic.b) <= 0.01 &&
          Math.abs(mStatic.c) <= 0.01 &&
          (Math.abs(mStatic.e) > 0.5 || Math.abs(mStatic.f) > 0.5) &&
          (!el || el.states.length <= 1 || el.states.every((st) => st.t === el.states[0]?.t && !st.ax?.t));
        const adjX = staticPureTranslate ? pose.x - mStatic.e : pose.x;
        const adjY = staticPureTranslate ? pose.y - mStatic.f : pose.y;
        const round1 = (value: number): string => `${Math.round(value * 10) / 10}px`;
        node.layout.inset = inset
          .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${round1(adjX)}]`)
          .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${round1(adjY)}]`);
        if (staticPureTranslate) settledStaticSubtracted.add(node.id);
        if (node.sizing) {
          // Jangan menghidupkan kembali kunci sizing yang sengaja dihapus:
          // teks inline ber-glyph sengaja tanpa width/minHeight (tuliskan
          // hanya kunci yang sudah ada — kartu two26 punya keduanya).
          if (node.sizing.width !== undefined) node.sizing.width = round1(pose.w);
          if (node.sizing.minHeight !== undefined) node.sizing.minHeight = round1(pose.h);
        }
        settledOverridden.add(node.id);
      }
      for (const child of node.children) applySettledPose(child);
    };
    applySettledPose(rootNode);
  }

  // ── Induk berotasi: ukuran CSS anak & inset dari balik-matriks ──────────
  // rect trace = AABB pasca-transform. Menuliskan AABB sebagai ukuran CSS di
  // dalam induk berotasi memutar kotak dua kali (elem_24/26 two26:
  // paint.size 125.5×20 di dalam induk −7° → AABB 127×35.1 ditulis sebagai
  // width → AABB kedua 50.3px tinggi → delta h +15.34; elem_26 +11.05).
  // Aturan (satu tingkat; rantai rotasi bertingkat di luar jangkauan):
  //   ukuran CSS anak  = paint.size (kotak pra-transform terukur),
  //   inset anak       = M⁻¹·(pusat AABB anak − pusat AABB induk) − size/2,
  //   ukuran CSS induk = solusi [|a|W+|b|H=aw; |c|W+|d|H=ah] — AABB induk
  //                      tetap sama, pusatnya tetap, tapi kini dalam frame
  //                      pra-transform anak-anaknya.
  const paintSizeById = new Map<string, [number, number]>();
  for (const el of elements) {
    if (el.paint?.size) paintSizeById.set(el.id, [el.paint.size[0], el.paint.size[1]]);
  }
  {
    const nodesById = new Map<string, STDIRNode>();
    const collectNodes = (node: STDIRNode): void => {
      nodesById.set(node.id, node);
      for (const child of node.children) collectNodes(child);
    };
    collectNodes(rootNode);
    const rotationOf = (node: STDIRNode | undefined): Mat2D | null => {
      const m = parseMatrix2D(node?.visual?.transform ?? null);
      if (!m) return null;
      return Math.abs(m.b) > 0.01 || Math.abs(m.c) > 0.01 ? m : null;
    };
    const round1 = (value: number): number => Math.round(value * 10) / 10;
    for (const element of elements) {
      const parentId = element.p;
      if (!parentId) continue;
      const node = nodesById.get(element.id);
      const parentNode = nodesById.get(parentId);
      const parentRot = rotationOf(parentNode);
      if (!node || !parentNode || !parentRot) continue;
      if (rotationOf(node)) continue;
      const cssSize = paintSizeById.get(element.id);
      const parentElement = byId.get(parentId);
      if (!cssSize || !parentElement) continue;
      const ccX = element.rect[0] + element.rect[2] / 2;
      const ccY = element.rect[1] + element.rect[3] / 2;
      const pcX = parentElement.rect[0] + parentElement.rect[2] / 2;
      const pcY = parentElement.rect[1] + parentElement.rect[3] / 2;
      const dx = ccX - pcX;
      const dy = ccY - pcY;
      const det = parentRot.a * parentRot.d - parentRot.b * parentRot.c;
      if (!Number.isFinite(det) || Math.abs(det) < 0.01) continue;
      const localCx = (parentRot.d * dx - parentRot.c * dy) / det;
      const localCy = (-parentRot.b * dx + parentRot.a * dy) / det;
      // Ukuran CSS induk dari sistem AABB (hanya bila grandparent tidak
      // berotasi): AABB = [|a|W + |b|H; |c|W + |d|H] — solusi memakai nilai
      // MUTLAK (komponen rotasi boleh negatif).
      const grandParentId = parentElement.p;
      const grandParentNode = grandParentId ? nodesById.get(grandParentId) : undefined;
      const grandParentElement = grandParentId ? byId.get(grandParentId) : undefined;
      const absA = Math.abs(parentRot.a), absB = Math.abs(parentRot.b);
      const absC = Math.abs(parentRot.c), absD = Math.abs(parentRot.d);
      const detAbs = absA * absD - absB * absC;
      const parentCssW = (parentElement.rect[2] * absD - parentElement.rect[3] * absB) / detAbs;
      const parentCssH = (parentElement.rect[3] * absA - parentElement.rect[2] * absC) / detAbs;
      const parentUsable =
        rotationOf(grandParentNode) === null &&
        Number.isFinite(parentCssW) && Number.isFinite(parentCssH) &&
        parentCssW > 0 && parentCssH > 0;
      const inset = node.layout?.inset ?? '';
      if (
        parentUsable &&
        node.layout?.position === 'absolute' && /left-\[-?\d/.test(inset) && /top-\[-?\d/.test(inset)
      ) {
        // Anak: pusat lokal = setengah ukuran CSS induk BARU + offset lokal
        // terukur; inset = pusat lokal − setengah ukuran CSS anak.
        const childCenterX = parentCssW / 2 + localCx;
        const childCenterY = parentCssH / 2 + localCy;
        node.layout.inset = inset
          .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${round1(childCenterX - cssSize[0] / 2)}px]`)
          .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${round1(childCenterY - cssSize[1] / 2)}px]`);
        // STAGE112A: inset ditulis ulang di frame pra-transform induk (pusat
        // AABB) — pengurangan translasi statis dari applySettledPose tidak
        // berlaku lagi di sini.
        settledStaticSubtracted.delete(node.id);
        if (node.sizing) {
          // Ukuran CSS pra-transform: paint.size adalah pengukuran eksplisit
          // — tulis meski kunci sebelumnya dihapus (teks ber-glyph), karena
          // AABB matematika rotasi mensyaratkan kotak pra-transform ini.
          node.sizing.width = `${round1(cssSize[0])}px`;
          node.sizing.minHeight = `${round1(cssSize[1])}px`;
        }
        settledOverridden.add(node.id);
      }
      if (parentUsable && parentNode.sizing) {
        // Induk: jangkar PUSAT AABB — inset baru = pusat AABB − origin
        // grandparent − setengah ukuran CSS baru. AABB hasil rotasi kotak
        // baru tetap sama (pusat dipertahankan), tetapi kini ukuran CSS-nya
        // benar dalam frame pra-transform anak-anaknya.
        const parentInset = parentNode.layout?.inset ?? '';
        if (grandParentElement && parentNode.layout && /left-\[-?\d/.test(parentInset) && /top-\[-?\d/.test(parentInset)) {
          const newInsetX = round1(pcX - parentCssW / 2 - grandParentElement.rect[0]);
          const newInsetY = round1(pcY - parentCssH / 2 - grandParentElement.rect[1]);
          parentNode.layout.inset = parentInset
            .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${newInsetX}px]`)
            .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${newInsetY}px]`);
        }
        if (parentNode.sizing.width !== undefined) parentNode.sizing.width = `${round1(parentCssW)}px`;
        if (parentNode.sizing.minHeight !== undefined) parentNode.sizing.minHeight = `${round1(parentCssH)}px`;
        settledOverridden.add(parentNode.id);
      }
    }
  }

  // ── Konsistensi deteksi terkunci: SATU predikat untuk dua konsumen ────────
  // toNode mengemisikan `position:fixed` lewat cabang p===1; suppress trek
  // kompensasi (`lm`) selama ini membaca fixedSubtreeIds — dua detektor yang
  // tidak saling mengunci. Locomotive elem_7: p=1 di 80 state → fixed
  // diemisikan, `fixedSubtreeIds` tidak menerimanya (dy −225 < 500) → trek
  // wrapper `lm` 0→5698 (= maxScroll) tetap terpasang di atas kunci CSS.
  // Predikat disalin kata-per-kata dari cabang p isPinnedFixed agar emisi dan
  // supresi tidak bisa saling mendahului lagi.
  const pinnedEmissionIds = new Set<string>();
  for (const el of elements) {
    if (el.style?.pos === 'sticky') continue;
    if (el.states.length > 0 && (el.states.length >= 2 || el.style?.pos === 'fixed') && el.states.every((s) => s.p === 1)) {
      pinnedEmissionIds.add(el.id);
    }
  }

  // STAGE112A: indeks simpul FINAL (setelah applySettledPose + blok induk
  // berotasi) — translasi statis `visual.transform` dibaca dari sini oleh
  // arm drift settle.
  const nodesById = new Map<string, STDIRNode>();
  {
    const indexNodes = (node: STDIRNode): void => {
      nodesById.set(node.id, node);
      for (const child of node.children) indexNodes(child);
    };
    indexNodes(rootNode);
  }

  for (const element of elements) {
    if (element.states.length === 0) continue;
    let timeline = buildTracks(element, element.states, trace.metadata.totalScrollHeight, heroMedia, heroAnchor, hxOwners, scrollScale, fixedSubtreeIds, new Set(stickyInfo.keys()), fixedHideIds, childHideIds, stickySubtreeIds, stickyInertIds, pinnedEmissionIds, isTransformScroll, unreliableLmIds, settledStopOpacity);
    // Elemen yang posisi viewport-nya dimiliki CSS (root fixed/evidence,
    // root sticky, sticky inert) tidak boleh menerima drift settle: offset
    // "anak terkunci − induk menggulir" adalah kompensasi scroll, bukan gerak
    // (brittany elem_2: header sticky, viewport-y 0 konstan di 80 state,
    // drift settle 0→2959.6 = maxScroll → hero terdorong keluar viewport
    // di stop 0.25+). Anak-anak DI DALAM root tetap diproses — gerak
    // internalnya nyata (kartu marquee two26 di dalam body fixed).
    if (settledUsable && !stickyInfo.has(element.id) && !element.pin && !fixedRootIds.has(element.id) && !stickyInertIds.has(element.id)) {
      timeline = applySettledGeometryTracks(
        timeline,
        element,
        element.p ? byId.get(element.p) : undefined,
        settledSamples,
        trace.metadata.totalScrollHeight,
        settledViewportHeight,
        settledOverridden.has(element.id),
        // STAGE112A: drift relatif ke pose statis inset (rect − translasi
        // statis yang dikurangkan), lihat staticTranslateOfTransform.
        staticTranslateOfTransform(nodesById.get(element.id)?.visual?.transform),
        settledStaticSubtracted.has(element.id),
      );
    } else if (settledUsable && (fixedRootIds.has(element.id) || fixedHideIds.has(element.id) || childHideIds.has(element.id))) {
      // STAGE114: elemen terkunci-viewport — kotak settle per stop mengalahkan
      // state sweep yang path-dependent / ter-dekimasi (lihat reconcileLockedTrackAtStops).
      timeline = reconcileLockedTrackAtStops(timeline, element, settledSamples, settledReferenceMax, scrollScale, settledViewportHeight);
    }
    if (timeline) kinetics.push(applyMeasuredPinRange(timeline, element.pin, scrollScale));
    for (const triggerTimeline of buildTriggerTimeline(element, scrollScale)) kinetics.push(triggerTimeline);
  }

  // STAGE112B: pemilik `x-window` — dokumen itu sendiri yang bergulir ke kanan.
  // Gerak sumbu-X tidak tercatat di `states` (hanya `y`) dan `lm` memerlukan
  // induk ter-retensi yang diam, sementara body ikut bergulir → tanpa ini
  // kandidat diam. Elemen yang MENGALIR bersama window (anak langsung akar
  // gulir: body/html; atau akar trace bila keduanya tidak ter-retensi) mendapat
  // track translateX 0 → −rentang sepanjang progres — model "panggung fixed +
  // track" STAGE108. Elemen terkunci (p=1 di semua state / position:fixed)
  // tidak digerakkan; elemen yang sudah punya track translateX sendiri
  // dibiarkan (dua track kanal sama saling menimpa).
  const horizontalWindowRange = trace.metadata.scrollDriver?.driver === 'x-window'
    ? (trace.metadata.scrollDriver.horizontal?.range ?? 0)
    : 0;
  if (horizontalWindowRange > 0) {
    const scrollRoot = elements.find((el) => el.tag === 'body') ?? elements.find((el) => el.tag === 'html');
    const isAncestorOfScrollRoot = (id: string): boolean => {
      for (let cursor = scrollRoot?.p; cursor; cursor = byId.get(cursor)?.p) if (cursor === id) return true;
      return false;
    };
    const ownsTranslateX = new Set(
      kinetics.flatMap((timeline) => timeline.tracks.filter((track) => track.property === 'translateX').map((track) => track.targetId.replace(/__wrap$/, ''))),
    );
    for (const el of elements) {
      const flows = scrollRoot
        ? el.p === scrollRoot.id || (!el.p && el !== scrollRoot && !isAncestorOfScrollRoot(el.id))
        : !el.p;
      if (!flows || el.states.length === 0) continue;
      if (el.states.every((st) => st.p === 1) || el.style?.pos === 'fixed' || pinnedEmissionIds.has(el.id) || ownsTranslateX.has(el.id)) continue;
      const track: STDIRTrack = {
        targetId: el.id,
        property: 'translateX',
        pivots: [{ progress: 0, value: 0 }, { progress: 1, value: -horizontalWindowRange }],
      };
      const existing = kinetics.find((timeline) => timeline.id === `tl_${el.id}`);
      if (existing) existing.tracks.push(track);
      else kinetics.push({ id: `tl_${el.id}`, triggerId: el.id, start: 'top bottom', end: 'bottom top', scrub: true, tracks: [track] });
    }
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
      ...(trace.metadata.scrollDriver ? { scrollDriver: trace.metadata.scrollDriver } : {}),
    },
  };

  if (trace.interactions?.length) spec.interactions = trace.interactions;
  const rawTimeTracks = deriveTimeTracks(trace);
  // STAGE114 (GPU 60fps parity): trek waktu (`timeTracks`) bersifat satu-kali (`onEnter`,
  // menetap di `to`). Bila elemen sudah memiliki scroll-track pada sumbu `translateX`/`translateY`
  // yang sama DAN `settledGeometry` membuktikan pergeseran pasca-trigger berbalik/berbeda > 4px
  // dari `t.to` (mis. navbar fixed show/hide: 0 → −76 @0.25 → 0 @0.5 → −76 @0.75 → 0 @1.0),
  // trek satu-kali pasti bertentangan dengan referensi — pertahankan scroll-track-nya.
  const settledGeomsForTime = trace.metadata.settledGeometry ?? [];
  const scrollTrackKeys = new Set<string>();
  for (const tl of spec.kinetics) {
    for (const tr of tl.tracks) scrollTrackKeys.add(`${tr.targetId}:${tr.property}`);
  }
  const timeTracks = rawTimeTracks.filter((t) => {
    if (t.property !== 'translateX' && t.property !== 'translateY') return true;
    if (!scrollTrackKeys.has(`${t.targetId}:${t.property}`)) return true;
    const axis = t.property === 'translateX' ? 0 : 1;
    const triggerProgress = t.trigger?.kind === 'scroll' ? t.trigger.progress : 0;
    const afterStops = settledGeomsForTime.filter((sg) => sg.progress > triggerProgress + 0.01 && sg.boxes?.[t.targetId]);
    if (afterStops.length === 0) return true;
    const contradicts = afterStops.some((sg) => {
      const box = sg.boxes[t.targetId]!;
      const disp = (box.rendered?.[axis] ?? 0) - (box.layout?.[axis] ?? 0);
      return Math.abs(disp - t.to) > 4;
    });
    return !contradicts;
  });
  if (timeTracks.length > 0) spec.timeTracks = timeTracks;
  // STAGE112B: mesin status INTERAKSI yang menguasai visibility/opacity sebuah
  // simpul (atau turunannya) tetap berkuasa — jangan kunci tersembunyi secara
  // statis (menu hover yang dibuka lewat interaksi).
  {
    // HANYA mesin status interaksi: track waktu (opacity/transform) tidak bisa
    // membuat elemen `visibility:hidden` tampak di sumber — track opacity
    // "warisan" (fade entrance leluhur) pada thumbnail tersembunyi garonzi1925
    // dulu membuka kembali elemen yang menyembunyikannya.
    const owned = new Set<string>();
    for (const graph of spec.interactions ?? []) {
      for (const state of Object.values(graph.states)) {
        for (const [id, value] of Object.entries(state)) {
          if ('visibility' in value.style || 'opacity' in value.style) owned.add(id);
        }
      }
    }
    if (owned.size > 0) {
      const mark = (node: STDIRNode): boolean => {
        let isOwned = owned.has(node.id);
        for (const child of node.children) isOwned = mark(child) || isOwned;
        if (isOwned) owned.add(node.id);
        return isOwned;
      };
      mark(rootNode);
      const unhide = (node: STDIRNode): void => {
        if (node.visual?.visibility === 'hidden' && owned.has(node.id)) delete node.visual.visibility;
        for (const child of node.children) unhide(child);
      };
      unhide(rootNode);
    }
  }
  // Interaction-owned properties and time tracks cannot also be scroll scrubs.
  const interactionProperties = new Map<string, Set<string>>();
  for (const graph of spec.interactions ?? []) for (const [id, value] of Object.entries(graph.states[graph.initial] ?? {})) {
    const props = interactionProperties.get(id) ?? new Set<string>();
    for (const prop of Object.keys(value.style)) props.add(prop);
    interactionProperties.set(id, props);
  }
  spec.kinetics = spec.kinetics.map(timeline => ({ ...timeline, tracks: timeline.tracks.filter(track => {
    const props = interactionProperties.get(track.targetId);
    return !props?.has(track.property) && !(props?.has('transform') && /^(translate|scale|rotate|skew)/.test(track.property)) &&
      !timeTracks.some(t => t.targetId === track.targetId && t.property === track.property);
  }) })).filter(t => t.tracks.length > 0);
  // STAGE114: pin di dalam lapisan transform yang tidak berada di origin viewport
  // memakai `pinType: 'transform'` (setelah sanitasi track agar bukti statis
  // dibaca dari pohon akhir).
  spec.kinetics = applyTransformPinType(spec.kinetics, { root: rootNode });

  // ── Keadaan awal kanal scrub HARUS tertulis di style ─────────────────────
  // `tl.set(target, {...}, 0)` di runtime tidak dijamin ter-render pada
  // playhead 0 (zero-duration tween di posisi 0 + scrub: GSAP hanya merender
  // tween yang "mulai"). pudding elem_91: overlay krem 1440x900 terukur
  // opacity 0 di s=0, hanya hidup di pivot scrub — dirender OPAK, menutup
  // 24/24 label (elem_9 "VICE" dll). Bakar pivot pertama (progress 0) timeline
  // scrub ke visual simpul; scrub GSAP menimpa style inline saat berjalan,
  // jadi tidak ada konflik. Timeline ber-trigger dikecualikan: nilai from-nya
  // hanya berlaku SAAT PICU (immediateRender:false), bukan keadaan s=0.
  {
    const nodeById = new Map<string, STDIRNode>();
    const indexNodes = (node: STDIRNode): void => {
      nodeById.set(node.id, node);
      for (const child of node.children) indexNodes(child);
    };
    indexNodes(rootNode);
    for (const timeline of spec.kinetics) {
      if (timeline.isTrigger) continue;
      for (const track of timeline.tracks) {
        if (track.property !== 'opacity') continue;
        const first = track.pivots[0];
        if (!first || first.progress !== 0 || typeof first.value !== 'number') continue;
        const node = nodeById.get(track.targetId);
        if (!node || node.visual?.opacity !== undefined) continue;
        node.visual = { ...node.visual, opacity: first.value };
      }
    }
  }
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
    lockedCompensationTracks: findLockedCompensationTracks(spec),
    duplicateTextNodes: findDuplicateTextNodes(spec),
    inlineGlyphHosts: [...inlineGlyphHosts],
    synthesizedSegmentHosts: [...synthesizedSegmentHosts],
  };

  // ── Trek doc-position dari sampel settle (scroll-jack) ────────────────────
  // Situs scroll-jacked memuai seksi-seksinya saat scroll: posisi dok elemen
  // di bawahnya bergeser turun progresif (cuberto: kartu 3925 → 16882).
  // Sampel settle per-stop merekam posisi rendered (viewport) tiap elemen →
  // posisi dok = scrollY + rendered.y. Elemen dengan drift >600px dari
  // layout statisnya mendapat trek translateY dari sampel tersebut — replay
  // mendorong elemen sesuai pertumbuhan layout live, paritas tiap stop.
  const expandSamples = trace.metadata.settledGeometry ?? [];
  const maxScrollLive = Math.max(
    1,
    (trace.metadata.totalScrollHeight ?? 0) - viewportHeight,
  );
  let expandTracks = 0;
  if (expandSamples.length >= 3) {
    const walkExpand = (node: STDIRNode): void => {
      const el = byId.get(node.id);
      if (el && !el.states.some((st) => st.t)) {
        const perStop: Array<{ s: number; docY: number }> = [];
        for (const sample of expandSamples) {
          const b = (sample.boxes ?? {})[el.id];
          if (b) perStop.push({ s: sample.progress, docY: sample.scrollY + b.rendered[1] });
        }
        perStop.sort((a, b) => a.s - b.s);
        if (perStop.length >= 3) {
          const staticTop = perStop[0]!.docY;
          const drift = Math.max(...perStop.map((p) => Math.abs(p.docY - staticTop)));
          if (drift > 600) {
            const pivots = [{ s: 0, value: 0 }];
            for (const point of perStop) {
              pivots.push({ s: point.s, value: Math.round(point.docY - staticTop) });
            }
            kinetics.push({
              id: `tl_${el.id}_expand`,
              triggerId: el.id,
              start: 'top top',
              end: 'bottom bottom',
              scrub: true,
              tracks: [
                {
                  targetId: el.id,
                  property: 'translateY',
                  pivots: pivots.map((p) => ({ progress: p.s, value: p.value })),
                },
              ],
            });
            expandTracks += 1;
          }
        }
      }
      for (const child of node.children) walkExpand(child);
    };
    walkExpand(rootNode);
  }


  return { spec, report };
}

/**
 * Pemeriksaan provenance teks (dinamis, dijalankan pada setiap build): konten
 * host yang GABUNGAN teks turunan daunnya — dalam urutan DOM — sama dengan
 * konten host itu tanda duplikat render (host mencetak salinan di alur di
 * samping anak absolutnya; lume elem_8 "Lume" + span huruf "L","u","m","e").
 * Host dengan `contentSegments` dikecualikan: jalur segmen tidak pernah
 * mencetak `content`, anaknya melebur ke dalam baris konten.
 */
export function findDuplicateTextNodes(spec: STDIRSpec): string[] {
  const stripWs = (value: string): string => (value ?? '').replace(/\s+/g, '');
  const leafText = (node: STDIRNode): string => {
    if (node.children.length === 0) return stripWs(node.content ?? '');
    return node.children.map(leafText).join('');
  };
  const flagged: string[] = [];
  const walk = (node: STDIRNode): void => {
    const content = stripWs(node.content ?? '');
    if (content && !node.contentSegments?.length && node.children.length > 0) {
      if (node.children.map(leafText).join('') === content) {
        flagged.push(node.id);
      }
    }
    for (const child of node.children) walk(child);
  };
  walk(spec.root);
  return flagged;
}

/**
 * Pemeriksaan konsistensi gerak terkunci (dinamis, dijalankan pada setiap
 * build): simpul yang posisi viewport-nya dimiliki CSS (`position: fixed`
 * atau `sticky`) tidak boleh membawa trek `translateY` yang menjangkau
 * ≈ seluruh rentang scroll — itu kompensasi scroll yang dihitung dua kali
 * (brittany elem_2: drift settle 0→2959.6 = maxScroll pada header fixed;
 * locomotive elem_7: wrapper `lm` +5698 = maxScroll pada stage fixed).
 * Span kecil sah: slide/hide lokal elemen terkunci (nav-hide −225px).
 */
export function findLockedCompensationTracks(spec: STDIRSpec): string[] {
  const viewport = spec.metadata?.viewport?.[1] ?? 900;
  const maxScroll = Math.max(1, (spec.metadata?.totalScrollHeight ?? viewport) - viewport);
  const positions = new Map<string, string>();
  const index = (node: STDIRNode): void => {
    positions.set(node.id, node.layout?.position ?? '');
    for (const child of node.children) index(child);
  };
  index(spec.root);
  const flagged: string[] = [];
  for (const timeline of spec.kinetics ?? []) {
    for (const track of timeline.tracks) {
      if (track.property !== 'translateY') continue;
      const id = track.targetId.replace(/__wrap$/, '');
      if (!['fixed', 'sticky'].includes(positions.get(id) ?? '')) continue;
      const pivots = track.pivots;
      if (pivots.length < 2) continue;
      const first = pivots[0]!.value;
      const last = pivots[pivots.length - 1]!.value;
      if (typeof first !== 'number' || typeof last !== 'number') continue;
      if (Math.abs(last - first) >= 0.8 * maxScroll) {
        flagged.push(`${id} (${timeline.id}: 0→${Math.round(last)}px ≈ maxScroll ${Math.round(maxScroll)})`);
      }
    }
  }
  return flagged;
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
