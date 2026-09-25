import type { CompactElement, ProbeOutput, ProbeRunResult } from '../probe/types.js';
import type {
  CanonicalClass,
  EvaluationReportV3,
  HorizontalChannelInput,
  KinematicVector11D,
  ObservabilityReport,
  SpatialNode,
  TrajectorySample,
} from './metrics-v3.js';
import { evaluateSpatiotemporalV3, isTextBearingNode, normalizeTextAlign, SVG_INTERNAL_TAGS } from './metrics-v3.js';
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
 * CSS `color` on a media host or an empty inline wrapper is inherited state,
 * not evidence of painted pixels.  The v3 sensor cannot inspect SVG `fill`
 * paint reliably, so appearance comparison must not turn that inherited value
 * into a false text-color mismatch (COLLINS arrow/icon residuals).
 */
function measuredPaintedColor(element: CompactElement): string | undefined {
  const tag = element.tag.toLowerCase();
  if (MEDIA_HOST_TAGS.has(tag) || SVG_INTERNAL_TAGS.has(tag)) return undefined;
  // A retained link/list/button can be the styled parent of a text leaf, so
  // its color remains relevant even when the compact trace stores no direct
  // text on that parent. Empty spans, on the other hand, are the transparent
  // arrow/icon wrappers seen in COLLINS and must not inherit paint semantics.
  if (!element.text || element.text.trim().length === 0) {
    if (!['a', 'button', 'li'].includes(tag)) return undefined;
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

function canonicalClassOf(element: CompactElement, byId: Map<string, CompactElement>, coalesced: Set<string>): CanonicalClass {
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

export function evaluateV3(reference: ProbeOutput, candidate: ProbeRunResult): EvaluationReportV3 {
  const refNodes: SpatialNode[] = [];
  const genNodes: SpatialNode[] = [];
  const refTraj: TrajectorySample[] = [];
  const genTraj: TrajectorySample[] = [];

  const genById = new Map(candidate.elements.map((e) => [e.id, e]));
  const refById = new Map(reference.elements.map((e) => [e.id, e]));
  const refAlignContract = textAlignContract(reference);
  const genAlignContract = textAlignContract(candidate);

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
    color: measuredPaintedColor(e),
    bgColor: e.style?.bg,
    fontFamily: e.style?.ff,
    fontSize: e.style?.fs !== undefined ? `${e.style.fs}px` : undefined,
    fontWeight: e.style?.fw !== undefined ? String(e.style.fw) : undefined,
  }));

  // Kontrak AST yang sama dengan builder (Pilar 2 + Tahap 3): node media yang
  // menempati kotak visual sama dilebur ke satu representatif; anggota yang
  // dilebur adalah internal atomik, bukan simpul yang hilang. Graf kanonik
  // membungkus koalesensi yang sama, jadi nilai droppedIds identik.
  const { droppedIds: coalescedRefIds } = buildCanonicalMediaGraph(reference.elements);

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
      color: measuredPaintedColor(e),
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
        // Kanal viewport (Pilar 4): trace v3 menyimpan `y` = posisi scroll frame,
        // jadi posisi viewport = docY (rect0 + lm + translasi sendiri) − scroll.
        const docY = e.rect[1] + (s.lm?.[1] ?? 0) + (ax?.t?.[1] ?? 0);
        refTraj.push({
          scrollProgress: s.s,
          targetId: e.id,
          vector: vec(ax as any, s.o ?? 1, carriedClip),
          viewportY: docY - s.y,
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
        color: measuredPaintedColor(gElem),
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
  const report = evaluateSpatiotemporalV3({ refNodes, genNodes, refTraj, genTraj, genAllNodes, horizontal });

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
