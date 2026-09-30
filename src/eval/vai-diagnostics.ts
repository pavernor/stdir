/**
 * Viewport-anchor Fase E — kanal DIAGNOSTIK (bukan gate).
 *
 * Modul ini sengaja terpisah dari `metrics-v3.ts` / `v3-adapter.ts` yang
 * di-hash lock stage72 (scripts/stage72-lock.ts HASHED): ia tidak mengubah
 * verdict, violation, ambang, atau skor evaluator. Keluarannya dilaporkan
 * berdampingan oleh harness (`scripts/vai-fixture-d.ts`) sebagai bukti
 * kalibrasi dev sebelum keputusan bump lock + held-out (protokol §4).
 *
 * Dua celah yang ditutup secara diagnostik (runs/vai-track/notes.md):
 *  (a) VIEWPORT_ANCHOR_FLOW — reference viewport-stabil, kandidat ikut scroll
 *      TANPA translasi sendiri (natural document flow). Kedua cabang
 *      VIEWPORT_ANCHOR_INVERSION di metrics-v3 diam pada pola ini (cabang-1
 *      butuh genOwnTy > 100, cabang-2 butuh genAnchored).
 *  (b) GEOMETRY_DISPLACEMENT — kotak kandidat (viewport, scroll 0) bergeser
 *      dari kotak referensi melebihi toleransi; dikelompokkan per leluhur
 *      bergeser terluar agar subtree yang runtuh (q0.1.13: 34/35) tidak
 *      membanjiri laporan. Berbeda dari ALIGNMENT_DRIFT (offset lateral
 *      relatif kontainer pada busur aligned_center yang putus, tol 4 px) —
 *      tumpang tindih ditandai eksplisit (`alsoAlignmentDrift`), tidak
 *      dihitung dua kali.
 *
 * Toleransi (usulan rekonsiliasi protokol): 8 px = epsilon stabilitas
 * viewport (refAnchored/genAnchored) DAN geometri; 4 px = ALIGNMENT_DRIFT
 * lateral; 3 px = HCError host↔content media. Tiga konstanta, tiga semantik.
 *
 * Batas: state kandidat dari trace kompak probe bersifat SPARSE (dicatat saat
 * berubah) — cukup untuk span, bukan trajektori penuh; state referensi dengan
 * y > maxScroll (ekor pra-P4) diabaikan.
 */
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { parseMatrixNumbers } from '../probe/scroll-sampler.js';
import type { DiagnosticViolation } from './metrics-v3.js';

export const VIEWPORT_STABLE_EPS_PX = 8;       // = ambang refAnchored/genAnchored (metrics-v3)
export const GEOMETRY_DISPLACEMENT_TOL_PX = 8; // diselaraskan dengan epsilon viewport
export const OWN_TRANSLATE_MAX_PX = 100;       // = ambang genOwnTy cabang-1 (metrics-v3)
export const SCROLLED_MIN_PX = 100;            // = ambang refSpan cabang-2 (metrics-v3)
export const MIN_SCROLL_FRACTION = 0.3;        // = rScrollSpan cabang anchor (metrics-v3)

export interface AnchorFlowDiagnostic {
  type: 'VIEWPORT_ANCHOR_FLOW';
  target: string;
  tag: string;
  refSpan: number;
  genSpan: number;
  genOwnTy: number;
  refStates: number;
  genStates: number;
  /** true = deret kandidat direkonstruksi dari encoding sparse (tanpa state penyimpangan = ikut scroll). */
  reconstructedFlow: boolean;
  diagnosis: string;
}

/**
 * Kontrak A / STAGE73 §3.3 — akuntansi empat-tingkat kanal anchor-flow.
 * Denominator ditentukan bertingkat dan relevansi DARI REFERENSI SAJA
 * (kandidat yang sparse/gagal diamati TIDAK boleh mengeluarkan simpul dari
 * denominator — ia menjadi BUKTI-KURANG di antara simpul relevan):
 *
 *  (1) allRef                  — semua simpul referensi;
 *  (2) relevanceUndetermined   — relevansi tak dapat ditentukan (sisi referensi:
 *                                state kurang / rentang scroll pendek);
 *      notRelevant             — referensi TIDAK anchored → pola tak berlaku
 *                                (ditentukan, bukan tak terukur);
 *  (3) relevant                — denominator kanal = (1) − (2a) − (2b);
 *  (4) outcome untuk simpul relevan:
 *        measured = clean + delegated + hits   (terukur),
 *        evidenceInsufficient                  (BUKTI-KURANG per alasan).
 *
 * NOL hit pada populasi relevan yang mayoritas BUKTI-KURANG tidak dapat
 * dibaca sebagai kanal sukses; laporan wajib membawa tabel ini apa adanya.
 */
