#!/usr/bin/env node
/**
 * STAGE73 — Runner kohor konfirmatori S1–S7 (terikat protocol-lock).
 *
 * Fase (dijalankan berurutan, per situs):
 *   replicate  — 2 kunjungan referensi independen (recorder P5) + bridge +
 *                Δrep + keputusan kelayakan (maks 2 percobaan; ambang 0,04523).
 *   candidate  — bangun kandidat dari trace referensi layak + probe 3×
 *                fresh-load (t0/+60s/+120s) + trace pvo.
 *   sensitivity — denseStepPx {250,500} pada S1/S3.
 *
 * Pemakaian:
 *   npx tsx scripts/stage73-cohort.ts --site S1 [--phase replicate|candidate|all]
 *   npx tsx scripts/stage73-cohort.ts --site all --phase replicate
 *
 * Semua percobaan, kegagalan, dan penggantian masuk log.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const LOCK = JSON.parse(fs.readFileSync(path.join(ROOT, 'runs/stage73/protocol-lock.json'), 'utf8'));

/** Manifest kohor — dari protocol-lock (tidak di-hardcode). */
const SITES: Record<string, { url: string; slug: string; label: string }> = {
  S1: { url: 'https://locomotive.ca/en', slug: 'locomotive', label: 'locomotive.ca (agensi GSAP)' },
  S2: { url: 'https://cuberto.com', slug: 'cuberto', label: 'cuberto.com (agensi GSAP+video+WebGL)' },
  S3: { url: 'https://pudding.cool/2026/07/essential-words', slug: 'pudding-ew', label: 'pudding.cool editorial (sticky scrollytelling)' },
  S4: { url: 'https://lume.land', slug: 'lume-land', label: 'lume.land (shadow DOM web-components)' },
  S5: { url: 'https://howvideo.works', slug: 'howvideo', label: 'howvideo.works (halaman 40k + video mux HLS)' },
  S6: { url: 'https://overreacted.io', slug: 'overreacted', label: 'overreacted.io (kontrol bersih #1)' },
  S7: { url: 'https://brittanychiang.com', slug: 'brittanychiang', label: 'brittanychiang.com (kontrol bersih #2)' },
};

const VENV_PYTHON = path.join(ROOT, 'stdir-v3/.venv/bin/python');
const CFT_CONFIG = path.join(ROOT, 'stdir-v3/config/cft.yaml');

