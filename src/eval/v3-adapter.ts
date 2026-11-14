import type { CompactElement, ProbeOutput, ProbeRunResult } from '../probe/types.js';
import type {
  CanonicalClass,
  EvaluationReportV3,
  HorizontalChannelInput,
  KinematicVector11D,
  MediaChannelInput,
  ObservabilityReport,
  SpatialNode,
  TrajectorySample,
} from './metrics-v3.js';
import { evaluateSpatiotemporalV3, isTextBearingNode, normalizeTextAlign, SVG_INTERNAL_TAGS } from './metrics-v3.js';
import { diagnoseAnchorFlow, diagnoseGeometry, diagnosticsToViolations, GEOMETRY_DISPLACEMENT_TOL_PX } from './vai-diagnostics.js';
import { candidateEnvironment, compareEvaluationContext, referenceEnvironment } from './protocol.js';
import { clipRevealScalar } from '../dsl/clip.js';
import { buildCanonicalMediaGraph } from '../dsl/media-canonical.js';

function decompose(m: number[]): { t: number[]; s: number[]; r: number[] } {
  const R = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => m[c * 4 + r]!));
  if (Math.abs(R[3]![3]!) > 1e-12 && Math.abs(R[3]![3]! - 1) > 1e-12) {
    const w = R[3]![3]!;
    for (const row of R) for (let i = 0; i < 4; i++) row[i] = row[i]! / w;
  }
  const t = [R[0]![3]!, R[1]![3]!, R[2]![3]!];
  const row = [R[0]!.slice(0, 3), R[1]!.slice(0, 3), R[2]!.slice(0, 3)];
  const norm = (v: number[]) => Math.sqrt(v.reduce((a, b) => a + b * b, 0));
  let sx = norm(row[0]!) || 1;
  row[0] = row[0]!.map((v) => v / sx);
  let kxy = row[0]!.reduce((a, b, i) => a + b * row[1]![i]!, 0);
  row[1] = row[1]!.map((v, i) => v - row[0]![i]! * kxy);
  const sy = norm(row[1]!) || 1;
  row[1] = row[1]!.map((v) => v / sy);
  kxy /= sy;
  let kxz = row[0]!.reduce((a, b, i) => a + b * row[2]![i]!, 0);
  row[2] = row[2]!.map((v, i) => v - row[0]![i]! * kxz);
  let kyz = row[1]!.reduce((a, b, i) => a + b * row[2]![i]!, 0);
  row[2] = row[2]!.map((v, i) => v - row[1]![i]! * kyz);
  const sz = norm(row[2]!) || 1;
  row[2] = row[2]!.map((v) => v / sz);
  const deg = (x: number) => (x * 180) / Math.PI;
  const clamp = (x: number) => Math.max(-1, Math.min(1, x));
  return {
    t,
    s: [sx, sy, sz],
    r: [deg(Math.atan2(row[2]![1]!, row[2]![2]!)), deg(Math.asin(clamp(-row[2]![0]!))), deg(Math.atan2(row[1]![0]!, row[0]![0]!))],
  };
}

function parseMatrix(value: string | null): number[] | null {
  if (!value || !value.includes('matrix')) return null;
  const body = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'));
  const nums = body.split(',').map((x) => Number.parseFloat(x.trim()));
  if (nums.length === 16) return nums;
  if (nums.length === 6) {
    const [a, b, c, d, e, f] = nums as number[];
    return [a!, b!, 0, 0, c!, d!, 0, 0, 0, 0, 1, 0, e!, f!, 0, 1];
  }
  return null;
}

function clipReveal(clip?: string | null): number | undefined {
  // Satu penafsir dengan builder (Pilar 3): fraksi area terlihat 2D.
  return clipRevealScalar(clip ?? undefined) ?? 1;
}

// Kanal hx di trajektori VERTIKAL selalu 0 di kedua arm: tidak ada arm yang
// menggeser scrollLeft selama V-pass. Pemetaan lama "progress vertikal →
// indeks seri scrollLeft" mengarang lintasan yang tak pernah terjadi di
// referensi; kanal horizontal kini dinilai dari H-pass (evaluateHorizontalChannel).
function vec(ax: { t?: number[]; s?: number[]; r?: number[] } | null | undefined, o: number, clip?: string | null): KinematicVector11D {
  return {
    tx: ax?.t?.[0] ?? 0, ty: ax?.t?.[1] ?? 0, tz: ax?.t?.[2] ?? 0,
    sx: ax?.s?.[0] ?? 1, sy: ax?.s?.[1] ?? 1, sz: ax?.s?.[2] ?? 1,
    rx: ax?.r?.[0] ?? 0, ry: ax?.r?.[1] ?? 0, rz: ax?.r?.[2] ?? 0,
    opacity: o, hx: 0, clipReveal: clipReveal(clip),
  };
}

