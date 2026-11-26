#!/usr/bin/env node
/**
 * STAGE114 Wave 2 (STAGE114A probe) — runner bukti:
 *   1. re-probe live floema ke `runs/stage114/wave2/floema/` (profil strict identik RAW),
 *   2. `stdir export` ×2 (app + verify2) dari trace baru,
 *   3. zero-regression ×2 pada stage96 & stage95 dari trace beku (REUSE_PROBE),
 *   4. proof.json berisi before (RAW 02225c2 + wave1) vs after (wave2).
 *
 *   node scripts/stage114-wave2-probe.mjs                 # penuh
 *   node scripts/stage114-wave2-probe.mjs --no-probe       # hanya export ×2 dari trace yang ada
 *   node scripts/stage114-wave2-probe.mjs --summary-only
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_ROOT = path.join(REPO, 'runs', 'stage114', 'wave2');
const STDIR_BIN = path.join(REPO, 'crates', 'stdir-cli', 'target', 'release', 'stdir');
const URL_FLOEMA = 'https://floema.com/en';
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
    if (m) { const d = /delta\[x,y,w,h\]=\[([^\]]+)\]/.exec(m[3]); layout[m[2].replace('layout:', '')] = { status: m[1].toLowerCase(), delta: d ? d[1].split(',').map(Number) : null }; continue; }
    m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED): (visual:\S+) \((.*)\)\s*$/.exec(line);
    if (m) { const lift = /lift[= ](-?[\d.]+)/.exec(m[3]); const score = /score=([\d.]+)/.exec(m[3]); visual[m[2]] = { status: m[1].toLowerCase(), lift: lift ? Number(lift[1]) : null, score: score ? Number(score[1]) : null, detail: m[3] }; continue; }
    m = /^\[demo\] contract (PASS|FAIL|UNVERIFIED|NOT-APPLICABLE): (reference:\S+ [^(]+?) \((.*)\)\s*$/.exec(line);
    if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] };
    else { m = /^\[demo\] contract (PASS|FAIL|UNVERIFIED|NOT-APPLICABLE): (pin: [^(]+?) \((.*)\)\s*$/.exec(line); if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] }; }
  }
  const verdict = /\[demo\] VERDICT (\w+): (\d+) pass, (\d+) fail, (\d+) unverified(?:, (\d+) vacuous)?/.exec(text);
  const offline = /\[export\] offline : ok=(\w+) det=(\w+)/.exec(text);
  const dur = /(?:PROBE_EXIT=\d+ DURATION_SEC=(\d+)|EXPORT_EXIT=\d+ DURATION_SEC=(\d+))/.exec(text);
  return {
    found: Boolean(verdict), verdict: verdict ? verdict[1].toLowerCase() : null,
    pass: verdict ? Number(verdict[2]) : null, fail: verdict ? Number(verdict[3]) : null,
    unverified: verdict ? Number(verdict[4]) : null, vacuous: verdict ? Number(verdict[5] ?? 0) : 0,
    layout, visual, reference, offline: offline ? { ok: offline[1] === 'true', deterministic: offline[2] === 'true' } : null,
    seconds: dur ? Number(dur[1] ?? dur[2]) : null,
  };
}

const countKey = (r) => (r.found ? `${r.verdict} ${r.pass}/${r.fail}/${r.unverified}/${r.vacuous}` : '(log tidak lengkap)');

function traceEvidence(tracePath) {
  if (!fs.existsSync(tracePath)) return null;
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  const md = trace.metadata ?? {};
  return {
    elements: (trace.elements ?? []).length,
    totalScrollHeight: md.totalScrollHeight ?? null,
    workerCanvas: md.workerCanvas ?? null,
    referenceFrames: (md.referenceFrames ?? []).map((f) => ({
      progress: f.progress, stable: f.stable, settleClass: f.settleClass ?? null,
      lastStability: f.lastStability ?? null, threshold: f.threshold ?? null,
      seriesLen: f.stabilitySeries?.length ?? null,
      seriesTail: f.stabilitySeries?.slice(-5) ?? null, note: f.note ?? null,
    })),
  };
}

function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const slugDir = assertWritableOut(path.join(OUT_ROOT, 'floema'));
  const tracePath = path.join(slugDir, 'trace.json');

  if (!SUMMARY_ONLY && !NO_PROBE) {
    if (!fs.existsSync(tracePath)) {
      console.log(`[stage114-wave2] probing floema → ${slugDir}`);
      const started = Date.now();
      const probe = run('npx', ['tsx', 'src/probe/run.ts', '--url', URL_FLOEMA, '--out', slugDir, ...STRICT_PROBE_ARGS, '--channel', 'chrome'], { timeout: 5400000 });
      fs.writeFileSync(path.join(slugDir, 'probe.log'), `${probe.text}\nPROBE_EXIT=${probe.status} DURATION_SEC=${Math.round((Date.now() - started) / 1000)}\n`);
      process.stdout.write(probe.text.split('\n').filter((l) => l.startsWith('[probe]')).join('\n') + '\n');
    } else {
      console.log(`[stage114-wave2] trace sudah ada, --no-probe tidak aktif → tetap pakai trace yang ada: ${tracePath}`);
    }
  }

  const logOf = (name) => (fs.existsSync(path.join(slugDir, name)) ? fs.readFileSync(path.join(slugDir, name), 'utf8') : '');
  const run1 = parseContractLog(logOf('export.log'));
  const run2 = parseContractLog(logOf('verify2.log'));
  let secondsApp = null; let secondsVerify2 = null;
  if (!SUMMARY_ONLY) {
    for (const [name, logName, extra] of [['app', 'export.log', ['--verify-offline']], ['verify2', 'verify2.log', []]]) {
      const outDir = assertWritableOut(path.join(slugDir, name));
      console.log(`[stage114-wave2] export floema → ${outDir}`);
      const startedAt = Date.now();
      const res = run(STDIR_BIN, ['export', '--trace', tracePath, '--out', outDir, '--build', ...extra, '--verify-visual', '--portable'], { allowNonZero: true });
      fs.writeFileSync(path.join(slugDir, logName), `${res.text}\nEXPORT_EXIT=${res.status}\nDURATION_SEC=${Math.round((Date.now() - startedAt) / 1000)}\n`);
      if (name === 'app') secondsApp = Math.round((Date.now() - startedAt) / 1000); else secondsVerify2 = secondsApp;
      console.log(res.text.split('\n').filter((l) => /^\[(export|stdir|probe)\] (visual|offline|out|REPORT|media|worker-canvas)/.test(l) || /VERDICT|contract (FAIL|UNVERIFIED|VACUOUS)/.test(l)).join('\n'));
    }
  }
  const r1 = parseContractLog(logOf('export.log'));
  const r2 = parseContractLog(logOf('verify2.log'));

  // BEFORE: RAW 02225c2 (runs/raw-floema/verify2.log) dan wave1 (runs/stage114/wave1/floema/export.log).
  const beforeRaw = parseContractLog(fs.readFileSync(path.join(REPO, 'runs/raw-floema/verify2.log'), 'utf8'));
  const beforeWave1 = parseContractLog(fs.readFileSync(path.join(REPO, 'runs/stage114/wave1/floema/export.log'), 'utf8'));

  const stops = [...new Set([...Object.keys(beforeRaw.visual), ...Object.keys(r1.visual)])].sort();
  const target = {
    slug: 'floema', url: URL_FLOEMA,
    beforeRaw: { verdict: beforeRaw.verdict, pass: beforeRaw.pass, fail: beforeRaw.fail, unverified: beforeRaw.unverified, vacuous: beforeRaw.vacuous, visual: beforeRaw.visual, reference: beforeRaw.reference },
    beforeWave1: { verdict: beforeWave1.verdict, pass: beforeWave1.pass, fail: beforeWave1.fail, unverified: beforeWave1.unverified, vacuous: beforeWave1.vacuous, visual: beforeWave1.visual, reference: beforeWave1.reference },
    after: { verdict: r1.verdict, pass: r1.pass, fail: r1.fail, unverified: r1.unverified, vacuous: r1.vacuous, visual: r1.visual, reference: r1.reference, offline: r1.offline },
    deterministic: r1.found && r2.found && countKey(r1) === countKey(r2)
      && JSON.stringify(Object.entries(r1.visual).map(([k, v]) => [k, v.status, v.lift])) === JSON.stringify(Object.entries(r2.visual).map(([k, v]) => [k, v.status, v.lift]))
      && JSON.stringify(Object.entries(r1.reference).map(([k, v]) => [k, v.status])) === JSON.stringify(Object.entries(r2.reference).map(([k, v]) => [k, v.status])),
    stops: stops.map((name) => ({
      stop: name,
      raw: beforeRaw.visual[name] ? { status: beforeRaw.visual[name].status, score: beforeRaw.visual[name].score, lift: beforeRaw.visual[name].lift } : null,
      wave1: beforeWave1.visual[name] ? { status: beforeWave1.visual[name].status, score: beforeWave1.visual[name].score, lift: beforeWave1.visual[name].lift } : null,
      wave2: r1.visual[name] ? { status: r1.visual[name].status, score: r1.visual[name].score, lift: r1.visual[name].lift, detail: r1.visual[name].detail } : null,
    })),
    contracts: [...new Set([...Object.keys(beforeRaw.reference), ...Object.keys(r1.reference)])].sort()
      .map((name) => ({ name, raw: beforeRaw.reference[name]?.status ?? '-', wave2: r1.reference[name]?.status ?? '-', detail: r1.reference[name]?.detail ?? '' })),
    probeLog: logOf('probe.log').split('\n').filter((l) => l.startsWith('[probe]')).slice(0, 30),
    trace: traceEvidence(tracePath),
    seconds: { app: secondsApp, verify2: secondsVerify2 },
  };

  console.log(`\n[stage114-wave2] floema`);
  console.log(`  verdict: RAW ${beforeRaw.verdict} ${beforeRaw.pass}/${beforeRaw.fail}/${beforeRaw.unverified}/${beforeRaw.vacuous} → wave1 ${beforeWave1.verdict} ${beforeWave1.pass}/${beforeWave1.fail}/${beforeWave1.unverified}/${beforeWave1.vacuous} → wave2 ${r1.verdict} ${r1.pass}/${r1.fail}/${r1.unverified}/${r1.vacuous} (det=${target.deterministic})`);
  for (const s of target.stops) {
    const fmt = (v) => (v ? `${v.status.toUpperCase().padEnd(9)} score=${v.score ?? '-'} lift=${v.lift ?? '-'}` : '-').padEnd(46);
    console.log(`  ${s.stop.padEnd(12)} RAW ${fmt(s.raw)} wave1 ${fmt(s.wave1)} wave2 ${fmt(s.wave2)}`);
  }
  for (const c of target.contracts) {
    if (c.raw === c.wave2 && c.wave2 === 'pass') continue;
    console.log(`  ${c.name.padEnd(36)} RAW ${String(c.raw).toUpperCase().padEnd(12)} → wave2 ${String(c.wave2).toUpperCase().padEnd(12)} ${c.detail.slice(0, 160)}`);
  }

  // Zero-regression ×2 via runner stage96/stage95 dengan REUSE_PROBE (trace beku, tanpa probe baru).
  const regression = {};
  if (!SUMMARY_ONLY) {
    for (const [script, env, label] of [
      ['scripts/stage96-awwwards-heldout.mjs', { STAGE96_REUSE_PROBE: '1', STAGE96_OUT_DIR: path.join(OUT_ROOT, 'stage96'), STAGE96_TRACE_DIR: path.join(REPO, 'runs/stage96-awwwards-heldout/traces') }, 'stage96'],
      ['scripts/stage95-cohort-fullpass.mjs', { STAGE95_REUSE_PROBE: '1', STAGE95_OUT_DIR: path.join(OUT_ROOT, 'stage95'), STAGE95_TRACE_DIR: path.join(REPO, 'runs/stage95-fresh-cohort/traces') }, 'stage95'],
    ]) {
      const logPath = path.join(OUT_ROOT, `${label}.log`);
      console.log(`[stage114-wave2] zero-regression ${label}...`);
      const res = spawnSync('node', [path.join(REPO, script)], {
        cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 3600000,
        env: { ...process.env, ...env, NODE_OPTIONS: '--max-old-space-size=8192' },
      });
      fs.writeFileSync(logPath, `${res.stdout ?? ''}${res.stderr ?? ''}\nEXIT=${res.status}\n`);
      const proofPath = path.join(OUT_ROOT, label, 'proof.json');
      const proof = fs.existsSync(proofPath) ? JSON.parse(fs.readFileSync(proofPath, 'utf8')) : null;
      regression[label] = {
        exit: res.status,
        summary: proof ? {
          totalSites: proof.totalSites,
          fullPass: proof.visualFullPass ?? proof.fullPassCount ?? null,
          zeroFail: proof.visualZeroFail ?? proof.zeroFailCount ?? null,
          exportPass: proof.exportPass ?? null,
          allDeterministic: proof.allDeterministic ?? null,
        } : null,
        sites: proof?.sites?.map((s) => ({
          slug: s.slug, verdict: s.visualContract?.verdict ?? s.verdict,
          pass: s.visualContract?.runs?.[0]?.pass ?? s.runs?.[0]?.pass,
          fail: s.visualContract?.runs?.[0]?.fail ?? s.runs?.[0]?.fail,
          vacuous: s.visualContract?.runs?.[0]?.vacuous ?? s.runs?.[0]?.vacuous,
          deterministic: s.visualContract?.deterministic ?? s.deterministic,
        })) ?? [],
      };
      const sites = regression[label].sites ?? [];
      for (const s of sites) console.log(`  ${label} ${s.slug.padEnd(14)} ${String(s.verdict).padEnd(5)} ${s.pass}/${s.fail}/${s.vacuous ?? 0} det=${s.deterministic}`);
    }
  } else {
    for (const label of ['stage96', 'stage95']) {
      const proofPath = path.join(OUT_ROOT, label, 'proof.json');
      if (fs.existsSync(proofPath)) {
        const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
        regression[label] = {
          summary: { totalSites: proof.totalSites, fullPass: proof.visualFullPass ?? proof.fullPassCount ?? null, zeroFail: proof.visualZeroFail ?? proof.zeroFailCount ?? null, exportPass: proof.exportPass ?? null, allDeterministic: proof.allDeterministic ?? null },
          sites: proof.sites?.map((s) => ({ slug: s.slug, verdict: s.visualContract?.verdict ?? s.verdict, pass: s.visualContract?.runs?.[0]?.pass ?? s.runs?.[0]?.pass, fail: s.visualContract?.runs?.[0]?.fail ?? s.runs?.[0]?.fail, vacuous: s.visualContract?.runs?.[0]?.vacuous ?? s.runs?.[0]?.vacuous, deterministic: s.visualContract?.deterministic ?? s.deterministic })) ?? [],
        };
      }
    }
  }

  const proofPath = assertWritableOut(path.join(OUT_ROOT, 'proof.json'));
  const proof = {
    stage: 'STAGE114 — Wave 2 (STAGE114A probe): worker-canvas fallback jujur, A2 shot basis protokol frame, A4 opacity lengan bersih, persistensi stabilitySeries',
    generatedAt: new Date().toISOString(),
    baselineHead: '5f3bedf (wave1, CI 45896453037 success)',
    workerSyncExperiment: {
      conclusion: 'Tidak bisa disinkronkan generik lintas-lengan: loop render jalan di 3 Web Worker module (Images.worker/Shadows.worker) via rAF 120/dtk + 8.500 draw/dtk; wrapper Worker (classic importScripts & module dynamic-import) mengubah/mematikan loop; freeze bridge menghentikan (0.00%) tapi pumpUntil(3000)+freeze antar-muat TIDAK identik (pixDelta 6.6–8.4%); freezeAt real-time lebih baik (2.19%) tapi tetap tidak deterministik.',
      evidence: 'uji singkat di /tmp (worker-sync-test.ts, worker-loop-isolate.ts, worker-spy.ts, worker-module-test.ts, worker-freezeat-test.ts); ringkasan di docs/STAGE114_WAVE2_PROBE.md',
      decision: 'fallback (b): deteksi OffscreenCanvas+Worker via init-script → stop tak stabil diklasifikasikan worker-canvas (vacuous jujur), ambang 0.995 tidak diubah, tanpa Worker.terminate() sepihak',
    },
    frozenThresholds: { MIN_LIFT: 0.25, VACUOUS_BASELINE: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, frameByteGate: 512 },
    siteHardcoding: false,
    target,
    regression,
  };
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  console.log(`[stage114-wave2] proof → ${path.relative(REPO, proofPath)}`);
}

main();
