#!/usr/bin/env node
/**
 * STAGE73 langkah 4 — AUDIT INDEPENDEN label instrumen anchoring (v2).
 *
 * v2 (putusan validator setelah dev-run):
 *  - kelompok C = populasi BK MURNI lengkap (termasuk yang TIDAK ada di
 *    changedElements), stratified per alasan, TANPA pengambilan ulang;
 *  - protokol KESIAPAN praregistrasi: yang diukur = KEADAAN SIAP setelah
 *    inisialisasi halaman selesai (init-nudge eksplisit: scroll 1px dan
 *    kembali, 2×rAF + 250 ms) — referensi/probe mencapainya lewat sweep+
 *    settle protokolnya; pengamat lewat nudge eksplisit. Setiap kasus dari
 *    FRESH LOAD (goto per kasus — menghapus efek halaman "terpanaskan");
 *  - KONTROL POSITIF RUSAK (d-c-flow: pin dipaksa static) WAJIB tetap
 *    terdeteksi (L2) — bukti bahwa kesiapan tidak membutakan deteksi;
 *  - coverage dihitung dari SCROLL AKTUAL yang tercapai (bukan requested);
 *  - provenanse akurat: methodSnapshot / labelRevision+commit / revealCommit
 *    dirantai eksplisit; LABEL DIKOMIT SEBELUM REVEAL.
 *
 * Fase: freeze | sample | adjudicate | reveal  (dijalankan & dikomit berurutan).
 * Pemakaian: npx tsx scripts/stage73-audit.ts --phase <fase>
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
// HANYA untuk STRATIFIKASI sampel (kelompok/alasan) — fase adjudicate tidak
// membaca satu pun keluaran instrumen (kebutaan dijaga pada penilaian).
import { diagnoseAnchorFlow } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const AUDIT = path.join(ROOT, 'runs', 'stage73', 'audit');
const PLAYGROUND = path.join(ROOT, 'playground');
const FIXTURES = path.join(ROOT, 'fixtures', 'vai');
const PORT = 4321;

interface PairCfg { ref: string; gen?: string; fixture?: string }
const PAIRS: Record<string, PairCfg> = {
  'site:mux-home:sticky': { ref: 'runs/demo-vai-hold/mux-home/trace.json', gen: 'mux-home-hold-sticky', cand: 'runs/vai-track/hold/eval/mux-home/candidate-hold-sticky/trace.json' } as never,
  'site:mux-home:sensor': { ref: 'runs/demo-vai-hold/mux-home/trace.json', gen: 'mux-home-hold-sensor', cand: 'runs/vai-track/hold/eval/mux-home/candidate-hold-sensor/trace.json' } as never,
  'site:written-in-the-stars:sticky': { ref: 'runs/demo-vai-hold/written-in-the-stars/trace.json', gen: 'written-in-the-stars-hold-sticky', cand: 'runs/vai-track/hold/eval/written-in-the-stars/candidate-hold-sticky/trace.json' } as never,
  'site:written-in-the-stars:sensor': { ref: 'runs/demo-vai-hold/written-in-the-stars/trace.json', gen: 'written-in-the-stars-hold-sensor', cand: 'runs/vai-track/hold/eval/written-in-the-stars/candidate-hold-sensor/trace.json' } as never,
  'fixture:rootonly-pretx': { ref: 'runs/vai-track/record-d/trace.json', gen: 'vai-d-rootonly-pretx', cand: 'runs/vai-track/d/eval/vai-d/candidate-rootonly-pretx/trace.json' } as never,
  'fixture:sticky': { ref: 'runs/vai-track/record-d/trace.json', gen: 'vai-d-sticky', cand: 'runs/vai-track/d/eval/vai-d/candidate-sticky/trace.json' } as never,
  // KONTROL POSITIF RUSAK: pin dipaksa static — harus tetap L2 pasca-kesiapan.
  'broken:d-c-flow': { ref: 'runs/vai-track/record-d/trace.json', fixture: 'd-c-flow.html' } as never,
};

/** PRAREGISTRASI v2 — protokol kesiapan + aturan label. */
const PROTOCOL = {
  readiness: 'KEADAAN SIAP setelah inisialisasi halaman selesai. Pengamat: fresh load per kasus — goto(domiContentLoaded + tunggu 1200 ms; networkidle TIDAK dipakai karena koneksi media/font hidup terus) → init-nudge (scrollTo 1px lalu kembali 0 + dispatch scroll) → 2×rAF + 250 ms → ukur. Dasar: klaim yang diaudit = perilaku tunak jangkar sepanjang jendela. EKSPERIMEN PRAREGISTRASI (readiness-experiment.json): drift kepala q0.1.12.0 (12,6px) & q0.1.6 (86,2px) IDENTIK dengan/tanpa kesiapan pada fresh-load → pergeseran = perilaku NYATA halaman; kesetaraan kesiapan ketiga jalur TIDAK perlu asumsi pra-siap (R1).',
  stepPx: 50,
  settleMs: 80,
  readinessSettleMs: 250,
  minMeasurableSteps: 4,
  minObservedFraction: 0.5,
  anchorStableMaxRangePx: 8,
  coverageBasis: 'SCROLL AKTUAL yang tercapai (actual), bukan requested.',
  labelRules: [
    'L4 korespondensi-tidak-valid: elemen tidak ditemukan (data-node) di halaman kandidat.',
    'L3 tidak-cukup-bukti: langkah terukur < 4 ATAU fraksi terukur < 0,5 (alasan: unmeasurable | observation-gaps).',
    'L1 anchoring-sesuai: rentang posisi frame-jangkar (rect.top − translasi-sendiri) ≤ 8 px atas langkah terukur dalam jendela klaim.',
    'L2 anchoring-tidak-sesuai: rentang > 8 px (pola: ikut-dokumen bila anchorTop ≈ konst − scroll; selain itu unstable).',
  ],
  positiveControl: 'broken:d-c-flow pinT/pinP WAJIB L2 — kesiapan tidak boleh membutakan deteksi kerusakan.',
  geometryNote: 'geometri dinilai TERPISAH (delta rect scroll-0), tidak memengaruhi label anchoring.',
  blindness: 'fase adjudicate tidak membaca confirmed/contradicted/pvc/pfc/hipotesis; instrumen dipakai HANYA di fase sample untuk stratifikasi kelompok/alasan (sanctioned protokol).',
};

