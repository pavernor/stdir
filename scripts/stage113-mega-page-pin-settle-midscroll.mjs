#!/usr/bin/env node
/**
 * STAGE113 — bukti terukur konsistensi pin native-fixed, settle ambient WebGL, &
 * fidelitas mid-scroll halaman mega-editorial pada 1 target + zero-regression.
 *
 * Target: https://www.shopify.com/editions/winter2026 (54.129 px, 4.161 node, 2 WebGL
 * <canvas>) — RAW FAIL 16/4/1/0 (runs/raw-shopify-winter2026/, read-only).
 *
 * Jalur yang direplikasi persis = jalur RAW: `stdir export --trace <trace>
 * --out <dir> --build --verify-offline --verify-visual --portable` ×2
 * (app = run 1 + REPORT.md, verify2 = run 2 determinisme).
 *
 *   node scripts/stage113-mega-page-pin-settle-midscroll.mjs --with-probe   # probe live target + export ×2 + spot-check + ringkasan
 *   node scripts/stage113-mega-page-pin-settle-midscroll.mjs                # export ×2 dari trace yang ada + spot-check + ringkasan
 *   node scripts/stage113-mega-page-pin-settle-midscroll.mjs --summary-only # hanya menulis proof.json
 *
 * Angka BEFORE target dibaca dari log RAW (read-only). Angka BASELINE regresi
 * dibaca dari bukti STAGE112B (runs/stage112b/stage{95,96}/proof.json — HEAD
 * a073af9 ≡ kode STAGE112B; hanya docs/proof yang berbeda). Batasan keras:
 * `runs/raw-*`, `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*`,
 * `runs/stage112a/*`, `runs/stage112b/*` TIDAK PERNAH ditulis. Semua keluaran ke
 * `runs/stage113/`. Ambang beku tidak disentuh.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_ROOT = path.join(REPO, 'runs', 'stage113');
const STAGE112B_ROOT = path.join(REPO, 'runs', 'stage112b');
const RAW_ROOT = path.join(REPO, 'runs', 'raw-shopify-winter2026');
const STDIR_BIN = path.join(REPO, 'crates', 'stdir-cli', 'target', 'release', 'stdir');
const WITH_PROBE = process.argv.includes('--with-probe');
const SUMMARY_ONLY = process.argv.includes('--summary-only');

/** Profil probe `strict` — identik dengan RAW dan preset STAGE95–112B. */
const STRICT_PROBE_ARGS = [
  '--viewport', '1440x900',
  '--max-elements', '600',
  '--max-keyframes', '80',
  '--max-text-length', '0',
  '--dense-step', '25',
  '--time-window', '6000',
  '--time-runs', '2',
  '--interaction-discover',
];

const TARGETS = [
  {
    slug: 'shopify-winter2026',
    url: 'https://www.shopify.com/editions/winter2026',
    mode: 'live',
    /** Log RAW zero-touch (read-only) — sumber angka BEFORE. */
    beforeLog: path.join(RAW_ROOT, 'verify2.log'),
    watchVisual: ['visual:0.00', 'visual:0.25', 'visual:0.50', 'visual:0.75', 'visual:1.00'],
    watchReference: ['reference: scroll settle', 'pin: identity and measured height'],
  },
];

/** Spot-check: trace beku STAGE112B di-export ulang ×2 dengan kode STAGE113 (read-only). */
const SPOT_CHECKS = [
  { slug: 'garonzi1925', traceDir: path.join(STAGE112B_ROOT, 'garonzi1925'), expect: '164/0/0/0' },
  { slug: 'polpharmabiologics', traceDir: path.join(STAGE112B_ROOT, 'polpharmabiologics'), expect: '34/0/0/0' },
];

const FROZEN_ROOTS = ['raw-', 'cohort75', 'stage95-', 'stage96-', 'stage112a', 'stage112b']
  .map((name) => path.join(REPO, 'runs', name));

