/**
 * Kalibrasi langkah-3 (kontrak §11, validator): transisi keputusan
 * KONSUMEN LAMA vs KONSUMEN BARU pada TRACE REPROBE YANG SAMA.
 *
 * Konsumen lama = diagnoseAnchorFlow(confirm:false) — tanpa konfirmasi bukti
 * interval. Konsumen baru = confirm:true — BUKTI-KURANG dapat naik menjadi
 * terukur-benar HANYA melalui pvc (cakupan ≥ 0,95 ∩ jendela klaim + drift
 * ≤ 8 px + tanpa pfc). Konfirmasi tidak pernah menambah violation, jadi
 * hit/clean-terukur/verdict invariant by construction — transisi yang mungkin
 * hanya BUKTI-KURANG → clean (dengan bukti) atau → contradicted (tercatat).
 *
 * Pemakaian: npx tsx scripts/anchor-confirm-calibration.ts
 * Output: runs/stage73/anchor-confirm-calibration.json + ringkasan transisi.
 */
import fs from 'node:fs';
import { diagnoseAnchorFlow } from '../src/eval/vai-diagnostics.js';

const REF = 'runs/vai-track/record-d/trace.json';
const ARMS = ['current', 'allow', 'rootonly', 'allow-rootonly', 'rootonly-pretx', 'allow-rootonly-pretx', 'sticky'];

type Tier = 'clean' | 'delegated' | 'hit' | 'confirmed-clean' | 'insufficient' | 'contradicted' | 'not-relevant' | 'rel-undetermined' | 'no-candidate';

function tierOf(reference: any, candidate: any, id: string, confirm: boolean): Tier {
  // Trik trace-tunggal: keputusan per-simpul tanpa replikasi logika kanal.
  // Metadata masing-masing trace DIPERTAHANKAN (maxScroll/scrollSteps menentukan
  // toleransi rekonstruksi — memakai metadata referensi untuk kandidat
  // mengubah keputusan).
  const refEl = reference.elements.find((e: any) => e.id === id);
  const candEl = candidate.elements.find((e: any) => e.id === id);
  const { hits, coverage } = diagnoseAnchorFlow(
    { ...reference, elements: refEl ? [refEl] : [] },
    { ...candidate, elements: candEl ? [candEl] : [] },
    { confirm },
  );
  if (hits.length > 0) return 'hit';
  if (coverage.relevant === 0) {
    if (coverage.relevanceUndetermined > 0) return 'rel-undetermined';
    return 'not-relevant';
  }
  if (coverage.evidenceReasons.noCandidate > 0) return 'no-candidate';
  if (coverage.evidenceReasons.candidateContradicted > 0) return 'contradicted';
  if (coverage.evidenceInsufficient > 0) return 'insufficient';
  if (coverage.confirmedClean > 0) return 'confirmed-clean';
  if (coverage.delegated > 0) return 'delegated';
  return 'clean';
}