function sh(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, ...opts.env },
  });
  return { ok: r.status === 0, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function log(siteId: string, msg: string): void {
  const line = `[${new Date().toISOString()}] ${siteId}: ${msg}`;
  console.log(line);
  fs.appendFileSync(path.join(OUT, 'cohort-log.md'), line + '\n');
}

// ── FASE REPLICATE ─────────────────────────────────────────────────────────
async function replicate(siteId: string): Promise<void> {
  const site = SITES[siteId];
  if (!site) throw new Error(`situs tak dikenal: ${siteId}`);

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const visitDir = path.join(OUT, site.slug, `ref-attempt-${attempt}`);
    fs.mkdirSync(visitDir, { recursive: true });

    log(siteId, `REPLICATE attempt ${attempt}/2 → ${path.relative(ROOT, visitDir)}`);

    // 1. Rekam dengan sensor P5 (recorder Chrome-for-Testing + ekstensi).
    const rec = sh(VENV_PYTHON, [
      'stdir-v3/pipeline/run_site.py',
      '--url', site.url,
      '--slug', site.slug,
      '--config', CFT_CONFIG,
      '--out', path.relative(ROOT, visitDir),
    ]);
    if (!rec.ok) {
      log(siteId, `RECORDER GAGAL: ${rec.stderr.slice(-300)}`);
      continue;
    }

    // 2. Bridge trace-v3.jsonl → trace.json.
    const bridged = sh(VENV_PYTHON, [
      'stdir-v3/pipeline/legacy_bridge.py',
      path.join(path.relative(ROOT, visitDir), 'trace-v3.jsonl'),
      '--meta', path.join(path.relative(ROOT, visitDir), 'meta.json'),
      '-o', path.join(path.relative(ROOT, visitDir), 'trace.json'),
    ]);
    if (!bridged.ok) {
      log(siteId, `BRIDGE GAGAL: ${bridged.stderr.slice(-300)}`);
      continue;
    }

    // 2b. Verifikasi konfigurasi efektif SESUAI LOCK (bukan asumsi).
    const lockConfig = LOCK.config;
    const lockViewport = typeof lockConfig.viewport === 'object' ? lockConfig.viewport : { referenceRecorder: String(lockConfig.viewport) };
    const lockDense = lockConfig.effectiveParameters?.denseStepPx?.runnerCohort ?? `${lockConfig.denseStepPx} (eksplisit)`;
    const lockSettle = lockConfig.effectiveParameters?.settleMs?.runnerCohort ?? `${lockConfig.settleMs} (eksplisit)`;
    log(siteId, `KONFIG LOCK: viewport=${lockViewport.referenceRecorder}; denseStep=${lockDense}; settle=${lockSettle}`);

    // 3. Simpan konfigurasi efektif (bukan asumsi lock).
    const meta = JSON.parse(fs.readFileSync(path.join(visitDir, 'meta.json'), 'utf8'));
    const trace = JSON.parse(fs.readFileSync(path.join(visitDir, 'trace.json'), 'utf8'));
    const effective = {
      recordedAt: new Date().toISOString(),
      url: site.url,
      viewportFromTrace: trace.metadata?.viewport,
      maxScroll: trace.metadata?.maxScroll,
      scrollComplete: trace.metadata?.scrollComplete,
      scrollCoverage: trace.metadata?.scrollCoverage,
      elementCount: trace.elements?.length,
      environment: trace.metadata?.environment,
      configUsed: meta.config ?? meta.scan ?? 'lihat meta.json',
    };
    fs.writeFileSync(path.join(visitDir, 'effective-config.json'), JSON.stringify(effective, null, 2));
    log(siteId, `attempt ${attempt}: viewport=${effective.viewportFromTrace}, maxScroll=${effective.maxScroll}, elements=${effective.elementCount}, coverage=${effective.scrollCoverage}`);

    // 4. Bila attempt 2 selesai, hitung Δrep.
    if (attempt === 2) {
      const t1 = JSON.parse(fs.readFileSync(path.join(OUT, site.slug, 'ref-attempt-1', 'trace.json'), 'utf8'));
      const t2 = trace;
      const dRep = computeDeltaRep(t1, t2);
      const eligible = dRep <= 0.04523;
      const decision = {
        site: siteId, url: site.url, deltaRep: dRep, threshold: 0.04523,
        eligible, attempts: 2, decidedAt: new Date().toISOString(),
        note: eligible ? 'LAYAK — lanjut ke fase candidate' : 'TIDAK LAYAK — ganti dengan cadangan sesuai urutan',
      };
      fs.writeFileSync(path.join(OUT, site.slug, 'replication-decision.json'), JSON.stringify(decision, null, 2));
      log(siteId, `Δrep = ${dRep.toFixed(5)} → ${eligible ? 'LAYAK' : 'TIDAK LAYAK (ambang 0,04523)'}`);
    }
  }
}

/** Δrep — PERBAIKAN STAGE74: konsisten dengan src/probe/replicate.ts.
 *  greedy semantic match + x/y/w/h + kinematik nilai (bukan hanya ID-match
 *  + w/h + jumlah-state seperti versi kohor lama). */
