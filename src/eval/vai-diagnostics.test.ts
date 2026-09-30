import assert from 'node:assert/strict';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { diagnoseAnchorFlow, diagnoseGeometry, diagnosticsToViolations, referenceViewportSeries, confirmAnchorEvidence, ANCHOR_CONFIRM_MIN_COVERAGE, ANCHOR_CONFIRM_MAX_DEVIATION_PX, GEOMETRY_DISPLACEMENT_TOL_PX, GEOMETRY_GATE_MIN_DISPLACED } from './vai-diagnostics.js';

console.log('[test] Starting vai-diagnostics.test.ts...');

const MAX_SCROLL = 3000;
function trace(elements: CompactElement[], maxScroll = MAX_SCROLL): ProbeOutput {
  return {
    metadata: {
      url: 'https://x/', slug: 'x', title: 'x', viewport: [1440, 900], totalScrollHeight: maxScroll + 900, maxScroll,
      scrollSteps: [], denseScanCount: 0, keyframeCoverage: 1, sampledAt: '', elementCount: elements.length,
      rawDomNodeCount: elements.length, domTokensEstimate: 0, estimatedTokens: 0, renderingParadigm: 'dom',
      dominantFontFamily: 'x', consentDismissed: null, userAgent: '',
    },
    legend: '', screenshots: [], elements,
  };
}
const el = (id: string, rect: [number, number, number, number], extra: Partial<CompactElement> = {}): CompactElement =>
  ({ id, tag: 'div', role: 'container', rect, states: [], ...extra });
// Referensi pinned: lm[1] mengikuti scroll (rect doc naik seiring y) → viewportY konstan.
const pinnedRef = (n = 12) => Array.from({ length: n }, (_, i) => ({ s: i / (n - 1), y: (MAX_SCROLL * i) / (n - 1), v: 1 as const, lm: [0, (MAX_SCROLL * i) / (n - 1)] as [number, number] }));
// Kandidat kompak probe: `y` = viewportY.
const flowCand = (y0: number, n = 12) => Array.from({ length: n }, (_, i) => ({ s: i / (n - 1), y: y0 - (MAX_SCROLL * i) / (n - 1), v: 1 as const }));
const pinnedCand = (y0: number) => [{ s: 0, y: y0, v: 1 as const }, { s: 0.5, y: y0, v: 1 as const }, { s: 1, y: y0, v: 1 as const }, { s: 1, y: y0, v: 1 as const, p: 1 as const }];

// ── Test 1: (a) menyala pada ref-stabil + kandidat natural-flow ─────────────
{
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  const cand = trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })]);
  const out = diagnoseAnchorFlow(ref, cand);
  assert.equal(out.hits.length, 1, 'natural-flow candidate must be diagnosed');
  assert.equal(out.hits[0]!.target, 'q0.1.0');
  assert.ok(out.hits[0]!.refSpan <= 8 && out.hits[0]!.genSpan > 100 && out.hits[0]!.genOwnTy === 0, JSON.stringify(out.hits[0]));
  console.log('  ✓ Test 1: VIEWPORT_ANCHOR_FLOW fires when the reference pins and the candidate scrolls without own translation');
}