export interface AnchorFlowCoverage {
  /** (1) Semua simpul referensi yang diperiksa kanal. */
  allRef: number;
  /** (2a) Relevansi tak terdeterminasi — sisi referensi. */
  relevanceUndetermined: number;
  /** (2b) Referensi tidak anchored — pola tak berlaku (ditentukan). */
  notRelevant: number;
  /** (3) Denominator kanal: simpul relevan (referensi anchored + teramati cukup). */
  relevant: number;
  /** (4a) Terukur = clean + delegated + hits. */
  measured: number;
  /** Terukur-benar: anchor dipertahankan (gen anchored / gerak sub-ambang). */
  clean: number;
  /** ⊂ clean — terukur-benar melalui KONFIRMASI BUKTI INTERVAL (kontrak §11):
   *  cakupan pvc ≥ ambang + drift ≤ ambang + tanpa pfc pada jendela klaim. */
  confirmedClean: number;
  /** Terukur, namun dinilai kanal cabang-1 metrics-v3 (translasi sendiri). */
  delegated: number;
  /** Terukur-salah: pin jatuh di sintesis. */
  hits: number;
  /** (4b) BUKTI-KURANG di antara simpul relevan. */
  evidenceInsufficient: number;
  evidenceReasons: { noCandidate: number; candidateUnmeasured: number; candidateInsufficientStates: number; candidateContradicted: number; candidateEvidenceDeviation: number };
  /** (2a) rincian alasan sisi referensi. */
  relevanceReasons: { refInsufficientStates: number; refScrollRangeShort: number };
  /** Histogram alasan konfirmasi ditolak (di antara yang dicoba). */
  confirmRejected: { coverage: number; deviation: number; noEvidence: number };
  /** Contoh target per alasan (maks 8) untuk auditabilitas. */
  samples: Array<{ target: string; stage: 'relevance' | 'outcome'; reason: string }>;
}

export type AnchorFlowSkipReason =
  | 'reference-insufficient-states'
  | 'reference-scroll-range-short'
  | 'no-candidate-correspondence'
  | 'candidate-series-unmeasured'
  | 'candidate-insufficient-states'
  | 'candidate-evidence-deviation';

/** Kontrak §11/§12 — ambang konfirmasi anchoring (dibekukan bersama protokol). */
/** Cakupan bukti minimum relatif jendela klaim referensi (<1 ⇒ klaim
 *  konfirmasi WAJIB menyebut batas cakupannya; bagian tak teramati tetap
 *  ketidakpastian, bukan bersih). */
export const ANCHOR_CONFIRM_MIN_COVERAGE = 0.95;
/** Simpangan jangkar maksimum terhadap ACUAN BERSAMA sepanjang jendela klaim
 *  (px) — rentang GLOBAL min–maks posisi jangkar lintas span yang beririsan
 *  jendela; sama dengan epsilon stabilitas viewport kanal. Menangkap drift
 *  monoton (60×2px), gerak pergi–kembali (100→220→100: neto 0, simpangan
 *  120), DAN dua span datar di level berbeda. */
export const ANCHOR_CONFIRM_MAX_DEVIATION_PX = 8;

export type AnchorConfirmation =
  | { status: 'confirmed'; coverage: number; deviationPx: number }
  | { status: 'contradicted'; coverage: number; reason: 'pfc-in-window' }
  | { status: 'insufficient'; coverage: number; deviationPx: number; reason: 'coverage' | 'deviation' | 'no-evidence' };

const intersect = (a0: number, a1: number, b0: number, b1: number): number =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Rentang jangkar GLOBAL terhadap acuan bersama dari span-span yang beririsan
 *  jendela — dipakai untuk pvc (dukungan verifikasi) DAN pvo (SELURUH sampel
 *  terukur; kontrak §13: pergeseran terukur tidak boleh disembunyikan oleh
 *  toleransi coverage). */