const sha256 = (p: string): string => createHash('sha256').update(fs.readFileSync(path.join(ROOT, p))).digest('hex').slice(0, 16);
const commit = (): string => spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const readJson = (p: string): any => JSON.parse(fs.readFileSync(p.startsWith('/') ? p : path.join(ROOT, p), 'utf8'));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ambil tanpa pengembalian. */
function pickWithout<T>(rng: () => number, pool: T[], n: number): T[] {
  const copy = [...pool];
  const out: T[] = [];
  while (out.length < n && copy.length > 0) out.push(copy.splice(Math.floor(rng() * copy.length), 1)[0]!);
  return out;
}

function claimOf(refTrace: any, id: string): { window: [number, number]; refRect: number[] } | null {
  const el = (refTrace.elements ?? []).find((e: any) => e.id === id);
  if (!el) return null;
  const maxScroll = refTrace.metadata?.maxScroll ?? Math.max(0, (refTrace.metadata?.totalScrollHeight ?? 0) - (refTrace.metadata?.viewport?.[1] ?? 900));
  const ys = (el.states ?? []).filter((s: any) => typeof s.y === 'number' && s.y <= maxScroll + 0.5).map((s: any) => s.y as number);
  if (ys.length < 2) return null;
  return { window: [Math.min(...ys), Math.max(...ys)], refRect: el.rect };
}