// ── Test 1b: (a) deret frame-jangkar — fixed + entrance-slide tetap RELEVAN
// (temuan kontrol d-anchor-controls: visual span 90 px BUKAN bukti lepas jangkar) ──
{
  // Emulasi bridge: elemen fixed top:96 dengan translateY −90 → 0 (slide-in
  // awal scroll). rect0 = 6 (posisi doc awal); lm = 90 + y; ax.t bervariasi.
  const slideRefStates = Array.from({ length: 12 }, (_, i) => {
    const y = (3000 * i) / 11;
    const t = -90 * (1 - Math.min(1, y / 600));
    return { s: i / 11, y, v: 1 as const, lm: [0, 90 + y] as [number, number], ax: { t: [0, Math.round(t * 10) / 10, 0] as [number, number, number] } };
  });
  const slideEl = el('q0.1.0', [0, 6, 400, 80], { states: slideRefStates });
  const { series, visualSeries } = referenceViewportSeries(slideEl, 3000);
  const sp = (arr: number[]) => Math.max(...arr) - Math.min(...arr);
  assert.ok(sp(series) <= 8, `anchor series harus stabil (span ${sp(series)})`);
  assert.ok(sp(visualSeries) >= 85, `visual series membawa slide-in (span ${sp(visualSeries)})`);
  const out = diagnoseAnchorFlow(trace([slideEl]), trace([el('q0.1.0', [0, 6, 400, 80], { states: flowCand(96) })]));
  assert.equal(out.hits.length, 1, 'anchor dropped in candidate while reference anchor is stable → HIT');
  assert.equal(out.coverage.relevant, 1);
  console.log('  ✓ Test 1b: anchor-frame series — entrance-slide on a fixed element stays RELEVANT; own animation ≠ lost anchoring');
}

// ── Test 2: (a) diam bila kedua arm pinned, bila kandidat punya translasi sendiri (domain cabang-1), atau ref tidak stabil ──
{
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  assert.equal(diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedCand(100) })])).hits.length, 0, 'both pinned → silent');
  const ownTy = flowCand(100).map((s, i) => ({ ...s, t: `matrix(1, 0, 0, 1, 0, ${-(MAX_SCROLL * i) / 11})` }));
  assert.equal(diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: ownTy })])).hits.length, 0, 'own translation → metrics-v3 branch-1 domain, silent here');
  const scrollingRef = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef().map((s) => ({ ...s, lm: [0, 0] as [number, number] })) })]);
  assert.equal(diagnoseAnchorFlow(scrollingRef, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })])).hits.length, 0, 'reference scrolls too → silent');
  // Ekor pra-P4 (y > maxScroll, rect beku) tidak boleh membuat referensi tampak bergerak.
  const tailRef = trace([el('q0.1.0', [0, 100, 400, 80], { states: [...pinnedRef(), { s: 1, y: MAX_SCROLL + 900, v: 1 as const, lm: [0, MAX_SCROLL] as [number, number] }] })]);
  assert.equal(diagnoseAnchorFlow(tailRef, trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedCand(100) })])).hits.length, 0, 'legacy tail ignored');
  console.log('  ✓ Test 2: VIEWPORT_ANCHOR_FLOW silent on both-pinned, own-translation, scrolling reference, and legacy tail');
}

// ── Test 2b: (a) encoding SPARSE probe — elemen natural-flow hanya punya 2 state (awal + keluar viewport) ──
{
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  const sparse = trace([el('q0.1.0', [0, 100, 400, 80], { states: [{ s: 0, y: 100, v: 1 as const }, { s: 0.08, y: -135, v: 0 as const }] })]);
  sparse.metadata.scrollSteps = [0, 0.25, 0.5, 0.75, 1];
  const out = diagnoseAnchorFlow(ref, sparse);
  assert.equal(out.hits.length, 1, 'sparse natural-flow candidate must be reconstructed and diagnosed');
  assert.equal(out.hits[0]!.reconstructedFlow, true);
  assert.ok(out.hits[0]!.genSpan >= MAX_SCROLL - 1, `reconstructed span ≈ maxScroll, got ${out.hits[0]!.genSpan}`);
  const sparsePinned = trace([el('q0.1.0', [0, 100, 400, 80], { states: [{ s: 0, y: 100, v: 1 as const }, { s: 0.08, y: 100, v: 1 as const, p: 1 as const }] })]);
  assert.equal(diagnoseAnchorFlow(ref, sparsePinned).hits.length, 0, 'sparse but pinned → not reconstructed, silent');
  // "Hilang di tempat": v→0 dengan y TETAP walau scroll bergerak → bukan flow, tak terukur (kasus q0.1.26.0.0 arm allow-rootonly).
  const vanished = trace([el('q0.1.0', [0, 100, 400, 80], { states: [{ s: 0, y: 100, v: 1 as const }, { s: 0.0175, y: 100, v: 0 as const }] })]);
  vanished.metadata.scrollSteps = [0, 0.25, 0.5, 0.75, 1];
  assert.equal(diagnoseAnchorFlow(ref, vanished).hits.length, 0, 'vanished-in-place candidate must not be reconstructed as flow');
  const hiddenStart = trace([el('q0.1.0', [0, 100, 400, 80], { states: [{ s: 0, y: 100, v: 0 as const }, { s: 0.5, y: -1400, v: 0 as const }] })]);
  assert.equal(diagnoseAnchorFlow(ref, hiddenStart).hits.length, 0, 'candidate hidden at start is unmeasured');
  console.log('  ✓ Test 2b: sparse probe encoding — natural-flow candidate reconstructed (fires); pinned, vanished-in-place, and hidden candidates untouched (silent)');
}