function anchorRangeOf(spans: Array<[number, number, number, number]> | undefined, w0: number, w1: number): { min: number; max: number } | null {
  let aMin = Infinity;
  let aMax = -Infinity;
  for (const [a, b, mn, mx] of spans ?? []) {
    if (intersect(a, b, w0, w1) > 0) {
      aMin = Math.min(aMin, mn);
      aMax = Math.max(aMax, mx);
    }
  }
  return aMin === Infinity ? null : { min: aMin, max: aMax };
}

/**
 * Kontrak §11/§12/§13 — KONSUMEN bukti interval (koordinat kanonik px):
 *  1. pfc ∩ jendela → 'contradicted' (bukti bertentangan sah tak tertimpa);
 *  2. DEVIASI = rentang GLOBAL posisi jangkar dari PVO — seluruh sampel
 *     TERUKUR dalam jendela (termasuk yang berada di dead-zone predikat
 *     pvc/pfc) — TIDAK boleh disembunyikan oleh toleransi coverage. Bagian
 *     TAK teramati (di luar pvo) tetap ketidakpastian;
 *  3. cakupan verifikasi = |jendela ∩ ∪pvc| / |jendela| (gabungan interval);
 *  4. confirmed ⇔ tanpa kontradiksi ∧ deviasi-terukur ≤ ambang ∧ cakupan
 *     verifikasi ≥ ambang. Confirmed ≠ jaminan atas bagian tak teramati.
 */
export function confirmAnchorEvidence(
  window: [number, number],
  candidate: CompactElement,
): AnchorConfirmation {
  const [w0, w1] = window;
  const windowLen = w1 - w0;
  if (windowLen <= 0) return { status: 'insufficient', coverage: 0, deviationPx: 0, reason: 'no-evidence' };
  const pfc = candidate.pfc ?? [];
  for (const [a, b] of pfc) {
    if (intersect(a, b, w0, w1) > 0) {
      return { status: 'contradicted', coverage: 0, reason: 'pfc-in-window' };
    }
  }
  // §13: deviasi dari SELURUH sampel terukur (pvo); bila pvo tak tersedia
  // (trace lama), fallback ke pvc (dukungan verifikasi) — dicatat di bawah.
  const observedRange = anchorRangeOf(candidate.pvo, w0, w1) ?? anchorRangeOf(candidate.pvc, w0, w1);
  const deviation = observedRange ? observedRange.max - observedRange.min : 0;
  const pvc = candidate.pvc ?? [];
  if (pvc.length === 0 && observedRange === null) {
    return { status: 'insufficient', coverage: 0, deviationPx: 0, reason: 'no-evidence' };
  }
  let covered = 0;
  for (const [a, b] of pvc) covered += intersect(a, b, w0, w1);
  const coverage = covered / windowLen;
  if (deviation > ANCHOR_CONFIRM_MAX_DEVIATION_PX) {
    return { status: 'insufficient', coverage: Math.round(coverage * 1000) / 1000, deviationPx: Math.round(deviation * 10) / 10, reason: 'deviation' };
  }
  if (coverage < ANCHOR_CONFIRM_MIN_COVERAGE) {
    return { status: 'insufficient', coverage: Math.round(coverage * 1000) / 1000, deviationPx: Math.round(deviation * 10) / 10, reason: 'coverage' };
  }
  return { status: 'confirmed', coverage: Math.round(coverage * 1000) / 1000, deviationPx: Math.round(deviation * 10) / 10 };
}

export interface AnchorFlowResult {
  hits: AnchorFlowDiagnostic[];
  coverage: AnchorFlowCoverage;
}

export interface GeometryDisplacement {
  type: 'GEOMETRY_DISPLACEMENT';
  target: string;
  tag: string;
  delta: [number, number];
  refRect: [number, number, number, number];
  candRect: [number, number, number, number];
  /** Leluhur bergeser terluar (dirinya sendiri bila root pergeseran). */
  root: string;
  alsoAlignmentDrift: boolean;
}

export interface GeometrySummary {
  tolerancePx: number;
  compared: number;
  matched: number;
  displaced: number;
  missing: number;
  /** Simpul bergeser yang sudah dilaporkan ALIGNMENT_DRIFT/INVERSION (tidak dihitung dua kali). */
  overlapAlignment: number;
  netNew: number;
  roots: Array<{ id: string; tag: string; nodes: number; displaced: number; maxDelta: number }>;
  entries: GeometryDisplacement[];
}