/** Penjaga: jalur keluaran tidak boleh berada di dalam direktori beku. */
function assertWritableOut(target) {
  const abs = path.resolve(target);
  for (const frozen of FROZEN_ROOTS) {
    if (abs === frozen || abs.startsWith(frozen + path.sep)) {
      throw new Error(`STAGE113 menolak menulis ke direktori beku: ${abs}`);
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
  return { status: r.status, text };
}

/** Kontrak dari satu log demo (format `[demo] contract …`). */
function parseContractLog(text) {
  const layout = {};
  const visual = {};
  const reference = {};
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
      if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] };
    }
  }
  const verdict = /\[demo\] VERDICT (\w+): (\d+) pass, (\d+) fail, (\d+) unverified(?:, (\d+) vacuous)?/.exec(text);
  const offline = /\[export\] offline : ok=(\w+) det=(\w+)/.exec(text);
  const fails = [...text.matchAll(/^\[demo\] contract FAIL: (\S+)/gm)].map((x) => x[1]);
  const vacuous = [...text.matchAll(/^\[demo\] contract VACUOUS: (\S+)/gm)].map((x) => x[1]);
  const unverified = [...text.matchAll(/^\[demo\] contract UNVERIFIED: (\S+)/gm)].map((x) => x[1]);
  return {
    found: Boolean(verdict),
    verdict: verdict ? verdict[1].toLowerCase() : null,
    pass: verdict ? Number(verdict[2]) : null,
    fail: verdict ? Number(verdict[3]) : null,
    unverified: verdict ? Number(verdict[4]) : null,
    vacuous: verdict ? Number(verdict[5] ?? 0) : 0,
    fails, vacuousChecks: vacuous, unverifiedChecks: unverified,
    layoutPass: Object.values(layout).filter((v) => v.status === 'pass').length,
    layout, visual, reference,
    offline: offline ? { ok: offline[1] === 'true', deterministic: offline[2] === 'true' } : null,
  };
}

const countKey = (r) => (r.found ? `${r.verdict} ${r.pass}/${r.fail}/${r.unverified}/${r.vacuous}` : '(log tidak lengkap)');

/** Ringkasan satu target: before (log RAW) vs after (2 run baru). */
function summarizeTarget(target, after) {
  const before = parseContractLog(fs.existsSync(target.beforeLog) ? fs.readFileSync(target.beforeLog, 'utf8') : '');
  const r1 = after.run1;
  const r2 = after.run2;
  const layoutFailsOf = (run) => Object.entries(run.layout).filter(([, v]) => v.status === 'fail');
  const beforeLayoutFails = layoutFailsOf(before);
  const afterLayoutFails = layoutFailsOf(r1);
  const stop = (name) => ({
    before: before.visual[name] ?? null,
    after: r1.visual[name] ?? null,
    afterRun2: r2.visual[name] ?? null,
    liftDelta: before.visual[name]?.lift != null && r1.visual[name]?.lift != null
      ? Math.round((r1.visual[name].lift - before.visual[name].lift) * 10000) / 10000
      : null,
  });
  return {
    slug: target.slug,
    url: target.url,
    beforeSource: path.relative(REPO, target.beforeLog),
    before: {
      verdict: before.verdict, pass: before.pass, fail: before.fail, unverified: before.unverified, vacuous: before.vacuous,
      layoutFailCount: beforeLayoutFails.length, fails: before.fails, vacuousChecks: before.vacuousChecks,
      unverifiedChecks: before.unverifiedChecks, visual: before.visual, reference: before.reference, offline: before.offline,
    },
    after: {
      verdict: r1.verdict, pass: r1.pass, fail: r1.fail, unverified: r1.unverified, vacuous: r1.vacuous,
      layoutFailCount: afterLayoutFails.length, layoutPass: r1.layoutPass,
      fails: r1.fails, vacuousChecks: r1.vacuousChecks, unverifiedChecks: r1.unverifiedChecks,
      visual: r1.visual, reference: r1.reference, offline: after.offline,
    },
    deterministic: countKey(r1) === countKey(r2) && JSON.stringify(r1.fails) === JSON.stringify(r2.fails)
      && JSON.stringify(Object.entries(r1.visual).map(([k, v]) => [k, v.status, v.lift]))
        === JSON.stringify(Object.entries(r2.visual).map(([k, v]) => [k, v.status, v.lift]))
      && JSON.stringify(Object.entries(r1.reference).map(([k, v]) => [k, v.status]))
        === JSON.stringify(Object.entries(r2.reference).map(([k, v]) => [k, v.status])),
    watchReference: Object.fromEntries((target.watchReference ?? []).map((key) => [key, { before: before.reference[key] ?? null, after: r1.reference[key] ?? null }])),
    watchVisual: Object.fromEntries((target.watchVisual ?? Object.keys(r1.visual)).map((name) => [name, stop(name)])),
    residualLayoutFails: afterLayoutFails.map(([id, v]) => ({ id, delta: v.delta })),
  };
}

