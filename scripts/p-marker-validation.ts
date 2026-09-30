/**
 * Validasi marker `p:1` sebagai instrumen bukti anchoring (STAGE73 §8.4).
 *
 * Keputusan pembekuan menunggu bukti FP/FN marker itu sendiri. Rancangan:
 * GROUND TRUTH BY CONSTRUCTION lewat pasangan-diri fixture (halaman referensi
 * di-probe langsung sebagai kandidat — perilaku diketahui karena ditulis):
 *  - d.html: pinT/pinP + subtree = anchored; flow = tidak.
 *  - d-anchor-controls.html: fade/slide + anak = anchored (viewport);
 *    parentT-inner = fixed-CSS TAPI menempel leluhur ber-transform (kelas FP
 *    kandidat marker); parallax/flow = tidak anchored.
 *  - Kandidat rusak (d-c-flow, anchor-controls-broken): anchor dilepas →
 *    p:1 HARUS absen (FP-check perilaku).
 *  - Situs nyata (mux/wits × arm): berapa simpul RELEVAN-kanal yang membawa
 *    p:1 (= would-be terukur-benar bila dikonsumsi) + p:1 di dalam akar
 *    bergeser (indikasi masking).
 *
 * Pemakaian: npx tsx scripts/p-marker-validation.ts
 * Output: runs/stage73/p-marker-validation.json + ringkasan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createConfig, runProbe, closeAllBrowsers } from '../src/probe/extractor.js';
import { candidateProbeSettings } from '../src/eval/protocol.js';
import { diagnoseAnchorFlow, diagnoseGeometry, confirmAnchorEvidence, GEOMETRY_DISPLACEMENT_TOL_PX, maxScrollOf } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FIXTURES = path.join(ROOT, 'fixtures', 'vai');
const PORT = 4317;

function serve(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', FIXTURES, '--bind', '0.0.0.0'], { cwd: ROOT, stdio: 'ignore' });
    child.on('error', reject);
    const deadline = Date.now() + 15000;
    const ping = async (): Promise<void> => {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/d.html`)).ok) { resolve(child); return; } } catch { /* belum */ }
      if (Date.now() > deadline) { reject(new Error('server tidak siap')); return; }
      setTimeout(ping, 200);
    };
    void ping();
  });
}

const hasP = (el: any): boolean => (el?.states ?? []).some((s: any) => s.p === 1);
const hasPV = (el: any): boolean => (el?.states ?? []).some((s: any) => s.pv === 1);

interface Expect { id: string; expect: 'anchored' | 'not-anchored' | 'css-fixed-ancestor-anchored'; note: string }

const GT: Record<string, Expect[]> = {
  'd-pval.html': [
    { id: 'q0.1.0', expect: 'anchored', note: 'pinT fixed + transform konstan' },
    { id: 'q0.1.0.0.0', expect: 'anchored', note: 'copy pinT (anak, stabil transitif)' },
    { id: 'q0.1.1', expect: 'anchored', note: 'pinP fixed tanpa transform' },
    { id: 'q0.1.1.0.0', expect: 'anchored', note: 'copy pinP' },
    { id: 'q0.1.3.1', expect: 'not-anchored', note: 'flow copy' },
  ],
  'd-anchor-controls.html': [
    { id: 'q0.1.0', expect: 'anchored', note: 'fade: fixed + animasi opacity' },
    { id: 'q0.1.0.0', expect: 'anchored', note: 'anak fade' },
    { id: 'q0.1.1', expect: 'anchored', note: 'slide: fixed + entrance transform' },
    { id: 'q0.1.1.0', expect: 'anchored', note: 'anak slide' },
    { id: 'q0.1.2.0', expect: 'css-fixed-ancestor-anchored', note: 'fixed-CSS dalam leluhur ber-transform → IKUT DOKUMEN; p:1 = FP bagi klaim viewport-anchored' },
    { id: 'q0.1.3', expect: 'not-anchored', note: 'parallax: translasi sendiri' },
    { id: 'q0.1.3.1', expect: 'not-anchored', note: 'teks parallax' },
    { id: 'q0.1.5.1', expect: 'not-anchored', note: 'flow copy' },
  ],
  // Kandidat rusak: anchor fade/slide + pinT/pinP dilepas → p:1 harus absen.
  'd-c-flow.html': [
    { id: 'q0.1.0', expect: 'not-anchored', note: 'pinT dipaksa static' },
    { id: 'q0.1.1', expect: 'not-anchored', note: 'pinP dipaksa static' },
    { id: 'q0.1.3.1', expect: 'not-anchored', note: 'flow copy' },
  ],
  'd-anchor-controls-broken.html': [
    { id: 'q0.1.0', expect: 'not-anchored', note: 'fade dipaksa static' },
    { id: 'q0.1.1', expect: 'not-anchored', note: 'slide dipaksa static' },
    { id: 'q0.1.2.0', expect: 'css-fixed-ancestor-anchored', note: 'tak diubah: tetap fixed-CSS dalam leluhur ber-transform' },
    { id: 'q0.1.3', expect: 'not-anchored', note: 'parallax tak diubah' },
  ],
};