const span = (values: number[]): number => (values.length ? Math.max(...values) - Math.min(...values) : 0);
const round1 = (v: number): number => Math.round(v * 10) / 10;

export function maxScrollOf(trace: ProbeOutput): number {
  const meta = trace.metadata;
  return meta.maxScroll ?? Math.max(0, (meta.totalScrollHeight ?? 0) - (meta.viewport?.[1] ?? 0));
}

/**
 * Deret frame-jangkar referensi (bridge v3): docY − scrollY − translasi-sendiri,
 * hanya state pada rentang valid. Kontrak A (temuan kontrol d-anchor-controls):
 * stabilitas ANCHOR dinilai pada frame jangkar (visual − animasi sendiri) —
 * elemen fixed dengan entrance-slide tetap RELEVAN; animasi visual ≠ hilangnya
 * anchoring. Untuk elemen tanpa translasi-sendiri, deret = deret visual
 * (kompatibel dengan kalibrasi v16: pin fixture t[1]=0/translateX saja).
 */
export function referenceViewportSeries(element: CompactElement, maxScroll: number): { series: number[]; scrollFraction: number; visualSeries: number[] } {
  const valid = (element.states ?? []).filter((s) => typeof s.y === 'number' && s.y <= maxScroll + 0.5);
  const visual = valid.map((s) => element.rect[1] + (s.lm?.[1] ?? 0) + (s.ax?.t?.[1] ?? 0) - s.y);
  const anchor = valid.map((s) => element.rect[1] + (s.lm?.[1] ?? 0) - s.y);
  const ys = valid.map((s) => s.y);
  return { series: anchor, visualSeries: visual, scrollFraction: maxScroll > 0 ? span(ys) / maxScroll : 0 };
}

/**
 * Deret frame-jangkar kandidat (trace kompak probe): `y` state = viewportY
 * VISUAL (termasuk transform sendiri); deret jangkar = y − translasi-sendiri
 * per-state (kontrak A, temuan kontrol d-anchor-controls: animasi entrance
 * pada kandidat rusak tidak boleh membuat serial flow "tak terukur").
 * Encoding SPARSE — probe hanya menyimpan state saat elemen menyimpang dari
 * aliran dokumen, berubah pin/opacity/transform, atau berganti visibilitas.
 * Elemen natural-flow karena itu hanya punya ~2 state dan tidak boleh
 * dibaca sebagai "tidak bergerak". Bila tidak ada state pin dan state
 * tercatat < 4, deret direkonstruksi dari semantik encoding pada frame
 * jangkar: posisiFlow(awal) − scrollY per langkah.
 */
export function candidateViewportSeries(element: CompactElement, trace?: ProbeOutput): { series: number[]; reconstructedFlow: boolean; unmeasured: boolean } {
  const states = element.states ?? [];
  const tyOf = (s: { y?: number; t?: string; ax?: { t?: [number, number, number] } }): number =>
    s.ax?.t?.[1] ?? translateYOf(s.t);
  const anchor = (s: { y?: number }): number | undefined =>
    typeof s.y === 'number' ? s.y - (tyOf(s as never) ?? 0) : undefined;
  const recordedRaw = states.map((s) => s.y).filter((y): y is number => typeof y === 'number');
  const pinned = states.some((s) => s.p === 1);
  if (pinned || recordedRaw.length >= 4 || !trace) return { series: states.map(anchor).filter((y): y is number => typeof y === 'number'), reconstructedFlow: false, unmeasured: false };
  const maxScroll = maxScrollOf(trace);
  // Rekonstruksi hanya sah bila state yang TERSIMPAN tidak membantahnya —
  // diuji pada FRAME JANGKAR (visual − translasi sendiri):
  //  - elemen terlihat pada state awal (v=1);
  //  - antar state beruntun, posisi jangkar turun sebesar Δscroll (toleransi
  //    8 px / 10 %). Elemen yang "hilang di tempat" (v→0 dengan posisi tetap
  //    walau scroll bergerak) BUKAN natural-flow: dilabeli tak terukur.
  if (states.length === 0 || states[0]?.v !== 1) return { series: [], reconstructedFlow: false, unmeasured: true };
  for (let i = 1; i < states.length; i += 1) {
    const prev = states[i - 1]!; const cur = states[i]!;
    const prevY = anchor(prev); const curY = anchor(cur);
    if (prevY === undefined || curY === undefined) continue;
    const expectedDrop = (cur.s - prev.s) * maxScroll;
    const actualDrop = prevY - curY;
    if (Math.abs(actualDrop - expectedDrop) > Math.max(VIEWPORT_STABLE_EPS_PX, 0.1 * Math.abs(expectedDrop))) {
      return { series: [], reconstructedFlow: false, unmeasured: true };
    }
  }
  const steps = (trace.metadata.scrollSteps ?? []).filter((v): v is number => typeof v === 'number');
  const fractions = steps.length >= 2
    ? steps.map((v) => (v <= 1 ? v : maxScroll > 0 ? v / maxScroll : 0))
    : [0, 0.25, 0.5, 0.75, 1];
  // Posisi flow awal pada frame jangkar = rect visual awal − translasi awal.
  const flowStart = element.rect[1] - (tyOf(states[0]!) ?? 0);
  return { series: fractions.map((f) => flowStart - f * maxScroll), reconstructedFlow: true, unmeasured: false };
}

