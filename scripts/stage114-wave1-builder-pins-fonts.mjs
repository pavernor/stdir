#!/usr/bin/env node
/**
 * STAGE114 — Gelombang 1: bukti sisi BUILDER/GENERATOR tanpa re-probe.
 *
 * Perbaikan yang dibuktikan (semua generik, tanpa hardcode situs, ambang beku utuh):
 *   A1  coalescing STAGE104 hanya untuk media yang ekuivalen per sampel (tumpukan
 *       reveal clip-path tidak disembunyikan)               — build-stdir.ts
 *   B1  sticky natif dari bukti CSS + fase kunci terverifikasi; keturunan bukan pin;
 *       residual `lm` artefak skala dibuang; pin di dalam lapisan transform →
 *       `pinType: 'transform'`                                 — build-stdir.ts, gsap-builder.ts
 *   B3  `familiesMatch` hanya untuk kualifikasi gaya/bobot/format generik; identik
 *       ternormalisasi menang                                  — font-family.ts
 *   S2  track elemen terkunci-viewport mengikuti kotak settle pada stop referensi — build-stdir.ts
 *
 * Jalur yang direplikasi = jalur RAW: `stdir export --trace <trace> --out <dir>
 * --build --verify-offline --verify-visual --portable` (app) dan tanpa `--verify-offline`
 * (verify2, determinisme ×2). Angka BEFORE dibaca dari `runs/raw-<slug>/verify2.log`
 * (read-only). Trace beku TIDAK pernah ditulis.
 *
 *   node scripts/stage114-wave1-builder-pins-fonts.mjs               # export ×2 + spot-check + proof.json
 *   node scripts/stage114-wave1-builder-pins-fonts.mjs --summary-only
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_ROOT = path.join(REPO, 'runs', 'stage114', 'wave1');
const STDIR_BIN = path.join(REPO, 'crates', 'stdir-cli', 'target', 'release', 'stdir');
const SUMMARY_ONLY = process.argv.includes('--summary-only');
const ONLY = process.argv.find((arg) => arg.startsWith('--only='))?.slice('--only='.length);

const TARGETS = [
  { slug: 'floema', traceDir: path.join(REPO, 'runs', 'raw-floema'), beforeLog: path.join(REPO, 'runs', 'raw-floema', 'verify2.log') },
  { slug: 'sondaven', traceDir: path.join(REPO, 'runs', 'raw-sondaven'), beforeLog: path.join(REPO, 'runs', 'raw-sondaven', 'verify2.log') },
];
/** Anchor PASS kohort (harus tetap 164/0/0/0 dan 34/0/0/0 — pola STAGE112B/113). */
const SPOT_CHECKS = [
  { slug: 'garonzi1925', traceDir: path.join(REPO, 'runs', 'stage112b', 'garonzi1925'), expect: '164/0/0/0' },
  { slug: 'polpharmabiologics', traceDir: path.join(REPO, 'runs', 'stage112b', 'polpharmabiologics'), expect: '34/0/0/0' },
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
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' },
  });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status !== 0 && !allowNonZero) {
    throw new Error(`[${cmd} ${args.slice(0, 4).join(' ')}…] exited ${r.status} (signal=${r.signal}):\n${text.slice(-2500)}`);
  }
  return { status: r.status, text, seconds: Math.round((r.end ?? 0) - (r.start ?? 0)) };
}