/** Bukti trace: driver, settle (alasan), cakupan dense, frame kanvas. */
function traceEvidence(tracePath) {
  if (!fs.existsSync(tracePath)) return null;
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  const md = trace.metadata ?? {};
  const elements = Array.isArray(trace.elements) ? trace.elements : [];
  const driver = md.scrollDriver ?? null;
  const frames = Array.isArray(md.referenceFrames) ? md.referenceFrames : [];
  const progress = elements.flatMap((e) => (e.states ?? []).map((st) => st.s));
  const perQuarter = [0, 0, 0, 0];
  const docH = md.totalScrollHeight ?? 1;
  for (const e of elements) perQuarter[Math.min(3, Math.max(0, Math.floor(Math.max(0, e.rect[1]) / (docH / 4))))] += 1;
  return {
    elements: elements.length,
    totalScrollHeight: md.totalScrollHeight ?? null,
    viewport: md.viewport ?? null,
    elementsPerQuarter: perQuarter,
    typographyKept: elements.filter((e) => e.role === 'typography').length,
    scrollDriver: driver
      ? { driver: driver.driver, method: driver.method, selector: driver.selector ?? null, readyAfterMs: driver.readyAfterMs ?? null, windowMax: driver.windowMax ?? null }
      : null,
    referenceFrames: frames.map((f) => ({ progress: f.progress, offsetY: f.offsetY, stable: f.stable, settleClass: f.settleClass ?? null, waitedMs: f.waitedMs ?? null })),
    scrollSettle: md.scrollSettle
      ? {
          samples: md.scrollSettle.samples, converged: md.scrollSettle.converged, offTarget: md.scrollSettle.offTarget ?? 0,
          maxResidualPx: md.scrollSettle.maxResidualPx, maxWaitMs: md.scrollSettle.maxWaitMs, maskedSlots: md.scrollSettle.maskedSlots,
          unconverged: (md.scrollSettle.unconvergedProgress ?? []).length,
          unconvergedReasons: md.scrollSettle.unconvergedReasons ?? null,
          pollsMin: md.scrollSettle.pollsMin ?? null, pollsMax: md.scrollSettle.pollsMax ?? null,
        }
      : null,
    denseCoverage: progress.length === 0 ? null : {
      denseSamples: md.denseScanCount ?? null, coarseStepPx: md.denseAdaptive?.coarseStepPx ?? null, coarseSamples: md.denseAdaptive?.coarseSamples ?? null,
      maxStateProgress: Math.round(Math.max(...progress) * 10000) / 10000,
    },
    canvasFrames: elements
      .filter((e) => e.tag === 'canvas' && Array.isArray(e.canvasFrames))
      .map((e) => ({ id: e.id, rect: e.rect, frames: e.canvasFrames.length, stops: e.canvasFrames.map((f) => f.progress) })),
    pinned: elements
      .filter((e) => e.states.length > 1 && e.states.every((s) => s.p === 1))
      .map((e) => ({ id: e.id, tag: e.tag, rect: e.rect, pos: e.style?.pos ?? null })),
  };
}

/** Perbandingan regresi per situs/stop: BASELINE (STAGE112B) vs SESUDAH. */
function compareRegression(baselineProof, afterProof) {
  if (!baselineProof || !afterProof) return null;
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
    afterSummary: {
      totalSites: afterProof.totalSites ?? sites.length,
      fullPass: afterProof.visualFullPass ?? afterProof.fullPassCount ?? null,
      zeroFail: afterProof.visualZeroFail ?? afterProof.zeroFailCount ?? null,
      exportPass: afterProof.exportPass ?? null,
      allDeterministic: afterProof.allDeterministic ?? null,
    },
    statusDowngrades: sites.flatMap((s) => s.statusDowngrade.map((x) => `${s.slug}:${x.stop}`)),
    liftDropsBeyondNoise: sites.flatMap((s) => s.liftDropsBeyondNoise.map((x) => `${s.slug}:${x.stop}:${x.delta}`)),
    sites,
  };
}