function translateYOf(transform: string | undefined): number {
  if (!transform) return 0;
  const n = parseMatrixNumbers(transform);
  if (n.length === 6) return n[5] ?? 0;
  if (n.length === 16) return n[13] ?? 0;
  return 0;
}

/** Span translasi Y milik elemen sendiri di kandidat (dari `t` per state). */
export function candidateOwnTySpan(element: CompactElement): number {
  const values = (element.states ?? []).map((s) => (s.ax?.t?.[1] ?? translateYOf(s.t)));
  return span(values);
}

/** (a) reference stabil + kandidat natural-flow.
 * `options.confirm` (default true): simpul yang akan jatuh ke BUKTI-KURANG
 * dicoba KONFIRMASI BUKTI INTERVAL dulu (kontrak §11). Konfirmasi tidak
 * pernah menambah violation — jalur terukur/hit tidak tersentuh, verdict
 * invariant by construction. */
/** Mode bukti untuk ABLASI TERKONTROL (praregistrasi STAGE73_ANALYSIS_PLAN):
 *  - 'none'    : evaluator pra-konfirmasi-interval (BUKTI-KURANG tetap; guard off);
 *  - 'pvc-pfc' : konfirmasi selektif-interval §12 (deviasi hanya dari pvc —
 *                pemilihan interval dapat menyembunyikan deviasi dead-zone);
 *  - 'pvo'     : metode lengkap §13 (deviasi dari SELURUH sampel terukur).
 *  Default 'pvo'. Ablasi berjalan pada artefak & trace mentah yang SAMA —
 *  tanpa perubahan generator / variasi perekaman. */
export type EvidenceMode = 'none' | 'pvc-pfc' | 'pvo';

function evidenceView(cand: CompactElement, mode: EvidenceMode): CompactElement {
  if (mode === 'pvc-pfc') return { ...cand, pvo: undefined };
  return cand;
}