// ── Test 3: (b) pergeseran geometri dikelompokkan per leluhur bergeser terluar; overlap drift ditandai ──
{
  const ref = trace([
    el('q0.1', [0, 0, 1440, 3900]),
    el('q0.1.13', [0, 442, 1896, 546], { p: 'q0.1' }),
    el('q0.1.13.0', [92, 476, 800, 400], { p: 'q0.1.13' }),
    el('q0.1.13.0.0', [92, 476, 300, 100], { p: 'q0.1.13.0' }),
    el('q0.1.13.0.0.0', [92, 488, 200, 20], { p: 'q0.1.13.0.0', tag: 'p' }),
    el('q0.1.20', [0, 1200, 1440, 300], { p: 'q0.1' }),
  ]);
  const cand = trace([
    el('q0.1', [0, 0, 1440, 3900]),
    el('q0.1.13', [0, 442, 1896, 546], { p: 'q0.1' }),          // root benar
    el('q0.1.13.0', [92, 34, 800, 400], { p: 'q0.1.13' }),      // fixed bersarang: inset relatif-parent → viewport
    el('q0.1.13.0.0', [0, 0, 300, 100], { p: 'q0.1.13.0' }),
    el('q0.1.13.0.0.0', [0, 12, 200, 20], { p: 'q0.1.13.0.0', tag: 'p' }),
    el('q0.1.20', [0, 1203, 1440, 300], { p: 'q0.1' }),         // dalam toleransi
  ]);
  const summary = diagnoseGeometry(ref, cand, { alignmentTargets: ['p#q0.1.13.0.0.0'] });
  assert.equal(summary.tolerancePx, GEOMETRY_DISPLACEMENT_TOL_PX);
  assert.equal(summary.compared, 6); assert.equal(summary.matched, 3); assert.equal(summary.displaced, 3); assert.equal(summary.missing, 0);
  assert.equal(summary.roots.length, 1, 'one displacement root');
  assert.equal(summary.roots[0]!.id, 'q0.1.13.0', 'outermost displaced ancestor is the nested fixed child, not the correct root');
  assert.equal(summary.roots[0]!.displaced, 3); assert.equal(summary.roots[0]!.nodes, 3);
  assert.equal(summary.overlapAlignment, 1); assert.equal(summary.netNew, 2, 'node already under ALIGNMENT_DRIFT is not double-counted');
  assert.ok(summary.entries.every((e) => e.root === 'q0.1.13.0'));
  assert.deepEqual(summary.entries[0]!.delta, [-92, -476]);
  console.log('  ✓ Test 3: GEOMETRY_DISPLACEMENT groups a collapsed nested-fixed subtree under its outermost displaced ancestor and marks drift overlap');
}

