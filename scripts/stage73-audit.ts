#!/usr/bin/env node
/**
 * STAGE73 langkah 4 — AUDIT INDEPENDEN label instrumen anchoring.
 *
 * Empat fase TERPISAH (disiplin kunci; dijalankan dan dikomit berurutan):
 *   freeze     — snapshot: commit, inventaris 13 pasang (sha256 artefak),
 *                ambang, protokol observasi, ATURAN LABEL PRAREGISTRASI.
 *   sample     — daftar sampel STRATIFIKASI-SEED, ditetapkan SEBELUM penilaian:
 *                A klaster-44 mux/sensor; B confirmed-clean (per situs/arm/akar);
 *                C BUKTI-KURANG lain (per alasan) + kasus dekat-batas.
 *   adjudicate — pengamatan INDEPENDEN: browser menyegarkan halaman kandidat,
 *                scroll menembus JENDELA KLAIM, ukur posisi frame-jangkar
 *                per langkah dengan skrip evaluasi MANDIRI (TIDAK mengimpor
 *                src/probe / src/eval — jalur ukur terpisah dari instrumen).
 *                Label menurut aturan praregistrasi. TIDAK ada field instrumen
 *                di keluaran (kunci label).
 *   reveal     — gabung label terkunci dengan keluaran instrumen → tabel
 *                kesesuaian + klasifikasi temuan + putusan klaster-44.
 *
 * Pemakaian: npx tsx scripts/stage73-audit.ts --phase freeze|sample|adjudicate|reveal
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const AUDIT = path.join(ROOT, 'runs', 'stage73', 'audit');
const PLAYGROUND = path.join(ROOT, 'playground');
const PORT = 4321;

const PAIRS = {
  'site:mux-home:sticky': { ref: 'runs/demo-vai-hold/mux-home/trace.json', gen: 'mux-home-hold-sticky' },
  'site:mux-home:sensor': { ref: 'runs/demo-vai-hold/mux-home/trace.json', gen: 'mux-home-hold-sensor' },
  'site:written-in-the-stars:sticky': { ref: 'runs/demo-vai-hold/written-in-the-stars/trace.json', gen: 'written-in-the-stars-hold-sticky' },
  'site:written-in-the-stars:sensor': { ref: 'runs/demo-vai-hold/written-in-the-stars/trace.json', gen: 'written-in-the-stars-hold-sensor' },
  'fixture:rootonly-pretx': { ref: 'runs/vai-track/record-d/trace.json', gen: 'vai-d-rootonly-pretx' },
  'fixture:sticky': { ref: 'runs/vai-track/record-d/trace.json', gen: 'vai-d-sticky' },
} as const;

/** PRAREGISTRASI (fase freeze) — aturan label adjudikasi. */
const LABEL_RULES = {
  stepPx: 50,
  settleMs: 80,
  minVisibleSteps: 4,
  minObservedFraction: 0.5,
  anchorStableMaxRangePx: 8,
  rules: [
    'L4 korespondensi-tidak-valid: elemen tidak ditemukan (data-node) di halaman kandidat.',
    'L3 tidak-cukup-bukti: langkah terlihat < 4 ATAU fraksi teramati < 0,5 (alasan: mostly-invisible | observation-gaps).',
    'L1 anchoring-sesuai: rentang posisi frame-jangkar (rect.top − translasi-sendiri) ≤ 8 px atas langkah terlihat dalam jendela klaim.',
    'L2 anchoring-tidak-sesuai: rentang > 8 px (catatan pola: ikut-dokumen bila anchorTop ≈ konstanta − scroll; selain itu unstable).',
  ],
  blindness: 'fase adjudicate tidak membaca confirmed/contradicted/pvc/pfc/hipotesis; hanya pasangan, identitas elemen, jendela klaim, dan pengamatan browser.',
  geometryNote: 'geometri dinilai TERPISAH (delta rect scroll-0) dan tidak memengaruhi label anchoring.',
};