// ── P1: text-align terukur ─────────────────────────────────────────────────

type TextAlignContract = 'all-start-default' | 'explicit' | 'none';

/**
 * Sensor v3 merekam text-align SETIAP simpul tetapi memfilter 'start' sebagai
 * noise, jadi di trace bridge "tanpa ta" berarti 'start' (terukur). Probe
 * kandidat menulis ta eksplisit. Trace probe v2 lama tidak mengukurnya.
 */
function textAlignContract(trace: ProbeOutput): TextAlignContract {
  const declared = trace.metadata.observability?.textAlign;
  if (declared === 'all') return 'all-start-default';
  if (declared === 'explicit') return 'explicit';
  if ((trace.metadata.source ?? '').startsWith('st-dir v3')) return 'all-start-default';
  return trace.elements.some((element) => element.ta !== undefined) ? 'explicit' : 'none';
}

function measuredTextAlign(element: CompactElement, contract: TextAlignContract): string | undefined {
  if (element.ta) return normalizeTextAlign(element.ta);
  return contract === 'all-start-default' ? 'left' : undefined;
}

// ── P2: graf kanonik ────────────────────────────────────────────────────────

/** Id wrapper yang dibangkitkan kompilator (react-generator: `__wrap`, `__stack`). */
const COMPILER_WRAPPER_ID = /__(wrap|stack)$/;

const ATOMIC_HOST_TAGS = new Set(['svg', 'video', 'picture', 'mux-player', 'mux-video', 'model-viewer', 'canvas', 'iframe']);
const MEDIA_HOST_TAGS = new Set(['img', ...ATOMIC_HOST_TAGS]);

/**
 * Id elemen yang subtree-nya mengandung teks (langsung atau lewat anak).
 * Kontainer seperti ini tetap mengecat glyph anak-anaknya, jadi warna
 * computed-nya relevan — beda dengan wrapper ikon kosong yang hanya
 * mewarisi `color` tanpa mengecat apa pun.
 */
function textSubtreeIds(elements: CompactElement[]): Set<string> {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const ids = new Set<string>();
  for (const element of elements) {
    if (!element.text || element.text.trim().length === 0) continue;
    ids.add(element.id);
    let current = element.p;
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      seen.add(current);
      ids.add(current);
      current = byId.get(current)?.p;
    }
  }
  return ids;
}

/**
 * CSS `color` on a media host or an empty inline wrapper is inherited state,
 * not evidence of painted pixels.  The v3 sensor cannot inspect SVG `fill`
 * paint reliably, so appearance comparison must not turn that inherited value
 * into a false text-color mismatch (COLLINS arrow/icon residuals).
 *
 * `textInSubtree` menutup asimetri lintas-arm yang menjadi false positive
 * nyata (h1 referensi menyimpan teks langsung, kandidat merender h1 sebagai
 * div dengan teks di span anak): kontainer yang subtree-nya berteks juga
 * permukaan glyph, jadi `color` miliknya diukur — bukan "transparent".
 */
function measuredPaintedColor(element: CompactElement, textInSubtree = false): string | undefined {
  const tag = element.tag.toLowerCase();
  if (MEDIA_HOST_TAGS.has(tag) || SVG_INTERNAL_TAGS.has(tag)) return undefined;
  // Host media kanonik (wrapper div ber-`data-media-host`): tidak punya warna
  // teks; warna warisan div (#15140f) bukan cat teks (video moremedia).
  if ((element as { mh?: number }).mh === 1) return undefined;
  // Teks outline (fill transparan, -webkit-text-fill-color): tidak ada cat
  // fill; membandingkan `color` warisan induk = false positive (marquee).
  if ((element.style as { tfc?: string } | undefined)?.tfc === 'transparent') return undefined;
  // A retained link/list/button can be the styled parent of a text leaf, so
  // its color remains relevant even when the compact trace stores no direct
  // text on that parent. Empty spans, on the other hand, are the transparent
  // arrow/icon wrappers seen in COLLINS and must not inherit paint semantics.
  if (!element.text || element.text.trim().length === 0) {
    if (!['a', 'button', 'li'].includes(tag) && !textInSubtree) return undefined;
  }
  return element.style?.c;
}

/** Batas atomik: isi simpul ini adalah satu aset (markup SVG, pemutar ber-shadow). */
function isAtomicHost(element: CompactElement): boolean {
  const tag = element.tag.toLowerCase();
  return ATOMIC_HOST_TAGS.has(tag) || element.atomic === 1 || (tag.includes('-') && Boolean(element.shadow));
}