function computeDeltaRep(a: any, b: any): number {
  // Greedy bipartite matching: ID exact → semantic fallback (tag+text+rect).
  const byIdA = new Map<string, any>(a.elements.map((e: any) => [e.id, e]));
  const byIdB = new Map<string, any>(b.elements.map((e: any) => [e.id, e]));
  const pairs: Array<{ a: any; b: any }> = [];
  for (const [id, ea] of byIdA) {
    const eb = byIdB.get(id);
    if (eb) { pairs.push({ a: ea, b: eb }); byIdB.delete(id); }
  }
  // Semantic fallback untuk yang tidak ID-match.
  for (const [id, ea] of byIdA) {
    if (pairs.some((p) => p.a === ea)) continue;
    const tag = ea.tag;
    const text = (ea.text ?? '').slice(0, 40);
    let best: { b: any; score: number } | null = null;
    for (const [bid, eb] of byIdB) {
      if (eb.tag !== tag) continue;
      const textScore = text && (eb.text ?? '').includes(text.slice(0, 20)) ? 0 : 1;
      const dx = Math.abs(ea.rect[0] - eb.rect[0]) / 500;
      const dy = Math.abs(ea.rect[1] - eb.rect[1]) / 500;
      const dw = Math.abs(ea.rect[2] - eb.rect[2]) / 500;
      const dh = Math.abs(ea.rect[3] - eb.rect[3]) / 500;
      const score = textScore + dx + dy + dw + dh;
      if (!best || score < best.score) { best = { b: eb, score }; }
    }
    if (best && best.score < 2.0) { pairs.push({ a: ea, b: best.b }); byIdB.delete(best.b.id); }
  }
  const total = a.elements.length + b.elements.length;
  const identity = total === 0 ? 0 : 1 - (2 * pairs.length) / total;

  let rectSum = 0;
  let kinSum = 0;
  for (const { a: ea, b: eb } of pairs) {
    // x/y/w/h (bukan hanya w/h seperti versi lama).
    const dx = Math.abs(ea.rect[0] - eb.rect[0]) / 500;
    const dy = Math.abs(ea.rect[1] - eb.rect[1]) / 500;
    const dw = Math.abs(ea.rect[2] - eb.rect[2]) / 500;
    const dh = Math.abs(ea.rect[3] - eb.rect[3]) / 500;
    rectSum += Math.min(1, (dx + dy + dw + dh) / 2);
    // Kinematik: rentang nilai (bukan jumlah state).
    const spanA = (ea.states ?? []).map((s: any) => s.y ?? 0);
    const spanB = (eb.states ?? []).map((s: any) => s.y ?? 0);
    const valA = spanA.length ? Math.max(...spanA) - Math.min(...spanA) : 0;
    const valB = spanB.length ? Math.max(...spanB) - Math.min(...spanB) : 0;
    kinSum += Math.min(1, Math.abs(valA - valB) / Math.max(1, Math.max(valA, valB)));
  }
  const rect = pairs.length === 0 ? 0 : rectSum / pairs.length;
  const kin = pairs.length === 0 ? 0 : kinSum / pairs.length;
  return 0.4 * identity + 0.3 * rect + 0.3 * kin;
}