// ── Test 4: (b) diam bila semua dalam toleransi; simpul hilang dihitung terpisah ──
{
  const ref = trace([el('q0.1', [0, 0, 1440, 2000]), el('q0.1.0', [100, 200, 400, 100], { p: 'q0.1' }), el('q0.1.1', [100, 900, 400, 100], { p: 'q0.1' })]);
  const cand = trace([el('q0.1', [0, 0, 1440, 2000]), el('q0.1.0', [104, 196, 400, 100], { p: 'q0.1' })]);
  const summary = diagnoseGeometry(ref, cand);
  assert.equal(summary.displaced, 0); assert.equal(summary.matched, 2); assert.equal(summary.missing, 1); assert.equal(summary.roots.length, 0);
  console.log('  ✓ Test 4: GEOMETRY_DISPLACEMENT silent within tolerance; missing nodes counted separately');
}

// ── Test 5: pemetaan gate — flow per-simpul HIGH; geometri per-akar ≥3 ──────
{
  const flow = diagnoseAnchorFlow(
    trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]),
    trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })]),
  );
  assert.equal(flow.hits.length, 1);
  const ref = trace([
    el('q0.1', [0, 0, 1440, 2000]),
    el('q0.1.5', [100, 200, 400, 100], { p: 'q0.1' }),
    el('q0.1.5.0', [120, 220, 300, 50], { p: 'q0.1.5' }),
    el('q0.1.5.0.0', [130, 230, 100, 20], { p: 'q0.1.5.0' }),
    el('q0.1.6', [800, 200, 100, 50], { p: 'q0.1' }),
  ]);
  const cand = trace([
    el('q0.1', [0, 0, 1440, 2000]),
    el('q0.1.5', [150, 250, 400, 100], { p: 'q0.1' }),
    el('q0.1.5.0', [170, 270, 300, 50], { p: 'q0.1.5' }),
    el('q0.1.5.0.0', [180, 280, 100, 20], { p: 'q0.1.5.0' }),
    el('q0.1.6', [850, 200, 100, 50], { p: 'q0.1' }),
  ]);
  const geometry = diagnoseGeometry(ref, cand);
  assert.equal(geometry.roots.length, 2);
  assert.equal(geometry.roots[0]!.id, 'q0.1.5');
  assert.equal(geometry.roots[0]!.displaced, 3);
  const violations = diagnosticsToViolations(flow.hits, geometry);
  const types = violations.map((v) => `${v.type}:${v.target}`).sort();
  assert.deepEqual(types, ['GEOMETRY_DISPLACEMENT:div#q0.1.5', 'VIEWPORT_ANCHOR_FLOW:div#q0.1.0']);
  assert.ok(violations.every((v) => v.severity === 'HIGH'));
  // Di bawah ambang akar (2 < 3): geometri tidak naik jadi gate.
  const small: typeof geometry = { ...geometry, roots: [{ id: 'q0.1.5', tag: 'div', nodes: 3, displaced: 2, maxDelta: 50 }] };
  assert.ok(diagnosticsToViolations([], small).every((v) => v.type !== 'GEOMETRY_DISPLACEMENT'));
  assert.equal(GEOMETRY_GATE_MIN_DISPLACED, 3);
  console.log('  ✓ Test 5: gate mapping — per-node flow HIGH, per-root geometry HIGH at >= 3');
}

