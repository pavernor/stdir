import assert from 'node:assert/strict';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { diagnoseAnchorFlow, diagnoseGeometry, diagnosticsToViolations, GEOMETRY_DISPLACEMENT_TOL_PX, GEOMETRY_GATE_MIN_DISPLACED } from './vai-diagnostics.js';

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

// ── Test 6: akuntansi tiga-lapis (STAGE73 §3.3 / kontrak A §2) — setiap simpul
// berakhir di TEPAT SATU lapis; lompatan diam-diam dilarang ─────────────────
{
  const ref = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef() })]);
  // (i) terukur-salah: hit + coverage konsisten.
  const hit = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })]));
  assert.deepEqual(
    { considered: hit.coverage.considered, measured: hit.coverage.measured, hits: hit.coverage.hits, clean: hit.coverage.clean },
    { considered: 1, measured: 1, hits: 1, clean: 0 },
  );
  // (ii) terukur-benar: kandidat pinned → clean, bukan unmeasured.
  const clean = diagnoseAnchorFlow(ref, trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedCand(100) })]));
  assert.deepEqual(
    { measured: clean.coverage.measured, hits: clean.coverage.hits, clean: clean.coverage.clean, unmeasuredTotal: clean.coverage.noCandidate + clean.coverage.unmeasuredSeries + clean.coverage.insufficientStates + clean.coverage.shortScrollRange },
    { measured: 1, hits: 0, clean: 1, unmeasuredTotal: 0 },
  );
  // (iii) BUKTI-KURANG tanpa korespondensi kandidat.
  const noCand = diagnoseAnchorFlow(ref, trace([el('q0.1.9', [0, 100, 400, 80], { states: flowCand(100) })]));
  assert.equal(noCand.coverage.noCandidate, 1);
  assert.equal(noCand.coverage.measured, 0);
  assert.ok(noCand.coverage.samples.some((s) => s.reason === 'no-candidate-correspondence' && s.target === 'q0.1.0'));
  // (iv) BUKTI-KURANG deret kandidat tak terukur (hilang di tempat).
  const vanished = trace([el('q0.1.0', [0, 100, 400, 80], { states: [{ s: 0, y: 100, v: 1 as const }, { s: 0.0175, y: 100, v: 0 as const }] })]);
  vanished.metadata.scrollSteps = [0, 0.25, 0.5, 0.75, 1];
  assert.equal(diagnoseAnchorFlow(ref, vanished).coverage.unmeasuredSeries, 1, 'vanished-in-place counted as unmeasured, not silently skipped');
  // (v) BUKTI-KURANG state referensi kurang (< 4).
  const shortStates = trace([el('q0.1.0', [0, 100, 400, 80], { states: pinnedRef(3) })]);
  assert.equal(diagnoseAnchorFlow(shortStates, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })])).coverage.insufficientStates, 1);
  // (vi) BUKTI-KURANG rentang scroll referensi pendek (< 30% maxScroll).
  const shortRange = trace([el('q0.1.0', [0, 100, 400, 80], { states: Array.from({ length: 8 }, (_, i) => ({ s: i / 7, y: (400 * i) / 7, v: 1 as const, lm: [0, (400 * i) / 7] as [number, number] })) })]);
  assert.equal(diagnoseAnchorFlow(shortRange, trace([el('q0.1.0', [0, 100, 400, 80], { states: flowCand(100) })])).coverage.shortScrollRange, 1);
  // Invarian: considered = measured + semua lapis BUKTI-KURANG.
  for (const c of [hit.coverage, clean.coverage, noCand.coverage]) {
    assert.equal(c.considered, c.measured + c.noCandidate + c.unmeasuredSeries + c.insufficientStates + c.shortScrollRange);
  }
  console.log('  ✓ Test 6: three-outcome coverage — measured split into clean/hits, every skip counted with a reason, no silent drops');
}

console.log('[test] All vai-diagnostics tests passed successfully!\n');
