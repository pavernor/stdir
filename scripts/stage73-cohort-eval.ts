/**
 * STAGE73 — Evaluasi kohor konfirmatori: kanal anchor-flow + ablasi + matriks mekanisme.
 * Sesuai ANALYSIS_PLAN (praregistrasi): evaluasi none/pvc-pfc/pvo pada trace sama.
 *
 * Pemakaian: npx tsx scripts/stage73-cohort-eval.ts
 * Output: runs/stage73/cohort/evaluation.json + ringkasan konsol.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseAnchorFlow, type EvidenceMode } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const COHORT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const MODES: EvidenceMode[] = ['none', 'pvc-pfc', 'pvo'];

const SITES = [
  { id: 'S1', slug: 'locomotive', label: 'locomotive.ca (agensi GSAP)' },
  { id: 'S2', slug: 'cuberto', label: 'cuberto.com (agensi GSAP+video+WebGL)' },
  { id: 'S3', slug: 'pudding-ew', label: 'pudding.cool (editorial sticky)' },
  { id: 'S4', slug: 'lume-land', label: 'lume.land (shadow DOM)' },
  { id: 'S5', slug: 'howvideo', label: 'howvideo.works (halaman 40k + video)' },
  { id: 'S6', slug: 'overreacted', label: 'overreacted.io (kontrol bersih #1)' },
  { id: 'S7', slug: 'brittanychiang', label: 'brittanychiang.com (kontrol bersih #2)' },
];

const readJson = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));

function mechanismFromTrace(ref: any, cand: any): Record<string, number> {
  const out: Record<string, number> = { fixed: 0, sticky: 0, absolute: 0, shadowDom: 0, media: 0, cb: 0, ps: 0 };
  for (const el of ref.elements ?? []) {
    const pos = el.style?.pos;
    if (pos === 'fixed') out.fixed++;
    else if (pos === 'sticky') out.sticky++;
    else if (pos === 'absolute') out.absolute++;
    if (el.shadow) out.shadowDom++;
    if (el.media) out.media++;
    if (el.cb) out.cb++;
    if ((el.states ?? []).some((s: any) => s.ps)) out.ps++;
  }
  return out;
}

function main(): void {
  const results: Record<string, any> = {
    generatedAt: new Date().toISOString(),
    analysisPlan: 'STAGE73_ANALYSIS_PLAN.md (praregistrasi; terkunci sebelum kohor)',
    sites: {},
  };

  console.log('=== EVALUASI KOHORT S1–S7 ===\n');

  for (const site of SITES) {
    const refPath = path.join(COHORT, site.slug, 'ref-attempt-1', 'trace.json');
    const candPath = path.join(COHORT, site.slug, 'candidate', 'probe-1', 'trace.json');
    if (!fs.existsSync(refPath) || !fs.existsSync(candPath)) {
      console.warn(`[eval] ${site.id} dilewati — trace tidak ada`);
      continue;
    }

    const reference = readJson(refPath);
    const candidate = readJson(candPath);

    // Matriks mekanisme dari trace (bukan asumsi).
    const mech = mechanismFromTrace(reference, candidate);

    // Evaluasi per mode ablasi.
    const perMode: Record<string, any> = {};
    for (const mode of MODES) {
      const { hits, coverage } = diagnoseAnchorFlow(reference, candidate, { confirm: true, evidence: mode });
      perMode[mode] = {
        allRef: coverage.allRef,
        relUndet: coverage.relevanceUndetermined,
        notRelevant: coverage.notRelevant,
        relevant: coverage.relevant,
        measured: coverage.measured,
        clean: coverage.clean,
        confirmedClean: coverage.confirmedClean,
        delegated: coverage.delegated,
        hits: coverage.hits,
        bk: coverage.evidenceInsufficient,
        contradicted: coverage.evidenceReasons.candidateContradicted,
        revokedDeviation: coverage.evidenceReasons.candidateEvidenceDeviation,
      };
    }

    // PERBAIKAN STAGE74: P0 (konteks evaluasi) + kanal geometri (dulu hanya
    // anchor-flow — validator menemukan S2 layoutWidth 1901 vs 1896
    // INVALID_EVALUATION_CONTEXT tidak diperiksa; geometri HIGH S3/S7
    // tidak diadjudikasi).
    const { referenceEnvironment } = require('../src/eval/protocol.js');
    const { diagnoseGeometry, GEOMETRY_DISPLACEMENT_TOL_PX } = require('../src/eval/vai-diagnostics.js');
    const refEnv = referenceEnvironment(reference);
    const candEnv = referenceEnvironment(candidate);
    // STAGE74: toleransi ±0.5px (bukan ===) + verdict terpengaruh
    const layoutDiff = Math.abs((refEnv.layoutWidth ?? 0) - (candEnv.layoutWidth ?? 0));
    const contextValid = layoutDiff <= 0.5
      && Math.abs(refEnv.viewport[0] - candEnv.viewport[0]) <= 0.5
      && Math.abs(refEnv.viewport[1] - candEnv.viewport[1]) <= 0.5;
    // STAGE74: alignmentTargets dari violations aktual (bukan kosong)
    const { hits: _anchorHits } = diagnoseAnchorFlow(reference, candidate, { confirm: true, evidence: 'pvo' });
    const alignmentTargets = (_anchorHits ?? []).map((h: any) => h.target);
    const geometry = diagnoseGeometry(reference, candidate, {
      tolerancePx: GEOMETRY_DISPLACEMENT_TOL_PX,
      alignmentTargets,
    });
    const geometryHigh = geometry.roots.filter((r: any) => r.displaced >= 3);

    // Kesetabilan antar probe (evaluasi pvo pada probe-2 dan probe-3).
    const stability: string[] = [];
    for (let probe = 2; probe <= 3; probe += 1) {
      const altPath = path.join(COHORT, site.slug, 'candidate', `probe-${probe}`, 'trace.json');
      if (!fs.existsSync(altPath)) continue;
      const altCand = readJson(altPath);
      const alt = diagnoseAnchorFlow(reference, altCand, { confirm: true, evidence: 'pvo' });
      const base = perMode.pvo;
      const same = alt.coverage.confirmedClean === base.confirmedClean
        && alt.coverage.hits === base.hits
        && alt.coverage.evidenceInsufficient === base.bk;
      stability.push(`probe-${probe}: ${same ? 'IDENTIK' : 'BEDA'}`);
    }

    results.sites[site.id] = { label: site.label, mechanism: mech, perMode, stability,
      contextP0: { valid: contextValid, refLayoutWidth: refEnv.layoutWidth, candLayoutWidth: candEnv.layoutWidth },
      geometry: { compared: geometry.compared, displaced: geometry.displaced, netNew: geometry.netNew,
        highRoots: geometryHigh.map((r: any) => ({ id: r.id, displaced: r.displaced, maxDelta: r.maxDelta })) },
    };
    const pvo = perMode.pvo;
    console.log(`${site.id} ${site.label}`);
    console.log(`  mekanisme: fixed=${mech.fixed} sticky=${mech.sticky} abs=${mech.absolute} shadow=${mech.shadowDom} media=${mech.media} cb=${mech.cb} ps=${mech.ps}`);
    console.log(`  pvo: relevan=${pvo.relevant} terukur=${pvo.measured} confirmed=${pvo.confirmedClean} hits=${pvo.hits} BK=${pvo.bk} contradicted=${pvo.contradicted} revoked=${pvo.revokedDeviation}`);
    console.log(`  ablasi: none(conf=${perMode.none.confirmedClean}) pvc-pfc(conf=${perMode['pvc-pfc'].confirmedClean}) pvo(conf=${pvo.confirmedClean})`);
    console.log(`  P0: layoutWidth ${refEnv.layoutWidth} vs ${candEnv.layoutWidth} → ${contextValid ? 'VALID' : 'INVALID_EVALUATION_CONTEXT'}`);
    console.log(`  geometri: displaced=${geometry.displaced}/${geometry.compared} highRoots=${geometryHigh.length}${geometryHigh.length > 0 ? ` (max ${geometryHigh[0].maxDelta}px)` : ''}`);
    console.log(`  stabilitas: ${stability.join('; ') || 'n/a'}\n`);
  }

  // Ablasi agregat.
  const agg: Record<string, any> = {};
  for (const mode of MODES) {
    let confirmed = 0, relevant = 0, hits = 0, bk = 0, contradicted = 0, revoked = 0;
    for (const s of Object.values<any>(results.sites)) {
      const m = s.perMode[mode];
      confirmed += m.confirmedClean; relevant += m.relevant; hits += m.hits;
      bk += m.bk; contradicted += m.contradicted; revoked += m.revokedDeviation;
    }
    agg[mode] = { confirmed, relevant, hits, bk, contradicted, revoked };
  }
  results.ablationAggregate = agg;
  console.log('=== ABLASI AGREGAT ===');
  for (const mode of MODES) {
    const a = agg[mode];
    console.log(`  ${mode}: confirmed=${a.confirmed}/${a.relevant} relevan; hits=${a.hits}; BK=${a.bk}; contradicted=${a.contradicted}; revoked=${a.revoked}`);
  }

  const out = path.join(COHORT, 'evaluation.json');
  fs.writeFileSync(out, JSON.stringify(results, null, 2));
  console.log(`\n→ ${path.relative(ROOT, out)}`);
}

main();