/** Kontrak dari satu log demo (format `[demo] contract …`). */
function parseContractLog(text) {
  const layout = {};
  const visual = {};
  const reference = {};
  const pin = {};
  for (const line of text.split('\n')) {
    let m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED|NOT-APPLICABLE): (layout:\S+) \((.*)\)\s*$/.exec(line);
    if (m) {
      const d = /delta\[x,y,w,h\]=\[([^\]]+)\]/.exec(m[3]);
      layout[m[2].replace('layout:', '')] = { status: m[1].toLowerCase(), delta: d ? d[1].split(',').map(Number) : null, detail: m[3] };
      continue;
    }
    m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED): (visual:\S+) \((.*)\)\s*$/.exec(line);
    if (m) {
      const lift = /lift[= ](-?[\d.]+)/.exec(m[3]);
      const score = /score=([\d.]+)/.exec(m[3]);
      visual[m[2]] = { status: m[1].toLowerCase(), lift: lift ? Number(lift[1]) : null, score: score ? Number(score[1]) : null, detail: m[3] };
      continue;
    }
    m = /^\[demo\] contract (PASS|FAIL|UNVERIFIED|NOT-APPLICABLE): (reference:\S+ [^(]+?) \((.*)\)\s*$/.exec(line);
    if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] };
    else {
      m = /^\[demo\] contract (PASS|FAIL|UNVERIFIED|NOT-APPLICABLE): (pin: [^(]+?) \((.*)\)\s*$/.exec(line);
      if (m) pin[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] };
    }
  }
  const verdict = /\[demo\] VERDICT (\w+): (\d+) pass, (\d+) fail, (\d+) unverified(?:, (\d+) vacuous)?/.exec(text);
  const offline = /\[export\] offline : ok=(\w+) det=(\w+)/.exec(text);
  const seconds = /EXPORT_EXIT=\d+ DURATION_SEC=(\d+)/.exec(text);
  return {
    found: Boolean(verdict),
    verdict: verdict ? verdict[1].toLowerCase() : null,
    pass: verdict ? Number(verdict[2]) : null,
    fail: verdict ? Number(verdict[3]) : null,
    unverified: verdict ? Number(verdict[4]) : null,
    vacuous: verdict ? Number(verdict[5] ?? 0) : 0,
    layout,
    visual,
    reference: { ...reference, ...pin },
    offline: offline ? { ok: offline[1] === 'true', deterministic: offline[2] === 'true' } : null,
    seconds: seconds ? Number(seconds[1]) : null,
  };
}

const countKey = (r) => (r.found ? `${r.verdict} ${r.pass}/${r.fail}/${r.unverified}/${r.vacuous}` : '(log tidak lengkap)');
const statusRank = { pass: 3, vacuous: 1, unverified: 1, fail: 0 };
const layoutFails = (run) => Object.entries(run.layout).filter(([, v]) => v.status === 'fail').map(([id]) => id);
/** Semua kontrak yang tidak PASS (fail / unverified / vacuous), lintas kanal. */
const failingContracts = (run) => [
  ...Object.entries(run.layout).filter(([, v]) => v.status === 'fail').map(([k, v]) => `${k} (${v.status})`),
  ...Object.entries(run.visual).filter(([, v]) => v.status !== 'pass').map(([k, v]) => `${k} (${v.status})`),
  ...Object.entries(run.reference).filter(([, v]) => v.status !== 'pass' && v.status !== 'not-applicable').map(([k, v]) => `${k} (${v.status})`),
].sort();

/** BEFORE (RAW 02225c2) vs AFTER (Gelombang 1) untuk satu target. */
function summarizeTarget(target, after) {
  const before = parseContractLog(fs.existsSync(target.beforeLog) ? fs.readFileSync(target.beforeLog, 'utf8') : '');
  const r1 = after.run1;
  const r2 = after.run2;
  const stops = [...new Set([...Object.keys(before.visual), ...Object.keys(r1.visual)])].sort();
  return {
    slug: target.slug,
    beforeSource: path.relative(REPO, target.beforeLog),
    before: {
      verdict: before.verdict, pass: before.pass, fail: before.fail, unverified: before.unverified, vacuous: before.vacuous,
      failing: failingContracts(before),
      visual: before.visual, reference: before.reference, layoutFailIds: layoutFails(before),
    },
    after: {
      verdict: r1.verdict, pass: r1.pass, fail: r1.fail, unverified: r1.unverified, vacuous: r1.vacuous,
      failing: failingContracts(r1),
      layoutFailIds: layoutFails(r1),
      visual: r1.visual, reference: r1.reference, layout: r1.layout, offline: r1.offline,
    },
    deterministic: countKey(r1) === countKey(r2)
      && JSON.stringify(failingContracts(r1)) === JSON.stringify(failingContracts(r2))
      && JSON.stringify(Object.entries(r1.visual).map(([k, v]) => [k, v.status, v.lift])) === JSON.stringify(Object.entries(r2.visual).map(([k, v]) => [k, v.status, v.lift])),
    stops: stops.map((name) => {
      const b = before.visual[name] ?? null;
      const a = r1.visual[name] ?? null;
      return {
        stop: name,
        before: b ? { status: b.status, score: b.score, lift: b.lift } : null,
        after: a ? { status: a.status, score: a.score, lift: a.lift } : null,
        liftDelta: b?.lift != null && a?.lift != null ? Math.round((a.lift - b.lift) * 10000) / 10000 : null,
        statusDowngrade: Boolean(b && a && (statusRank[a.status] ?? 0) < (statusRank[b.status] ?? 0)),
      };
    }),
    contracts: [...new Set([...Object.keys(before.reference), ...Object.keys(r1.reference)])].sort()
      .map((name) => ({ name, before: before.reference[name]?.status ?? '(tidak diukur)', after: r1.reference[name]?.status ?? '(tidak diukur)', detail: r1.reference[name]?.detail ?? '' })),
    layoutFixed: layoutFails(before).filter((id) => r1.layout[id]?.status === 'pass'),
    layoutRegressed: layoutFails(r1).filter((id) => before.layout[id]?.status === 'pass'),
    seconds: { app: after.secondsApp, verify2: after.secondsVerify2 },
  };
}

