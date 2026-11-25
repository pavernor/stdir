#!/usr/bin/env node
/**
 * STAGE96 — Awwwards-Class Held-Out Visual Scroll Fidelity + Multi-Viewport Export Gate
 *
 * Runs BOTH:
 *   1. Full visual scroll fidelity contract (`scripts/demo-run.ts --offline --channel chrome` ×2)
 *      with IDENTICAL frozen tolerances as cohort75 (MIN_LIFT=0.25, layout, occlusion, media,
 *      offline, runtime errors, reference frames settled).
 *   2. Full standalone production app export (`src/compiler/export-app.ts --build --verify-offline`)
 *      across Desktop 1440, Tablet 1024/768, and Mobile 390 (deterministic ×2).
 *
 * Targets: 4 visual-heavy / Awwwards-class live sites outside cohort75.
 * Writes runs/stage96-awwwards-heldout/proof.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = process.cwd();
// STAGE112A: dir keluaran & sumber trace dapat dialihkan lewat env agar run
// regresi baru tidak menulis ke dir beku (default = perilaku lama persis).
//   STAGE96_REUSE_PROBE=1 STAGE96_OUT_DIR=runs/stage112a/stage96 \
//   STAGE96_TRACE_DIR=runs/stage96-awwwards-heldout/traces node scripts/stage96-awwwards-heldout.mjs
const OUT_DIR = process.env.STAGE96_OUT_DIR
  ? path.resolve(process.env.STAGE96_OUT_DIR)
  : path.join(REPO, 'runs', 'stage96-awwwards-heldout');
const TRACE_DIR = process.env.STAGE96_TRACE_DIR
  ? path.resolve(process.env.STAGE96_TRACE_DIR)
  : path.join(OUT_DIR, 'traces');
const TARGETS = [
  { slug: 'two26', url: 'https://two26.studio/' },
  { slug: 'linear', url: 'https://linear.app/' },
  { slug: 'resend', url: 'https://resend.com/' },
  { slug: '14islands', url: 'https://14islands.com/', fallbacks: ['https://dixonbaxi.com/', 'https://wearecollins.com/'] },
];

const REUSE_PROBE = process.env.STAGE96_REUSE_PROBE === '1';
const FILTER = process.env.STAGE96_ONLY ? new Set(process.env.STAGE96_ONLY.split(',')) : null;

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
    throw new Error(`[${label}] exited ${r.status} (signal=${r.signal}):\n${(r.stdout ?? '').slice(-1500)}\n${(r.stderr ?? '').slice(-1500)}`);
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

async function evaluateVisualContract(slug, srcDir, reps, tmpRoot) {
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
        { allowExit1: true, timeout: 480000 },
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

    if (rep === 1) {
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
      `[stage96] ${slug} demo r${rep}: ${summary.verdict.toUpperCase()} (${summary.pass}/${summary.fail}/${summary.unverified}/${summary.vacuous}) ` +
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
    verdict: runs[0].verdict,
    traceConsistent: runs[0].traceConsistent,
    referenceFaithful: runs[0].referenceFaithful,
    deterministic,
    runs,
  };
}

function evaluateExportApp(slug, tracePath, tmpRoot) {
  const appDir = path.join(tmpRoot, `${slug}-app`);
  try {
    const res = run(
      'npx',
      ['tsx', 'src/compiler/export-app.ts', '--trace', tracePath, '--out', appDir, '--build', '--verify-offline'],
      `${slug}:export-app`,
      { allowExit1: true, timeout: 300000 },
    );
    const manifestPath = path.join(appDir, 'export-manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return { ok: false, error: `export-manifest.json missing: ${res.stderr.slice(-800)}` };
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const ov = manifest.offlineVerification;
    const r1 = ov?.run1;
    const summary = {
      ok: Boolean(ov?.ok),
      deterministic: Boolean(ov?.deterministic),
      fontsCaptured: manifest.fonts?.captured ?? 0,
      mediaCopied: manifest.mediaAudit?.copied ?? 0,
      mediaReferenced: manifest.mediaAudit?.referenced ?? 0,
      mediaMissing: manifest.mediaAudit?.missing?.length ?? 0,
      deadUpstreamSanitized: manifest.deadUpstreamMedia?.length ?? 0,
      desktop: r1?.desktop ? {
        brokenImages: r1.desktop.brokenImages.length,
        badResponses: r1.desktop.badResponses.length,
        consoleErrors: r1.desktop.consoleErrors.length,
        blockedExternal: r1.desktop.blockedExternal.length,
      } : null,
      tablet768: r1?.tablet768 ? {
        spillRate: r1.tablet768.spillRate,
        scrollWidth: r1.tablet768.scrollWidth,
        medianFontPx: r1.tablet768.medianFontPx,
        brokenImages: r1.tablet768.brokenImages.length,
        consoleErrors: r1.tablet768.consoleErrors.length,
      } : null,
      tablet1024: r1?.tablet1024 ? {
        spillRate: r1.tablet1024.spillRate,
        scrollWidth: r1.tablet1024.scrollWidth,
        medianFontPx: r1.tablet1024.medianFontPx,
        brokenImages: r1.tablet1024.brokenImages.length,
        consoleErrors: r1.tablet1024.consoleErrors.length,
      } : null,
      mobile390: r1?.mobile390 ? {
        spillRate: r1.mobile390.spillRate,
        scrollWidth: r1.mobile390.scrollWidth,
        medianFontPx: r1.mobile390.medianFontPx,
        brokenImages: r1.mobile390.brokenImages.length,
        consoleErrors: r1.mobile390.consoleErrors.length,
      } : null,
    };
    console.log(
      `[stage96] ${slug} export: ok=${summary.ok} det=${summary.deterministic} ` +
        `fonts=${summary.fontsCaptured} media=${summary.mediaCopied}/${summary.mediaReferenced} ` +
        `t768=${summary.tablet768 ? `${(summary.tablet768.spillRate * 100).toFixed(1)}%/${summary.tablet768.scrollWidth}` : '-'} ` +
        `t1024=${summary.tablet1024 ? `${(summary.tablet1024.spillRate * 100).toFixed(1)}%/${summary.tablet1024.scrollWidth}` : '-'} ` +
        `m390=${summary.mobile390 ? `${(summary.mobile390.spillRate * 100).toFixed(1)}%/${summary.mobile390.scrollWidth}` : '-'}`,
    );
    return summary;
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage96-'));
const results = [];

try {
  for (const target of TARGETS) {
    if (FILTER && !FILTER.has(target.slug)) continue;
    const probeDir = path.join(TRACE_DIR, target.slug);
    const tracePath = path.join(probeDir, 'trace.json');
    let usedUrl = target.url;

    if (!REUSE_PROBE || !fs.existsSync(tracePath)) {
      const candidates = [target.url, ...(target.fallbacks ?? [])];
      let probed = false;
      let lastErr = null;
      for (const candidateUrl of candidates) {
        fs.rmSync(probeDir, { recursive: true, force: true });
        fs.mkdirSync(probeDir, { recursive: true });
        console.log(`[stage96] probing ${target.slug} (${candidateUrl})...`);
        try {
          run(
            'npx',
            [
              'tsx', 'src/probe/run.ts',
              '--url', candidateUrl,
              '--out', probeDir,
              '--viewport', '1440x900',
              '--max-elements', '600',
              '--max-keyframes', '80',
              '--max-text-length', '0',
              '--dense-step', '25',
              '--time-window', '6000',
              '--time-runs', '2',
              '--interaction-discover',
              '--channel', 'chrome',
            ],
            `${target.slug}:probe`,
            { timeout: 600000 },
          );
          usedUrl = candidateUrl;
          probed = true;
          break;
        } catch (err) {
          lastErr = err;
          console.error(`[stage96] probe failed for ${candidateUrl}: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
        }
      }
      if (!probed) throw lastErr;
    } else {
      try {
        const t = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
        if (t?.metadata?.url) usedUrl = t.metadata.url;
      } catch { /* keep default */ }
    }

    const visualContract = await evaluateVisualContract(target.slug, probeDir, 2, tmpRoot);
    const exportApp = evaluateExportApp(target.slug, tracePath, tmpRoot);
    results.push({
      slug: target.slug,
      url: usedUrl,
      visualContract,
      exportApp,
    });
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const visualFullPass = results.filter((r) => r.visualContract.verdict === 'pass').length;
const visualZeroFail = results.filter((r) => r.visualContract.traceConsistent === 'pass').length;
const exportPass = results.filter((r) => r.exportApp.ok).length;
const allDeterministic = results.every((r) => r.visualContract.deterministic && r.exportApp.deterministic);