/** Leluhur q-path (semantik `parent_path` bridge: host bayangan melepas sufiks 's'). */
function qAncestors(id: string): string[] {
  if (!id.startsWith('q')) return [];
  let path = id.slice(1).split('#')[0] ?? '';
  const out: string[] = [];
  while (path.includes('.')) {
    let head = path.slice(0, path.lastIndexOf('.'));
    if (head.endsWith('s')) head = head.slice(0, -1);
    out.push(`q${head}`);
    path = head;
  }
  return out;
}

function ancestorsOf(element: CompactElement, byId: Map<string, CompactElement>): CompactElement[] {
  const viaPath = qAncestors(element.id).map((id) => byId.get(id)).filter((node): node is CompactElement => Boolean(node));
  if (viaPath.length > 0) return viaPath;
  const out: CompactElement[] = [];
  const seen = new Set<string>();
  let current = element.p;
  while (current && !seen.has(current)) {
    seen.add(current);
    const ancestor = byId.get(current);
    if (!ancestor) break;
    out.push(ancestor);
    current = ancestor.p;
  }
  return out;
}

export function canonicalClassOf(element: CompactElement, byId: Map<string, CompactElement>, coalesced: Set<string>): CanonicalClass {
  if (coalesced.has(element.id)) return 'atomic-internal';
  if (ancestorsOf(element, byId).some(isAtomicHost)) return 'atomic-internal';
  const tag = element.tag.toLowerCase();
  if (element.role === 'media' || element.media === 1 || element.atomic === 1 || MEDIA_HOST_TAGS.has(tag)) return 'media-host';
  if ((element.text ?? '').trim().length > 0) return 'semantic';
  if (element.role === 'heading' || element.role === 'button' || ['input', 'textarea', 'select'].includes(tag)) return 'semantic';
  return 'structural';
}

// ── P3: kanal horizontal ────────────────────────────────────────────────────

function compareQ(a: string, b: string): number {
  const pa = a.replace(/^q/, '').split('.');
  const pb = b.replace(/^q/, '').split('.');
  for (let index = 0; index < Math.min(pa.length, pb.length); index += 1) {
    const diff = Number.parseInt(pa[index]!, 10) - Number.parseInt(pb[index]!, 10);
    if (diff !== 0 && Number.isFinite(diff)) return diff;
  }
  return pa.length - pb.length;
}

function buildHorizontalInput(
  reference: ProbeOutput,
  candidate: ProbeOutput,
  refById: Map<string, CompactElement>,
): HorizontalChannelInput {
  const hpass = candidate.metadata.observability?.hpass;
  const genById = new Map(candidate.elements.map((element) => [element.id, element]));
  // Indeks scroller referensi = urutan dokumen scroller saat H-pass.
  const refScrollers = reference.elements
    .filter((element) => element.hscroll && typeof element.hscroll === 'object')
    .sort((a, b) => compareQ(a.id, b.id));

  const scrollers: HorizontalChannelInput['scrollers'] = refScrollers.map((scroller, refIndex) => {
    const refRange = Math.max(0, scroller.hscroll!.sw - scroller.hscroll!.cw);
    const contained = reference.elements.filter((element) =>
      element.id !== scroller.id && ancestorsOf(element, refById).some((ancestor) => ancestor.id === scroller.id));
    const containedIds = new Set(contained.map((element) => element.id));

    let genScroller = hpass?.scrollers.find((entry) => entry.id === scroller.id) ?? null;
    if (!genScroller && hpass) {
      let best = 0;
      for (const entry of hpass.scrollers) {
        const overlap = entry.contains.filter((id) => containedIds.has(id)).length;
        if (overlap > best) {
          best = overlap;
          genScroller = entry;
        }
      }
    }
    const genKey = genScroller ? String(genScroller.index) : null;
    const refKey = String(refIndex);
    const elements = contained
      .filter((element) => genById.has(element.id))
      .map((element) => ({
        id: element.id,
        ref: element.hx?.[refKey] ?? [],
        gen: genKey ? genById.get(element.id)!.hx?.[genKey] ?? [] : null,
      }));
    return {
      id: scroller.id,
      refRange,
      genId: genScroller?.id ?? null,
      genRange: genScroller ? Math.max(0, genScroller.sw - genScroller.cw) : null,
      elements,
    };
  });

  return { observed: hpass?.executed === true, stepPx: hpass?.stepPx ?? 25, scrollers };
}

/**
 * Motion coupling satu arm: rata-rata |Δhost − Δcontent| pada grid progress
 * bersama (Tahap 6.1). Sampling tiap situs bisa berbeda (decimation/keyframe
 * selection), jadi kedua trajektori diinterpolasi ke grid yang sama sebelum
 * dibandingkan — bukan per-indeks state. Jika rentang progress bersama terlalu
 * kecil, hasilnya null = UNMEASURED (bukan violation).
 */