// ── Test 7: KONSUMEN bukti interval (kontrak §11/§12) — simpangan terhadap
// acuan bersama (rentang global min–maks), cakupan gabungan px, prioritas
// kontradiksi, konservatisme irisan ────────────────────────────────────────
{
  const W: [number, number] = [0, 3000];
  const mk = (pvc: any[], pfc: any[] = []): any => ({ ...el('q0.1.0', [0, 100, 400, 80]), pvc, pfc });
  // (i) Contoh analitis validator: drift monoton 60×2px = 120px — rentang
  // jangkar [100,220] TERTANGKAP meski selisih ujung tiap langkah ≤2px.
  const drift = confirmAnchorEvidence(W, mk([[0, 3000, 100, 220]]));
  assert.equal(drift.status, 'insufficient');
  assert.equal(drift.reason, 'deviation');
  assert.ok(Math.abs((drift as any).deviationPx - 120) < 0.01, `simpangan tercatat: ${(drift as any).deviationPx}`);
  // (i-b) Gerak pergi–kembali 100→220→100: neto 0, simpangan 120 — rentang
  // min–maks (bukan selisih ujung) yang menangkapnya.
  const goReturn = confirmAnchorEvidence(W, mk([[0, 3000, 100, 220]]));
  assert.equal(goReturn.status, 'insufficient');
  assert.equal(goReturn.reason, 'deviation');
  // (i-c) Dua span datar di level BERBEDA: masing-masing rentang 0, tetapi
  // acuan bersama global = 120.
  const twoLevels = confirmAnchorEvidence(W, mk([[0, 1500, 100, 100], [1500, 3000, 220, 220]]));
  assert.equal(twoLevels.status, 'insufficient');
  assert.equal(twoLevels.reason, 'deviation');
  // (ii) Cakupan di bawah ambang → insufficient (bagian tak teramati tetap
  // ketidakpastian, bukan bersih).
  const cov = confirmAnchorEvidence(W, mk([[0, 1800, 100, 100]]));
  assert.equal(cov.status, 'insufficient');
  assert.equal(cov.reason, 'coverage');
  // (iii) Bukti bertentangan pada jendela → contradicted; tidak tertimpa clean.
  const contra = confirmAnchorEvidence(W, mk([[0, 2700, 100, 100]], [[600, 900]]));
  assert.equal(contra.status, 'contradicted');
  // (iv) Tanpa bukti → insufficient (ketiadaan pfc ≠ bukti kebenaran).
  const none = confirmAnchorEvidence(W, mk([]));
  assert.equal(none.status, 'insufficient');
  assert.equal(none.reason, 'no-evidence');
  // (v) Kasus positif: cakupan penuh + simpangan kecil → confirmed.
  const ok = confirmAnchorEvidence(W, mk([[0, 3000, 100, 101.5]]));
  assert.equal(ok.status, 'confirmed');
  // (vi) Gabungan interval (bukan titik-awal-ke-akhir): dua span terpisah
  // dengan celah besar → coverage = gabungan (0,6), bukan 1,0.
  const twoSpans = confirmAnchorEvidence(W, mk([[0, 900, 100, 100], [2100, 3000, 100, 100]]));
  assert.equal(twoSpans.status, 'insufficient');
  assert.ok(Math.abs((twoSpans as any).coverage - 0.6) < 0.01, `coverage gabungan: ${(twoSpans as any).coverage}`);
  // (vii) Konservatisme irisan (tanpa pembagian proporsional): span
  // menutup jendela penuh tetapi menjulur keluar dengan rentang besar —
  // rentang PENUH dikenakan (pergeseran bisa terkonsentrasi di irisan).
  const overhang = confirmAnchorEvidence([0, 1000], mk([[0, 1050, 100, 220]]));
  assert.equal(overhang.status, 'insufficient');
  assert.equal(overhang.reason, 'deviation');
  // (viii) Ambang konstanta eksplisit (klaim konfirmasi menyebut batasnya).
  assert.equal(ANCHOR_CONFIRM_MIN_COVERAGE, 0.95);
  assert.equal(ANCHOR_CONFIRM_MAX_DEVIATION_PX, 8);
  console.log('  ✓ Test 7: consumer — global anchor range (go-and-return + two-level spans), coverage union px, contradiction precedence, overhang conservatism');
}

