#!/usr/bin/env node
/**
 * STAGE89 — End-to-end offline cohort75 verification & determinism proof.
 * Rebuilds ST-DIR + React + Vite preview cleanly from each cohort75 trace.json
 * inside isolated temp workspaces (never mutating baseline runs/cohort75/*),
 * runs scripts/demo-run.ts --offline ×2 per site, kills preview servers cleanly,
 * and writes runs/stage89-cohort/proof.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, 'runs', 'stage89-cohort');
const SITES = [
  'brittanychiang',
  'overreacted',
  'lume-land',
  'locomotive',
  'cuberto',
  'howvideo',
  'pudding-ew',
];
const RUNS_PER_SITE = Number.parseInt(process.env.STAGE89_RUNS ?? '2', 10);
const BASE_PORT = 5410;

function run(cmd, args, label, { allowExit1 = false } = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && !(allowExit1 && r.status === 1)) {
    throw new Error(`[${label}] exited ${r.status}:\n${(r.stdout ?? '').slice(-1200)}\n${(r.stderr ?? '').slice(-1200)}`);
  }
  return r.stdout ?? '';
}

function killPid(pid) {
  if (!pid || !Number.isFinite(pid)) return;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* already dead */
    }
  }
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
  return {
    verdict: contract.summary.verdict,
    traceConsistent: contract.summary.traceConsistent,
    referenceFaithful: contract.summary.referenceFaithful,
    pass: contract.summary.pass,
    fail: contract.summary.fail,
    unverified: contract.summary.unverified,
    vacuous: contract.summary.vacuous ?? 0,
    fails,
    visuals,
  };
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage89-'));
const results = [];
let port = BASE_PORT;

try {
  for (const slug of SITES) {
    const srcDir = path.join(REPO, 'runs', 'cohort75', slug);
    const runs = [];
    for (let rep = 1; rep <= RUNS_PER_SITE; rep += 1) {
      const workSpecDir = path.join(tmpRoot, `${slug}-r${rep}-spec`);
      const workGenDir = path.join(tmpRoot, `${slug}-r${rep}-gen`);
      const workPlayDir = path.join(tmpRoot, `${slug}-r${rep}-play`);
      fs.mkdirSync(workSpecDir, { recursive: true });

      fs.copyFileSync(path.join(srcDir, 'trace.json'), path.join(workSpecDir, 'trace.json'));
      for (const extra of ['discovery.json']) {
        const p = path.join(srcDir, extra);
        if (fs.existsSync(p)) fs.copyFileSync(p, path.join(workSpecDir, extra));
      }
      for (const dirName of ['assets', 'screenshots']) {
        const p = path.join(srcDir, dirName);
        if (fs.existsSync(p)) fs.symlinkSync(p, path.join(workSpecDir, dirName), 'dir');
      }

      // 1. Build ST-DIR freshly from trace.json
      run('npx', ['tsx', 'src/dsl/run.ts', '--trace', path.join(workSpecDir, 'trace.json'), '--out', path.join(workSpecDir, 'stdir.json')], `${slug}:r${rep}:stdir`);

      // 2. Compile React + media bundle
      run('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(workSpecDir, 'stdir.json'), '--out', workGenDir], `${slug}:r${rep}:compile`);

      // 3. Run demo-run --offline
      const curPort = port++;
      let artifactPid = null;
      try {
        run(
          'npx',
          [
            'tsx',
            'scripts/demo-run.ts',
            '--slug',
            slug,
            '--spec-dir',
            workSpecDir,
            '--generated-dir',
            workGenDir,
            '--playground',
            workPlayDir,
            '--port',
            String(curPort),
            '--offline',
            '--channel',
            'chrome',
          ],
          `${slug}:r${rep}:demo`,
          { allowExit1: true },
        );
      } finally {
        const artPath = path.join(workSpecDir, 'proof', 'artifact.json');
        if (fs.existsSync(artPath)) {
          const art = JSON.parse(fs.readFileSync(artPath, 'utf8'));
          artifactPid = art.serverPid ?? null;
          killPid(artifactPid);
        }
      }

      const contract = JSON.parse(fs.readFileSync(path.join(workSpecDir, 'proof', 'contract.json'), 'utf8'));
      const summary = summarizeRun(contract);
      runs.push(summary);

      // Save run-1 screenshots for visual inspection on newly fixed / key sites
      if (rep === 1) {
        const shotDest = path.join(OUT_DIR, 'shots', slug);
        fs.mkdirSync(shotDest, { recursive: true });
        for (const f of fs.readdirSync(path.join(workSpecDir, 'proof'))) {
          if (f.endsWith('.png') || f === 'contract.json') {
            fs.copyFileSync(path.join(workSpecDir, 'proof', f), path.join(shotDest, f));
          }
        }
      }

      // Clean playground right away to keep /tmp lean
      fs.rmSync(workPlayDir, { recursive: true, force: true });
      fs.rmSync(workGenDir, { recursive: true, force: true });
      console.log(`[stage89] ${slug} r${rep}: ${summary.verdict.toUpperCase()} (${summary.pass}/${summary.fail}/${summary.unverified}/${summary.vacuous}) fails=[${summary.fails.join(', ')}]`);
    }

    const deterministic =
      runs.length < 2 ||
      (runs[0].verdict === runs[1].verdict &&
        runs[0].pass === runs[1].pass &&
        runs[0].fail === runs[1].fail &&
        JSON.stringify(runs[0].fails) === JSON.stringify(runs[1].fails));
    results.push({
      slug,
      verdict: runs[0].verdict,
      traceConsistent: runs[0].traceConsistent,
      referenceFaithful: runs[0].referenceFaithful,
      deterministic,
      runs,
    });
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const fullPassCount = results.filter((r) => r.verdict === 'pass').length;
const zeroFailCount = results.filter((r) => r.traceConsistent === 'pass').length;
const allDeterministic = results.every((r) => r.deterministic);
const proof = {
  stage: 'STAGE89',
  generatedAt: new Date().toISOString(),
  minLiftFrozen: 0.25,
  targetZeroFailCount: 5,
  totalSites: SITES.length,
  fullPassCount,
  zeroFailCount,
  zeroFailRate: Number((zeroFailCount / SITES.length).toFixed(4)),
  allDeterministic,
  meetsTarget: zeroFailCount >= 5 && fullPassCount >= 3 && allDeterministic,
  sites: results,
};
fs.writeFileSync(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(`\n[stage89] SUMMARY: zeroFail(traceConsistent=PASS)=${zeroFailCount}/${SITES.length} (${(proof.zeroFailRate * 100).toFixed(1)}%), fullPass=${fullPassCount}/${SITES.length}, deterministic=${allDeterministic}, meetsTarget=${proof.meetsTarget}`);
for (const s of results) {
  const r1 = s.runs[0];
  const lifts = Object.entries(r1.visuals)
    .map(([k, v]) => `${k.replace('visual:', '')}:${v.status === 'pass' ? '✓' : v.status === 'vacuous' ? '○' : '✗'}${v.lift ?? '-'}`)
    .join(' ');
  console.log(`  - ${s.slug.padEnd(16)} verdict=${s.verdict.toUpperCase().padEnd(10)} trace=${s.traceConsistent.toUpperCase().padEnd(4)} ${r1.pass}/${r1.fail}/${r1.unverified}/${r1.vacuous} det=${s.deterministic}  [${lifts}]`);
}
if (!proof.meetsTarget) process.exitCode = 1;