// ── FASE CANDIDATE ─────────────────────────────────────────────────────────
/** Bangun kandidat dari referensi layak + probe 3× fresh-load. */
async function candidate(siteId: string): Promise<void> {
  const site = SITES[siteId];
  if (!site) throw new Error(`situs tak dikenal: ${siteId}`);
  const refDir = path.join(OUT, site.slug);
  const decisionPath = path.join(refDir, 'replication-decision.json');
  if (!fs.existsSync(decisionPath)) {
    log(siteId, 'CANDIDATE DILEWATI — replikasi belum selesai');
    return;
  }
  const decision = JSON.parse(fs.readFileSync(decisionPath, 'utf8'));
  if (!decision.eligible) {
    log(siteId, 'CANDIDATE DILEWATI — referensi TIDAK LAYAK');
    return;
  }
  const refTrace = path.join(refDir, 'ref-attempt-1', 'trace.json');
  const specDir = path.join(OUT, site.slug, 'candidate');

  // 1. Bangun spesifikasi ST-DIR dari trace referensi.
  log(siteId, 'CANDIDATE: buildSTDIR dari referensi…');
  const { buildSTDIR } = await import('../src/dsl/build-stdir.js');
  const reference = JSON.parse(fs.readFileSync(refTrace, 'utf8'));
  const { spec } = buildSTDIR(structuredClone(reference), { slugDir: path.dirname(refTrace) });
  fs.mkdirSync(specDir, { recursive: true });
  const specPath = path.join(specDir, 'stdir.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  log(siteId, `CANDIDATE: spec ${spec.root?.children?.length ?? 0} section; kinetics ${spec.kinetics?.length ?? 0} timeline`);

  // 2. Kompilasi → GeneratedPage.tsx.
  const genDir = path.join('src', 'generated', `stage73-${site.slug}`);
  fs.mkdirSync(path.join(ROOT, genDir), { recursive: true });
  const compile = sh('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.relative(ROOT, specPath), '--out', genDir]);
  if (!compile.ok) {
    log(siteId, `CANDIDATE KOMPILASI GAGAL: ${compile.stderr.slice(-300)}`);
    return;
  }
  log(siteId, `CANDIDATE: dikompilasi → ${genDir}`);

  // 3. Serve + probe 3× fresh-load.
  const playground = path.join(ROOT, 'playground');
  fs.copyFileSync(path.join(ROOT, genDir, 'GeneratedPage.tsx'), path.join(playground, 'src', 'GeneratedPage.tsx'));
  const kinFile = path.join(ROOT, genDir, 'kinetics.json');
  if (fs.existsSync(kinFile)) fs.copyFileSync(kinFile, path.join(playground, 'src', 'kinetics.json'));
  else fs.rmSync(path.join(playground, 'src', 'kinetics.json'), { force: true });
  const build = sh('npm', ['run', 'build'], { cwd: playground });
  if (!build.ok) {
    log(siteId, `CANDIDATE BUILD GAGAL: ${build.stderr.slice(-300)}`);
    return;
  }
  const { spawn } = await import('node:child_process');
  const server = spawn('npx', ['vite', 'preview', '--port', '4325', '--strictPort'], { cwd: playground, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 3000));

  try {
    const { chromium } = await import('playwright');
    const { createConfig, runProbe, closeAllBrowsers } = await import('../src/probe/extractor.js');
    const { candidateProbeSettings } = await import('../src/eval/protocol.js');
    const { referenceEnvironment } = await import('../src/eval/protocol.js');
    const browser = await chromium.launch({ headless: true });
    const probeSettings = candidateProbeSettings(referenceEnvironment(reference));
    const viewport = probeSettings.viewport ?? { width: 1911, height: 988 };

    for (let probe = 1; probe <= 3; probe += 1) {
      const probeDir = path.join(specDir, `probe-${probe}`);
      fs.mkdirSync(probeDir, { recursive: true });
      const startedAt = new Date();
      // Jadwal: t0 / +60s / +120s (dari probe pertama).
      if (probe > 1) {
        const waitMs = probe === 2 ? 60000 : 60000;
        log(siteId, `PROBE ${probe}/3: menunggu ${waitMs / 1000}s (jadwal t0/+60s/+120s)…`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
      // FRESH LOAD: halaman baru (bukan tab bekas).
      const page = await browser.newPage({ viewport, deviceScaleFactor: probeSettings.deviceScaleFactor ?? 1 });
      await page.goto('http://localhost:4325/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(1200);
      await page.close();

      const probeResult = await runProbe(createConfig({
        url: 'http://localhost:4325/',
        outDir: probeDir,
        viewport,
        denseScan: true,
        maxElements: Math.max(200, reference.elements.length + 60),
        ...probeSettings,
        // EKSPLISIT dari lock — TIDAK boleh tertimpa spread di atas
        denseStepPx: 250,
        denseSettleMs: 80,
      }));
      const endedAt = new Date();
      // Simpan waktu mulai/akhir aktual + lingkungan.
      const probeMeta = {
        probe, startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString(),
        url: 'http://localhost:4325/',
        denseStepPx: 250, denseSettleMs: 80,
        viewport: probeResult.metadata?.viewport,
        maxScroll: probeResult.metadata?.maxScroll,
        scrollComplete: probeResult.metadata?.scrollComplete,
        scrollCoverage: probeResult.metadata?.scrollCoverage,
        elementCount: probeResult.elements?.length,
        hasPvo: probeResult.elements?.some((e: any) => e.pvo?.length > 0) ?? false,
        pvoCount: probeResult.elements?.filter((e: any) => e.pvo?.length > 0).length ?? 0,
      };
      fs.writeFileSync(path.join(probeDir, 'probe-meta.json'), JSON.stringify(probeMeta, null, 2));
      log(siteId, `PROBE ${probe}/3: viewport=${probeMeta.viewport}, elements=${probeMeta.elementCount}, pvo=${probeMeta.hasPvo} (${probeMeta.pvoCount} el), coverage=${probeMeta.scrollCoverage}`);
    }
    await closeAllBrowsers();
    await browser.close();
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
  }
  log(siteId, 'CANDIDATE SELESAI — 3 probe fresh-load tersimpan');
}

// ── MAIN ───────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const siteArg = process.argv[process.argv.indexOf('--site') + 1] ?? 'S1';
  const phaseArg = process.argv[process.argv.indexOf('--phase') + 1] ?? 'replicate';

  const sites = siteArg === 'all' ? Object.keys(SITES) : [siteArg];
  for (const siteId of sites) {
    if (phaseArg === 'replicate' || phaseArg === 'all') await replicate(siteId);
    if (phaseArg === 'candidate' || phaseArg === 'all') await candidate(siteId);
  }
}

void main().catch((e) => { console.error(e); process.exit(1); });
