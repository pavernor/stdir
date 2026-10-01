/**
 * STAGE74 — Robustness ambang: sweep coverage × deviation pada kohor S1–S7.
 * Praregistrasi: menunjukkan seberapa sensitif keputusan confirmed terhadap
 * perubahan ambang; TANPA memilih konfigurasi terbaik pasca-hasil.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { confirmAnchorEvidence } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));const ROOT = path.resolve(HERE, '..');
const COHORT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

const SITES = ['locomotive', 'cuberto', 'pudding-ew', 'lume-land', 'howvideo', 'overreacted', 'brittanychiang'];

// Sweep: coverage ∈ {0.80, 0.85, 0.90, 0.95, 0.99} × deviation ∈ {4, 6, 8, 10, 12} px
const COVERAGE_VALUES = [0.80, 0.85, 0.90, 0.95, 0.99];
const DEVIATION_VALUES = [4, 6, 8, 10, 12];

function main(): void {
  // Kumpulkan semua jendela klaim + bukti kandidat untuk elemen relevan.
  const cases: Array<{ slug: string; id: string; window: [number, number]; cand: any }> = [];

  for (const slug of SITES) {
    const refPath = path.join(COHORT, slug, 'ref-attempt-1', 'trace.json');
    const candPath = path.join(COHORT, slug, 'candidate', 'probe-1', 'trace.json');
    if (!fs.existsSync(refPath) || !fs.existsSync(candPath)) continue;
    const ref = readJson(refPath);
    const cand = readJson(candPath);
    const maxScroll = ref.metadata?.maxScroll ?? Math.max(0, (ref.metadata?.totalScrollHeight ?? 0) - (ref.metadata?.viewport?.[1] ?? 900));
    const candBy = new Map(cand.elements.map((e: any) => [e.id, e]));
    for (const el of ref.elements) {
      const ys = (el.states ?? []).filter((s: any) => typeof s.y === 'number' && s.y <= maxScroll + 0.5).map((s: any) => s.y);
      if (ys.length < 4) continue;
      // Cek relevansi cepat: span ≤ 8px
      const series = ys.map((y: number, i: number) => el.rect[1] + (el.states[i]?.lm?.[1] ?? 0) - y);
      const span = Math.max(...series) - Math.min(...series);
      if (span > 8) continue; // tidak relevan
      const c = candBy.get(el.id);
      if (!c) continue;
      cases.push({ slug, id: el.id, window: [Math.min(...ys), Math.max(...ys)], cand: c });
    }
  }

  console.log(`=== ROBUSTNESS AMBANG (${cases.length} elemen relevan) ===\n`);

  // Header
  const header = 'cov\\dev ' + DEVIATION_VALUES.map(d => String(d).padStart(8)).join('');
  console.log(header);
  console.log('-'.repeat(header.length));

  const results: number[][] = [];
  for (const cov of COVERAGE_VALUES) {
    const row: number[] = [];
    let rowStr = String(cov).padEnd(7);    for (const dev of DEVIATION_VALUES) {
      let confirmed = 0;
      for (const c of cases) {
        // Simulasi konsumen dengan ambang ini
        const pfc = c.cand.pfc ?? [];
        let contra = false;
        for (const [a, b] of pfc) {
          const overlap = Math.max(0, Math.min(b, c.window[1]) - Math.max(a, c.window[0]));
          if (overlap > 0) { contra = true; break; }
        }
        if (contra) continue;
        const pvo = c.cand.pvo ?? [];
        const pvc = c.cand.pvc ?? [];
        let aMin = Infinity; let aMax = -Infinity; let covered = 0;
        const wLen = c.window[1] - c.window[0];
        for (const [a, b, mn, mx] of pvo) {
          const ov = Math.max(0, Math.min(b, c.window[1]) - Math.max(a, c.window[0]));
          if (ov > 0) { aMin = Math.min(aMin, mn); aMax = Math.max(aMax, mx); }
        }
        for (const [a, b] of pvc) {
          covered += Math.max(0, Math.min(b, c.window[1]) - Math.max(a, c.window[0]));
        }
        const deviation = aMin === Infinity ? 0 : aMax - aMin;
        const coverage = wLen > 0 ? covered / wLen : 0;
        if (deviation <= dev && coverage >= cov) confirmed++;
      }
      row.push(confirmed);
      rowStr += String(confirmed).padStart(8);
    }
    results.push(row);
    console.log(rowStr);
  }

  // Stabilitas: berapa cell yang sama dengan ambang lock (0.95, 8)?
  const lockRow = COVERAGE_VALUES.indexOf(0.95);
  const lockCol = DEVIATION_VALUES.indexOf(8);
  const lockValue = results[lockRow]?.[lockCol];
  let sameCount = 0; let totalCells = 0;
  for (const row of results) for (const v of row) { totalCells++; if (v === lockValue) sameCount++; }
  console.log(`\nAmbang lock (0.95, 8px) = ${lockValue} confirmed`);
  console.log(`Cell dengan nilai sama: ${sameCount}/${totalCells} (${Math.round(sameCount / totalCells * 100)}%)`);
  console.log(`Rentang: ${Math.min(...results.flat())}–${Math.max(...results.flat())}`);

  const out = { generatedAt: new Date().toISOString(), coverageValues: COVERAGE_VALUES, deviationValues: DEVIATION_VALUES, results, lockValue, stabilityPercent: Math.round(sameCount / totalCells * 100), totalElements: cases.length };
  fs.writeFileSync(path.join(COHORT, 'robustness.json'), JSON.stringify(out, null, 2));
  console.log(`\n→ runs/stage73/cohort/robustness.json`);
}

main();