const sha256 = (p: string): string => createHash('sha256').update(fs.readFileSync(path.join(ROOT, p))).digest('hex').slice(0, 16);
const commit = (): string => spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Jendela klaim (px) + rect referensi untuk sebuah elemen id. */
function claimOf(refTrace: any, id: string): { window: [number, number]; refRect: number[] } | null {
  const el = (refTrace.elements ?? []).find((e: any) => e.id === id);
  if (!el) return null;
  const maxScroll = refTrace.metadata?.maxScroll ?? Math.max(0, (refTrace.metadata?.totalScrollHeight ?? 0) - (refTrace.metadata?.viewport?.[1] ?? 900));
  const ys = (el.states ?? []).filter((s: any) => typeof s.y === 'number' && s.y <= maxScroll + 0.5).map((s: any) => s.y as number);
  if (ys.length < 2) return null;
  return { window: [Math.min(...ys), Math.max(...ys)], refRect: el.rect };
}

function readJson(p: string): any { return JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')); }

// ── FASE FREEZE ────────────────────────────────────────────────────────────
function phaseFreeze(): void {
  const inventory = Object.entries(PAIRS).map(([name, cfg]) => ({
    name, reference: cfg.ref, referenceSha: sha256(cfg.ref),
    candidateBuild: `src/generated/${cfg.gen}`,
  }));
  const snapshot = {
    frozenAt: new Date().toISOString(), commit: commit(),
    pairs: inventory,
    fullConsumerInventory: '13 pasang (lihat runs/stage73/anchor-confirm-calibration.json → inventory); audit memakai 6 pasang yang memuat populasi ketiga kelompok',
    thresholds: { coverage: 0.95, deviationPx: 8 },
    labelRules: LABEL_RULES,
  };
  fs.mkdirSync(AUDIT, { recursive: true });
  fs.writeFileSync(path.join(AUDIT, 'snapshot.json'), JSON.stringify(snapshot, null, 2));
  console.log(`[audit] freeze: commit=${snapshot.commit}, ${inventory.length} pasang, aturan label praregistrasi terkunci → snapshot.json`);
}

// ── FASE SAMPLE ────────────────────────────────────────────────────────────
function phaseSample(): void {
  const kal = readJson('runs/stage73/anchor-confirm-calibration.json');
  const rng = mulberry32(20260930);
  const cases: Array<{ caseId: string; group: 'A' | 'B' | 'C'; pair: string; id: string; note?: string }> = [];

  const tierByPair = (pair: string, id: string): string | null => {
    const p = kal.pairs[pair];
    if (!p) return null;
    const row = (p.changedElements ?? []).find((c: any) => c.id === id);
    if (row) return row.to as string;
    // tidak berubah → tier lama = baru; tentukan dari coverage singleton via
    // changedElements absen: gunakan heuristic — elemen relevan yang tidak
    // berada di changedElements dan bukan hit → tier lama.
    return null;
  };

  // Kelompok A: klaster-44 mux/sensor (satu klaster berkelompok + baris per elemen).
  const clusterPair = 'site:mux-home:sensor';
  const clusterIds: string[] = (kal.pairs[clusterPair]?.changedElements ?? [])
    .filter((c: any) => c.to === 'contradicted').map((c: any) => c.id as string);
  clusterIds.sort();
  for (const id of clusterIds) cases.push({ caseId: `A:${id}`, group: 'A', pair: clusterPair, id, note: 'klaster berkelompok: keturunan akar yang bertukar (dilaporkan sebagai 1 klaster)' });

  // Kelompok B: confirmed-clean stratified per pasangan × akar.
  for (const [pair, cfg] of Object.entries(PAIRS)) {
    const p = kal.pairs[pair] ?? kal.pairs[pair.replace('fixture:', 'fixture:')] ?? null;
    const refTrace = readJson(cfg.ref);
    const cand = readJson(pair.startsWith('site:') ? `runs/vai-track/hold/eval/${pair.split(':')[1]}/candidate-hold-${pair.split(':')[2]}/trace.json` : `runs/vai-track/d/eval/vai-d/candidate-${pair.split(':')[1]}/trace.json`);
    const confirmedIds = (p?.changedElements ?? []).filter((c: any) => c.to === 'confirmed-clean').map((c: any) => c.id as string);
    if (confirmedIds.length === 0) continue;
    // Stratifikasi akar: akar = 2 segmen pertama q-path.
    const byRoot = new Map<string, string[]>();
    for (const id of confirmedIds) {
      const root = id.split('.').slice(0, 3).join('.');
      byRoot.set(root, [...(byRoot.get(root) ?? []), id]);
    }
    const roots = [...byRoot.keys()].sort();
    const take = pair.startsWith('site:') ? 6 : 4;
    const picked: string[] = [];
    for (let i = 0; picked.length < Math.min(take, confirmedIds.length); i += 1) {
      const root = roots[i % roots.length]!;
      const pool = (byRoot.get(root) ?? []).filter((x) => !picked.includes(x));
      if (pool.length === 0) continue;
      picked.push(pool[Math.floor(rng() * pool.length)]!);
    }
    for (const id of picked) cases.push({ caseId: `B:${pair}:${id}`, group: 'B', pair, id, note: `stratified-confirmed (akar ${id.split('.').slice(0, 3).join('.')})` });
    void refTrace; void cand; void tierByPair;
  }

  // Kelompok C: BUKTI-KURANG lainnya (bukan klaster-A) stratified per alasan.
  const bkPools = new Map<string, string[]>();
  for (const pair of ['site:mux-home:sticky', 'site:mux-home:sensor', 'site:written-in-the-stars:sticky', 'site:written-in-the-stars:sensor']) {
    const p = kal.pairs[pair];
    const cand = readJson(`runs/vai-track/hold/eval/${pair.split(':')[1]}/candidate-hold-${pair.split(':')[2]}/trace.json`);
    const candIds = new Set((cand.elements ?? []).map((e: any) => e.id));
    for (const c of p?.changedElements ?? []) {
      if (c.to !== 'insufficient' && c.to !== 'contradicted') continue;
      if (pair === clusterPair && c.to === 'contradicted') continue; // kelompok A
      const reason = c.to === 'contradicted' ? 'contradicted' : ((c.evidence?.pvc?.length ?? 0) === 0 && (c.evidence?.pfc?.length ?? 0) === 0 ? 'no-evidence' : 'coverage');
      const key = `${reason}`;
      bkPools.set(key, [...(bkPools.get(key) ?? []), `${pair}::${c.id}`]);
      void candIds;
    }
  }
  // tambahkan BK yang TIDAK berubah (bukti tidak lengkap → tetap insufficient):
  // ambil dari coverage samples alasan per pasangan via detail kalibrasi.
  for (const [reason, pool] of bkPools) {
    const uniq = [...new Set(pool)].sort();
    const take = Math.min(5, uniq.length);
    for (let i = 0; i < take; i += 1) {
      const pick = uniq[Math.floor(rng() * uniq.length)]!;
      const [pair, id] = pick.split('::') as [string, string];
      cases.push({ caseId: `C:${pair}:${id}`, group: 'C', pair, id, note: `stratified-BK (${reason})` });
    }
  }

  fs.writeFileSync(path.join(AUDIT, 'sample.json'), JSON.stringify({ generatedAt: new Date().toISOString(), seed: 20260930, clusterCount: clusterIds.length, counts: { A: clusterIds.length, B: cases.filter((c) => c.group === 'B').length, C: cases.filter((c) => c.group === 'C').length }, cases }, null, 2));
  console.log(`[audit] sample: A=${clusterIds.length} B=${cases.filter((c) => c.group === 'B').length} C=${cases.filter((c) => c.group === 'C').length} (SEED 20260930, ditetapkan sebelum penilaian) → sample.json`);
}

// ── FASE ADJUDICATE (buta; jalur ukur independen) ─────────────────────────
async function serveCandidate(gen: string): Promise<ChildProcess> {
  fs.copyFileSync(path.join(ROOT, 'src/generated', gen, 'GeneratedPage.tsx'), path.join(PLAYGROUND, 'src', 'GeneratedPage.tsx'));
  const kin = path.join(ROOT, 'src/generated', gen, 'kinetics.json');
  if (fs.existsSync(kin)) fs.copyFileSync(kin, path.join(PLAYGROUND, 'src', 'kinetics.json'));
  else fs.rmSync(path.join(PLAYGROUND, 'src', 'kinetics.json'), { force: true });
  const build = spawnSync('npm', ['run', 'build'], { cwd: PLAYGROUND, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (build.status !== 0) throw new Error(`build gagal untuk ${gen}: ${(build.stderr || '').slice(-800)}`);
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) return server; } catch { /* belum */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('preview server tidak siap');
}

/** Skrip evaluasi MANDIRI (di-inject ke browser) — parser & pengukuran sendiri.
 * Menerima SATU argumen array (marshaling aman lintas konteks).
 * AMANDEMEN 2: SETTLE setelah scroll (2× rAF + settleMs) — pinning berbasis
 * JS/rAF (GSAP ScrollTrigger) belum bereaksi pada frame yang sama dengan
 * scrollTo; mengukur seketika membaca keadaan pra-jangkar (terbukti dari
 * ground-truth-by-construction fixture pinT: geometri Δ=[0,0] di semua arm). */
const OBSERVE_FN = `async (args) => {
  const [id, w0, w1, stepPx, settleMs] = args;
  const el = document.querySelector('[data-node="' + id + '"]');
  if (!el) return { found: false, steps: [] };
  const parseTy = (m) => { if (!m || m === 'none') return 0; const n = m.match(/matrix.*\\((.+)\\)/); if (!n) return 0; const v = n[1].split(',').map(Number); return v.length === 6 ? v[5] : (v.length === 16 ? v[13] : 0); };
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const steps = [];
  const total = Math.max(1, Math.ceil((w1 - w0) / stepPx));
  for (let i = 0; i <= total; i++) {
    const y = Math.min(w1, w0 + i * stepPx);
    window.scrollTo(0, y);
    window.dispatchEvent(new Event('scroll'));
    await raf();
    await wait(settleMs);
    const actual = window.scrollY;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const ownTy = parseTy(cs.transform);
    steps.push({
      requested: y, actual,
      anchorTop: Math.round((r.top - ownTy) * 10) / 10,
      visible: r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
      rect: [Math.round(r.left), Math.round(r.top + actual), Math.round(r.width), Math.round(r.height)],
    });
  }
  return { found: true, steps };
}`;

async function phaseAdjudicate(): Promise<void> {
  const sample = readJson(path.relative(ROOT, path.join(AUDIT, 'sample.json')));
  const byPair = new Map<string, typeof sample.cases>();
  for (const c of sample.cases) byPair.set(c.pair, [...(byPair.get(c.pair) ?? []), c]);
  const browser = await chromium.launch({ headless: true });
  const results: any[] = [];
  try {
    for (const [pair, cases_] of byPair) {
      const cfg = (PAIRS as any)[pair];
      if (!cfg) { console.warn(`[audit] pasang tak dikenal: ${pair}`); continue; }
      const refTrace = readJson(cfg.ref);
      const [vw, vh] = refTrace.metadata?.viewport ?? [1440, 900];
      console.log(`[audit] adjudicate ${pair} (${cases_.length} kasus; membangun ${cfg.gen}) ...`);
      const server = await serveCandidate(cfg.gen);
      try {
        const page = await browser.newPage({ viewport: { width: vw, height: vh } });
        await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle', timeout: 60000 });
        for (const c of cases_) {
          const claim = claimOf(refTrace, c.id);
          if (!claim) { results.push({ caseId: c.caseId, group: c.group, pair, id: c.id, label: 'L3', reason: 'claim-window-tidak-layak' }); continue; }
          const [w0, w1] = claim.window;
          const obs: any = await page.evaluate(`(${OBSERVE_FN})(${JSON.stringify([c.id, w0, w1, LABEL_RULES.stepPx, LABEL_RULES.settleMs])})`);
          if (!obs.found) { results.push({ caseId: c.caseId, group: c.group, pair, id: c.id, label: 'L4', reason: 'element-not-found', window: claim.window }); continue; }
          const visible = obs.steps.filter((s: any) => s.visible);
          const observedFraction = obs.steps.length > 0 ? visible.length / obs.steps.length : 0;
          let label: string; let reason = ''; let pattern = '';
          if (visible.length < LABEL_RULES.minVisibleSteps || observedFraction < LABEL_RULES.minObservedFraction) {
            label = 'L3';
            reason = visible.length === 0 ? 'mostly-invisible' : (observedFraction < LABEL_RULES.minObservedFraction ? 'observation-gaps' : 'too-few-visible-steps');
          } else {
            const tops = visible.map((s: any) => s.anchorTop);
            const range = Math.max(...tops) - Math.min(...tops);
            if (range <= LABEL_RULES.anchorStableMaxRangePx) { label = 'L1'; }
            else {
              label = 'L2';
              const first = visible[0]; const last = visible[visible.length - 1];
              const dScroll = (last.actual ?? 0) - (first.actual ?? 0);
              const dAnchor = (last.anchorTop ?? 0) - (first.anchorTop ?? 0);
              pattern = Math.abs(dAnchor + dScroll) <= Math.max(8, 0.15 * Math.abs(dScroll)) ? 'ikut-dokumen' : 'unstable';
            }
          }
          // Geometri TERPISAH (bukan bagian label): delta rect scroll-0.
          const s0 = obs.steps.find((s: any) => (s.requested ?? 0) <= w0 + 1) ?? obs.steps[0];
          const geomDelta = s0 ? [s0.rect[0] - Math.round(claim.refRect[0]), s0.rect[1] - Math.round(claim.refRect[1] + (s0.actual ?? 0) - (s0.actual ?? 0))] : null;
          results.push({
            caseId: c.caseId, group: c.group, pair, id: c.id,
            window: claim.window, steps: obs.steps.length, visibleSteps: visible.length, observedFraction: Math.round(observedFraction * 100) / 100,
            label, reason, pattern,
            anchorRange: visible.length ? Math.round((Math.max(...visible.map((s: any) => s.anchorTop)) - Math.min(...visible.map((s: any) => s.anchorTop))) * 10) / 10 : null,
            geometrySeparate: geomDelta,
            evidenceWindowPx: [w0, w1],
          });
        }
        await page.close();
      } finally {
        server.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(AUDIT, 'adjudication.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    snapshotCommit: readJson(path.relative(ROOT, path.join(AUDIT, 'snapshot.json'))).commit,
    blinded: true,
    amendment: {
      id: 2,
      note: 'AMANDEMEN 2: SETTLE (2x rAF + 80ms) setelah scrollTo sebelum mengukur — pinning berbasis JS/rAF (GSAP) belum bereaksi pada frame scrollTo; tanpa settle, pengamat membaca keadaan pra-jangkar (terbukti dari pinT fixture, ground-truth-by-construction: geometri [0,0] semua arm). Rationale mekanis independen dari keluaran instrumen. Amandemen 1 (keterukuran tanpa syarat irisan viewport) tetap berlaku.',
    },
    results,
  }, null, 2));
  const tally: Record<string, number> = {};
  for (const r of results) tally[r.label] = (tally[r.label] ?? 0) + 1;
  console.log(`[audit] adjudicate: ${results.length} kasus → ${JSON.stringify(tally)} (label TERKUNCI; tanpa field instrumen) → adjudication.json`);
}

// ── FASE REVEAL ────────────────────────────────────────────────────────────
async function phaseReveal(): Promise<void> {
  const adj = readJson(path.relative(ROOT, path.join(AUDIT, 'adjudication.json')));
  const kal = readJson('runs/stage73/anchor-confirm-calibration.json');
  const rows: any[] = [];
  for (const r of adj.results) {
    const p = kal.pairs[r.pair];
    const changed = (p?.changedElements ?? []).find((c: any) => c.id === r.id);
    const instrument = changed ? changed.to : 'unchanged';
    let fit: string;
    if (instrument === 'confirmed-clean') fit = r.label === 'L1' ? 'SESUAI' : 'KONFIRMASI-PALSU';
    else if (instrument === 'contradicted') fit = r.label === 'L2' ? 'SESUAI (deteksi berhasil)' : (r.label === 'L1' ? 'BUKTI-MENYALAH (instrumen salah)' : 'ABSTENSI-KONTRADIKSI');
    else fit = r.label === 'L1' || r.label === 'L2' ? `BIAYA-ABSTENSI (blind: ${r.label})` : 'SESUAI (ketidakpastian beralasan)';
    rows.push({
      caseId: r.caseId, pair: r.pair, id: r.id, group: r.group,
      blindLabel: `${r.label}${r.pattern ? `/${r.pattern}` : ''}${r.reason ? ` (${r.reason})` : ''}`,
      anchorRange: r.anchorRange, observedFraction: r.observedFraction, geometrySeparate: r.geometrySeparate,
      instrument, fit,
    });
  }
  const fitTally: Record<string, number> = {};
  for (const row of rows) fitTally[row.fit] = (fitTally[row.fit] ?? 0) + 1;
  // Putusan klaster-44 (kelompok A sebagai SATU klaster).
  const clusterRows = rows.filter((x) => x.group === 'A');
  const clusterL2 = clusterRows.filter((x) => x.blindLabel.startsWith('L2')).length;
  const clusterL4 = clusterRows.filter((x) => x.blindLabel.startsWith('L4')).length;
  const clusterRuling = clusterL2 > clusterRows.length / 2
    ? 'ANCHORING-JATUH (mayoritas klaster tidak-sesuai → instrumen didukung; sensor arm = regresi; promosi ditahan)'
    : clusterL4 > clusterRows.length / 2
      ? 'KORESPONDENSI-SALAH (mayoritas L4 → perbaiki jalur pencocokan, ulangi evaluasi terdampak)'
      : 'BUKTI-TAK-CUKUP (pertahankan status tidak pasti; jangan paksakan keputusan)';
  fs.writeFileSync(path.join(AUDIT, 'reveal.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    labelLockCommit: adj.snapshotCommit, revealCommit: commit(),
    fitTally, clusterRuling, cluster: { total: clusterRows.length, L1: clusterRows.filter((x) => x.blindLabel.startsWith('L1')).length, L2: clusterL2, L3: clusterRows.filter((x) => x.blindLabel.startsWith('L3')).length, L4: clusterL4 },
    rows,
  }, null, 2));
  console.log(`[audit] reveal: ${JSON.stringify(fitTally)}`);
  console.log(`[audit] klaster-44: ${clusterRuling}`);
  console.log('[audit] → reveal.json');
}

async function main(): Promise<void> {
  const phase = process.argv[process.argv.indexOf('--phase') + 1];
  if (phase === 'freeze') phaseFreeze();
  else if (phase === 'sample') phaseSample();
  else if (phase === 'adjudicate') await phaseAdjudicate();
  else if (phase === 'reveal') await phaseReveal();
  else throw new Error('fase tidak dikenal');
}

void main().catch((e) => { console.error(e); process.exit(1); });