/** Tier + alasan per elemen relevan (stratifikasi sampel; bukan penilaian). */
function bkPopulation(pair: string): Array<{ id: string; reason: string }> {
  const cfg = PAIRS[pair] as any;
  const ref = readJson(cfg.ref);
  const cand = readJson(cfg.cand);
  const out: Array<{ id: string; reason: string }> = [];
  for (const el of ref.elements) {
    const { coverage } = diagnoseAnchorFlow({ ...ref, elements: [el] }, { ...cand, elements: cand.elements.filter((e: any) => e.id === el.id) }, { confirm: true });
    if (coverage.evidenceInsufficient === 0) continue;
    const r = coverage.evidenceReasons;
    const reason = r.noCandidate > 0 ? 'no-candidate'
      : r.candidateContradicted > 0 ? 'contradicted'
        : r.candidateEvidenceDeviation > 0 ? 'evidence-deviation'
          : r.candidateUnmeasured > 0 ? 'candidate-unmeasured'
            : 'insufficient-states';
    out.push({ id: el.id, reason });
  }
  return out;
}

// ── FASE FREEZE ────────────────────────────────────────────────────────────
function phaseFreeze(): void {
  const snapshot = {
    frozenAt: new Date().toISOString(), commit: commit(), version: 'v2',
    pairs: Object.entries(PAIRS).map(([name, cfg]) => ({ name, reference: cfg.ref, referenceSha: sha256(cfg.ref) })),
    protocol: PROTOCOL,
    devRun: 'audit/dev-run (label amandemen-2 tidak terkunci pra-reveal — dilaporkan terpisah dengan hasil pra/pasca koreksi)',
  };
  fs.mkdirSync(AUDIT, { recursive: true });
  fs.writeFileSync(path.join(AUDIT, 'snapshot-v2.json'), JSON.stringify(snapshot, null, 2));
  console.log(`[audit-v2] freeze: commit=${snapshot.commit}; protokol kesiapan praregistrasi terkunci → snapshot-v2.json`);
}