function main() {
  if (!SUMMARY_ONLY) {
    if (!fs.existsSync(STDIR_BIN)) {
      throw new Error(`binary stdir belum dibangun: ${STDIR_BIN} (jalankan: cargo build --release --manifest-path crates/stdir-cli/Cargo.toml)`);
    }
    fs.mkdirSync(OUT_ROOT, { recursive: true });
  }
  const results = [];

  for (const target of TARGETS) {
    const slugDir = assertWritableOut(path.join(OUT_ROOT, target.slug));
    const tracePath = path.join(slugDir, 'trace.json');
    if (!SUMMARY_ONLY) {
      fs.mkdirSync(slugDir, { recursive: true });
      if (WITH_PROBE || !fs.existsSync(tracePath)) {
        for (const name of fs.readdirSync(slugDir)) {
          if (['app', 'verify2'].includes(name)) continue;
          fs.rmSync(path.join(slugDir, name), { recursive: true, force: true });
        }
        console.log(`[stage113] probing ${target.slug} (${target.url}) → ${slugDir}`);
        const started = Date.now();
        const probe = run('npx', ['tsx', 'src/probe/run.ts', '--url', target.url, '--out', slugDir, ...STRICT_PROBE_ARGS, '--channel', 'chrome'], { timeout: 5400000 });
        fs.writeFileSync(path.join(slugDir, 'probe.log'), `${probe.text}\nPROBE_EXIT=${probe.status} DURATION_SEC=${Math.round((Date.now() - started) / 1000)}\n`);
        process.stdout.write(probe.text.split('\n').filter((l) => l.startsWith('[probe]')).join('\n') + '\n');
      }
      for (const [name, logName] of [['app', 'export.log'], ['verify2', 'verify2.log']]) {
        const outDir = assertWritableOut(path.join(slugDir, name));
        console.log(`[stage113] export ${target.slug} → ${outDir}`);
        const res = run(STDIR_BIN, ['export', '--trace', tracePath, '--out', outDir, '--build', '--verify-offline', '--verify-visual', '--portable'], { allowNonZero: true });
        fs.writeFileSync(path.join(slugDir, logName), res.text + `\nEXPORT_EXIT=${res.status}\n`);
        console.log(res.text.split('\n').filter((l) => /^\[(export|stdir)\] (visual|offline|out|REPORT|media)/.test(l)).join('\n'));
      }
    }

    const logOf = (name) => (fs.existsSync(path.join(slugDir, name)) ? fs.readFileSync(path.join(slugDir, name), 'utf8') : '');
    const manifestOf = (name) => {
      const p = path.join(slugDir, name, 'export-manifest.json');
      return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
    };
    const m1 = manifestOf('app');
    const m2 = manifestOf('verify2');
    const run1 = parseContractLog(logOf('export.log'));
    const run2 = parseContractLog(logOf('verify2.log'));
    if (!run1.found || !run2.found) {
      console.log(`[stage113] ${target.slug}: log kontrak belum lengkap (run1=${run1.found} run2=${run2.found}) — dilewati`);
      continue;
    }
    const summary = summarizeTarget(target, {
      run1, run2,
      offline: m1?.offlineVerification
        ? { ok: Boolean(m1.offlineVerification.ok), deterministic: Boolean(m1.offlineVerification.deterministic), run2Deterministic: Boolean(m2?.offlineVerification?.deterministic) }
        : null,
    });
    summary.trace = traceEvidence(tracePath);
    summary.export = {
      run1: m1 ? {
        source: m1.source,
        mediaCopied: m1.mediaAudit?.copied ?? null, mediaReferenced: m1.mediaAudit?.referenced ?? null, mediaMissing: m1.mediaAudit?.missing?.length ?? null,
        fontsCaptured: m1.fonts?.captured ?? null,
        offline: m1.offlineVerification
          ? {
              ok: m1.offlineVerification.ok, deterministic: m1.offlineVerification.deterministic,
              desktop: m1.offlineVerification.run1?.desktop ? {
                brokenImages: m1.offlineVerification.run1.desktop.brokenImages.length,
                badResponses: m1.offlineVerification.run1.desktop.badResponses.length,
                consoleErrors: m1.offlineVerification.run1.desktop.consoleErrors.length,
              } : null,
              tablet768: m1.offlineVerification.run1?.tablet768 ? { spillRate: m1.offlineVerification.run1.tablet768.spillRate, scrollWidth: m1.offlineVerification.run1.tablet768.scrollWidth } : null,
              tablet1024: m1.offlineVerification.run1?.tablet1024 ? { spillRate: m1.offlineVerification.run1.tablet1024.spillRate, scrollWidth: m1.offlineVerification.run1.tablet1024.scrollWidth } : null,
              mobile390: m1.offlineVerification.run1?.mobile390 ? { spillRate: m1.offlineVerification.run1.mobile390.spillRate, scrollWidth: m1.offlineVerification.run1.mobile390.scrollWidth } : null,
            }
          : null,
      } : null,
      run2: m2 ? { source: m2.source, offline: m2.offlineVerification ? { ok: m2.offlineVerification.ok, deterministic: m2.offlineVerification.deterministic } : null } : null,
    };
    results.push(summary);

    console.log(`\n[stage113] ${target.slug}`);
    console.log(`  verdict   : ${summary.before.verdict?.toUpperCase()} ${summary.before.pass}/${summary.before.fail}/${summary.before.unverified}/${summary.before.vacuous}  →  ${summary.after.verdict?.toUpperCase()} ${summary.after.pass}/${summary.after.fail}/${summary.after.unverified}/${summary.after.vacuous}  (det×2=${summary.deterministic})`);
    console.log(`  layoutFail: ${summary.before.layoutFailCount} → ${summary.after.layoutFailCount}  (layout PASS=${summary.after.layoutPass})`);
    for (const [name, s] of Object.entries(summary.watchVisual)) {
      if (!s.before && !s.after) continue;
      const fmt = (v) => (v ? `${v.status.toUpperCase().padEnd(7)} score=${v.score ?? '-'} lift=${v.lift ?? '-'}` : '(tidak diukur)').padEnd(46);
      console.log(`  ${name.padEnd(12)} ${fmt(s.before)} → ${fmt(s.after)} Δlift=${s.liftDelta ?? '-'}`);
    }
    for (const [key, s] of Object.entries(summary.watchReference)) {
      if (!s.before && !s.after) continue;
      console.log(`  ${key.padEnd(34)} ${(s.before?.status ?? '(tidak diukur)').toUpperCase()} → ${(s.after?.status ?? '(tidak diukur)').toUpperCase()}  ${s.after ? s.after.detail.slice(0, 170) : ''}`);
    }
    if (summary.export.run1?.source) console.log(`  REPORT.md : Source URL = ${summary.export.run1.source.url} | Title = ${summary.export.run1.source.title}`);
    console.log('');
  }

  // ── Spot-check: trace beku STAGE112B di-export ×2 dengan kode STAGE113 ──
  const spotChecks = [];
  if (!SUMMARY_ONLY) {
    for (const spot of SPOT_CHECKS) {
      const tracePath = path.join(spot.traceDir, 'trace.json');
      if (!fs.existsSync(tracePath)) {
        spotChecks.push({ slug: spot.slug, skipped: `trace tidak ada: ${tracePath}` });
        continue;
      }
      const slugDir = assertWritableOut(path.join(OUT_ROOT, 'spot-check', spot.slug));
      fs.mkdirSync(slugDir, { recursive: true });
      const logs = [];
      for (const name of ['app', 'verify2']) {
        const outDir = assertWritableOut(path.join(slugDir, name));
        const res = run(STDIR_BIN, ['export', '--trace', tracePath, '--out', outDir, '--build', '--verify-offline', '--verify-visual', '--portable'], { allowNonZero: true });
        fs.writeFileSync(path.join(slugDir, `${name}.log`), res.text + `\nEXPORT_EXIT=${res.status}\n`);
        logs.push(parseContractLog(res.text));
      }
      const summary = {
        slug: spot.slug, expect: spot.expect,
        run1: countKey(logs[0]), run2: countKey(logs[1]),
        deterministic: logs.every((r) => r.found) && countKey(logs[0]) === countKey(logs[1]),
        offline: logs.map((r) => r.offline),
        visual: logs[0].visual,
        reference: logs[0].reference,
      };
      summary.passDet = summary.deterministic && logs.every((r) => r.verdict === 'pass');
      spotChecks.push(summary);
      console.log(`[stage113] spot-check ${spot.slug}: ${summary.run1} | ${summary.run2} (expect ${spot.expect}) det=${summary.deterministic}`);
    }
  }

  // ── Bukti pendukung (dibaca dari berkas bila ada; tidak menghalangi penulisan proof) ──
  const readJsonSafe = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
  const readTextSafe = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const LOG_DIR = path.join(OUT_ROOT, 'logs');
  const baselineSummary = readTextSafe(path.join(LOG_DIR, 'unit-on-baseline-SUMMARY.txt'));
  const unitTestsOnBaseline = baselineSummary
    ? baselineSummary.split('\n').filter((l) => l.includes(' :: ')).map((l) => {
        const [file, first] = l.split(' :: ');
        return { log: `runs/stage113/logs/${file}.log`, passedOnBaseline: !first, firstFailureOnBaseline: first || null };
      })
    : [];

  const baselineProofs = {
    heada073af9: {
      // Kode 7ea2c36 → b70221d → a073af9 identik (hanya docs/proof) → bukti regresi
      // STAGE112B (read-only) adalah pengukuran BASELINE pada trace beku yang sama.
      source: 'runs/stage112b/stage96/proof.json, runs/stage112b/stage95/proof.json (HEAD 7ea2c36 ≡ a073af9: hanya docs/proof)',
      stage96: readJsonSafe(path.join(STAGE112B_ROOT, 'stage96', 'proof.json')),
      stage95: readJsonSafe(path.join(STAGE112B_ROOT, 'stage95', 'proof.json')),
    },
  };
  const regressionProofs = {
    stage96: readJsonSafe(path.join(OUT_ROOT, 'stage96', 'proof.json')),
    stage95: readJsonSafe(path.join(OUT_ROOT, 'stage95', 'proof.json')),
  };

  const proofPath = assertWritableOut(path.join(OUT_ROOT, 'proof.json'));
  const proof = {
    stage: 'STAGE113',
    title: 'Konsistensi pin native-fixed (leluhur bukan containing block, kontrak pin terkunci + tinggi + paritas antar stop), settle ambient WebGL (keputusan ≥ poll, gerak merosot ≠ loop jam dinding), & fidelitas mid-scroll halaman mega-editorial (freeze menunda rAF, frame kanvas settle, grid dense sadar-anggaran, kuota editorial per band)',
    generatedAt: new Date().toISOString(),
    baselineHead: 'a073af9',
    frozenThresholds: { MIN_LIFT: 0.25, VACUOUS_BASELINE: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, scrollWTolerancePx: 2, absoluteFloor: 0.55 },
    siteHardcoding: false,
    targets: results,
    spotChecks,
    regression: regressionProofs,
    baseline: baselineProofs,
    evidence: {
      unitTestsOnBaseline,
      regressionComparison: {
        stage96: compareRegression(baselineProofs.heada073af9.stage96, regressionProofs.stage96),
        stage95: compareRegression(baselineProofs.heada073af9.stage95, regressionProofs.stage95),
      },
    },
  };
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  console.log(`[stage113] proof → ${path.relative(REPO, proofPath)} (targets=${results.length}, spot-checks=${spotChecks.length})`);

  for (const [name, cmp] of Object.entries(proof.evidence.regressionComparison)) {
    if (!cmp) continue;
    console.log(`[stage113] regresi ${name}: ${JSON.stringify(cmp.afterSummary)} statusDowngrade=${JSON.stringify(cmp.statusDowngrades)} liftDropsBeyondNoise=${JSON.stringify(cmp.liftDropsBeyondNoise)}`);
    for (const site of cmp.sites) {
      const lifts = site.stops.filter((s) => s.stop.endsWith('#0'))
        .map((s) => `${s.stop.split('#')[0]}:${s.before?.lift ?? '-'}→${s.after?.lift ?? '-'}`).join(' ');
      console.log(`  ${site.slug.padEnd(14)} ${String(site.verdict.before).padEnd(5)}→${String(site.verdict.after).padEnd(5)} ${site.pass.before}/${site.fail.before}→${site.pass.after}/${site.fail.after} vac=${site.vacuous.after} det=${site.deterministic.after} export=${JSON.stringify(site.export)}  ${lifts}`);
    }
  }
}

main();