function main(): void {
  const reference = JSON.parse(fs.readFileSync(REF, 'utf8'));
  const out: Record<string, any> = {
    generatedAt: new Date().toISOString(),
    inventory: {
      // Rekonsiliasi inventaris (validator): kalibrasi KONSUMEN ini ≠
      // kalibrasi gate v16 (30 pasang, Fase E). Jangan dicampur.
      consumerCalibration: '13 pasang: 7 arm fixture (d.html) + 2 pasangan rusak (d-c-flow, controls-broken) + 4 pasangan situs (mux/wits × sticky/sensor)',
      gateCalibrationV16: '30 pasang (dev + held-out + fixture) — kalibrasi ambang gate, lihat runs/vai-track/heldout-vai-hold.md Fase E',
      coordinateSystem: 'scroll-px kanonik (kontrak §12)',
    },
    consumer: { old: 'confirm:false', new: 'confirm:true' },
    pairs: {},
  };
  const transitions: Record<string, number> = {};
  const detail: Array<{ pair: string; id: string; from: Tier; to: Tier; evidence?: any }> = [];

  const pairs: Array<{ name: string; cand: string; ref?: string }> = [
    ...ARMS.map((arm) => ({ name: `fixture:${arm}`, cand: `runs/vai-track/d/eval/vai-d/candidate-${arm}/trace.json` })),
    { name: 'flowPair:d-c-flow', cand: 'runs/vai-track/d/probe-d-c-flow/trace.json' },
    { name: 'controlsPair:broken', cand: 'runs/vai-track/d/probe-anchor-ctl-broken/trace.json' },
    // Situs (langkah 3, reprobe extractor baru): populasi relevan 66 / 342.
    ...(['mux-home', 'written-in-the-stars'] as const).flatMap((slug) =>
      (['sticky', 'sensor'] as const).map((arm) => ({
        name: `site:${slug}:${arm}`,
        cand: `runs/vai-track/hold/eval/${slug}/candidate-hold-${arm}/trace.json`,
        ref: `runs/demo-vai-hold/${slug}/trace.json`,
      })),
    ),
  ];

  for (const pair of pairs) {
    if (!fs.existsSync(pair.cand)) { console.warn(`[kal] lewati (tanpa artefak): ${pair.name}`); continue; }
    const referencePair = pair.ref && fs.existsSync(pair.ref)
      ? JSON.parse(fs.readFileSync(pair.ref, 'utf8'))
      : reference;
    const candidate = JSON.parse(fs.readFileSync(pair.cand, 'utf8'));
    const oldFull = diagnoseAnchorFlow(referencePair, candidate, { confirm: false });
    const newFull = diagnoseAnchorFlow(referencePair, candidate, { confirm: true });
    const perElement: Array<{ id: string; from: Tier; to: Tier; pvc?: any; pfc?: any }> = [];
    for (const el of referencePair.elements) {
      const from = tierOf(referencePair, candidate, el.id, false);
      const to = tierOf(referencePair, candidate, el.id, true);
      if (from !== to) {
        transitions[`${from} → ${to}`] = (transitions[`${from} → ${to}`] ?? 0) + 1;
        const candEl = candidate.elements.find((e: any) => e.id === el.id);
        detail.push({ pair: pair.name, id: el.id, from, to, evidence: { pvc: candEl?.pvc, pfc: candEl?.pfc } });
      }
      perElement.push({ id: el.id, from, to });
    }
    out.pairs[pair.name] = {
      verdictInvariantNote: 'konfirmasi tidak menambah violation — verdict identik by construction',
      coverageOld: oldFull.coverage,
      coverageNew: newFull.coverage,
      hitsOld: oldFull.hits.length,
      hitsNew: newFull.hits.length,
      changedElements: perElement.filter((p) => p.from !== p.to),
    };
    const cO = oldFull.coverage; const cN = newFull.coverage;
    console.log(`[kal] ${pair.name}: relevan=${cN.relevant} terukur ${cO.measured}→${cN.measured} (clean ${cO.clean}→${cN.clean}, confirmed=${cN.confirmedClean}) BK ${cO.evidenceInsufficient}→${cN.evidenceInsufficient} (kontradiksi=${cN.evidenceReasons.candidateContradicted}) hits ${oldFull.hits.length}→${newFull.hits.length}`);
  }

  out.transitions = transitions;
  out.transitionDetail = detail;
  out.byDesign = {
    'BUKTI-KURANG → hit': 0, 'hit → clean': 0,
    'clean → BUKTI-KURANG': 'DIIZINKAN sebagai koreksi (putusan validator): bukti baru yang membantah clean lama = pencabutan ilmiah yang dilaporkan; pada kohort ini terjadi 0 kali karena tidak ada clean-terukur di jalur deret (semua clean berasal dari konfirmasi bukti; lihat Test 8 untuk guard-nya)',
    alasan: 'konfirmasi hanya menaikkan BUKTI-KURANG → clean via bukti pvc; guard Gap-3 mencabut clean deret saat bukti menyangkal (candidateEvidenceDeviation / contradicted)',
  };
  fs.mkdirSync('runs/stage73', { recursive: true });
  fs.writeFileSync('runs/stage73/anchor-confirm-calibration.json', JSON.stringify(out, null, 2));
  console.log('[kal] transisi:', JSON.stringify(transitions));
  console.log('[kal] → runs/stage73/anchor-confirm-calibration.json');
}

main();
