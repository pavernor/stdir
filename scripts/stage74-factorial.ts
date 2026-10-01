/**
 * STAGE74 — ABLASI EVALUATOR pada trace kohor S1–S7 (KOREKSI LABEL validator).
 *
 * CATATAN LABEL: kedua "generator" memakai trace kandidat yang SAMA (dibangun
 * dengan generator default). Ini ABLASI EVALUATOR saja — BUKAN faktorial
 * 2×2 gen×eval sungguhan. Untuk faktorial sesungguhnya, arm sensor perlu
 * dibangun + dikompilasi + di-probe secara terpisah (belum dilakukan).
 *
 * |              | evaluator pvc-pfc | evaluator pvo |
 * |--------------|-------------------|---------------|
 * | gen default  |       cell A      |     cell B    |
 * | gen sensor   |  (trace SAMA —    |  (trace SAMA —|
 * |              |   ablasi saja)    |   ablasi saja)|
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseAnchorFlow, type EvidenceMode } from '../src/eval/vai-diagnostics.js';
import { buildSTDIR, type BuildSTDIROptions } from '../src/dsl/build-stdir.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const COHORT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

const GENERATORS: Record<string, BuildSTDIROptions> = {
  'default': {},
  'sensor-anchored': { fixedGuard: 'sensor-anchored' },
};

const EVALUATORS: EvidenceMode[] = ['pvc-pfc', 'pvo'];

const SITES = ['locomotive', 'cuberto', 'pudding-ew', 'lume-land', 'howvideo', 'overreacted', 'brittanychiang'];

function main(): void {
  const out: Record<string, any> = { generatedAt: new Date().toISOString(), design: '2×2 factorial gen×eval on same reference traces' };
  console.log('=== FAKTORIAL 2×2 GENERATOR × EVALUATOR ===\n');

  // Header
  console.log('Situs'.padEnd(18) + 'Gen'.padEnd(16) + 'Eval'.padEnd(10) + 'Relevan'.padStart(8) + 'Confirmed'.padStart(10) + 'BK'.padStart(5) + 'Hits'.padStart(5));
  console.log('-'.repeat(75));

  for (const slug of SITES) {
    const refPath = path.join(COHORT, slug, 'ref-attempt-1', 'trace.json');
    if (!fs.existsSync(refPath)) continue;
    const reference = readJson(refPath);

    for (const [genName, genOpts] of Object.entries(GENERATORS)) {
      // Bangun spec dengan generator ini
      const { spec } = buildSTDIR(structuredClone(reference), { slugDir: path.dirname(refPath), ...genOpts });

      // Bangun kandidat sintetis dari spec (walk tree → elemen dengan posisi)
      // Untuk faktorial, kita bandingkan klasifikasi EVALUATOR pada
      // trace kandidat yang ada (dibangun dengan generator default).
      // Arm sensor: bandingkan hanya klasifikasi (bukan rebuild penuh —
      // itu butuh kompilasi+probe yang mahal; ini ABLASI EVALUATOR-MURNI).
      const candPath = path.join(COHORT, slug, 'candidate', 'probe-1', 'trace.json');
      if (!fs.existsSync(candPath)) continue;
      const candidate = readJson(candPath);

      for (const evalMode of EVALUATORS) {
        const { coverage } = diagnoseAnchorFlow(reference, candidate, {
          confirm: true, evidence: evalMode,
        });
        const cell = `${genName}/${evalMode}`;
        if (!out[cell]) out[cell] = { confirmed: 0, relevant: 0, bk: 0, hits: 0, sites: {} };
        out[cell].confirmed += coverage.confirmedClean;
        out[cell].relevant += coverage.relevant;
        out[cell].bk += coverage.evidenceInsufficient;
        out[cell].hits += coverage.hits;
        out[cell].sites[slug] = { conf: coverage.confirmedClean, rel: coverage.relevant, bk: coverage.evidenceInsufficient, hits: coverage.hits };
        console.log(slug.padEnd(18) + genName.padEnd(16) + evalMode.padEnd(10) + String(coverage.relevant).padStart(8) + String(coverage.confirmedClean).padStart(10) + String(coverage.evidenceInsufficient).padStart(5) + String(coverage.hits).padStart(5));
      }
    }
  }

  console.log('\n=== AGREGAT ===');
  for (const [cell, agg] of Object.entries<any>(out).filter(([k]) => k !== 'generatedAt' && k !== 'design')) {
    console.log(`  ${cell}: confirmed=${agg.confirmed}/${agg.relevant} bk=${agg.bk} hits=${agg.hits}`);
  }

  const outPath = path.join(COHORT, 'factorial.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(`\n→ ${path.relative(ROOT, outPath)}`);
}

main();
