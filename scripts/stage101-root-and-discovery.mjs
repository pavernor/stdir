#!/usr/bin/env node
/**
 * STAGE101 — verifikasi Fix A (root height floor, build-stdir.ts) & Fix B
 * (bounded discovery wall-clock, discovery.ts) pada situs pemicu STAGE100B:
 *   - stripe  : re-eval trace blind asli (read-only copy) dengan build-stdir baru
 *               → apakah occlusion:0.00/0.50 + POLARITY_INVERTED hilang?
 *   - raycast : fresh probe (parameter identik STAGE100B, timeout 600s) + Gate A ×2
 *               + Gate B ×2 → probe tidak boleh lagi timeout 600s.
 *
 * Proof baru di runs/stage101-root-and-discovery/proof.json —
 * runs/stage100b-blind-wave2/proof.json TIDAK disentuh (blind tetap murni).
 *
 * Env: STAGE101_ONLY=<csv-slug>
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, 'runs', 'stage101-root-and-discovery');
const BLIND_TRACES = path.join(REPO, 'runs', 'stage100b-blind-wave2', 'traces');
const TARGETS = [
  { slug: 'stripe', url: 'https://stripe.com/', reuseBlindTrace: true },
  { slug: 'raycast', url: 'https://www.raycast.com/', reuseBlindTrace: false },
];

const FILTER = process.env.STAGE101_ONLY ? new Set(process.env.STAGE101_ONLY.split(',')) : null;

const PROBE_ARGS = [
  '--viewport', '1440x900',
  '--max-elements', '600',
  '--max-keyframes', '80',
  '--max-text-length', '0',
  '--dense-step', '25',
  '--time-window', '6000',
  '--time-runs', '2',
  '--interaction-discover',
  '--channel', 'chrome',
];
const PROBE_TIMEOUT = 600000;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(p));
    });
  });
}

function killPid(pid) {
  if (!pid || !Number.isFinite(pid)) return;
  try { process.kill(-pid, 'SIGTERM'); } catch {
    try { process.kill(pid, 'SIGTERM'); } catch { /* dead */ }
  }
}