export function diagnoseAnchorFlow(
  reference: ProbeOutput,
  candidate: ProbeOutput,
  options: { confirm?: boolean; evidence?: EvidenceMode } = {},
): AnchorFlowResult {
  const mode: EvidenceMode = options.evidence ?? 'pvo';
  const confirmEnabled = options.confirm !== false && mode !== 'none';
  const maxScroll = maxScrollOf(reference);
  const candBy = new Map(candidate.elements.map((e) => [e.id, e]));
  const out: AnchorFlowDiagnostic[] = [];
  const coverage: AnchorFlowCoverage = {
    allRef: 0,
    relevanceUndetermined: 0,
    notRelevant: 0,
    relevant: 0,
    measured: 0, clean: 0, confirmedClean: 0, delegated: 0, hits: 0,
    evidenceInsufficient: 0,
    evidenceReasons: { noCandidate: 0, candidateUnmeasured: 0, candidateInsufficientStates: 0, candidateContradicted: 0, candidateEvidenceDeviation: 0 },
    relevanceReasons: { refInsufficientStates: 0, refScrollRangeShort: 0 },
    confirmRejected: { coverage: 0, deviation: 0, noEvidence: 0 },
    samples: [],
  };
  const sample = (stage: 'relevance' | 'outcome', reason: string, target: string): void => {
    if (coverage.samples.length < 8) coverage.samples.push({ target, stage, reason });
  };
  for (const ref of reference.elements) {
    coverage.allRef += 1;
    // ── Tahap 1: RELEVANSI — dari referensi saja, tanpa melihat kandidat ──
    const { series: refSeries, scrollFraction } = referenceViewportSeries(ref, maxScroll);
    if (refSeries.length < 4) {
      coverage.relevanceUndetermined += 1;
      coverage.relevanceReasons.refInsufficientStates += 1;
      sample('relevance', 'reference-insufficient-states', ref.id);
      continue;
    }
    if (scrollFraction < MIN_SCROLL_FRACTION) {
      coverage.relevanceUndetermined += 1;
      coverage.relevanceReasons.refScrollRangeShort += 1;
      sample('relevance', 'reference-scroll-range-short', ref.id);
      continue;
    }
    const refSpan = span(refSeries);
    if (refSpan > VIEWPORT_STABLE_EPS_PX) {
      coverage.notRelevant += 1;        // referensi ikut scroll — pola tak berlaku (DITENTUKAN)
      continue;
    }
    coverage.relevant += 1;
    // Jendela klaim referensi (kontrak §12): rentang PIKSEL SCROLL AKTUAL
    // state valid referensi — koordinat kanonik yang sama dengan bukti
    // interval kandidat (actualY). Normalisasi s bridge (y/docHeight) dan
    // probe (y/maxScroll) BERBEDA dan tidak boleh dibandingkan langsung.
    const refValidY = (ref.states ?? [])
      .filter((s) => typeof s.y === 'number' && (s.y ?? 0) <= maxScroll + 0.5)
      .map((s) => s.y as number);
    const claimWindow: [number, number] = refValidY.length >= 2
      ? [Math.min(...refValidY), Math.max(...refValidY)]
      : [0, maxScroll];
    // ── Tahap 2: OUTCOME — kandidat TIDAK boleh mengeluarkan simpul dari denominator ──
    const cand = candBy.get(ref.id);
    if (!cand) {
      coverage.evidenceInsufficient += 1;
      coverage.evidenceReasons.noCandidate += 1;
      sample('outcome', 'no-candidate-correspondence', ref.id);
      continue;
    }
    const { series: genSeries, reconstructedFlow, unmeasured } = candidateViewportSeries(cand, candidate);
    if (!unmeasured && genSeries.length >= 4) {
      const genSpan = span(genSeries);
      const genOwnTy = candidateOwnTySpan(cand);
      const genAnchored = genSpan <= VIEWPORT_STABLE_EPS_PX;
      const wouldBeClean = genAnchored || genSpan <= SCROLLED_MIN_PX;
      // KONTRAK §12/§13 (prioritas kontradiksi universal): setiap keputusan clean
      // dari deret terkompresi WAJIB konsisten dengan bukti interval dari seri
      // mentah pada jendela yang sama — pfc beririsan → contradicted; rentang
      // jangkar global > ambang → clean dicabut (koreksi ilmiah, dilaporkan
      // sebagai transisi). Pemicu termasuk PVO-SAJA (§13: dead-zone — pvc & pfc
      // kosong tetapi pvo memuat deviasi terukur >8px tidak boleh memperoleh
      // clean lewat aturan gerak sub-ambang). Berlaku bila ADA bukti apa pun;
      // trace tanpa bukti (lama) memakai keputusan deret apa adanya (fallback
      // §12 — TANPA cakupan klaim §13; kohor konfirmatori wajib produsen pvo).
      if (wouldBeClean && confirmEnabled
        && ((cand.pvc?.length ?? 0) + (cand.pfc?.length ?? 0) + (mode === 'pvo' ? (cand.pvo?.length ?? 0) : 0)) > 0) {
        const conf = confirmAnchorEvidence(claimWindow, evidenceView(cand, mode));
        if (conf.status === 'contradicted') {
          coverage.evidenceInsufficient += 1;
          coverage.evidenceReasons.candidateContradicted += 1;
          sample('outcome', 'candidate-evidence-contradicted', ref.id);
          continue;
        }
        if (conf.status === 'insufficient' && conf.reason === 'deviation') {
          coverage.evidenceInsufficient += 1;
          coverage.evidenceReasons.candidateEvidenceDeviation += 1;
          sample('outcome', 'candidate-evidence-deviation', ref.id);
          continue;
        }
        // Bukti tidak melengkapi tapi juga tidak membantah (coverage/
        // no-evidence) — keputusan deret terukur berlaku.
      }
      coverage.measured += 1;
      if (genAnchored) { coverage.clean += 1; continue; }                  // anchor dipertahankan (terukur langsung)
      if (genOwnTy > OWN_TRANSLATE_MAX_PX) { coverage.delegated += 1; continue; } // domain cabang-1 (terukur)
      if (genSpan <= SCROLLED_MIN_PX) { coverage.clean += 1; continue; }   // gerak sub-ambang
      out.push({
        type: 'VIEWPORT_ANCHOR_FLOW',
        target: ref.id,
        tag: cand.tag,
        refSpan: round1(refSpan),
        genSpan: round1(genSpan),
        genOwnTy: round1(genOwnTy),
        refStates: refSeries.length,
        genStates: genSeries.length,
        reconstructedFlow,
        diagnosis: 'Reference holds a stable viewport position; the candidate scrolls with the document without any own translation (pin dropped in synthesis). Neither VIEWPORT_ANCHOR_INVERSION branch covers this pattern.',
      });
      continue;
    }
    // Deret kandidat tak terukur → KONFIRMASI BUKTI INTERVAL (kontrak §11).
    // Urutan keputusan mengikat: kontradiksi sah tidak boleh jadi clean;
    // ketiadaan pfc ≠ bukti; bagian tanpa bukti tetap ketidakpastian.
    if (confirmEnabled) {
      const conf = confirmAnchorEvidence(claimWindow, evidenceView(cand, mode));
      if (conf.status === 'confirmed') {
        coverage.measured += 1;
        coverage.clean += 1;
        coverage.confirmedClean += 1;
        continue;
      }
      if (conf.status === 'contradicted') {
        coverage.evidenceInsufficient += 1;
        coverage.evidenceReasons.candidateContradicted += 1;
        sample('outcome', 'candidate-evidence-contradicted', ref.id);
        continue;
      }
      coverage.confirmRejected[conf.reason === 'no-evidence' ? 'noEvidence' : conf.reason] += 1;
    }
    if (unmeasured) {
      coverage.evidenceInsufficient += 1;
      coverage.evidenceReasons.candidateUnmeasured += 1;
      sample('outcome', 'candidate-series-unmeasured', ref.id);
      continue;
    }
    coverage.evidenceInsufficient += 1;
    coverage.evidenceReasons.candidateInsufficientStates += 1;
    sample('outcome', 'candidate-insufficient-states', ref.id);
  }
  coverage.hits = out.length;
  return { hits: out, coverage };
}