function motionCouplingOf(elements: CompactElement[], hostId: string, contentId?: string): number | null {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const host = byId.get(hostId);
  const content = contentId ? byId.get(contentId) : host;
  if (!host || !content) return null;

  // `lm` adalah gerak LOKAL terhadap parent; membandingkan lm host vs content
  // di kedalaman berbeda = apel vs jeruk (foodnia: host div bergerak 749px,
  // child video residual 0 — bukan decoupling). Karena itu bandingkan gerak
  // ABSOLUT dokumen: jumlah lm sepanjang rantai leluhur, diinterpolasi pada
  // grid progress bersama.
  const seriesCache = new Map<string, Array<{ progress: number; lm: [number, number] }>>();
  const series = (element: CompactElement): Array<{ progress: number; lm: [number, number] }> => {
    const cached = seriesCache.get(element.id);
    if (cached) return cached;
    const built = element.states
      .map((state) => ({ progress: state.s, lm: state.lm ?? [0, 0] as [number, number] }))
      .sort((a, b) => a.progress - b.progress)
      .filter((point, index, all) => index === 0 || point.progress > all[index - 1]!.progress);
    seriesCache.set(element.id, built);
    return built;
  };

  const lmAt = (points: Array<{ progress: number; lm: [number, number] }>, progress: number): [number, number] => {
    if (points.length === 0) return [0, 0];
    if (progress <= points[0]!.progress) return points[0]!.lm;
    const last = points[points.length - 1]!;
    if (progress >= last.progress) return last.lm;
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!;
      const b = points[index]!;
      if (progress <= b.progress) {
        const span = b.progress - a.progress;
        const t = span > 0 ? (progress - a.progress) / span : 0;
        return [a.lm[0] + (b.lm[0] - a.lm[0]) * t, a.lm[1] + (b.lm[1] - a.lm[1]) * t];
      }
    }
    return last.lm;
  };

  // Tahap 7.3: gerak elemen sendiri = lm + ax.t (transform terdekomposisi);
  // leluhur menyumbang lm. Mutasi yang hanya memakai transform CSS (ax) kini
  // terdeteksi, bukan hanya wrapper local-motion.
  const axSeries = (element: CompactElement): Array<{ progress: number; t: [number, number] }> =>
    element.states
      .map((state) => ({ progress: state.s, t: [state.ax?.t?.[0] ?? 0, state.ax?.t?.[1] ?? 0] as [number, number] }))
      .sort((a, b) => a.progress - b.progress);
  const axAt = (element: CompactElement, progress: number): [number, number] => {
    const points = axSeries(element);
    if (points.length === 0) return [0, 0];
    if (progress <= points[0]!.progress) return points[0]!.t;
    const last = points[points.length - 1]!;
    if (progress >= last.progress) return last.t;
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!;
      const b = points[index]!;
      if (progress <= b.progress) {
        const span = b.progress - a.progress;
        const t = span > 0 ? (progress - a.progress) / span : 0;
        return [a.t[0] + (b.t[0] - a.t[0]) * t, a.t[1] + (b.t[1] - a.t[1]) * t];
      }
    }
    return last.t;
  };

  const absoluteLmAt = (element: CompactElement, progress: number): [number, number] => {
    const ownAx = axAt(element, progress);
    let x = ownAx[0];
    let y = ownAx[1];
    let current: CompactElement | undefined = element;
    let depth = 0;
    while (current && depth < 64) {
      const local = lmAt(series(current), progress);
      x += local[0];
      y += local[1];
      current = current.p ? byId.get(current.p) : undefined;
      depth += 1;
    }
    return [x, y];
  };

  const hostSeries = series(host);
  const contentSeries = series(content);
  if (hostSeries.length < 2 || contentSeries.length < 2) return null;
  const lo = Math.max(hostSeries[0]!.progress, contentSeries[0]!.progress);
  const hi = Math.min(hostSeries[hostSeries.length - 1]!.progress, contentSeries[contentSeries.length - 1]!.progress);
  if (hi - lo < 0.1) return null;

  const SAMPLES = 12;
  let sum = 0;
  let previousOffset: [number, number] | null = null;
  for (let index = 0; index <= SAMPLES; index += 1) {
    const progress = lo + ((hi - lo) * index) / SAMPLES;
    const hostAbs = absoluteLmAt(host, progress);
    const contentAbs = absoluteLmAt(content, progress);
    const offset: [number, number] = [hostAbs[0] - contentAbs[0], hostAbs[1] - contentAbs[1]];
    if (previousOffset) {
      sum += Math.abs(offset[0] - previousOffset[0]) + Math.abs(offset[1] - previousOffset[1]);
    }
    previousOffset = offset;
  }
  return sum / SAMPLES;
}

