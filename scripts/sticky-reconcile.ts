/**
 * Rekonsiliasi selisih sensor-sticky vs deteksi trajektori (validator #4).
 *
 * Selisih (mux 1 vs 0; wits 3 vs 2) masih PETUNJUK, bukan bukti FN. Empat
 * pertanyaan yang harus dijawab per elemen sebelum selisih dikonsumsi:
 *  R1 apakah elemennya bertahan setelah pruning (ada di trace bridged & spec)?
 *  R2 apakah yang dibandingkan sama-sama akar terluar (leluhur sticky sensor)?
 *  R3 apakah CSS sticky benar-benar MEMASUKI fase mengunci pada rentang
 *      pengamatan (properti ≠ perilaku efektif — tergantung layout & scroll)?
 *  R4 apakah pengecualian detektor sah untuk kasus itu (tag inline, dll.)?
 *
 * Pemakaian: npx tsx scripts/sticky-reconcile.ts [--sites mux-home,written-in-the-stars]
 * Output: runs/stage73/sticky-reconcile.json + ringkasan konsol.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildSTDIR } from '../src/dsl/build-stdir.js';
import { referenceViewportSeries, maxScrollOf } from '../src/eval/vai-diagnostics.js';

const SITES = ['mux-home', 'written-in-the-stars'];

function specPositions(spec: any): Map<string, any> {
  const out = new Map<string, any>();
  const rec = (n: any) => {
    if (n?.id && n.layout) out.set(String(n.id).replace(/#.*$/, ''), n.layout);
    for (const c of n.children ?? []) rec(c);
  };
  rec(spec.root);
  return out;
}

const INLINE_TAGS = new Set(['span', 'a', 'em', 'strong', 'i', 'b', 'u', 's', 'small', 'label', 'code']);

/** Fase mengunci referensi: run terpanjang viewportY stabil (±8px) sebagai fraksi rentang. */
function stuckPhase(el: any, maxScroll: number): { longestRunFraction: number; spanFraction: number; states: number } {
  const { series } = referenceViewportSeries(el, maxScroll);
  if (series.length < 4) return { longestRunFraction: 0, spanFraction: 0, states: series.length };
  const span = Math.max(...series) - Math.min(...series);
  let best = 1; let run = 1;
  for (let i = 1; i < series.length; i += 1) {
    if (Math.abs(series[i]! - series[i - 1]!) <= 8) run += 1; else run = 1;
    if (run > best) best = run;
  }
  return {
    longestRunFraction: best / series.length,
    spanFraction: maxScroll > 0 ? span / maxScroll : 0,
    states: series.length,
  };
}

function main(): void {
  const argv = process.argv.slice(2);
  const flag = argv.indexOf('--sites');
  const sites = flag >= 0 ? argv[flag + 1]!.split(',') : SITES;
  const out: Record<string, any> = { generatedAt: new Date().toISOString(), sites: {} };

  for (const slug of sites) {
    const demoDir = `runs/demo-vai-hold/${slug}`;
    const trace = JSON.parse(fs.readFileSync(path.join(demoDir, 'trace.json'), 'utf8'));
    const { spec } = buildSTDIR(structuredClone(trace), { slugDir: demoDir });
    const specPos = specPositions(spec);
    const maxScroll = maxScrollOf(trace);
    const byId = new Map(trace.elements.map((e: any) => [e.id, e]));

    const sensorSticky = trace.elements.filter((e: any) => e.style?.pos === 'sticky');
    const rows = sensorSticky.map((e: any) => {
      // R2: leluhur terdekat yang juga sensor-sticky (via rantai p trace bridged)
      let ancestor = e.p ?? null;
      let stickyAncestor: string | null = null;
      while (ancestor) {
        if (byId.get(ancestor)?.style?.pos === 'sticky') { stickyAncestor = ancestor; break; }
        ancestor = byId.get(ancestor)?.p ?? null;
      }
      // R3: fase mengunci teramati?
      const stuck = stuckPhase(e, maxScroll);
      // R4: petunjuk pengecualian detektor (bukan keputusan — bukti untuk adjudikasi)
      const layout = specPos.get(e.id);
      const exclusionHints: string[] = [];
      if (INLINE_TAGS.has(e.tag)) exclusionHints.push('inline-tag');
      if (stickyAncestor) exclusionHints.push('sticky-ancestor-present');
      return {
        id: e.id, tag: e.tag,
        inSpec: layout !== undefined,                       // R1 (spec = lolos pruning builder)
        specPosition: layout?.position ?? null,
        stickyAncestor,                                     // R2
        stuckPhaseObserved: stuck.longestRunFraction >= 0.3, // R3 (kriteria detektor: ±8px ≥30%)
        longestRunFraction: Math.round(stuck.longestRunFraction * 1000) / 1000,
        viewportSpanFraction: Math.round(stuck.spanFraction * 1000) / 1000,
        states: stuck.states,
        exclusionHints,                                     // R4
        text: (e.text ?? '').slice(0, 40),
      };
    });
    const specSticky = [...specPos.entries()].filter(([, l]) => l?.position === 'sticky').map(([id]) => id);
    (out.sites as Record<string, any>)[slug] = {
      sensorSticky: rows,
      specSticky,
      summary: {
        sensorCount: rows.length,
        specCount: specSticky.length,
        specIds: specSticky,
        reconciled: rows.filter((r) => !r.inSpec && false).length, // diisi bawah
      },
    };
    const site = (out.sites as Record<string, any>)[slug];
    for (const r of rows) {
      // Status rekonsiliasi per elemen (deskriptif — keputusan final milik adjudikasi)
      let status: string;
      if (!r.stuckPhaseObserved) status = 'RECONCILED-inert-in-range (CSS sticky tak pernah mengunci pada rentang teramati — detektor benar tidak mendeteksi)';
      else if (r.specPosition === 'sticky') status = 'RECONCILED-detected (spec sticky)';
      else if (r.stickyAncestor) status = 'RECONCILED-nested (bukan akar terluar — leluhur sticky yang kanonik)';
      else if (r.specPosition === 'fixed' && r.longestRunFraction >= 0.95) status = 'OPEN-equivalence (fixed≈sticky: mengunci sepanjang rentang teramati; perilaku identik dalam observasi, berbeda potensial di luar rentang — bukan FN dalam domain klaim)';
      else if (r.exclusionHints.includes('inline-tag')) status = 'OPEN-inline-exclusion (pengecualian tag inline — perlu adjudikasi apakah sah)';
      else status = 'OPEN-candidate-FN (mengunci teramati, akar, lolos pruning, TIDAK diemisikan sticky)';
      r.status = status;
    }
    site.summary.reconciled = rows.filter((r) => r.status.startsWith('RECONCILED')).length;
    site.summary.open = rows.filter((r) => r.status.startsWith('OPEN')).length;
    console.log(`[sticky-reconcile] ${slug}: sensor=${site.summary.sensorCount} spec=${site.summary.specCount} (${site.summary.specIds.join(',') || '-'})`);
    for (const r of rows) console.log(`  ${r.id} <${r.tag}> run=${r.longestRunFraction} span=${r.viewportSpanFraction} spec=${r.specPosition ?? 'PRUNED'} → ${r.status}`);
  }

  fs.mkdirSync('runs/stage73', { recursive: true });
  fs.writeFileSync('runs/stage73/sticky-reconcile.json', JSON.stringify(out, null, 2));
  console.log('[sticky-reconcile] → runs/stage73/sticky-reconcile.json');
}

main();