const proof = {
  stage: 'STAGE96',
  generatedAt: new Date().toISOString(),
  minLiftFrozen: 0.25,
  totalSites: results.length,
  visualFullPass,
  visualZeroFail,
  exportPass,
  allDeterministic,
  sites: results,
};
fs.writeFileSync(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(
  `\n[stage96] SUMMARY: visualFullPass=${visualFullPass}/${results.length}, visualZeroFail=${visualZeroFail}/${results.length}, ` +
    `exportPass=${exportPass}/${results.length}, deterministic=${allDeterministic}`,
);
for (const s of results) {
  const r1 = s.visualContract.runs[0];
  const lifts = Object.entries(r1.visuals)
    .map(([k, v]) => `${k.replace('visual:', '')}:${v.status === 'pass' ? '✓' : v.status === 'vacuous' ? '~' : '✗'}${v.lift ?? '-'}`)
    .join(' ');
  console.log(
    `  - ${s.slug.padEnd(12)} (${s.url.padEnd(28)}) visual=${s.visualContract.verdict.toUpperCase().padEnd(10)} ` +
      `${r1.pass}/${r1.fail}/${r1.unverified}/${r1.vacuous} det=${s.visualContract.deterministic} ` +
      `export=${s.exportApp.ok ? 'PASS' : 'FAIL'} [${lifts}]`,
  );
}