/** Bukti trace: frame referensi + elemen pin + fase. */
function traceEvidence(tracePath) {
  if (!fs.existsSync(tracePath)) return null;
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  const md = trace.metadata ?? {};
  return {
    elements: (trace.elements ?? []).length,
    totalScrollHeight: md.totalScrollHeight ?? null,
    referenceFrames: (md.referenceFrames ?? []).map((f) => ({ progress: f.progress, stable: f.stable, settleClass: f.settleClass ?? null, lastStability: f.lastStability ?? null })),
  };
}

/** Perbandingan regresi per situs/stop: BASELINE (STAGE113 ≡ HEAD 02225c2) vs GELOMBANG 1. */
function compareRegression(baselinePath, afterPath) {
  const read = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
  const baselineProof = read(baselinePath);
  const afterProof = read(afterPath);
  if (!baselineProof || !afterProof) return { baselinePath, afterPath, missing: true };
  const contractOf = (site) => site?.visualContract ?? site;
  const liftsOf = (site) => Object.fromEntries(
    (contractOf(site)?.runs ?? []).flatMap((r, i) => Object.entries(r.visuals ?? {}).map(([k, v]) => [`${k.replace('visual:', '')}#${i}`, v])),
  );
  const sites = (afterProof.sites ?? []).map((after) => {
    const before = (baselineProof.sites ?? []).find((x) => x.slug === after.slug);
    const beforeContract = contractOf(before);
    const afterContract = contractOf(after);
    const b = liftsOf(before);
    const a = liftsOf(after);
    const stops = [...new Set([...Object.keys(b), ...Object.keys(a)])].sort().map((key) => ({
      stop: key,
      before: b[key] ? { status: b[key].status, lift: b[key].lift ?? null, score: b[key].score ?? null } : null,
      after: a[key] ? { status: a[key].status, lift: a[key].lift ?? null, score: a[key].score ?? null } : null,
      liftDelta: b[key]?.lift != null && a[key]?.lift != null ? Math.round((a[key].lift - b[key].lift) * 10000) / 10000 : null,
    }));
    const statusDowngrade = stops.filter((s) => s.before?.status === 'pass' && s.after && s.after.status !== 'pass');
    const liftDrops = stops.filter((s) => s.liftDelta !== null && s.liftDelta < -0.02);
    return {
      slug: after.slug,
      verdict: { before: beforeContract?.verdict ?? before?.verdict ?? null, after: afterContract?.verdict ?? after?.verdict ?? null },
      pass: { before: beforeContract?.runs?.[0]?.pass ?? null, after: afterContract?.runs?.[0]?.pass ?? null },
      fail: { before: beforeContract?.runs?.[0]?.fail ?? null, after: afterContract?.runs?.[0]?.fail ?? null },
      vacuous: { before: beforeContract?.runs?.[0]?.vacuous ?? null, after: afterContract?.runs?.[0]?.vacuous ?? null },
      deterministic: { before: beforeContract?.deterministic ?? null, after: afterContract?.deterministic ?? null },
      export: { before: before?.exportApp?.ok ?? before?.exportApp ?? null, after: after.exportApp?.ok ?? after.exportApp ?? null },
      statusDowngrade,
      liftDropsBeyondNoise: liftDrops.map((s) => ({ stop: s.stop, delta: s.liftDelta })),
      stops,
    };
  });
  return {
    baseline: path.relative(REPO, baselinePath),
    after: path.relative(REPO, afterPath),
    afterSummary: {
      totalSites: afterProof.totalSites ?? sites.length,
      fullPass: afterProof.visualFullPass ?? afterProof.fullPassCount ?? null,
      zeroFail: afterProof.visualZeroFail ?? afterProof.zeroFailCount ?? null,
      exportPass: afterProof.exportPass ?? null,
      allDeterministic: afterProof.allDeterministic ?? null,
    },
    baselineSummary: {
      totalSites: baselineProof.totalSites ?? null,
      fullPass: baselineProof.visualFullPass ?? baselineProof.fullPassCount ?? null,
      zeroFail: baselineProof.visualZeroFail ?? baselineProof.zeroFailCount ?? null,
      exportPass: baselineProof.exportPass ?? null,
      allDeterministic: baselineProof.allDeterministic ?? null,
    },
    statusDowngrades: sites.flatMap((s) => s.statusDowngrade.map((x) => `${s.slug}:${x.stop}`)),
    liftDropsBeyondNoise: sites.flatMap((s) => s.liftDropsBeyondNoise.map((x) => `${s.slug}:${x.stop}:${x.delta}`)),
    sites,
  };
}