// ── Test 8: GUARD GAP-3 — keputusan clean dari deret terkompresi WAJIB
// konsisten dengan bukti interval mentah pada jendela yang sama ───────────
{
  // Kandidat: deret terkompresi tampak anchored (4 state y konstan), TETAPI
  // bukti interval dari seri mentah memuat rentang jangkar 24px (pergi–
  // kembali lambat yang tak terlihat di deret terkompresi).
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  const compressedClean = [
    { s: 0, y: 100, v: 1 as const },
    { s: 0.3, y: 100, v: 1 as const },
    { s: 0.6, y: 100, v: 1 as const },
    { s: 1, y: 100, v: 1 as const },
  ];
  const cand = trace([el('q0.1.0', [0, 100, 400, 80], {
    states: compressedClean,
    pvc: [[0, 3000, 100, 124]],
    pfc: [],
  })]);
  const out = diagnoseAnchorFlow(ref, cand, { confirm: true });
  assert.equal(out.hits.length, 0, 'bukan hit — deret tampak anchored');
  assert.equal(out.coverage.evidenceReasons.candidateEvidenceDeviation, 1, 'clean DERET dicabut oleh rentang bukti 24px (koreksi, bukan masking)');
  assert.equal(out.coverage.clean, 0);
  assert.equal(out.coverage.evidenceInsufficient, 1);
  // Kontrol: bukti konsisten (rentang 1px) → clean deret tetap.
  const candOk = trace([el('q0.1.0', [0, 100, 400, 80], {
    states: compressedClean,
    pvc: [[0, 3000, 100, 101]],
    pfc: [],
  })]);
  const outOk = diagnoseAnchorFlow(ref, candOk, { confirm: true });
  assert.equal(outOk.coverage.clean, 1, 'bukti konsisten → clean dipertahankan');
  // Kontrol: pfc pada jendela → clean deret TIDAK boleh lolos (prioritas
  // kontradiksi universal).
  const candContra = trace([el('q0.1.0', [0, 100, 400, 80], {
    states: compressedClean,
    pvc: [[0, 2900, 100, 100]],
    pfc: [[1200, 1500]],
  })]);
  const outContra = diagnoseAnchorFlow(ref, candContra, { confirm: true });
  assert.equal(outContra.coverage.evidenceReasons.candidateContradicted, 1, 'kontradiksi mentah memblokir clean deret');
  assert.equal(outContra.coverage.clean, 0);
  console.log('  ✓ Test 8: Gap-3 guard — raw-evidence deviation/contradiction revokes compressed-series clean (universal precedence)');
}

// ── Test 9: REGRESI q0.1.12.0 (audit v2, kontrak §13) — deviasi TERUKUR di
// dead-zone (di luar pvc) tidak boleh disembunyikan toleransi coverage ────
{
  const W: [number, number] = [0, 7125];
  // Bentuk bukti nyata q0.1.12.0: pvc menutup [121..7125] di level 622–623
  // (coverage 0,975 ≥ 0,95), TETAPI pvo merekam kepala [0,121] dengan
  // rentang 622–635 (drift 12,7px — dead-zone predikat: >2px, <60,5px).
  const cand = {
    ...el('q0.1.0', [0, 635, 400, 80]),
    pvc: [[121, 1781, 622, 623], [1811, 5314, 622, 623], [5344, 7125, 622, 623]] as Array<[number, number, number, number]>,
    pfc: [] as Array<[number, number]>,
    pvo: [[0, 121, 622, 635], [121, 1781, 622, 623], [1811, 5314, 622, 623], [5344, 7125, 622, 623]] as Array<[number, number, number, number]>,
  };
  const out = confirmAnchorEvidence(W, cand);
  assert.equal(out.status, 'insufficient', 'konfirmasi palsu q0.1.12.0 kini DITOLAK');
  assert.equal(out.reason, 'deviation', `alasan = deviasi terukur (bukan coverage); got ${out.reason}`);
  assert.ok(Math.abs((out as any).deviationPx - 13) < 0.51, `deviasi tercatat dari pvo: ${(out as any).deviationPx}`);
  // Kontrol: tanpa drift kepala (pvo ≈ pvc) → confirmed tetap sah.
  const ok = confirmAnchorEvidence(W, {
    ...cand,
    pvo: [[0, 1781, 622, 623], [1811, 5314, 622, 623], [5344, 7125, 622, 623]] as Array<[number, number, number, number]>,
  });
  assert.equal(ok.status, 'confirmed');
  // Fallback trace-lama (tanpa pvo): perilaku §12 tetap (deviasi dari pvc).
  const legacy = confirmAnchorEvidence(W, { ...cand, pvo: undefined });
  assert.equal(legacy.status, 'confirmed', 'trace lama tanpa pvo → semantik §12 (deviasi dari pvc) — konsisten pra-§13');
  console.log('  ✓ Test 9: regression q0.1.12.0 — measured dead-zone deviation (pvo) blocks confirmation despite ≥0.95 coverage');
}