function run(cmd, args, label, { allowExit1 = false, timeout = 600000 } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' },
  });
  if (r.status !== 0 && !(allowExit1 && r.status === 1)) {
    const err = new Error(`[${label}] exited status=${r.status} signal=${r.signal} (timeout=${timeout}ms):\n${(r.stdout ?? '').slice(-1200)}\n${(r.stderr ?? '').slice(-1200)}`);
    err.output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    throw err;
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const shortErr = (e) => String(e instanceof Error ? e.message : e).slice(0, 600);

function summarizeRun(contract) {
  const visuals = {};
  for (const c of contract.checks) {
    if (c.name.startsWith('visual:')) {
      const m = /lift=(-?[\d.]+)/.exec(c.detail);
      const sm = /score=([\d.]+)/.exec(c.detail);
      visuals[c.name] = { status: c.status, score: sm ? Number(sm[1]) : null, lift: m ? Number(m[1]) : null, detail: c.detail?.slice(0, 240) };
    }
  }
  return {
    verdict: contract.summary.verdict,
    pass: contract.summary.pass,
    fail: contract.summary.fail,
    unverified: contract.summary.unverified,
    vacuous: contract.summary.vacuous ?? 0,
    fails: contract.checks.filter((c) => c.status === 'fail').map((c) => c.name),
    vacuousChecks: contract.checks.filter((c) => c.status === 'vacuous').map((c) => c.name),
    failDetails: contract.checks.filter((c) => c.status === 'fail').map((c) => `${c.name} :: ${c.detail?.slice(0, 240)}`),
    visuals,
  };
}

function traceTelemetry(tracePath) {
  try {
    const t = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
    const els = Array.isArray(t.elements) ? t.elements : [];
    const meta = t.metadata ?? {};
    return {
      url: meta.url ?? null,
      rawDomNodeCount: meta.rawDomNodeCount ?? null,
      elementCount: meta.elementCount ?? null,
      denseRasterCount: els.filter((e) => e && e.denseRaster).length,
      canvasFramesCount: els.reduce((a, e) => a + (Array.isArray(e?.canvasFrames) ? e.canvasFrames.length : 0), 0),
      renderingParadigm: meta.renderingParadigm ?? null,
      totalScrollHeight: meta.totalScrollHeight ?? null,
    };
  } catch (e) { return { error: shortErr(e) }; }
}

async function probeOrReuse(target, probeDir) {
  const tracePath = path.join(probeDir, 'trace.json');
  const blindTrace = path.join(BLIND_TRACES, target.slug);
  if (target.reuseBlindTrace && fs.existsSync(path.join(blindTrace, 'trace.json'))) {
    fs.rmSync(probeDir, { recursive: true, force: true });
    fs.cpSync(blindTrace, probeDir, { recursive: true }); // copy — blind trace tetap murni
    return { reusedBlindTrace: true, probeDurationSec: null, telemetry: traceTelemetry(tracePath) };
  }
  fs.rmSync(probeDir, { recursive: true, force: true });
  fs.mkdirSync(probeDir, { recursive: true });
  console.log(`[stage101] probing ${target.slug} (${target.url})...`);
  const t0 = Date.now();
  run('npx', ['tsx', 'src/probe/run.ts', '--url', target.url, '--out', probeDir, ...PROBE_ARGS], `${target.slug}:probe`, { timeout: PROBE_TIMEOUT });
  return { reusedBlindTrace: false, probeDurationSec: Number(((Date.now() - t0) / 1000).toFixed(1)), telemetry: traceTelemetry(tracePath) };
}

async function evaluateVisualContract(slug, srcDir, reps, tmpRoot) {
  const runs = [];
  for (let rep = 1; rep <= reps; rep += 1) {
    const workSpecDir = path.join(tmpRoot, `${slug}-r${rep}-spec`);
    const workGenDir = path.join(tmpRoot, `${slug}-r${rep}-gen`);
    const workPlayDir = path.join(tmpRoot, `${slug}-r${rep}-play`);
    fs.mkdirSync(workSpecDir, { recursive: true });
    try {
      fs.copyFileSync(path.join(srcDir, 'trace.json'), path.join(workSpecDir, 'trace.json'));
      if (fs.existsSync(path.join(srcDir, 'discovery.json'))) {
        fs.copyFileSync(path.join(srcDir, 'discovery.json'), path.join(workSpecDir, 'discovery.json'));
      }
      for (const d of ['assets', 'screenshots']) {
        const p = path.join(srcDir, d);
        if (fs.existsSync(p)) fs.symlinkSync(p, path.join(workSpecDir, d), 'dir');
      }
      run('npx', ['tsx', 'src/dsl/run.ts', '--trace', path.join(workSpecDir, 'trace.json'), '--out', path.join(workSpecDir, 'stdir.json')], `${slug}:r${rep}:stdir`);
      run('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(workSpecDir, 'stdir.json'), '--out', workGenDir], `${slug}:r${rep}:compile`);
      const curPort = await findFreePort();
      let demoOut;
      try {
        demoOut = run('npx', ['tsx', 'scripts/demo-run.ts', '--slug', slug, '--spec-dir', workSpecDir, '--generated-dir', workGenDir, '--playground', workPlayDir, '--port', String(curPort), '--offline', '--channel', 'chrome'], `${slug}:r${rep}:demo`, { allowExit1: true, timeout: 480000 });
      } finally {
        const artPath = path.join(workSpecDir, 'proof', 'artifact.json');
        if (fs.existsSync(artPath)) {
          try { killPid(JSON.parse(fs.readFileSync(artPath, 'utf8')).serverPid ?? null); } catch { /* best effort */ }
        }
      }
      const contractPath = path.join(workSpecDir, 'proof', 'contract.json');
      if (!fs.existsSync(contractPath)) throw new Error(`[${slug}:r${rep}:demo] contract.json missing:\n${(demoOut?.stdout ?? '').slice(-1000)}`);
      const summary = summarizeRun(JSON.parse(fs.readFileSync(contractPath, 'utf8')));
      runs.push(summary);
      if (rep === 1) {
        const shotDest = path.join(OUT_DIR, 'shots', slug);
        fs.mkdirSync(shotDest, { recursive: true });
        for (const f of fs.readdirSync(path.join(workSpecDir, 'proof'))) {
          fs.copyFileSync(path.join(workSpecDir, 'proof', f), path.join(shotDest, f));
        }
      }
      console.log(`[stage101] ${slug} demo r${rep}: ${summary.verdict.toUpperCase()} (${summary.pass}/${summary.fail}/${summary.unverified}/${summary.vacuous}) fails=[${summary.fails.join(', ')}]`);
    } finally {
      fs.rmSync(workPlayDir, { recursive: true, force: true });
      fs.rmSync(workGenDir, { recursive: true, force: true });
    }
  }
  const deterministic = runs.length < 2 || (runs[0].verdict === runs[1].verdict && runs[0].pass === runs[1].pass && runs[0].fail === runs[1].fail && JSON.stringify(runs[0].fails) === JSON.stringify(runs[1].fails));
  return { verdict: runs[0].verdict, deterministic, runs };
}

function evaluateExportApp(slug, tracePath, tmpRoot) {
  const appDir = path.join(tmpRoot, `${slug}-app`);
  try {
    run('npx', ['tsx', 'src/compiler/export-app.ts', '--trace', tracePath, '--out', appDir, '--build', '--verify-offline'], `${slug}:export-app`, { allowExit1: true, timeout: 600000 });
    const manifestPath = path.join(appDir, 'export-manifest.json');
    if (!fs.existsSync(manifestPath)) return { ok: false, error: 'export-manifest.json missing' };
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const shotDest = path.join(OUT_DIR, 'shots', slug);
    fs.mkdirSync(shotDest, { recursive: true });
    fs.copyFileSync(manifestPath, path.join(shotDest, 'export-manifest.json'));
    const ov = manifest.offlineVerification;
    const r1 = ov?.run1;
    const summary = {
      ok: Boolean(ov?.ok),
      deterministic: Boolean(ov?.deterministic),
      fontsCaptured: manifest.fonts?.captured ?? 0,
      mediaCopied: manifest.mediaAudit?.copied ?? 0,
      mediaReferenced: manifest.mediaAudit?.referenced ?? 0,
      mediaMissing: manifest.mediaAudit?.missing?.length ?? 0,
      desktop: r1?.desktop ? { broken: r1.desktop.brokenImages.length, bad: r1.desktop.badResponses.length, err: r1.desktop.consoleErrors.length, ext: r1.desktop.blockedExternal.length } : null,
      tablet768: r1?.tablet768 ? { spillRate: r1.tablet768.spillRate, scrollWidth: r1.tablet768.scrollWidth } : null,
      tablet1024: r1?.tablet1024 ? { spillRate: r1.tablet1024.spillRate, scrollWidth: r1.tablet1024.scrollWidth } : null,
      mobile390: r1?.mobile390 ? { spillRate: r1.mobile390.spillRate, scrollWidth: r1.mobile390.scrollWidth } : null,
    };
    console.log(`[stage101] ${slug} export: ok=${summary.ok} det=${summary.deterministic} media=${summary.mediaCopied}/${summary.mediaReferenced}`);
    return summary;
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage101-'));
const results = [];
try {
  for (const target of TARGETS) {
    if (FILTER && !FILTER.has(target.slug)) continue;
    const probeDir = path.join(OUT_DIR, 'traces', target.slug);
    const tracePath = path.join(probeDir, 'trace.json');
    const entry = { slug: target.slug, url: target.url };
    try {
      entry.probe = await probeOrReuse(target, probeDir);
      entry.visualContract = await evaluateVisualContract(target.slug, probeDir, 2, tmpRoot);
      entry.exportApp = evaluateExportApp(target.slug, tracePath, tmpRoot);
    } catch (err) {
      entry.status = 'error';
      entry.error = shortErr(err);
      console.error(`[stage101] ${target.slug} ERROR: ${shortErr(err)}`);
    }
    results.push(entry);
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const proof = {
  stage: 'STAGE101',
  kind: 'post-fix verification (root height floor + bounded discovery) — blind proof STAGE100B tidak diubah',
  generatedAt: new Date().toISOString(),
  baselineHead: 'bba9f7b + STAGE101 fix',
  frozen: { minLift: 0.25, vacuousBaseline: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, scrollWTolerancePx: 2 },
  probeParams: { viewport: '1440x900', args: PROBE_ARGS, timeoutMs: PROBE_TIMEOUT },
  sites: results,
};
fs.writeFileSync(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(`\n[stage101] SUMMARY: ${results.map((s) => `${s.slug}=${s.visualContract ? s.visualContract.verdict.toUpperCase() : 'ERR'}(det=${s.visualContract?.deterministic}, export=${s.exportApp?.ok}) probeSec=${s.probe?.probeDurationSec ?? 'reuse'}`).join('  ')}`);
for (const s of results) {
  const r1 = s.visualContract?.runs?.[0];
  if (r1) {
    const lifts = Object.entries(r1.visuals).map(([k, v]) => `${k.replace('visual:', '')}:${v.status === 'pass' ? '✓' : v.status === 'vacuous' ? '~' : '✗'}${v.lift ?? '-'}`).join(' ');
    console.log(`  - ${s.slug}: [${lifts}]`);
    for (const d of r1.failDetails ?? []) console.log(`      FAIL ${d}`);
  }
}