async function main(): Promise<void> {
  const out: Record<string, any> = { generatedAt: new Date().toISOString(), marker: 'p:1', detectors: ['css-position-fixed', 'sticky-stuck-at-top<=2px', 'viewport-stable-across-scroll-jump'] };
  const server = await serve();
  try {
    // ── 1) Pasangan-diri + kandidat rusak: tabel kebenaran ────────────────
    // d.html tidak membawa data-node (disuntik harness saat membuat
    // d-c-flow) → buat salinan terinstrumentasi dari referensi terekam.
    {
      const dRef = JSON.parse(fs.readFileSync('runs/vai-track/record-d/trace.json', 'utf8'));
      const byText = (needle: string): any => dRef.elements.find((e: any) => (e.text ?? '').includes(needle));
      const copy = byText('constant transform and no fixed ancestor');
      const copyP = byText('without any transform, the plain control');
      const flowCopy = byText('Static editorial copy in normal document flow');
      const up = (id: string, n: number): string => id.split('.').slice(0, -n).join('.');
      if (copy?.id && copyP?.id && flowCopy?.id) {
        // DOM-id (d.html) → q-id referensi terekam
        const roles: Record<string, string> = {
          'pin-t': up(copy.id, 2), 'pin-t-inner': up(copy.id, 1), 'pin-t-copy': copy.id,
          'pin-p': up(copyP.id, 2), 'pin-p-inner': up(copyP.id, 1), 'pin-p-copy': copyP.id,
          'flow-copy': flowCopy.id,
        };
        const template = fs.readFileSync(path.join(FIXTURES, 'd.html'), 'utf8');
        const injected = template.replace(/id="([^"]+)"/g, (m, id: string) => (roles[id] ? `id="${id}" data-node="${roles[id]}"` : m));
        fs.writeFileSync(path.join(FIXTURES, 'd-pval.html'), injected);
      } else {
        console.warn('[p-val] PERINGATAN: referensi d.html tak punya teks jangkar — d-pval tidak dibuat');
      }
    }
    // (halaman rusak di-reprobe agar `pv` baru terekam; jejak lama tanpa pv)
    const probes: Record<string, any> = {
      'd-pval.html': { refTrace: 'runs/vai-track/record-d/trace.json', probeOut: 'runs/vai-track/d/probe-pval-d' },
      'd-anchor-controls.html': { refTrace: 'runs/vai-track/record-anchor-ctl/trace.json', probeOut: 'runs/vai-track/d/probe-pval-ctl' },
      'd-c-flow.html': { refTrace: 'runs/vai-track/record-d/trace.json', probeOut: 'runs/vai-track/d/probe-pval-d-c-flow' },
      'd-anchor-controls-broken.html': { refTrace: 'runs/vai-track/record-anchor-ctl/trace.json', probeOut: 'runs/vai-track/d/probe-pval-ctl-broken' },
    };
    const loaded: Record<string, any> = {};
    for (const [page, cfg] of Object.entries(probes)) {
      const reference = JSON.parse(fs.readFileSync(cfg.refTrace!, 'utf8'));
      const probeSettings = candidateProbeSettings((await import('../src/eval/protocol.js')).referenceEnvironment(reference));
      loaded[page] = await runProbe(createConfig({
        url: `http://127.0.0.1:${PORT}/${page}`, outDir: cfg.probeOut!,
        denseScan: true, denseStepPx: 250, denseSettleMs: 60, captureScreenshots: false, maxElements: 200, ...probeSettings,
      }));
    }
    const confusion = {
      anchoredTP: 0, anchoredFN: 0, anchoredVerifiedTP: 0,
      notAnchoredTN: 0, notAnchoredFP: 0,
      ancestorAnchoredWithP: 0, ancestorAnchoredNoP: 0, ancestorAnchoredWithPV: 0,
    };
    const rows: any[] = [];
    for (const [page, expects] of Object.entries(GT)) {
      const trace = loaded[page];
      const byId = new Map<string, any>((trace?.elements ?? []).map((e: any) => [e.id, e]));
      for (const { id, expect, note } of expects) {
        const el = byId.get(id);
        const p = el ? hasP(el) : null;
        const pv = el ? hasPV(el) : null;
        if (el === undefined) { rows.push({ page, id, expect, p, pv, verdict: 'MISSING-FROM-TRACE', note }); continue; }
        let verdict: string;
        if (expect === 'anchored') {
          if (p) { confusion.anchoredTP += 1; verdict = 'TP'; } else { confusion.anchoredFN += 1; verdict = 'FN'; }
          if (pv) confusion.anchoredVerifiedTP += 1;
        }
        else if (expect === 'not-anchored') { if (p) { confusion.notAnchoredFP += 1; verdict = 'FP'; } else { confusion.notAnchoredTN += 1; verdict = 'TN'; } }
        else {
          if (p) { confusion.ancestorAnchoredWithP += 1; verdict = 'FP-viewport-claim (klaim CSS fixed)'; }
          else { confusion.ancestorAnchoredNoP += 1; verdict = 'marker-hal'; }
          if (pv) confusion.ancestorAnchoredWithPV += 1;
        }
        rows.push({ page, id, expect, p, pv, verdict, note });
      }
    }
    out.fixtureGroundTruth = { confusion, rows };

    // ── 2b) Kasus pembeda semantik temporal (validator, kontrak §10) ──────
    {
      const reference = JSON.parse(fs.readFileSync('runs/vai-track/record-d/trace.json', 'utf8'));
      const probeSettings = candidateProbeSettings((await import('../src/eval/protocol.js')).referenceEnvironment(reference));
      const page = 'd-pv-discriminators.html';
      const trace = await runProbe(createConfig({
        url: `http://127.0.0.1:${PORT}/${page}`, outDir: 'runs/vai-track/d/probe-pv-discriminators',
        denseScan: true, denseStepPx: 250, denseSettleMs: 60, captureScreenshots: false, maxElements: 200, ...probeSettings,
      }));
      const byId = new Map<string, any>((trace?.elements ?? []).map((e: any) => [e.id, e]));
      const cover = (spans: Array<[number, number]> | undefined): number =>
        (spans ?? []).reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0);
      const coversEarly = (spans: Array<[number, number]> | undefined, a: number, b: number): number =>
        (spans ?? []).reduce((acc, [s0, s1]) => acc + Math.max(0, Math.min(b, s1) - Math.max(a, s0)), 0) / (b - a);
      const row = (id: string): any => byId.get(id) ?? {};
      const pageMaxScroll = maxScrollOf(trace);
      const frac = (v: number): number => (pageMaxScroll > 0 ? v / pageMaxScroll : 0);
      const consumer = (el2: any) => confirmAnchorEvidence([0, pageMaxScroll], el2);
      const coversEarlyPx = (spans: Array<[number, number]> | undefined, a: number, b: number): number => {
        const winLen = b - a;
        if (winLen <= 0) return 0;
        return (spans ?? []).reduce((acc, [s0, s1]) => acc + Math.max(0, Math.min(b, s1) - Math.max(a, s0)), 0) / winLen;
      };
      const evidenceRange = (el2: any): number => {
        const pvcList = el2.pvc ?? [];
        if (pvcList.length === 0) return 0;
        const minA = Math.min(...pvcList.map((s: any) => s[2]));
        const maxA = Math.max(...pvcList.map((s: any) => s[3]));
        return maxA - minA;
      };
      const dropPin = row('q0.1.0');
      const stickyPass = row('q0.1.1.0');
      const animSlide = row('q0.1.2');
      const flowCopy = row('q0.1.4.1');
      const goReturnRow = row('q0.1.6');
      const levelJumpRow = row('q0.1.7');
      const pvcDrop = cover(dropPin.pvc); const pfcDrop = cover(dropPin.pfc);
      const pvcSticky = cover(stickyPass.pvc);
      const pvcSlide = cover(animSlide.pvc); const slideEarly = coversEarlyPx(animSlide.pvc, 0, 0.2 * pageMaxScroll);
      const pvcFlow = cover(flowCopy.pvc); const pfcFlow = cover(flowCopy.pfc);
      const stickyClaimOnce = (stickyPass.states ?? []).some((s: any) => s.p === 1);
      const goReturn = goReturnRow;
      const levelJump = levelJumpRow;
      out.discriminators = {
        page,
        canonicalCoordinate: 'scroll-px (kontrak §12 — normalisasi s bridge vs probe berbeda)',
        rows: {
          dropPin: { pvc: pvcDrop, pfc: pfcDrop, p: (dropPin.states ?? []).some((s: any) => s.p === 1), consumer: consumer(dropPin).status },
          stickyPass: { pvc: pvcSticky, pClaimAtLeastOnce: stickyClaimOnce, consumer: consumer(stickyPass).status },
          animSlide: { pvc: pvcSlide, earlyPhaseCoverage: slideEarly, consumer: consumer(animSlide).status },
          flowCopy: { pvc: pvcFlow, pfc: pfcFlow, consumer: consumer(flowCopy).status },
          goReturn: { pvc: cover(goReturn.pvc), producerAnchorRange: evidenceRange(goReturn), consumer: consumer(goReturn).status, consumerReason: (consumer(goReturn) as any).reason },
          levelJump: { pvc: cover(levelJump.pvc), producerAnchorRange: evidenceRange(levelJump), consumer: consumer(levelJump).status, consumerReason: (consumer(levelJump) as any).reason },
        },
        expectations: {
          // Pembeda 1: bukti lokal TIDAK boleh clean sepanjang rentang —
          // interval flow pasca-lepas wajib tercatat sebagai bukti
          // bertentangan (teramati selama elemen terlihat).
          dropPin_partial_with_contradiction: frac(pvcDrop) < 0.6 && frac(pfcDrop) > 0.1 && consumer(dropPin).status === 'contradicted',
          // Pembeda 2: kebetulan di offset sesaat = klaim; bukti interval
          // paling singkat — konsumen TIDAK boleh mengonfirmasi (insufficient
          // oleh cakupan, atau contradicted oleh bukti pasca-lepas).
          stickyPass_instant_is_claim_not_full_evidence: frac(pvcSticky) < 0.3 && consumer(stickyPass).status !== 'confirmed',
          // Pembeda 3: verifikasi frame-jangkar menembus fase animasi.
          animSlide_verified_through_animation: frac(pvcSlide) >= 0.85 && slideEarly >= 0.7 && consumer(animSlide).status === 'confirmed',
          // Negatif: flow hanya teramati selama terlihat (batas jendela
          // viewport) — pfc dibatasi observabilitas, pvc wajib nol.
          flowCopy_no_verification: pvcFlow === 0 && frac(pfcFlow) >= 0.1 && consumer(flowCopy).status !== 'confirmed',
          // Pembeda 4 — pergi–kembali RANTAI PENUH: produsen mempertahankan
          // rentang posisi (bukan selisih ujung) DAN konsumen menolaknya
          // dengan alasan simpangan.
          goReturn_producer_retains_range_consumer_rejects:
            evidenceRange(goReturn) >= 8 && consumer(goReturn).status === 'insufficient' && (consumer(goReturn) as any).reason === 'deviation',
          // Pembeda 5 — dua span datar level berbeda: acuan bersama global
          // menangkap 120px meski tiap span rentang 0. Lompatan level
          // menciptakan celah satu interval → urutan keputusan yang jujur
          // menolak dengan 'coverage' ATAU 'deviation' — keduanya bukan
          // konfirmasi; rentang produsen tetap wajib ≥100.
          levelJump_global_reference_rejects:
            evidenceRange(levelJump) >= 100 && consumer(levelJump).status === 'insufficient',
        },
      };
      console.log(`[p-val] pembeda: dropPin pvc=${pvcDrop.toFixed(3)} pfc=${pfcDrop.toFixed(3)} | stickyPass pvc=${pvcSticky.toFixed(3)} klaim-p=${stickyClaimOnce} | animSlide pvc=${pvcSlide.toFixed(3)} awal=${slideEarly.toFixed(2)} | flow pvc=${pvcFlow} pfc=${pfcFlow.toFixed(3)}`);
      console.log(`[p-val] pembeda expectations: ${JSON.stringify(out.discriminators.expectations)}`);
    }

    // ── 2) Situs nyata: p:1 di antara simpul RELEVAN + masking check ──────
    // CATATAN INTERPRETASI (validator #3): jejak situs lama hanya membawa
    // marker p (KLAIM, terbukti bukan bukti anchoring). Semua angka di bawah
    // = "simpul ber-klaim", BUKAN "terverifikasi anchored" — status
    // definitif menunggu reprobe dengan pv/pvc/pfc.
    out.sites = { markerUsed: 'p (klaim lama — bukan pv)', note: 'angka = klaim, bukti menunggu reprobe' };
    for (const slug of ['mux-home', 'written-in-the-stars']) {
      const ref = JSON.parse(fs.readFileSync(`runs/demo-vai-hold/${slug}/trace.json`, 'utf8'));
      const maxScroll = maxScrollOf(ref);
      const refBy = new Map<string, any>(ref.elements.map((e: any) => [e.id, e]));
      const { referenceViewportSeries } = await import('../src/eval/vai-diagnostics.js');
      const relevantIds = new Set<string>();
      for (const [id, el] of refBy) {
        const { series, scrollFraction } = referenceViewportSeries(el, maxScroll);
        if (series.length >= 4 && scrollFraction >= 0.3) {
          const sp = series.length ? Math.max(...series) - Math.min(...series) : Infinity;
          if (sp <= 8) relevantIds.add(id);
        }
      }
      const siteRow: Record<string, any> = { relevantDenominator: relevantIds.size, arms: {} };
      for (const arm of ['sticky', 'sensor']) {
        const p2 = `runs/vai-track/hold/eval/${slug}/candidate-hold-${arm}/trace.json`;
        if (!fs.existsSync(p2)) continue;
        const cand = JSON.parse(fs.readFileSync(p2, 'utf8'));
        const candBy = new Map<string, any>(cand.elements.map((e: any) => [e.id, e]));
        const withP: string[] = []; const relevantMissingP: string[] = [];
        for (const id of relevantIds) {
          const c = candBy.get(id);
          if (!c) continue;
          if (hasP(c)) withP.push(id); else relevantMissingP.push(id);
        }
        // masking: p:1 di dalam akar geometri bergeser (>=3 simpul)
        const geometry = diagnoseGeometry(ref, cand, { tolerancePx: GEOMETRY_DISPLACEMENT_TOL_PX, alignmentTargets: [] });
        const displacedRoots = new Set(geometry.roots.filter((r: any) => r.displaced >= 3).map((r: any) => r.id));
        const masked = withP.filter((id) => {
          let a: string | null = refBy.get(id)?.p ?? null;
          while (a) { if (displacedRoots.has(a)) return true; a = refBy.get(a)?.p ?? null; }
          return displacedRoots.has(id);
        });
        const { hits } = diagnoseAnchorFlow(ref, cand);
        siteRow.arms[arm] = {
          relevantWithP: withP.length, relevantWithoutP: relevantMissingP.length,
          wouldBeMeasuredCleanIfConsumed: withP.length,
          pInsideDisplacedRoot: masked.slice(0, 10), pInsideDisplacedRootCount: masked.length,
          currentHits: hits.length,
        };
      }
      out.sites[slug] = siteRow;
    }
  } finally {
    server.kill('SIGTERM');
    await closeAllBrowsers().catch(() => undefined);
  }
  fs.mkdirSync('runs/stage73', { recursive: true });
  fs.writeFileSync('runs/stage73/p-marker-validation.json', JSON.stringify(out, null, 2));
  console.log('[p-val] tabel kebenaran fixture:', JSON.stringify(out.fixtureGroundTruth.confusion));
  for (const r of out.fixtureGroundTruth.rows) console.log(`  ${r.page} ${r.id} expect=${r.expect} p=${r.p} → ${r.verdict} (${r.note})`);
  for (const [slug, s] of Object.entries<any>(out.sites)) {
    if (!s?.arms) continue;
    for (const [arm, a] of Object.entries<any>(s.arms)) {
      console.log(`[p-val] ${slug}/${arm}: relevan=${s.relevantDenominator} p:1=${a.relevantWithP} tanpa-p=${a.relevantWithoutP} p-di-akar-bergeser=${a.pInsideDisplacedRootCount} hits=${a.currentHits}`);
    }
  }
  console.log('[p-val] → runs/stage73/p-marker-validation.json');
}

main().catch((e) => { console.error(e); process.exit(1); });