// ── Test 10: GUARD PVO-SAJA (§13, putusan validator) — jalur deret terukur
// dengan seluruh perubahan di dead-zone (pvc & pfc kosong, pvo deviation >8)
// TIDAK boleh memperoleh clean lewat aturan gerak sub-ambang ──────────────
{
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  // Contoh analitis validator: jangkar 100→105→110→115 pada lompatan besar —
  // tiap delta terlalu besar untuk pvc (>2px), terlalu kecil untuk pfc;
  // rentang pvo = 15px. Deret terkompresi: 4 state stabil → genSpan 0.
  const deadZoneStates = [
    { s: 0, y: 100, v: 1 as const },
    { s: 0.33, y: 100, v: 1 as const },
    { s: 0.66, y: 100, v: 1 as const },
    { s: 1, y: 100, v: 1 as const },
  ];
  const out = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], {
    states: deadZoneStates,
    pvc: [] as Array<[number, number, number, number]>,
    pfc: [] as Array<[number, number]>,
    pvo: [[0, 3000, 100, 115]] as Array<[number, number, number, number]>,
  })]), { confirm: true });
  assert.equal(out.coverage.clean, 0, 'clean deret DICABUT oleh pvo-only deviation 15px');
  assert.equal(out.coverage.evidenceReasons.candidateEvidenceDeviation, 1);
  assert.equal(out.coverage.evidenceInsufficient, 1);
  // Kontrol: pvo konsisten (rentang 3px) → clean deret tetap.
  const ok = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], {
    states: deadZoneStates,
    pvo: [[0, 3000, 100, 103]] as Array<[number, number, number, number]>,
  })]), { confirm: true });
  assert.equal(ok.coverage.clean, 1, 'bukti pvo konsisten → clean dipertahankan');
  // Kontrol: tanpa bukti apa pun (trace lama) → keputusan deret berlaku.
  const legacy = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: deadZoneStates })]), { confirm: true });
  assert.equal(legacy.coverage.clean, 1, 'fallback §12: trace tanpa bukti → deret (tanpa klaim §13)');
  console.log('  ✓ Test 10: pvo-only guard — dead-zone deviation revokes measured-path clean; consistent evidence and legacy fallback preserved');
}