/**
 * Tahap 6: input kanal diagnostik media.
 *
 * Sisi referensi memakai graf kanonik penuh. Sisi kandidat dipetakan lewat ID
 * yang memang dirender (host/content/poster adalah `data-node` layer), bukan
 * klaster ulang: probe kandidat tidak merekam `src`/`media` dan `lm` per-node
 * bisa berbeda, sehingga cluster-ulang memecah satu media menjadi beberapa
 * entri palsu. Bila kandidat tidak merender layer content (jalur legacy:
 * host = media), host dipakai sebagai content — delta 0, bukan false positive.
 */
export function buildMediaChannelInput(
  reference: ProbeOutput,
  candidateElements: CompactElement[],
  options: { expectedArm?: 'canonical' | 'legacy' } = {},
): MediaChannelInput {
  const refMediaGraph = buildCanonicalMediaGraph(reference.elements);
  const genById = new Map(candidateElements.map((element) => [element.id, element]));
  const refById = new Map(reference.elements.map((element) => [element.id, element]));
  const box = (rect: readonly number[]): [number, number, number, number] =>
    [rect[0]!, rect[1]!, rect[2]!, rect[3]!];

  // Tahap 6.1: status readiness arm referensi. Trace lama tanpa protokol
  // media dianggap OBSERVED (perilaku lama); videos:0 dengan waited=true =
  // UNOBSERVED (COLLINS: player belum terhidrasi saat protokol berjalan).
  // Tahap 7.4: trace tanpa metadata media = UNOBSERVED (bukan OBSERVED implisit).
  const mediaEnv = reference.metadata.environment?.media;
  const referenceReadiness: 'OBSERVED' | 'UNOBSERVED' | 'TIMEOUT' = !mediaEnv
    ? 'UNOBSERVED'
    : mediaEnv.timedOut
      ? 'TIMEOUT'
      : mediaEnv.videos > 0 && mediaEnv.videosReady >= mediaEnv.videos
        ? 'OBSERVED'
        : 'UNOBSERVED';

  /**
   * Readiness per-media dari elemen SUMBER referensi (Tahap 7.4):
   * OBSERVED = terukur dan siap; UNOBSERVED = terukur tapi belum siap;
   * UNMEASURED = trace lama tanpa bukti readiness (gate tidak aktif).
   */
  const entryReadiness = (sourceId?: string): 'OBSERVED' | 'UNOBSERVED' | 'UNMEASURED' => {
    const element = sourceId ? refById.get(sourceId) : undefined;
    if (!element) return 'UNMEASURED';
    const tag = element.tag.toLowerCase();
    if (tag === 'video' || tag === 'mux-video' || element.mediaType === 'video') {
      if (element.vr === undefined) return 'UNMEASURED';
      return element.vr >= 2 ? 'OBSERVED' : 'UNOBSERVED';
    }
    if (tag === 'img' || tag === 'picture' || tag === 'media-poster-image') {
      if (element.ic === undefined) return 'UNMEASURED';
      return element.ic === 1 ? 'OBSERVED' : 'UNOBSERVED';
    }
    return 'UNMEASURED';
  };

  return {
    referenceReadiness,
    ...(options.expectedArm ? { expectedArm: options.expectedArm } : {}),
    entries: refMediaGraph.media
      .filter((entry) => entry.lifecycle)
      .map((entry) => {
        const contentId = entry.content?.nodeId;
        const posterId = entry.poster?.nodeId;
        const genHost = genById.get(entry.hostId);
        // Mode diamati dari marker DOM kandidat (`data-media-host/poster/content`).
        const mode: 'canonical' | 'legacy' | 'absent' = genHost?.mh === 1
          ? 'canonical'
          : genHost
            ? 'legacy'
            : 'absent';
        const genContentDistinct = Boolean(contentId && contentId !== entry.hostId);
        const genContent = genContentDistinct ? genById.get(contentId!) : undefined;
        const genPoster = posterId ? genById.get(posterId) : undefined;
        // Poster native = atribut pada elemen content/host (marker mp), bukan
        // layer <img> — tetap dihitung sebagai poster tersedia.
        const markerPoster = genContent?.mp === 1 ? genContent : genHost?.mp === 1 ? genHost : undefined;
        const genPosterRect = genPoster
          ? box(genPoster.rect)
          : markerPoster
            ? box(markerPoster.rect)
            : undefined;
        // canonical: contentRect hanya bila layer benar-benar ada — layer yang
        // hilang harus terdeteksi, bukan dipalsukan dari host. legacy: host
        // menjadi content (delta 0) karena memang tidak punya layer.
        const genContentRect = mode === 'canonical'
          ? (genContent ? box(genContent.rect) : undefined)
          : (genHost ? box(genHost.rect) : undefined);
        return {
          hostId: entry.hostId,
          ...(contentId ? { contentId } : {}),
          ...(posterId ? { posterId } : {}),
          readiness: entryReadiness(entry.content?.sourceNodeId ?? entry.hostId),
          ref: {
            hostRect: entry.phases.readiness.ready,
            ...(entry.content ? { contentRect: entry.content.rect } : {}),
            ...(entry.poster ? { posterRect: entry.poster.rect } : {}),
            // Layer dengan id sintetis (`__content`) tidak ada di referensi —
            // pakai elemen SUMBER-nya agar baseline motion referensi benar-benar
            // terukur (Tahap 7.1), bukan UNMEASURED yang menyamarkan nol.
            motion: motionCouplingOf(
              reference.elements,
              entry.hostId,
              contentId && refById.has(contentId) ? contentId : entry.content?.sourceNodeId,
            ),
          },
          gen: {
            ...(genHost ? { hostRect: box(genHost.rect) } : {}),
            ...(genContentRect ? { contentRect: genContentRect } : {}),
            ...(genPosterRect ? { posterRect: genPosterRect } : {}),
            motion: motionCouplingOf(candidateElements, entry.hostId, mode === 'canonical' ? contentId : undefined),
            mode,
            contentLayerPresent: mode === 'canonical' && Boolean(genContent),
          },
        };
      }),
  };
}