function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const results = [];
  const spotChecks = [];

  const jobs = [];
  for (const target of TARGETS) jobs.push({ kind: 'target', name: target.slug, slug: target.slug, traceDir: target.traceDir, outDir: path.join(OUT_ROOT, target.slug), offline: true });
  for (const spot of SPOT_CHECKS) jobs.push({ kind: 'spot', name: spot.slug, slug: spot.slug, traceDir: spot.traceDir, outDir: path.join(OUT_ROOT, 'spot-check', spot.slug), offline: true, expect: spot.expect });
  for (const job of jobs) {
    if (ONLY && !ONLY.split(',').includes(job.slug)) continue;
    const tracePath = path.join(job.traceDir, 'trace.json');
    const baseDir = assertWritableOut(job.outDir);
    const logOf = (name) => (fs.existsSync(path.join(baseDir, name)) ? fs.readFileSync(path.join(baseDir, name), 'utf8') : '');
    let secondsApp = null;
    let secondsVerify2 = null;
    if (!SUMMARY_ONLY) {
      fs.mkdirSync(baseDir, { recursive: true });
      const plans = [['app', 'export.log', ['--verify-offline']], ['verify2', 'verify2.log', []]];
      for (const [name, logName, extra] of plans) {
        const outDir = assertWritableOut(path.join(baseDir, name));
        console.log(`[stage114] export ${job.slug} → ${outDir}`);
        const startedAt = Date.now();
        const res = run(STDIR_BIN, ['export', '--trace', tracePath, '--out', outDir, '--build', ...extra, '--verify-visual', '--portable'], { allowNonZero: true });
        fs.writeFileSync(path.join(baseDir, logName), `${res.text}\nEXPORT_EXIT=${res.status}\n`);
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        if (name === 'app') secondsApp = elapsed; else secondsVerify2 = elapsed;
        console.log(res.text.split('\n').filter((l) => /^\[(export|stdir)\] (visual|offline|out|REPORT|media)/.test(l)).join('\n'));
      }
    }
    const run1 = parseContractLog(logOf('export.log'));
    const run2 = parseContractLog(logOf('verify2.log'));
    if (!run1.found || !run2.found) {
      console.log(`[stage114] ${job.slug}: log kontrak belum lengkap (run1=${run1.found} run2=${run2.found}) — dilewati`);
      continue;
    }
    const after = { run1, run2, secondsApp, secondsVerify2 };
    if (job.kind === 'target') {
      const summary = summarizeTarget(TARGETS.find((t) => t.slug === job.slug), after);
      summary.trace = traceEvidence(tracePath);
      results.push(summary);
      console.log(`\n[stage114] ${job.slug}`);
      console.log(`  verdict   : ${summary.before.verdict?.toUpperCase()} ${summary.before.pass}/${summary.before.fail}/${summary.before.unverified}/${summary.before.vacuous}  →  ${summary.after.verdict?.toUpperCase()} ${summary.after.pass}/${summary.after.fail}/${summary.after.unverified}/${summary.after.vacuous}  (det×2=${summary.deterministic})`);
      for (const s of summary.stops) {
        if (!s.before && !s.after) continue;
        const fmt = (v) => (v ? `${v.status.toUpperCase().padEnd(9)} score=${v.score ?? '-'} lift=${v.lift ?? '-'}` : '(tidak diukur)').padEnd(48);
        console.log(`  ${s.stop.padEnd(12)} ${fmt(s.before)} → ${fmt(s.after)} Δlift=${s.liftDelta ?? '-'}${s.statusDowngrade ? '  ⬇ STATUS DOWNGRADE' : ''}`);
      }
      for (const c of summary.contracts) {
        if (c.before === c.after && c.after === 'pass') continue;
        console.log(`  ${c.name.padEnd(36)} ${String(c.before).toUpperCase().padEnd(15)} → ${String(c.after).toUpperCase().padEnd(15)} ${c.detail.slice(0, 150)}`);
      }
      if (summary.layoutFixed.length) console.log(`  layout FIXED  : ${summary.layoutFixed.join(', ')}`);
      if (summary.layoutRegressed.length) console.log(`  layout REGRESS: ${summary.layoutRegressed.join(', ')}`);
      console.log(`  seconds   : app=${secondsApp} verify2=${secondsVerify2}\n`);
    } else {
      spotChecks.push({ slug: job.slug, expect: job.expect, run1: countKey(run1), run2: countKey(run2), deterministic: countKey(run1) === countKey(run2) && JSON.stringify(failingContracts(run1)) === JSON.stringify(failingContracts(run2)), offline: [run1.offline, run2.offline], failing: failingContracts(run1) });
      console.log(`[stage114] spot-check ${job.slug}: ${countKey(run1)} | ${countKey(run2)} (expect ${job.expect}) det=${countKey(run1) === countKey(run2)}`);
    }
  }

  const regression = {
    stage96: compareRegression(path.join(REPO, 'runs/stage113/stage96/proof.json'), path.join(REPO, 'runs/stage114/stage96/proof.json')),
    stage95: compareRegression(path.join(REPO, 'runs/stage113/stage95/proof.json'), path.join(REPO, 'runs/stage114/stage95/proof.json')),
  };
  const proofPath = assertWritableOut(path.join(OUT_ROOT, 'proof.json'));
  const proof = {
    stage: 'STAGE114 — Gelombang 1 (builder/generator, tanpa re-probe)',
    generatedAt: new Date().toISOString(),
    baselineHead: '02225c2',
    frozenThresholds: { MIN_LIFT: 0.25, VACUOUS_BASELINE: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, frameByteGate: 512, layoutTolerancePx: 2, pinParityTolerancePx: 3 },
    siteHardcoding: false,
    changes: ['A1 coalescing STAGE104 ekuivalen-per-sampel', 'B1 sticky natif (CSS + fase kunci + ruang induk), keturunan bukan pin, residual lm skala dibuang, pinType transform', 'B3 familiesMatch kualifikasi generik + identik menang', 'S2 track terkunci-viewport ↔ kotak settle per stop'],
    targets: results,
    spotChecks,
    regression,
  };
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  console.log(`[stage114] proof → ${path.relative(REPO, proofPath)} (targets=${results.length}, spot-checks=${spotChecks.length})`);
  for (const [name, cmp] of Object.entries(regression)) {
    if (!cmp || cmp.missing) { console.log(`[stage114] regresi ${name}: bukti belum lengkap (${cmp?.missing ? 'proof baseline/after belum ada' : '—'})`); continue; }
    console.log(`[stage114] regresi ${name}: ${JSON.stringify(cmp.afterSummary)} statusDowngrade=${JSON.stringify(cmp.statusDowngrades)} liftDropsBeyondNoise=${JSON.stringify(cmp.liftDropsBeyondNoise)}`);
    for (const site of cmp.sites) {
      const lifts = site.stops.filter((s) => s.stop.endsWith('#0'))
        .map((s) => `${s.stop.split('#')[0]}:${s.before?.lift ?? '-'}→${s.after?.lift ?? '-'}`).join(' ');
      console.log(`  ${site.slug.padEnd(14)} ${String(site.verdict.before).padEnd(5)}→${String(site.verdict.after).padEnd(5)} ${site.pass.before}/${site.fail.before}→${site.pass.after}/${site.fail.after} vac=${site.vacuous.after} det=${site.deterministic.after} export=${JSON.stringify(site.export)}  ${lifts}`);
    }
  }
}

main();