// ── Test 6: akuntansi empat-tingkat (STAGE73 §3.3 / kontrak A §2) — relevansi
// dari REFERENSI saja; kandidat tidak mengeluarkan simpul dari denominator ──
{
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  // (i) terukur-salah: hit.
  const hit = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })]));
  assert.deepEqual(
    { allRef: hit.coverage.allRef, relevant: hit.coverage.relevant, measured: hit.coverage.measured, hits: hit.coverage.hits },
    { allRef: 1, relevant: 1, measured: 1, hits: 1 },
  );
  // (ii) terukur-benar: kandidat pinned → clean, bukan BUKTI-KURANG.
  const clean = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedCand(100) })]));
  assert.deepEqual(
    { relevant: clean.coverage.relevant, measured: clean.coverage.measured, clean: clean.coverage.clean, insuff: clean.coverage.evidenceInsufficient },
    { relevant: 1, measured: 1, clean: 1, insuff: 0 },
  );
  // (iii) tidak relevan (DITENTUKAN, bukan tak terukur): referensi ikut scroll.
  const scrollingRef = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef().map((s) => ({ ...s, lm: [0, 0] as [number, number] })) })]);
  const nr = diagnoseAnchorFlow(scrollingRef, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })]));
  assert.deepEqual({ notRelevant: nr.coverage.notRelevant, relevant: nr.coverage.relevant }, { notRelevant: 1, relevant: 0 });
  // (iv) relevansi tak terdeterminasi (sisi referensi): state kurang; rentang pendek.
  const shortStates = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef(3) })]);
  assert.equal(diagnoseAnchorFlow(shortStates, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })])).coverage.relevanceReasons.refInsufficientStates, 1);
  const shortRange = trace([el('q0.1.0', [0, 100, 400, 80], { states: Array.from({ length: 8 }, (_, i) => ({ s: i / 7, y: (400 * i) / 7, v: 1 as const, lm: [0, (400 * i) / 7] as [number, number] })) })]);
  assert.equal(diagnoseAnchorFlow(shortRange, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })])).coverage.relevanceReasons.refScrollRangeShort, 1);
  // (v) BUKTI-KURANG DI ANTARA RELEVAN: kandidat hilang / tak terukur — tetap di denominator.
  const noCand = diagnoseAnchorFlow(ref, trace([el('q0.1.9', [0, 100, 400, 80], { states: flowCand(100) })]));
  assert.deepEqual(
    { relevant: noCand.coverage.relevant, measured: noCand.coverage.measured, insuff: noCand.coverage.evidenceInsufficient, reason: noCand.coverage.evidenceReasons.noCandidate },
    { relevant: 1, measured: 0, insuff: 1, reason: 1 },
  );
  assert.ok(noCand.coverage.samples.some((s) => s.stage === 'outcome' && s.reason === 'no-candidate-correspondence' && s.target === 'q0.1.0'));
  const vanished = trace([el('q0.1.0', [0, 100, 400, 80], { states: [{ s: 0, y: 100, v: 1 as const }, { s: 0.0175, y: 100, v: 0 as const }] })]);
  vanished.metadata.scrollSteps = [0, 0.25, 0.5, 0.75, 1];
  const vh = diagnoseAnchorFlow(ref, vanished);
  assert.deepEqual(
    { relevant: vh.coverage.relevant, insuff: vh.coverage.evidenceInsufficient, unmeas: vh.coverage.evidenceReasons.candidateUnmeasured },
    { relevant: 1, insuff: 1, unmeas: 1 },
    'vanished-in-place: relevan tapi BUKTI-KURANG — bukan keluar denominator',
  );
  // (vi) delegated: JANGKAR ikut flow + translasi sendiri besar → terukur,
  // domain cabang-1 metrics-v3. (Catatan semantik frame-jangkar: kandidat
  // "pinned + transform-sendiri" kini CLEAN — y − t konstan = anchor
  // tersimpan; pola itu bukan delegated lagi.)
  const ownTy = flowCand(100).map((s, i) => ({ ...s, y: 100 - (2 * MAX_SCROLL * i) / 11, t: `matrix(1, 0, 0, 1, 0, ${-(MAX_SCROLL * i) / 11})` }));
  const dg = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: ownTy })]));
  assert.equal(dg.coverage.delegated, 1);
  // Invarian empat-tingkat.
  for (const c of [hit.coverage, clean.coverage, nr.coverage, noCand.coverage, vh.coverage, dg.coverage]) {
    assert.equal(c.allRef, c.relevanceUndetermined + c.notRelevant + c.relevant);
    assert.equal(c.relevant, c.measured + c.evidenceInsufficient);
    assert.equal(c.measured, c.clean + c.delegated + c.hits);
  }
  console.log('  ✓ Test 6: four-tier coverage — relevance from reference alone; candidate failures stay in the denominator as BUKTI-KURANG');
}

console.log('[test] All vai-diagnostics tests passed successfully!\n');