export function evaluateV3(
  reference: ProbeOutput,
  candidate: ProbeRunResult,
  options: { expectedArm?: 'canonical' | 'legacy' } = {},
): EvaluationReportV3 {
  const refNodes: SpatialNode[] = [];
  const genNodes: SpatialNode[] = [];
  const refTraj: TrajectorySample[] = [];
  const genTraj: TrajectorySample[] = [];

  const genById = new Map(candidate.elements.map((e) => [e.id, e]));
  const refById = new Map(reference.elements.map((e) => [e.id, e]));
  const refAlignContract = textAlignContract(reference);
  const genAlignContract = textAlignContract(candidate);
  // Klasifikasi "permukaan glyph" harus simetris antar-arm: id yang sama bisa
  // menyimpan teks langsung di satu arm dan di anak-anaknya di arm lain.
  const refTextSubtree = textSubtreeIds(reference.elements);
  const genTextSubtree = textSubtreeIds(candidate.elements);

  // Deteksi topologi (tabrakan media) berjalan atas SELURUH simpul kandidat:
  // stack media dengan id shadow-path tidak ter-match ke referensi, jadi graf
  // id-matched saja akan melewatkannya (F7 palsu-negatif).
  const genAllNodes: SpatialNode[] = candidate.elements.map((e) => ({
    id: e.id,
    tag: e.tag,
    x: e.rect[0],
    y: e.rect[1],
    w: e.rect[2],
    h: e.rect[3],
    textAlign: measuredTextAlign(e, genAlignContract),
    clipPath: e.clip,
    text: e.text,
    color: measuredPaintedColor(e, genTextSubtree.has(e.id)),
    bgColor: e.style?.bg,
    fontFamily: e.style?.ff,
    fontSize: e.style?.fs !== undefined ? `${e.style.fs}px` : undefined,
    fontWeight: e.style?.fw !== undefined ? String(e.style.fw) : undefined,
  }));

  // Kontrak AST yang sama dengan builder (Pilar 2 + Tahap 3): node media yang
  // menempati kotak visual sama dilebur ke satu representatif; anggota yang
  // dilebur adalah internal atomik, bukan simpul yang hilang. Graf kanonik
  // membungkus koalesensi yang sama, jadi nilai droppedIds identik.
  const refMediaGraph = buildCanonicalMediaGraph(reference.elements);
  const coalescedRefIds = refMediaGraph.droppedIds;
  const mediaInput = buildMediaChannelInput(reference, candidate.elements, options);

  const classById = new Map<string, CanonicalClass>();
  const alignCoverage = { evaluated: 0, reference: 0, candidate: 0, both: 0 };

  for (const e of reference.elements) {
    const canonicalClass = canonicalClassOf(e, refById, coalescedRefIds);
    classById.set(e.id, canonicalClass);
    // Dekompresi format trace: ff dihilangkan bila sama dengan keluarga
    // dominan dan fw bila 400 — untuk SEMUA simpul, bukan hanya simpul teks.
    // Fallback bersyarat-teks lama menghasilkan "font-family: undefined" palsu
    // pada simpul kandidat yang tag-nya berubah (span → div).
    const rFamily = e.style?.ff ?? reference.metadata?.dominantFontFamily;
    const rSize = e.style?.fs !== undefined ? `${e.style.fs}px` : undefined;
    const rWeight = e.style?.fw !== undefined ? String(e.style.fw) : '400';
    const refAlign = measuredTextAlign(e, refAlignContract);

    refNodes.push({
      id: e.id,
      tag: e.tag,
      x: e.rect[0],
      y: e.rect[1],
      w: e.rect[2],
      h: e.rect[3],
      textAlign: refAlign,
      canonicalClass,
      clipPath: e.clip,
      text: e.text,
      color: measuredPaintedColor(e, refTextSubtree.has(e.id)),
      bgColor: e.style?.bg,
      fontFamily: rFamily,
      fontSize: rSize,
      fontWeight: rWeight,
    });

    // Gerak internal atomik dibawa host-nya; kandidat tidak memodelkannya.
    const tracked = canonicalClass !== 'atomic-internal';
    if (tracked && e.states && e.states.length >= 2) {
      let carriedClip: string | null = null;
      for (const s of e.states) {
        // Sparse state: `clip` hanya muncul saat nilainya berubah. Sample-and-
        // hold diperlukan — memperlakukan state tanpa clip sebagai "terbuka"
        // mengarang reveal 0→1 pada elemen yang mask-nya konstan (false
        // positive FROZEN_REVEAL_ANOMALY). Kembaran terbuka dari bridge
        // (`zero_inset`) tetap menjadi penanda transisi clip→none.
        if (s.clip !== undefined) carriedClip = s.clip;
        const ax = s.ax ?? (s.t ? (() => { const m = parseMatrix(s.t!); return m ? decompose(m) : null; })() : null);
        // Kanal viewport (Pilar 4). Dua konvensi trace:
        //  - probe (`scrollProgressMode: 'maxScroll'`): state.y SUDAH posisi
        //    viewport terukur (sampler: viewportY = rect.top) — lm adalah gerak
        //    induk yang sudah tercermin di y, menambahkannya menggandakan gerak
        //    (hero fixed nightkidz dituduh "scrolls with the document").
        //  - bridge lama: y = posisi scroll frame → viewport = docY − y.
        const probeViewportConvention =
          (reference as { metadata?: { scrollProgressMode?: string } }).metadata?.scrollProgressMode === 'maxScroll';
        const docY = e.rect[1] + (s.lm?.[1] ?? 0) + (ax?.t?.[1] ?? 0);
        refTraj.push({
          scrollProgress: s.s,
          targetId: e.id,
          vector: vec(ax as any, s.o ?? 1, carriedClip),
          viewportY: probeViewportConvention ? s.y : docY - s.y,
        });
      }
    }

    const gElem = genById.get(e.id);
    if (gElem) {
      const gFamily = gElem.style?.ff ?? candidate.metadata?.dominantFontFamily;
      const gSize = gElem.style?.fs !== undefined ? `${gElem.style.fs}px` : undefined;
      const gWeight = gElem.style?.fw !== undefined ? String(gElem.style.fw) : '400';
      const genAlign = measuredTextAlign(gElem, genAlignContract);

      if (canonicalClass !== 'atomic-internal' && isTextBearingNode(e)) {
        alignCoverage.evaluated += 1;
        if (refAlign !== undefined) alignCoverage.reference += 1;
        if (genAlign !== undefined) alignCoverage.candidate += 1;
        if (refAlign !== undefined && genAlign !== undefined) alignCoverage.both += 1;
      }

      genNodes.push({
        id: gElem.id,
        tag: gElem.tag,
        x: gElem.rect[0],
        y: gElem.rect[1],
        w: gElem.rect[2],
        h: gElem.rect[3],
        textAlign: genAlign,
        clipPath: gElem.clip,
        text: gElem.text,
        color: measuredPaintedColor(gElem, genTextSubtree.has(gElem.id)),
        bgColor: gElem.style?.bg,
        fontFamily: gFamily,
        fontSize: gSize,
        fontWeight: gWeight,
      });

      if (tracked && e.states && e.states.length >= 2 && candidate.denseSamples) {
        for (const sample of candidate.denseSamples) {
          const state = sample.states[e.id];
          if (!state) continue;
          const m = parseMatrix(state.transformMatrix);
          const ax = m ? decompose(m) : null;
          // clip & viewport kandidat: kanal yang sama dengan referensi agar
          // FROZEN_REVEAL_ANOMALY / VIEWPORT_ANCHOR_INVERSION bisa dinilai.
          genTraj.push({
            scrollProgress: sample.progress,
            targetId: e.id,
            vector: vec(ax, state.opacity, state.clipPath ?? null),
            viewportY: state.viewportY,
          });
        }
      }
    }
  }

  const horizontal = buildHorizontalInput(reference, candidate, refById);
  const report = evaluateSpatiotemporalV3({
    refNodes,
    genNodes,
    refTraj,
    genTraj,
    genAllNodes,
    horizontal,
    media: mediaInput,
  });

  // ── Fase E gate (lock v16): diagnostik viewport-anchor/geometri menjadi
  // violation HIGH yang memblokir PASS. Murni turunan modul diagnostik
  // (satu-satunya masukan: dua trace); skor, ambang, dan kanal evaluator
  // tidak berubah. Aturan gate (per-simpul flow, per-akar geometri ≥3)
  // dikalibrasi di runs/vai-track/heldout-vai-hold.md.
  // Kontrak A (STAGE73 §8): coverage tiga-lapis dihitung; verdict BELUM
  // memakainya (aturan PASS-butuh-cakupan = keputusan saat pembekuan).
  const { hits: anchorFlowHits, coverage: anchorFlowCoverage } = diagnoseAnchorFlow(reference, candidate);
  const alignmentTargets = (report.topological_evaluation?.violations ?? [])
    .filter((v) => v.type === 'ALIGNMENT_DRIFT' || v.type === 'ALIGNMENT_INVERSION')
    .map((v) => v.target);
  const geometrySummary = diagnoseGeometry(reference, candidate, {
    tolerancePx: GEOMETRY_DISPLACEMENT_TOL_PX,
    alignmentTargets,
  });
  const gateViolations = diagnosticsToViolations(anchorFlowHits, geometrySummary);
  for (const violation of gateViolations) {
    if (violation.type === 'VIEWPORT_ANCHOR_FLOW') report.kinematic_evaluation.violations.push(violation);
    else report.topological_evaluation.violations.push(violation);
  }
  if (report.verdict === 'PASS' && gateViolations.some((v) => v.severity === 'HIGH' || v.severity === 'FATAL')) {
    report.verdict = 'FAIL';
  }

  // ── Audit observabilitas: mengapa setiap simpul referensi tidak teramati ──
  const audit = candidate.metadata.observability?.dataNodes;
  const domIds = new Set(audit?.domIds ?? []);
  const rejectionById = new Map((audit?.rejected ?? []).map((entry) => [entry.id, entry.reason]));
  const missing: ObservabilityReport['missing'] = reference.elements
    .filter((element) => !genById.has(element.id))
    .map((element) => {
      const cls = classById.get(element.id) ?? 'structural';
      const cause = cls === 'atomic-internal'
        ? 'atomic-internal'
        : !audit
          ? 'candidate-uninstrumented'
          : domIds.has(element.id)
            ? `pruner:${rejectionById.get(element.id) ?? 'unknown'}`
            : 'not-in-dom';
      return { id: element.id, tag: element.tag, class: cls, cause };
    });

  const observability: ObservabilityReport = {
    textAlign: {
      evaluated: alignCoverage.evaluated,
      reference_measured: alignCoverage.reference,
      candidate_measured: alignCoverage.candidate,
      coverage: alignCoverage.evaluated === 0 ? 1 : Math.round((alignCoverage.both / alignCoverage.evaluated) * 1000) / 1000,
    },
    ...(audit
      ? {
          dataNodes: (() => {
            // Wrapper kompilator (`__wrap`/`__stack`) adalah batas animasi
            // atomik tanpa padanan di referensi; kontrak observasi berlaku
            // untuk id semantik (yang berasal dari trace referensi).
            const wrapperIds = audit.domIds.filter((id) => COMPILER_WRAPPER_ID.test(id));
            const semanticIds = audit.domIds.filter((id) => !COMPILER_WRAPPER_ID.test(id));
            const rejectedSemantic = audit.rejected.filter((entry) => !COMPILER_WRAPPER_ID.test(entry.id));
            return {
              dom_count: audit.domCount,
              dom_unique: audit.domIds.length,
              traced: audit.traced,
              semantic_dom: semanticIds.length,
              semantic_traced: semanticIds.length - rejectedSemantic.filter((entry) => semanticIds.includes(entry.id)).length,
              wrappers: wrapperIds.length,
              duplicates: audit.duplicates,
              rejected: rejectedSemantic,
              rejected_wrappers: audit.rejected.length - rejectedSemantic.length,
            };
          })(),
        }
      : {}),
    missing,
  };

  // ── P0: validitas konteks pengukuran ───────────────────────────────────
  const candidateEnv = candidateEnvironment(candidate) ?? {
    viewport: candidate.metadata.viewport,
    ...(candidate.metadata.userAgent ? { userAgent: candidate.metadata.userAgent } : {}),
  };
  const context = compareEvaluationContext(referenceEnvironment(reference), candidateEnv);
  return {
    ...report,
    verdict: context.status === 'INVALID_EVALUATION_CONTEXT' ? 'INVALID_EVALUATION_CONTEXT' : report.verdict,
    evaluation_context: context,
    observability,
  };
}
