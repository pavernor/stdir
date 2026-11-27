#!/usr/bin/env node
/**
 * STAGE114 Wave 3 (Sondaven B2+B4+B5) — runner bukti:
 *   1. re-probe live sondaven ke `runs/stage114/wave3/sondaven/` (profil strict identik RAW),
 *   2. `stdir export` ×2 (app + verify2) dari trace baru,
 *   3. zero-regression ×2 pada stage96 & stage95 dari trace beku (REUSE_PROBE),
 *   4. proof.json: before (RAW 02225c2 + wave1) vs after (wave3), stabilitySeries S5.
 *
 *   node scripts/stage114-wave3-probe.mjs               # penuh
 *   node scripts/stage114-wave3-probe.mjs --no-probe     # export ×2 dari trace yang ada
 *   node scripts/stage114-wave3-probe.mjs --summary-only
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_ROOT = path.join(REPO, 'runs', 'stage114', 'wave3');
const STDIR_BIN = path.join(REPO, 'crates', 'stdir-cli', 'target', 'release', 'stdir');
const URL_SONDAVEN = 'https://sondaven.com/en';
const NO_PROBE = process.argv.includes('--no-probe');
const SUMMARY_ONLY = process.argv.includes('--summary-only');

const STRICT_PROBE_ARGS = [
  '--viewport', '1440x900', '--max-elements', '600', '--max-keyframes', '80',
  '--max-text-length', '0', '--dense-step', '25', '--time-window', '6000',
  '--time-runs', '2', '--interaction-discover',
];

const FROZEN_ROOTS = ['raw-', 'cohort75', 'stage95-', 'stage96-', 'stage112a', 'stage112b', 'stage113']
  .map((name) => path.join(REPO, 'runs', name));

function assertWritableOut(target) {
  const abs = path.resolve(target);
  for (const frozen of FROZEN_ROOTS) {
    if (abs === frozen || abs.startsWith(frozen + path.sep)) {
      throw new Error(`STAGE114 menolak menulis ke direktori beku: ${abs}`);
    }
  }
  return abs;
}

function run(cmd, args, { cwd = REPO, allowNonZero = false, timeout = 3600000 } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' } });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status !== 0 && !allowNonZero) {
    throw new Error(`[${cmd} ${args.slice(0, 4).join(' ')}…] exited ${r.status} (signal=${r.signal}):\n${text.slice(-2500)}`);
  }
  return { status: r.status, text };
}

function parseContractLog(text) {
  const layout = {}; const visual = {}; const reference = {};
  for (const line of text.split('\n')) {
    let m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED|NOT-APPLICABLE): (layout:\S+) \((.*)\)\s*$/.exec(line);
    if (m) { const d = /delta\[x,y,w,h\]=\[([^\]]+)\]/.exec(m[3]); layout[m[2].replace('layout:', '')] = { status: m[1].toLowerCase(), delta: d ? d[1].split(',').map(Number) : null, detail: m[3] }; continue; }
    m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED): (visual:\S+) \((.*)\)\s*$/.exec(line);
    if (m) { const lift = /lift[= ](-?[\d.]+)/.exec(m[3]); const score = /score=([\d.]+)/.exec(m[3]); visual[m[2]] = { status: m[1].toLowerCase(), lift: lift ? Number(lift[1]) : null, score: score ? Number(score[1]) : null, detail: m[3] }; continue; }
    m = /^\[demo\] contract (PASS|FAIL|UNVERIFIED|NOT-APPLICABLE): (reference:\S+ [^(]+?) \((.*)\)\s*$/.exec(line);
    if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] };
    else { m = /^\[demo\] contract (PASS|FAIL|UNVERIFIED|NOT-APPLICABLE): (pin: [^(]+?) \((.*)\)\s*$/.exec(line); if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] }; }
  }
  const verdict = /\[demo\] VERDICT (\w+): (\d+) pass, (\d+) fail, (\d+) unverified(?:, (\d+) vacuous)?/.exec(text);
  const offline = /\[export\] offline : ok=(\w+) det=(\w+)/.exec(text);
  const dur = /(?:PROBE_EXIT=\d+ DURATION_SEC=(\d+)|EXPORT_EXIT=\d+ DURATION_SEC=(\d+))/.exec(text);
  const spill = /desktop\(broken=\d+, badHttp=\d+, err=\d+\)[^)]*?tablet768\(spill=([\d.]+)%/.exec(text) || /Desktop 1440 \| [^|]*\| [^|]*\| [^|]*\| \d+ \| ([\d.]+)%/.exec(text);
  return {
    found: Boolean(verdict), verdict: verdict ? verdict[1].toLowerCase() : null,
    pass: verdict ? Number(verdict[2]) : null, fail: verdict ? Number(verdict[3]) : null,
    unverified: verdict ? Number(verdict[4]) : null, vacuous: verdict ? Number(verdict[5] ?? 0) : 0,
    layout, visual, reference, offline: offline ? { ok: offline[1] === 'true', deterministic: offline[2] === 'true' } : null,
    seconds: dur ? Number(dur[1] ?? dur[2]) : null,
    desktopSpill: spill ? Number(spill[1]) : null,
  };
}

const countKey = (r) => (r.found ? `${r.verdict} ${r.pass}/${r.fail}/${r.unverified}/${r.vacuous}` : '(log tidak lengkap)');

function traceEvidence(tracePath) {
  if (!fs.existsSync(tracePath)) return null;
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  const md = trace.metadata ?? {};
  const canvases = (trace.elements ?? []).filter((e) => e.tag === 'canvas').map((c) => ({
    id: c.id, rect: c.rect, shot: c.shot ?? null, shotCrop: c.shotCrop ?? null,
    frames: (c.canvasFrames ?? []).map((f) => ({ progress: f.progress, path: f.path.split('/').pop(), crop: f.crop ?? null })),
  }));
  return {
    elements: (trace.elements ?? []).length,
    totalScrollHeight: md.totalScrollHeight ?? null,
    workerCanvas: md.workerCanvas ?? null,
    phaseBreakdownMs: md.phaseBreakdownMs ?? null,
    denseAdaptive: md.denseAdaptive ?? null,
    referenceFrames: (md.referenceFrames ?? []).map((f) => ({
      progress: f.progress, stable: f.stable, settleClass: f.settleClass ?? null,
      lastStability: f.lastStability ?? null, threshold: f.threshold ?? null,
      series: f.stabilitySeries ?? null, note: f.note ?? null,
    })),
    canvases,
  };
}

function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const slugDir = assertWritableOut(path.join(OUT_ROOT, 'sondaven'));
  const tracePath = path.join(slugDir, 'trace.json');

  if (!SUMMARY_ONLY && !NO_PROBE) {
    if (!fs.existsSync(tracePath)) {
      console.log(`[stage114-wave3] probing sondaven → ${slugDir}`);
      const started = Date.now();
      const probe = run('npx', ['tsx', 'src/probe/run.ts', '--url', URL_SONDAVEN, '--out', slugDir, ...STRICT_PROBE_ARGS, '--channel', 'chrome'], { timeout: 7200000 });
      fs.writeFileSync(path.join(slugDir, 'probe.log'), `${probe.text}\nPROBE_EXIT=${probe.status} DURATION_SEC=${Math.round((Date.now() - started) / 1000)}\n`);
      process.stdout.write(probe.text.split('\n').filter((l) => l.startsWith('[probe]')).join('\n') + '\n');
    } else {
      console.log(`[stage114-wave3] trace sudah ada: ${tracePath}`);
    }
  }

  const logOf = (name) => (fs.existsSync(path.join(slugDir, name)) ? fs.readFileSync(path.join(slugDir, name), 'utf8') : '');
  let secondsApp = null; let secondsVerify2 = null;
  if (!SUMMARY_ONLY) {
    for (const [name, logName, extra] of [['app', 'export.log', ['--verify-offline']], ['verify2', 'verify2.log', []]]) {
      const outDir = assertWritableOut(path.join(slugDir, name));
      console.log(`[stage114-wave3] export sondaven → ${outDir}`);
      const startedAt = Date.now();
      const res = run(STDIR_BIN, ['export', '--trace', tracePath, '--out', outDir, '--build', ...extra, '--verify-visual', '--portable'], { allowNonZero: true });
      fs.writeFileSync(path.join(slugDir, logName), `${res.text}\nEXPORT_EXIT=${res.status}\nDURATION_SEC=${Math.round((Date.now() - startedAt) / 1000)}\n`);
      if (name === 'app') secondsApp = Math.round((Date.now() - startedAt) / 1000); else secondsVerify2 = secondsApp;
      console.log(res.text.split('\n').filter((l) => /^\[(export|stdir|probe)\] (visual|offline|out|REPORT|media|snapshotDynamicMedia)/.test(l) || /VERDICT|contract (FAIL|UNVERIFIED|VACUOUS)/.test(l)).join('\n'));
    }
  }
  const r1 = parseContractLog(logOf('export.log'));
  const r2 = parseContractLog(logOf('verify2.log'));
  const beforeRaw = parseContractLog(fs.readFileSync(path.join(REPO, 'runs/raw-sondaven/verify2.log'), 'utf8'));
  const beforeWave1 = parseContractLog(fs.readFileSync(path.join(REPO, 'runs/stage114/wave1/sondaven/export.log'), 'utf8'));

  const stops = [...new Set([...Object.keys(beforeRaw.visual), ...Object.keys(r1.visual)])].sort();
  const layoutFails = (run) => Object.entries(run.layout).filter(([, v]) => v.status === 'fail').map(([id, v]) => ({ id, delta: v.delta }));
  const target = {
    slug: 'sondaven', url: URL_SONDAVEN,
    beforeRaw: { verdict: beforeRaw.verdict, pass: beforeRaw.pass, fail: beforeRaw.fail, unverified: beforeRaw.unverified, vacuous: beforeRaw.vacuous, visual: beforeRaw.visual, reference: beforeRaw.reference, layoutFails: layoutFails(beforeRaw), desktopSpill: beforeRaw.desktopSpill },
    beforeWave1: { verdict: beforeWave1.verdict, pass: beforeWave1.pass, fail: beforeWave1.fail, unverified: beforeWave1.unverified, vacuous: beforeWave1.vacuous, visual: beforeWave1.visual, reference: beforeWave1.reference, layoutFails: layoutFails(beforeWave1), desktopSpill: beforeWave1.desktopSpill },
    after: { verdict: r1.verdict, pass: r1.pass, fail: r1.fail, unverified: r1.unverified, vacuous: r1.vacuous, visual: r1.visual, reference: r1.reference, layout: r1.layout, layoutFails: layoutFails(r1), offline: r1.offline, desktopSpill: r1.desktopSpill },
    deterministic: r1.found && r2.found && countKey(r1) === countKey(r2)
      && JSON.stringify(Object.entries(r1.visual).map(([k, v]) => [k, v.status, v.lift])) === JSON.stringify(Object.entries(r2.visual).map(([k, v]) => [k, v.status, v.lift]))
      && JSON.stringify(Object.entries(r1.reference).map(([k, v]) => [k, v.status])) === JSON.stringify(Object.entries(r2.reference).map(([k, v]) => [k, v.status])),
    stops: stops.map((name) => ({
      stop: name,
      raw: beforeRaw.visual[name] ? { status: beforeRaw.visual[name].status, score: beforeRaw.visual[name].score, lift: beforeRaw.visual[name].lift } : null,
      wave1: beforeWave1.visual[name] ? { status: beforeWave1.visual[name].status, score: beforeWave1.visual[name].score, lift: beforeWave1.visual[name].lift } : null,
      wave3: r1.visual[name] ? { status: r1.visual[name].status, score: r1.visual[name].score, lift: r1.visual[name].lift, detail: r1.visual[name].detail } : null,
    })),
    contracts: [...new Set([...Object.keys(beforeRaw.reference), ...Object.keys(r1.reference)])].sort()
      .map((name) => ({ name, raw: beforeRaw.reference[name]?.status ?? '-', wave3: r1.reference[name]?.status ?? '-', detail: r1.reference[name]?.detail ?? '' })),
    probeLog: logOf('probe.log').split('\n').filter((l) => l.startsWith('[probe]')).slice(0, 40),
    trace: traceEvidence(tracePath),
    seconds: { app: secondsApp, verify2: secondsVerify2 },
  };

  console.log(`\n[stage114-wave3] sondaven`);
  console.log(`  verdict: RAW ${beforeRaw.verdict} ${beforeRaw.pass}/${beforeRaw.fail}/${beforeRaw.unverified}/${beforeRaw.vacuous} → wave1 ${beforeWave1.verdict} ${beforeWave1.pass}/${beforeWave1.fail}/${beforeWave1.unverified}/${beforeWave1.vacuous} → wave3 ${r1.verdict} ${r1.pass}/${r1.fail}/${r1.unverified}/${r1.vacuous} (det=${target.deterministic})`);
  console.log(`  desktop spill: RAW ${beforeRaw.desktopSpill}% → wave3 ${r1.desktopSpill}%`);
  for (const s of target.stops) {
    const fmt = (v) => (v ? `${v.status.toUpperCase().padEnd(9)} score=${v.score ?? '-'} lift=${v.lift ?? '-'}` : '-').padEnd(46);
    console.log(`  ${s.stop.padEnd(12)} RAW ${fmt(s.raw)} wave1 ${fmt(s.wave1)} wave3 ${fmt(s.wave3)}`);
  }
  for (const c of target.contracts) {
    if (c.raw === c.wave3 && c.wave3 === 'pass') continue;
    console.log(`  ${c.name.padEnd(36)} RAW ${String(c.raw).toUpperCase().padEnd(12)} → wave3 ${String(c.wave3).toUpperCase().padEnd(12)} ${c.detail.slice(0, 150)}`);
  }
  const fails1 = layoutFails(beforeWave1).map((f) => f.id);
  const fails3 = layoutFails(r1).map((f) => f.id);
  console.log(`  layout fails: wave1 [${fails1.join(', ')}] → wave3 [${fails3.join(', ') || 'none'}]`);
  const rf025 = target.trace?.referenceFrames?.find((f) => Math.abs(f.progress - 0.25) < 1e-6);
  if (rf025) console.log(`  S5 @0.25: settleClass=${rf025.settleClass} stable=${rf025.stable} last=${rf025.lastStability} series=${JSON.stringify(rf025.series)}`);

  const regression = {};
  if (!SUMMARY_ONLY) {
    for (const [script, env, label] of [
      ['scripts/stage96-awwwards-heldout.mjs', { STAGE96_REUSE_PROBE: '1', STAGE96_OUT_DIR: path.join(OUT_ROOT, 'stage96'), STAGE96_TRACE_DIR: path.join(REPO, 'runs/stage96-awwwards-heldout/traces') }, 'stage96'],
      ['scripts/stage95-cohort-fullpass.mjs', { STAGE95_REUSE_PROBE: '1', STAGE95_OUT_DIR: path.join(OUT_ROOT, 'stage95'), STAGE95_TRACE_DIR: path.join(REPO, 'runs/stage95-fresh-cohort/traces') }, 'stage95'],
    ]) {
      const logPath = path.join(OUT_ROOT, `${label}.log`);
      console.log(`[stage114-wave3] zero-regression ${label}...`);
      const res = spawnSync('node', [path.join(REPO, script)], {
        cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 3600000,
        env: { ...process.env, ...env, NODE_OPTIONS: '--max-old-space-size=8192' },
      });
      fs.writeFileSync(logPath, `${res.stdout ?? ''}${res.stderr ?? ''}\nEXIT=${res.status}\n`);
      const proofPath = path.join(OUT_ROOT, label, 'proof.json');
      const proof = fs.existsSync(proofPath) ? JSON.parse(fs.readFileSync(proofPath, 'utf8')) : null;
      regression[label] = {
        exit: res.status,
        summary: proof ? { totalSites: proof.totalSites, fullPass: proof.visualFullPass ?? proof.fullPassCount ?? null, zeroFail: proof.visualZeroFail ?? proof.zeroFailCount ?? null, exportPass: proof.exportPass ?? null, allDeterministic: proof.allDeterministic ?? null } : null,
        sites: proof?.sites?.map((s) => ({ slug: s.slug, verdict: s.visualContract?.verdict ?? s.verdict, pass: s.visualContract?.runs?.[0]?.pass ?? s.runs?.[0]?.pass, fail: s.visualContract?.runs?.[0]?.fail ?? s.runs?.[0]?.fail, vacuous: s.visualContract?.runs?.[0]?.vacuous ?? s.runs?.[0]?.vacuous, deterministic: s.visualContract?.deterministic ?? s.deterministic })) ?? [],
      };
      for (const s of regression[label].sites ?? []) console.log(`  ${label} ${s.slug.padEnd(14)} ${String(s.verdict).padEnd(5)} ${s.pass}/${s.fail}/${s.vacuous ?? 0} det=${s.deterministic}`);
    }
  }

  const proofPath = assertWritableOut(path.join(OUT_ROOT, 'proof.json'));
  const proof = {
    stage: 'STAGE114 — Wave 3 (Sondaven B2+B4+B5): stop menaik + dekimasi pelindung plateau, kanvas tinggi terpotong presisi + pre-check, budget & telemetri probe',
    generatedAt: new Date().toISOString(),
    baselineHead: '31eebd0 (wave2, CI 45906827964 success)',
    frozenThresholds: { MIN_LIFT: 0.25, VACUOUS_BASELINE: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, frameByteGate: 512, layoutTolerancePx: 2, pinParityTolerancePx: 3 },
    siteHardcoding: false,
    target,
    regression,
  };
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  console.log(`[stage114-wave3] proof → ${path.relative(REPO, proofPath)}`);
}

main();
