/**
 * STAGE73 — ABLASI TERKONTROL pvo + RISIKO–COVERAGE (praregistrasi).
 *
 * ABLASI (validator prioritas #2): pada ARTEFAK & TRACE REPROBE YANG SAMA,
 * tiga varian evaluator TANPA perubahan generator / variasi perekaman:
 *   none     — evaluator pra-konfirmasi-interval;
 *   pvc-pfc  — konfirmasi selektif-interval §12 (deviasi hanya dari pvc);
 *   pvo      — metode lengkap §13 (deviasi dari seluruh sampel terukur).
 * Pertanyaan: (i) apa yang sebelumnya tak dapat dipastikan; (ii) apakah
 * pemilihan interval menyembunyikan deviasi; (iii) apakah konfirmasi palsu
 * berkurang dengan coverage yang tetap berguna.
 *
 * RISIKO–COVERAGE (validator prioritas #3, praregistrasi): menghitung pada
 * sampel ter-audit-butа (label v2 terkunci):
 *   risikoKonfirmasi = salah-butа / confirmed;
 *   coverageKonfirmasi = confirmed-teraudit / relevan-teraudit;
 *   + kerusakan terdeteksi / kerusakan abstain / benar abstain.
 *
 * Pemakaian: npx tsx scripts/stage73-ablation.ts
 * Output: runs/stage73/ablation-risk-coverage.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseAnchorFlow, type EvidenceMode } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MODES: EvidenceMode[] = ['none', 'pvc-pfc', 'pvo'];

const PAIRS: Array<{ name: string; ref: string; cand: string }> = [
  ...['current', 'allow', 'rootonly', 'allow-rootonly', 'rootonly-pretx', 'allow-rootonly-pretx', 'sticky']
    .map((arm) => ({ name: `fixture:${arm}`, ref: 'runs/vai-track/record-d/trace.json', cand: `runs/vai-track/d/eval/vai-d/candidate-${arm}/trace.json` })),
  { name: 'flowPair:d-c-flow', ref: 'runs/vai-track/record-d/trace.json', cand: 'runs/vai-track/d/probe-d-c-flow/trace.json' },
  { name: 'controlsPair:broken', ref: 'runs/vai-track/record-anchor-ctl/trace.json', cand: 'runs/vai-track/d/probe-anchor-ctl-broken/trace.json' },
  ...(['mux-home', 'written-in-the-stars'] as const).flatMap((slug) =>
    (['sticky', 'sensor'] as const).map((arm) => ({
      name: `site:${slug}:${arm}`,
      ref: `runs/demo-vai-hold/${slug}/trace.json`,
      cand: `runs/vai-track/hold/eval/${slug}/candidate-hold-${arm}/trace.json`,
    }))),
];

const readJson = (p: string): any => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

function tierOf(reference: any, candidate: any, id: string, mode: EvidenceMode): string {
  const refEl = reference.elements.find((e: any) => e.id === id);
  const candEl = candidate.elements.find((e: any) => e.id === id);
  const { hits, coverage } = diagnoseAnchorFlow(
    { ...reference, elements: refEl ? [refEl] : [] },
    { ...candidate, elements: candEl ? [candEl] : [] },
    { confirm: true, evidence: mode },
  );
  if (hits.length > 0) return 'hit';
  if (coverage.relevant === 0) return coverage.relevanceUndetermined > 0 ? 'rel-undetermined' : 'not-relevant';
  if (coverage.evidenceReasons.noCandidate > 0) return 'no-candidate';
  if (coverage.evidenceReasons.candidateContradicted > 0) return 'contradicted';
  if (coverage.evidenceReasons.candidateEvidenceDeviation > 0) return 'revoked-deviation';
  if (coverage.evidenceInsufficient > 0) return 'insufficient';
  if (coverage.confirmedClean > 0) return 'confirmed-clean';
  if (coverage.delegated > 0) return 'delegated';
  return 'clean';
}

function main(): void {
  const out: Record<string, any> = {
    generatedAt: new Date().toISOString(),
    preregistered: 'STAGE73_ANALYSIS_PLAN.md (dikomit SEBELUM hasil kohor dibuka)',
    design: 'ablasi konsumen-murni pada artefak/trace-reprobe sama; risiko-coverage memakai label butа audit-v2 (terkunci 1b6125a-era v2)',
    ablation: {},
    riskCoverage: {},
  };

  // ── ABLASI per pasangan × varian ────────────────────────────────────────
  for (const pair of PAIRS) {
    if (!fs.existsSync(path.join(ROOT, pair.cand))) continue;
    const reference = readJson(pair.ref);
    const candidate = readJson(pair.cand);
    const perMode: Record<string, any> = {};
    for (const mode of MODES) {
      const full = diagnoseAnchorFlow(reference, candidate, { confirm: true, evidence: mode });
      const c = full.coverage;
      perMode[mode] = {
        measured: c.measured, confirmed: c.confirmedClean, clean: c.clean, delegated: c.delegated,
        hits: c.hits, contradicted: c.evidenceReasons.candidateContradicted,
        revokedDeviation: c.evidenceReasons.candidateEvidenceDeviation,
        bk: c.evidenceInsufficient, relevant: c.relevant,
      };
    }
    out.ablation[pair.name] = perMode;
    console.log(`[ablasi] ${pair.name}: ` + MODES.map((m) => `${m}(conf=${perMode[m].confirmed}, BK=${perMode[m].bk})`).join(' | '));
  }

  // ── RISIKO–COVERAGE pada sampel ter-audit-butа v2 ───────────────────────
  const adj = readJson('runs/stage73/audit/adjudication-v2.json');
  const blind = new Map<string, string>(adj.results.map((r: any) => [`${r.pair}::${r.id}`, String(r.label)]));
  const perModeRc: Record<string, any> = {};
  for (const mode of MODES) {
    let confirmed = 0; let confirmedBlindTrue = 0; let confirmedBlindFalse = 0; let confirmedBlindUnclear = 0;
    let damage = 0; let damageDetected = 0; let damageAbstained = 0;
    let correctAbstained = 0; let abstained = 0; let auditedRelevant = 0;
    for (const pair of PAIRS) {
      if (!fs.existsSync(path.join(ROOT, pair.cand))) continue;
      if (!blind.size) break;
      const reference = readJson(pair.ref);
      const candidate = readJson(pair.cand);
      for (const key of blind.keys()) {
        if (!key.startsWith(`${pair.name}::`)) continue;
        const id = key.split('::').slice(1).join('::');
        const tier = tierOf(reference, candidate, id, mode);
        const b = blind.get(key)!;
        const full = diagnoseAnchorFlow(
          { ...reference, elements: reference.elements.filter((e: any) => e.id === id) },
          { ...candidate, elements: candidate.elements.filter((e: any) => e.id === id) },
          { confirm: true, evidence: mode },
        );
        if (full.coverage.relevant === 0) continue;
        auditedRelevant += 1;
        const damaged = b === 'L2';
        if (damaged) damage += 1;
        if (tier === 'confirmed-clean' || tier === 'clean') {
          confirmed += 1;
          if (b === 'L1') confirmedBlindTrue += 1;
          else if (b === 'L2') confirmedBlindFalse += 1;
          else confirmedBlindUnclear += 1;
        } else if (tier === 'hit' || tier === 'contradicted') {
          if (damaged) damageDetected += 1;
        } else {
          abstained += 1;
          if (damaged) damageAbstained += 1;
          else if (b === 'L1') correctAbstained += 1;
        }
      }
    }
    perModeRc[mode] = {
      auditedRelevant, confirmed, confirmedBlindTrue, confirmedBlindFalse, confirmedBlindUnclear,
      confirmationRisk: confirmed > 0 ? Math.round((confirmedBlindFalse / confirmed) * 1000) / 1000 : null,
      confirmationCoverage: auditedRelevant > 0 ? Math.round((confirmed / auditedRelevant) * 1000) / 1000 : null,
      damage, damageDetected, damageAbstained, correctAbstained,
    };
    console.log(`[rc] ${mode}: confirmed=${confirmed} (benar=${confirmedBlindTrue}, SALAH=${confirmedBlindFalse}) risiko=${perModeRc[mode].confirmationRisk} coverage=${perModeRc[mode].confirmationCoverage} | kerusakan: terdeteksi=${damageDetected}/${damage} abstain=${damageAbstained} | benar-abstain=${correctAbstained}`);
  }
  out.riskCoverage = perModeRc;

  fs.mkdirSync(path.join(ROOT, 'runs/stage73'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'runs/stage73/ablation-risk-coverage.json'), JSON.stringify(out, null, 2));
  console.log('[ablasi+rc] → runs/stage73/ablation-risk-coverage.json');
}

main();