/** (b) pergeseran kotak kandidat vs referensi pada scroll 0, dikelompokkan per leluhur bergeser terluar. */
export function diagnoseGeometry(
  reference: ProbeOutput,
  candidate: ProbeOutput,
  options: { tolerancePx?: number; alignmentTargets?: Iterable<string> } = {},
): GeometrySummary {
  const tol = options.tolerancePx ?? GEOMETRY_DISPLACEMENT_TOL_PX;
  const alignment = new Set([...(options.alignmentTargets ?? [])].map((t) => t.replace(/^[a-z0-9-]+#/i, '')));
  const refBy = new Map(reference.elements.map((e) => [e.id, e]));
  const candBy = new Map(candidate.elements.map((e) => [e.id, e]));
  const displacedIds = new Set<string>();
  const deltas = new Map<string, [number, number]>();
  let compared = 0; let matched = 0; let missing = 0;
  for (const ref of reference.elements) {
    const cand = candBy.get(ref.id);
    if (!cand) { missing += 1; continue; }
    compared += 1;
    const dx = cand.rect[0] - ref.rect[0];
    const dy = cand.rect[1] - ref.rect[1];
    if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) { matched += 1; continue; }
    displacedIds.add(ref.id);
    deltas.set(ref.id, [Math.round(dx), Math.round(dy)]);
  }
  const rootOf = (id: string): string => {
    let root = id;
    let cursor = refBy.get(id)?.p;
    while (cursor) {
      if (displacedIds.has(cursor)) root = cursor;
      cursor = refBy.get(cursor)?.p;
    }
    return root;
  };
  const entries: GeometryDisplacement[] = [];
  const rootAgg = new Map<string, { id: string; tag: string; nodes: number; displaced: number; maxDelta: number }>();
  for (const id of displacedIds) {
    const ref = refBy.get(id)!; const cand = candBy.get(id)!;
    const root = rootOf(id);
    const delta = deltas.get(id)!;
    entries.push({
      type: 'GEOMETRY_DISPLACEMENT', target: id, tag: cand.tag, delta,
      refRect: ref.rect.map(Math.round) as [number, number, number, number],
      candRect: cand.rect.map(Math.round) as [number, number, number, number],
      root, alsoAlignmentDrift: alignment.has(id),
    });
    const agg = rootAgg.get(root) ?? { id: root, tag: refBy.get(root)?.tag ?? '?', nodes: 0, displaced: 0, maxDelta: 0 };
    agg.displaced += 1;
    agg.maxDelta = Math.max(agg.maxDelta, Math.abs(delta[0]), Math.abs(delta[1]));
    rootAgg.set(root, agg);
  }
  // Ukuran subtree per root (simpul referensi yang ada di kandidat)
  for (const agg of rootAgg.values()) {
    agg.nodes = reference.elements.filter((e) => (e.id === agg.id || e.id.startsWith(`${agg.id}.`)) && candBy.has(e.id)).length;
  }
  entries.sort((a, b) => Math.abs(b.delta[0]) + Math.abs(b.delta[1]) - Math.abs(a.delta[0]) - Math.abs(a.delta[1]));
  const overlap = entries.filter((e) => e.alsoAlignmentDrift).length;
  return {
    tolerancePx: tol, compared, matched, displaced: displacedIds.size, missing,
    overlapAlignment: overlap, netNew: displacedIds.size - overlap,
    roots: [...rootAgg.values()].sort((a, b) => b.displaced - a.displaced),
    entries,
  };
}

/**
 * Fase E — promosi gate (lock v16). Aturan:
 * - VIEWPORT_ANCHOR_FLOW: per-simpul HIGH (populasi kecil dan tepat: 8/8
 *   sintetis d-c-flow, 1 TP residu wits q0.1.14, 0 di 30+ arm dev+held-out).
 * - GEOMETRY_DISPLACEMENT: per-akar-terluar HIGH bila displaced >=
 *   GEOMETRY_GATE_MIN_DISPLACED (kalibrasi awal 3 = akar positif-terkecil
 *   fixture q0.1.1.0; menangkap semua regresi historis 34/124/41/55/49;
 *   agregasi per-akar mencegah banjir per-simpul pada shelf).
 * Keduanya murni turunan diagnostik di atas (tidak mengubah skor/ambang
 * evaluator); verdict FAIL mengikuti HIGH seperti kanal lain.
 */
export const GEOMETRY_GATE_MIN_DISPLACED = 3;

export function diagnosticsToViolations(
  flow: AnchorFlowDiagnostic[],
  geometry: GeometrySummary,
): DiagnosticViolation[] {
  const out: DiagnosticViolation[] = [];
  for (const d of flow) {
    out.push({
      type: 'VIEWPORT_ANCHOR_FLOW',
      target: `${d.tag}#${d.target}`,
      expected: 'viewport-stable (pinned) like the reference',
      actual: `candidate scrolls with the document (refSpan ${d.refSpan}px, genSpan ${d.genSpan}px, own translation ${d.genOwnTy}px)`,
      diagnosis: d.diagnosis,
      severity: 'HIGH',
    });
  }
  for (const root of geometry.roots) {
    if (root.displaced < GEOMETRY_GATE_MIN_DISPLACED) continue;
    out.push({
      type: 'GEOMETRY_DISPLACEMENT',
      target: `${root.tag}#${root.id}`,
      expected: `subtree boxes match the reference (tolerance ${geometry.tolerancePx}px)`,
      actual: `${root.displaced}/${root.nodes} subtree nodes displaced (max ${root.maxDelta}px)`,
      diagnosis: 'Outermost displaced ancestor groups a collapsed/misplaced subtree (position/offset synthesis error). Members already covered by ALIGNMENT_DRIFT/INVERSION are marked overlap, not double-counted in netNew.',
      severity: 'HIGH',
    });
  }
  return out;
}