// ── FASE SAMPLE ────────────────────────────────────────────────────────────
function phaseSample(): void {
  const rng = mulberry32(20261001);
  const cases: Array<{ caseId: string; group: 'A' | 'B' | 'C' | 'D'; pair: string; id: string; note?: string }> = [];
  const kal = readJson('runs/stage73/anchor-confirm-calibration.json');

  // A: klaster-44 (mux/sensor contradicted — dari kalibrasi).
  const clusterPair = 'site:mux-home:sensor';
  const clusterIds = ((kal.pairs[clusterPair]?.changedElements ?? []).filter((c: any) => c.to === 'contradicted').map((c: any) => c.id) as string[]).sort();
  for (const id of clusterIds) cases.push({ caseId: `A:${id}`, group: 'A', pair: clusterPair, id, note: 'klaster berkelompok (1 klaster, bukan 44 eksperimen)' });

  // B: confirmed-clean stratified per pasangan × akar (tanpa pengembalian).
  const usedGlobal = new Set<string>(cases.map((c) => `${c.pair}::${c.id}`));
  for (const [pair, cfg] of Object.entries(PAIRS)) {
    if (pair === 'broken:d-c-flow') continue;
    const p = kal.pairs[pair];
    const confirmed = ((p?.changedElements ?? []).filter((c: any) => c.to === 'confirmed-clean').map((c: any) => c.id) as string[])
      .filter((id) => !usedGlobal.has(`${pair}::${id}`));
    if (confirmed.length === 0) continue;
    const byRoot = new Map<string, string[]>();
    for (const id of confirmed) {
      const root = id.split('.').slice(0, 3).join('.');
      byRoot.set(root, [...(byRoot.get(root) ?? []), id]);
    }
    const take = pair.startsWith('site:') ? 6 : 4;
    const picked: string[] = [];
    const roots = [...byRoot.keys()].sort();
    for (let i = 0; picked.length < Math.min(take, confirmed.length) && i < 200; i += 1) {
      const root = roots[i % roots.length]!;
      const pool = (byRoot.get(root) ?? []).filter((x) => !picked.includes(x));
      if (pool.length === 0) continue;
      picked.push(...pickWithout(rng, pool, 1));
    }
    for (const id of picked) { cases.push({ caseId: `B:${pair}:${id}`, group: 'B', pair, id }); usedGlobal.add(`${pair}::${id}`); }
    void cfg;
  }

  // C: populasi BK MURNI (semua alasan, TERMASUK yang tidak berubah di
  // kalibrasi), stratified per (pasangan × alasan), tanpa pengembalian.
  const perReason = new Map<string, string[]>();
  for (const pair of ['site:mux-home:sticky', 'site:mux-home:sensor', 'site:written-in-the-stars:sticky', 'site:written-in-the-stars:sensor']) {
    for (const { id, reason } of bkPopulation(pair)) {
      if (usedGlobal.has(`${pair}::${id}`)) continue;
      perReason.set(`${pair}|${reason}`, [...(perReason.get(`${pair}|${reason}`) ?? []), id]);
    }
  }
  for (const [key, pool] of [...perReason.entries()].sort()) {
    const [pair] = key.split('|') as [string];
    for (const id of pickWithout(rng, pool, Math.min(3, pool.length))) {
      cases.push({ caseId: `C:${pair}:${id}`, group: 'C', pair, id, note: `BK murni (${key.split('|')[1]})` });
      usedGlobal.add(`${pair}::${id}`);
    }
  }

  // D: kontrol positif rusak.
  for (const id of ['q0.1.0', 'q0.1.1', 'q0.1.0.0.0', 'q0.1.1.0.0']) {
    cases.push({ caseId: `D:d-c-flow:${id}`, group: 'D', pair: 'broken:d-c-flow', id, note: 'kontrol positif: pin dipaksa static — WAJIB L2' });
  }

  fs.writeFileSync(path.join(AUDIT, 'sample-v2.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), seed: 20261001, noReplacement: true,
    counts: { A: cases.filter((c) => c.group === 'A').length, B: cases.filter((c) => c.group === 'B').length, C: cases.filter((c) => c.group === 'C').length, D: cases.filter((c) => c.group === 'D').length },
    uniquePairElements: new Set(cases.map((c) => `${c.pair}::${c.id}`)).size,
    cases,
  }, null, 2));
  console.log(`[audit-v2] sample: A=${cases.filter((c) => c.group === 'A').length} B=${cases.filter((c) => c.group === 'B').length} C(murni)=${cases.filter((c) => c.group === 'C').length} D(kontrol)=${cases.filter((c) => c.group === 'D').length} — unik=${new Set(cases.map((c) => `${c.pair}::${c.id}`)).size}`);
}

