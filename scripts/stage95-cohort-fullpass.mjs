#!/usr/bin/env node
/**
 * STAGE95 — Fresh Re-Probe (STAGE88+90+94 sensors) & Full Strict PASS ×2 Proof
 * on the 4 previously non-full-PASS cohort75 sites (lume-land, howvideo,
 * locomotive, pudding-ew) + zero-regression check on the 3 PASS anchors
 * (brittanychiang, overreacted, cuberto).
 *
 * Baseline runs/cohort75/* is NEVER modified.
 * Writes runs/stage95-fresh-cohort/proof.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = process.cwd();
// STAGE112A: dir keluaran & sumber trace dapat dialihkan lewat env agar run
// regresi baru tidak menulis ke dir beku (default = perilaku lama persis).
//   STAGE95_REUSE_PROBE=1 STAGE95_OUT_DIR=runs/stage112a/stage95 \
//   STAGE95_TRACE_DIR=runs/stage95-fresh-cohort/traces node scripts/stage95-cohort-fullpass.mjs
const OUT_DIR = process.env.STAGE95_OUT_DIR
  ? path.resolve(process.env.STAGE95_OUT_DIR)
  : path.join(REPO, 'runs', 'stage95-fresh-cohort');
const TRACE_DIR = process.env.STAGE95_TRACE_DIR
  ? path.resolve(process.env.STAGE95_TRACE_DIR)
  : path.join(OUT_DIR, 'traces');
const FRESH_TARGETS = [
  { slug: 'lume-land', url: 'https://lume.land/' },
  { slug: 'howvideo', url: 'https://howvideo.works/' },
  { slug: 'locomotive', url: 'https://locomotive.ca/en' },
  { slug: 'pudding-ew', url: 'https://pudding.cool/2026/07/essential-words/' },
];
const BASELINE_ANCHORS = ['brittanychiang', 'overreacted', 'cuberto'];
const REUSE_PROBE = process.env.STAGE95_REUSE_PROBE === '1';
const FILTER = process.env.STAGE95_ONLY ? new Set(process.env.STAGE95_ONLY.split(',')) : null;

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

function run(cmd, args, label, { allowExit1 = false, timeout = 480000 } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' },
  });
  if (r.status !== 0 && !(allowExit1 && r.status === 1)) {
    throw new Error(`[${label}] exited ${r.status}:\n${(r.stdout ?? '').slice(-1500)}\n${(r.stderr ?? '').slice(-1500)}`);
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function summarizeRun(contract) {
  const visuals = {};
  for (const c of contract.checks) {
    if (c.name.startsWith('visual:')) {
      const m = /lift=(-?[\d.]+)/.exec(c.detail);
      const sm = /score=([\d.]+)/.exec(c.detail);
      visuals[c.name] = {
        status: c.status,
        score: sm ? Number(sm[1]) : null,
        lift: m ? Number(m[1]) : null,
      };
    }
  }
  const fails = contract.checks.filter((c) => c.status === 'fail').map((c) => c.name);
  const vacuousChecks = contract.checks.filter((c) => c.status === 'vacuous').map((c) => c.name);
  const unverifiedChecks = contract.checks.filter((c) => c.status === 'unverified').map((c) => c.name);
  return {
    verdict: contract.summary.verdict,
    traceConsistent: contract.summary.traceConsistent,
    referenceFaithful: contract.summary.referenceFaithful,
    pass: contract.summary.pass,
    fail: contract.summary.fail,
    unverified: contract.summary.unverified,
    vacuous: contract.summary.vacuous ?? 0,
    fails,
    vacuousChecks,
    unverifiedChecks,
    visuals,
  };
}

async function evaluateSite(slug, srcDir, reps, tmpRoot, saveShots) {
  const runs = [];
  for (let rep = 1; rep <= reps; rep += 1) {
    const workSpecDir = path.join(tmpRoot, `${slug}-r${rep}-spec`);
    const workGenDir = path.join(tmpRoot, `${slug}-r${rep}-gen`);
    const workPlayDir = path.join(tmpRoot, `${slug}-r${rep}-play`);
    fs.mkdirSync(workSpecDir, { recursive: true });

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
      demoOut = run(
        'npx',
        [
          'tsx', 'scripts/demo-run.ts',
          '--slug', slug,
          '--spec-dir', workSpecDir,
          '--generated-dir', workGenDir,
          '--playground', workPlayDir,
          '--port', String(curPort),
          '--offline',
          '--channel', 'chrome',
        ],
        `${slug}:r${rep}:demo`,
        { allowExit1: true },
      );
    } finally {
      const artPath = path.join(workSpecDir, 'proof', 'artifact.json');
      if (fs.existsSync(artPath)) {
        const art = JSON.parse(fs.readFileSync(artPath, 'utf8'));
        killPid(art.serverPid ?? null);
      }
    }

    const contractPath = path.join(workSpecDir, 'proof', 'contract.json');
    if (!fs.existsSync(contractPath)) {
      throw new Error(`[${slug}:r${rep}:demo] contract.json missing:\n${demoOut.stdout.slice(-1200)}\n${demoOut.stderr.slice(-1200)}`);
    }
    const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
    const summary = summarizeRun(contract);
    runs.push(summary);

    if (rep === 1 && saveShots) {
      const shotDest = path.join(OUT_DIR, 'shots', slug);
      fs.mkdirSync(shotDest, { recursive: true });
      for (const f of fs.readdirSync(path.join(workSpecDir, 'proof'))) {
        if (f.endsWith('.png') || f === 'contract.json') {
          fs.copyFileSync(path.join(workSpecDir, 'proof', f), path.join(shotDest, f));
        }
      }
    }

    fs.rmSync(workPlayDir, { recursive: true, force: true });
    fs.rmSync(workGenDir, { recursive: true, force: true });
    console.log(
      `[stage95] ${slug} r${rep}: ${summary.verdict.toUpperCase()} (${summary.pass}/${summary.fail}/${summary.unverified}/${summary.vacuous}) ` +
        `fails=[${summary.fails.join(', ')}] vac=[${summary.vacuousChecks.join(', ')}] unv=[${summary.unverifiedChecks.join(', ')}]`,
    );
  }

  const deterministic =
    runs.length < 2 ||
    (runs[0].verdict === runs[1].verdict &&
      runs[0].pass === runs[1].pass &&
      runs[0].fail === runs[1].fail &&
      runs[0].vacuous === runs[1].vacuous &&
      JSON.stringify(runs[0].fails) === JSON.stringify(runs[1].fails));

  return {
    slug,
    verdict: runs[0].verdict,
    traceConsistent: runs[0].traceConsistent,
    referenceFaithful: runs[0].referenceFaithful,
    deterministic,
    runs,
  };
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage95-'));
const results = [];

try {
  // 1. Fresh probe + ×2 offline contract on the 4 upgraded cohort sites
  for (const target of FRESH_TARGETS) {
    if (FILTER && !FILTER.has(target.slug)) continue;
    const probeDir = path.join(TRACE_DIR, target.slug);
    const tracePath = path.join(probeDir, 'trace.json');
    if (!REUSE_PROBE || !fs.existsSync(tracePath)) {
      fs.rmSync(probeDir, { recursive: true, force: true });
      fs.mkdirSync(probeDir, { recursive: true });
      console.log(`[stage95] probing ${target.slug} (${target.url})...`);
      run(
        'npx',
        [
          'tsx', 'src/probe/run.ts',
          '--url', target.url,
          '--out', probeDir,
          '--viewport', '1440x900',
          '--max-elements', '600',
          '--max-keyframes', '80',
          '--max-text-length', '0',
          '--dense-step', '25',
          '--time-window', '12000',
          '--time-runs', '2',
          '--interaction-discover',
          '--channel', 'chrome',
        ],
        `${target.slug}:probe`,
        { timeout: 720000 },
      );
    }
    const res = await evaluateSite(target.slug, probeDir, 2, tmpRoot, true);
    results.push({ ...res, probeSource: 'fresh-stage94', url: target.url });
  }

  // 2. Baseline regression guard on the 3 existing FULL PASS cohort75 sites
  for (const slug of BASELINE_ANCHORS) {
    if (FILTER && !FILTER.has(slug)) continue;
    const srcDir = path.join(REPO, 'runs', 'cohort75', slug);
    const res = await evaluateSite(slug, srcDir, 2, tmpRoot, false);
    results.push({ ...res, probeSource: 'cohort75-baseline' });
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const fullPassCount = results.filter((r) => r.verdict === 'pass').length;
const zeroFailCount = results.filter((r) => r.traceConsistent === 'pass').length;
const allDeterministic = results.every((r) => r.deterministic);

const proof = {
  stage: 'STAGE95',
  generatedAt: new Date().toISOString(),
  minLiftFrozen: 0.25,
  totalSites: results.length,
  fullPassCount,
  zeroFailCount,
  allDeterministic,
  sites: results,
};
fs.writeFileSync(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(`\n[stage95] SUMMARY: fullPass=${fullPassCount}/${results.length}, zeroFail=${zeroFailCount}/${results.length}, deterministic=${allDeterministic}`);
for (const s of results) {
  const r1 = s.runs[0];
  const lifts = Object.entries(r1.visuals)
    .map(([k, v]) => `${k.replace('visual:', '')}:${v.status === 'pass' ? '✓' : v.status === 'vacuous' ? '○' : '✗'}${v.lift ?? '-'}`)
    .join(' ');
  console.log(`  - ${s.slug.padEnd(16)} (${s.probeSource.padEnd(17)}) verdict=${s.verdict.toUpperCase().padEnd(10)} ${r1.pass}/${r1.fail}/${r1.unverified}/${r1.vacuous} det=${s.deterministic}  [${lifts}]`);
}