// ── FASE ADJUDICATE (buta; jalur ukur independen; fresh load + kesiapan) ──
async function servePair(cfg: PairCfg): Promise<{ server: ChildProcess; url: string }> {
  if (cfg.fixture) {
    const server = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', FIXTURES, '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/d.html`)).ok) return { server, url: `http://127.0.0.1:${PORT}/${cfg.fixture}` }; } catch { /* belum */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('fixtures server tidak siap');
  }
  fs.copyFileSync(path.join(ROOT, 'src/generated', cfg.gen!, 'GeneratedPage.tsx'), path.join(PLAYGROUND, 'src', 'GeneratedPage.tsx'));
  const kin = path.join(ROOT, 'src/generated', cfg.gen!, 'kinetics.json');
  if (fs.existsSync(kin)) fs.copyFileSync(kin, path.join(PLAYGROUND, 'src', 'kinetics.json'));
  else fs.rmSync(path.join(PLAYGROUND, 'src', 'kinetics.json'), { force: true });
  const build = spawnSync('npm', ['run', 'build'], { cwd: PLAYGROUND, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (build.status !== 0) throw new Error(`build gagal: ${(build.stderr || '').slice(-600)}`);
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) return { server, url: `http://localhost:${PORT}/` }; } catch { /* belum */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('preview server tidak siap');
}

/** Skrip evaluasi MANDIRI: fresh-load + init-nudge + settle per langkah +
 *  pengukuran frame-jangkar. Coverage dari SCROLL AKTUAL. */
const OBSERVE_FN = `async (args) => {
  const [id, w0, w1, stepPx, settleMs, readyMs] = args;
  const el = document.querySelector('[data-node="' + id + '"]');
  if (!el) return { found: false, steps: [] };
  const parseTy = (m) => { if (!m || m === 'none') return 0; const n = m.match(/matrix.*\\((.+)\\)/); if (!n) return 0; const v = n[1].split(',').map(Number); return v.length === 6 ? v[5] : (v.length === 16 ? v[13] : 0); };
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const scrollTo = (y) => { window.scrollTo(0, y); window.dispatchEvent(new Event('scroll')); };
  // PROTOCOL KESIAPAN (praregistrasi v2): nudge inisialisasi + tunggu siap.
  scrollTo(1); scrollTo(0); await raf(); await wait(readyMs);
  const steps = [];
  const total = Math.max(1, Math.ceil((w1 - w0) / stepPx));
  for (let i = 0; i <= total; i++) {
    scrollTo(Math.min(w1, w0 + i * stepPx));
    await raf(); await wait(settleMs);
    const actual = window.scrollY;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const ownTy = parseTy(cs.transform);
    steps.push({
      requested: Math.min(w1, w0 + i * stepPx), actual,
      anchorTop: Math.round((r.top - ownTy) * 10) / 10,
      measurable: r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
      rect: [Math.round(r.left), Math.round(r.top + actual), Math.round(r.width), Math.round(r.height)],
    });
  }
  return { found: true, steps };
}`;

async function phaseAdjudicate(sampleFile: string, outPrefix: string): Promise<void> {
  const sample = readJson(path.join(AUDIT, sampleFile));
  const byPair = new Map<string, any[]>();
  for (const c of sample.cases) byPair.set(c.pair, [...(byPair.get(c.pair) ?? []), c]);
  const browser = await chromium.launch({ headless: true });
  const results: any[] = [];
  try {
    for (const [pair, cases_] of byPair) {
      const cfg = PAIRS[pair];
      const refTrace = readJson(cfg.ref);
      const [vw, vh] = refTrace.metadata?.viewport ?? [1440, 900];
      console.log(`[audit-v2] ${pair} (${cases_.length} kasus)...`);
      const { server, url } = await servePair(cfg);
      try {
        for (const c of cases_) {
          const claim = claimOf(refTrace, c.id);
          if (!claim) { results.push({ caseId: c.caseId, group: c.group, pair, id: c.id, label: 'L3', reason: 'claim-window-tidak-layak' }); continue; }
          const [w0, w1] = claim.window;
          // FRESH LOAD per kasus (goto menjamin dokumen baru — menghapus
          // efek sweep sebelumnya).
          const page = await browser.newPage({ viewport: { width: vw, height: vh } });
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForTimeout(1200); // penyelesaian aset/JS — networkidle tak terjamin (media hidup)
          const obs: any = await page.evaluate(`(${OBSERVE_FN})(${JSON.stringify([c.id, w0, w1, PROTOCOL.stepPx, PROTOCOL.settleMs, PROTOCOL.readinessSettleMs])})`);
          await page.close();
          if (!obs.found) { results.push({ caseId: c.caseId, group: c.group, pair, id: c.id, label: 'L4', reason: 'element-not-found', window: claim.window }); continue; }
          const measurable = obs.steps.filter((s: any) => s.measurable);
          // Coverage dari scroll AKTUAL yang tercapai (kontrak: pengulangan
          // pengukuran pada posisi yang TIDAK tercapai tidak boleh
          // mengesahkan jendela — validator).
          const actuals = obs.steps.map((s: any) => s.actual).filter((y: any) => typeof y === 'number');
          const achieved = actuals.length ? Math.min(w1, Math.max(...actuals)) - Math.max(w0, Math.min(...actuals.filter((y: any) => y >= w0))) : 0;
          const achievedFraction = Math.max(0, Math.min(1, achieved / (w1 - w0)));
          const observedFraction = obs.steps.length > 0 ? measurable.length / obs.steps.length : 0;
          let label: string; let reason = ''; let pattern = '';
          if (measurable.length < PROTOCOL.minMeasurableSteps || observedFraction < PROTOCOL.minObservedFraction) {
            label = 'L3';
            reason = measurable.length === 0 ? 'unmeasurable' : 'observation-gaps';
          } else if (achievedFraction < 0.9) {
            // Jendela tidak tercapai penuh oleh scroll aktual — tidak sah
            // mengesahkan seluruh jendela klaim.
            label = 'L3';
            reason = 'scroll-not-achieved';
          } else {
            const tops = measurable.map((s: any) => s.anchorTop);
            const range = Math.max(...tops) - Math.min(...tops);
            if (range <= PROTOCOL.anchorStableMaxRangePx) label = 'L1';
            else {
              label = 'L2';
              const first = measurable[0]; const last = measurable[measurable.length - 1];
              const dScroll = (last.actual ?? 0) - (first.actual ?? 0);
              const dAnchor = (last.anchorTop ?? 0) - (first.anchorTop ?? 0);
              pattern = Math.abs(dAnchor + dScroll) <= Math.max(8, 0.15 * Math.abs(dScroll)) ? 'ikut-dokumen' : 'unstable';
            }
          }
          const s0 = obs.steps[0];
          const geomDelta = s0 ? [s0.rect[0] - Math.round(claim.refRect[0]), s0.rect[1] - Math.round(claim.refRect[1])] : null;
          results.push({
            caseId: c.caseId, group: c.group, pair, id: c.id, window: claim.window,
            steps: obs.steps.length, measurableSteps: measurable.length,
            observedFraction: Math.round(observedFraction * 100) / 100,
            achievedScrollFraction: Math.round(achievedFraction * 100) / 100,
            label, reason, pattern,
            anchorRange: measurable.length ? Math.round((Math.max(...measurable.map((s: any) => s.anchorTop)) - Math.min(...measurable.map((s: any) => s.anchorTop))) * 10) / 10 : null,
            geometrySeparate: geomDelta,
          });
        }
      } finally {
        server.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(AUDIT, `adjudication-${outPrefix}.json`), JSON.stringify({
    generatedAt: new Date().toISOString(),
    methodSnapshot: 'snapshot-v2.json', methodSnapshotCommit: readJson(path.join(AUDIT, 'snapshot-v2.json')).commit, sampleFile,
    blinded: true, protocol: 'v2 readiness + fresh-load-per-case + actual-scroll coverage',
    results,
  }, null, 2));
  const tally: Record<string, number> = {};
  for (const r of results) tally[r.label] = (tally[r.label] ?? 0) + 1;
  console.log(`[audit-v2] adjudicate: ${results.length} kasus → ${JSON.stringify(tally)} — KUNCI LABEL via commit sebelum reveal.`);
}

// ── FASE REVEAL ────────────────────────────────────────────────────────────
async function phaseReveal(_sampleFile: string, outPrefix: string): Promise<void> {
  const adj = readJson(path.join(AUDIT, `adjudication-${outPrefix}.json`));
  const kal = readJson('runs/stage73/anchor-confirm-calibration.json');
  const rows: any[] = [];
  for (const r of adj.results) {
    const p = kal.pairs[r.pair];
    const changed = (p?.changedElements ?? []).find((c: any) => c.id === r.id);
    let instrument: string;
    if (changed) instrument = changed.to as string;
    else if (r.pair === 'broken:d-c-flow') instrument = 'hit (jalur terukur)';
    else instrument = 'unchanged (tier kalibrasi)';
    let fit: string;
    if (r.group === 'D') fit = r.label === 'L2' ? 'KONTROL-POSITIF SAH (rusak tetap terdeteksi)' : 'KONTROL-GAGAL (kesiapan membutakan deteksi)';
    else if (instrument === 'confirmed-clean') fit = r.label === 'L1' ? 'SESUAI' : 'KONFIRMASI-PALSU';
    else if (instrument === 'contradicted') fit = r.label === 'L2' ? 'SESUAI (deteksi berhasil)' : (r.label === 'L1' ? 'BUKTI-MENYALAH' : 'ABSTENSI-KONTRADIKSI');
    else fit = r.label === 'L1' || r.label === 'L2' ? `BIAYA-ABSTENSI (blind: ${r.label})` : 'SESUAI (ketidakpastian beralasan)';
    rows.push({
      caseId: r.caseId, pair: r.pair, id: r.id, group: r.group,
      blindLabel: `${r.label}${r.pattern ? `/${r.pattern}` : ''}${r.reason ? ` (${r.reason})` : ''}`,
      anchorRange: r.anchorRange, observedFraction: r.observedFraction, achievedScrollFraction: r.achievedScrollFraction,
      geometrySeparate: r.geometrySeparate, instrument, fit,
    });
  }
  const fitTally: Record<string, number> = {};
  for (const row of rows) fitTally[row.fit] = (fitTally[row.fit] ?? 0) + 1;
  const unique = new Set(rows.map((x) => `${x.pair}::${x.id}`));
  const clusterRows = rows.filter((x) => x.group === 'A');
  const clusterL2 = clusterRows.filter((x) => x.blindLabel.startsWith('L2')).length;
  const clusterRuling = clusterL2 > clusterRows.length / 2
    ? 'ANCHORING-JATUH (mayoritas klaster tidak-sesuai → instrumen didukung; sensor arm = regresi; promosi ditahan)'
    : rows.filter((x) => x.group === 'A' && x.blindLabel.startsWith('L4')).length > clusterRows.length / 2
      ? 'KORESPONDENSI-SALAH'
      : 'BUKTI-TAK-CUKUP';
  fs.writeFileSync(path.join(AUDIT, `reveal-${outPrefix}.json`), JSON.stringify({
    generatedAt: new Date().toISOString(),
    provenance: {
      methodSnapshot: { file: 'snapshot-v2.json', commit: adj.methodSnapshotCommit },
      labelRevision: { file: 'adjudication-v2.json', note: 'DIKOMIT SEBELUM reveal (lihat riwayat git: commit label-v2 mendahului commit reveal-v2)' },
      revealCommit: commit(),
    },
    reconciliation: {
      rows: rows.length, uniquePairElements: unique.size,
      note: 'bukan N eksperimen independen; sampling terstratifikasi; klaster A mendominasi — rasio agregat BUKAN estimasi akurasi populasi',
    },
    fitTally, clusterRuling,
    cluster: { total: clusterRows.length, L1: clusterRows.filter((x) => x.blindLabel.startsWith('L1')).length, L2: clusterL2, L3: clusterRows.filter((x) => x.blindLabel.startsWith('L3')).length, L4: rows.filter((x) => x.group === 'A' && x.blindLabel.startsWith('L4')).length },
    rows,
  }, null, 2));
  console.log(`[audit-v2] reveal: ${JSON.stringify(fitTally)}`);
  console.log(`[audit-v2] klaster-44: ${clusterRuling}`);
}

async function main(): Promise<void> {
  const phase = process.argv[process.argv.indexOf('--phase') + 1];
  const fileArg = process.argv.indexOf('--file');
  const prefixArg = process.argv.indexOf('--prefix');
  const SAMPLE_FILE = fileArg >= 0 ? process.argv[fileArg + 1]! : 'sample-v2.json';
  const OUT_PREFIX = prefixArg >= 0 ? process.argv[prefixArg + 1]! : 'v2';
  if (phase === 'freeze') phaseFreeze();
  else if (phase === 'sample') phaseSample();
  else if (phase === 'adjudicate') await phaseAdjudicate(SAMPLE_FILE, OUT_PREFIX);
  else if (phase === 'reveal') await phaseReveal(SAMPLE_FILE, OUT_PREFIX);
  else throw new Error('fase tidak dikenal');
}

void main().catch((e) => { console.error(e); process.exit(1); });
