#!/usr/bin/env node
/**
 * STAGE112A — bukti terukur perbaikan umum layout / teks <style> / media pada
 * 2 situs target, dengan angka BEFORE dibaca dari log uji RAW zero-touch yang
 * sudah ada di disk (read-only) dan angka AFTER dari run baru.
 *
 * Jalur yang direplikasi persis = jalur RAW: `stdir export --trace <trace>
 * --out <dir> --build --verify-offline --verify-visual --portable` ×2
 * (app = run 1 + REPORT.md, verify2 = run 2 determinisme).
 *
 *   node scripts/stage112a-layout-style-media.mjs --with-probe   # probe live polpha + export ×2 + ringkasan
 *   node scripts/stage112a-layout-style-media.mjs                # export ×2 dari trace yang ada + ringkasan
 *   node scripts/stage112a-layout-style-media.mjs --summary-only # hanya menulis proof.json
 *
 * Batasan keras: `runs/raw-*`, `runs/cohort75/*`, `runs/stage95-*`,
 * `runs/stage96-*` TIDAK PERNAH ditulis (hanya dibaca). Semua keluaran ke
 * `runs/stage112a/`. Ambang beku tidak disentuh.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_ROOT = path.join(REPO, 'runs', 'stage112a');
const STDIR_BIN = path.join(REPO, 'crates', 'stdir-cli', 'target', 'release', 'stdir');
const WITH_PROBE = process.argv.includes('--with-probe');
const SUMMARY_ONLY = process.argv.includes('--summary-only');

/** Profil probe `strict` — identik dengan preset STAGE102 (parameter teruji STAGE95–111). */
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
    slug: 'polpharmabiologics',
    url: 'https://www.polpharmabiologics.com/',
    mode: 'live',
    /** Log RAW zero-touch (read-only) — sumber angka BEFORE. */
    beforeLog: path.join(REPO, 'runs', 'raw-polpharmabiologics', 'verify2.log'),
    watchLayout: ['elem_31', 'elem_36', 'elem_38'],
    watchVisual: ['visual:0.00', 'visual:0.25', 'visual:0.50', 'visual:0.75', 'visual:1.00'],
  },
  {
    slug: 'garonzi1925',
    url: 'https://archivio.garonzi1925.com/',
    mode: 'frozen',
    /** Trace beku (read-only) — disalin ke runs/stage112a lalu di-export ulang. */
    frozenDir: path.join(REPO, 'runs', 'raw-garonzi1925'),
    beforeLog: path.join(REPO, 'runs', 'raw-garonzi1925', 'verify2.log'),
    /** Lebar kolom arsip ≈ 248px: fail kelipatan −248/−496/… = kolaps kolom horizontal. */
    columnCollapseMinDx: 100,
  },
];

const FROZEN_ROOTS = ['raw-', 'cohort75', 'stage95-', 'stage96-']
  .map((name) => path.join(REPO, 'runs', name));

/** Penjaga: jalur keluaran tidak boleh berada di dalam direktori beku. */
function assertWritableOut(target) {
  const abs = path.resolve(target);
  for (const frozen of FROZEN_ROOTS) {
    if (abs === frozen || abs.startsWith(frozen + path.sep)) {
      throw new Error(`STAGE112A menolak menulis ke direktori beku: ${abs}`);
    }
  }
  return abs;
}

function run(cmd, args, { cwd = REPO, allowNonZero = false, timeout = 3600000, env = {} } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192', ...env },
  });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status !== 0 && !allowNonZero) {
    throw new Error(`[${cmd} ${args.slice(0, 4).join(' ')}…] exited ${r.status} (signal=${r.signal}):\n${text.slice(-2500)}`);
  }
  return { status: r.status, text };
}

/** Kontrak visual/layout dari satu log demo (format `[demo] contract …`). */
function parseContractLog(text) {
  const layout = {};
  const visual = {};
  for (const line of text.split('\n')) {
    let m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED|NOT-APPLICABLE): (layout:\S+) \((.*)\)\s*$/.exec(line);
    if (m) {
      const d = /delta\[x,y,w,h\]=\[([^\]]+)\]/.exec(m[3]);
      layout[m[2].replace('layout:', '')] = {
        status: m[1].toLowerCase(),
        delta: d ? d[1].split(',').map(Number) : null,
        detail: m[3],
      };
      continue;
    }
    m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED): (visual:\S+) \((.*)\)\s*$/.exec(line);
    if (m) {
      // `lift=0.91` (PASS) maupun `lift 0.1943 < 0.25` (FAIL) — bentuk sama nilainya.
      const lift = /lift[= ](-?[\d.]+)/.exec(m[3]);
      const score = /score=([\d.]+)/.exec(m[3]);
      visual[m[2]] = {
        status: m[1].toLowerCase(),
        lift: lift ? Number(lift[1]) : null,
        score: score ? Number(score[1]) : null,
        detail: m[3],
      };
    }
  }
  const verdict = /\[demo\] VERDICT (\w+): (\d+) pass, (\d+) fail, (\d+) unverified(?:, (\d+) vacuous)?/.exec(text);
  const offline = /\[export\] offline : ok=(\w+) det=(\w+)/.exec(text);
  const fails = [...text.matchAll(/^\[demo\] contract FAIL: (\S+)/gm)].map((m) => m[1]);
  const vacuous = [...text.matchAll(/^\[demo\] contract VACUOUS: (\S+)/gm)].map((m) => m[1]);
  return {
    found: Boolean(verdict),
    verdict: verdict ? verdict[1].toLowerCase() : null,
    pass: verdict ? Number(verdict[2]) : null,
    fail: verdict ? Number(verdict[3]) : null,
    unverified: verdict ? Number(verdict[4]) : null,
    vacuous: verdict ? Number(verdict[5] ?? 0) : 0,
    fails,
    vacuousChecks: vacuous,
    layout,
    visual,
    offline: offline ? { ok: offline[1] === 'true', deterministic: offline[2] === 'true' } : null,
  };
}

/** Ringkasan satu situs: before (log RAW) vs after (2 run baru). */
function summarizeTarget(target, after) {
  const beforeText = fs.existsSync(target.beforeLog) ? fs.readFileSync(target.beforeLog, 'utf8') : '';
  const before = parseContractLog(beforeText);
  const r1 = after.run1;
  const r2 = after.run2;
  const layoutFailsOf = (run) => Object.entries(run.layout).filter(([, v]) => v.status === 'fail');
  const colCollapsed = (entries) => entries.filter(([, v]) => v.delta && Math.abs(v.delta[0]) >= (target.columnCollapseMinDx ?? Infinity));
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
    mode: target.mode,
    beforeSource: path.relative(REPO, target.beforeLog),
    before: {
      verdict: before.verdict,
      pass: before.pass,
      fail: before.fail,
      unverified: before.unverified,
      vacuous: before.vacuous,
      layoutFailCount: beforeLayoutFails.length,
      columnCollapseLayoutFails: colCollapsed(beforeLayoutFails).length,
      fails: before.fails,
      visual: before.visual,
      offline: before.offline,
    },
    after: {
      verdict: r1.verdict,
      pass: r1.pass,
      fail: r1.fail,
      unverified: r1.unverified,
      vacuous: r1.vacuous,
      layoutFailCount: afterLayoutFails.length,
      columnCollapseLayoutFails: colCollapsed(afterLayoutFails).length,
      fails: r1.fails,
      vacuousChecks: r1.vacuousChecks,
      visual: r1.visual,
      offline: after.offline,
    },
    deterministic: r1.verdict === r2.verdict && r1.pass === r2.pass && r1.fail === r2.fail
      && r1.vacuous === r2.vacuous && JSON.stringify(r1.fails) === JSON.stringify(r2.fails)
      && JSON.stringify(Object.entries(r1.visual).map(([k, v]) => [k, v.status, v.lift]))
        === JSON.stringify(Object.entries(r2.visual).map(([k, v]) => [k, v.status, v.lift])),
    watchLayout: Object.fromEntries((target.watchLayout ?? []).map((id) => [id, {
      before: before.layout[id] ?? null,
      after: r1.layout[id] ?? null,
    }])),
    watchVisual: Object.fromEntries((target.watchVisual ?? Object.keys(r1.visual)).map((name) => [name, stop(name)])),
    residualLayoutFails: Object.entries(afterLayoutFails).map(([id, v]) => ({ id, delta: v.delta })),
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
    let traceDir;
    if (target.mode === 'live') {
      traceDir = slugDir;
    } else {
      traceDir = assertWritableOut(path.join(slugDir, 'trace'));
    }
    const tracePath = path.join(traceDir, 'trace.json');

    if (!SUMMARY_ONLY) {
      fs.mkdirSync(slugDir, { recursive: true });
      if (target.mode === 'live') {
        if (WITH_PROBE || !fs.existsSync(tracePath)) {
          // Probe live (profil strict) — seluruh artefak ke runs/stage112a/<slug>.
          for (const name of fs.readdirSync(slugDir)) {
            if (['app', 'verify2'].includes(name)) continue;
            fs.rmSync(path.join(slugDir, name), { recursive: true, force: true });
          }
          console.log(`[stage112a] probing ${target.slug} (${target.url}) → ${traceDir}`);
          const probe = run('npx', ['tsx', 'src/probe/run.ts', '--url', target.url, '--out', traceDir, ...STRICT_PROBE_ARGS, '--channel', 'chrome'], { timeout: 2400000 });
          fs.writeFileSync(path.join(slugDir, 'probe.log'), probe.text);
          process.stdout.write(probe.text.split('\n').filter((l) => l.startsWith('[probe]')).join('\n') + '\n');
        }
      } else {
        // Trace beku: SALIN (jangan pernah tulis ke sumbernya).
        fs.rmSync(traceDir, { recursive: true, force: true });
        fs.mkdirSync(traceDir, { recursive: true });
        for (const name of ['trace.json', 'discovery.json', 'webgl-intelligence.json', 'assets', 'screenshots']) {
          const src = path.join(target.frozenDir, name);
          if (!fs.existsSync(src)) continue;
          fs.cpSync(src, path.join(traceDir, name), { recursive: true });
        }
        console.log(`[stage112a] frozen trace ${target.slug} disalin ke ${traceDir}`);
      }
      if (!fs.existsSync(tracePath)) throw new Error(`trace tidak ada: ${tracePath}`);

      for (const [name, logName] of [['app', 'export.log'], ['verify2', 'verify2.log']]) {
        const outDir = assertWritableOut(path.join(slugDir, name));
        console.log(`[stage112a] export ${target.slug} → ${outDir}`);
        const res = run(STDIR_BIN, ['export', '--trace', tracePath, '--out', outDir, '--build', '--verify-offline', '--verify-visual', '--portable'], { allowNonZero: true });
        fs.writeFileSync(path.join(slugDir, logName), res.text + `\nEXPORT_EXIT=${res.status}\n`);
        const tail = res.text.split('\n').filter((l) => /^\[(export|stdir)\] (visual|offline|out|REPORT|media)/.test(l));
        console.log(tail.join('\n'));
      }
    }

    const logOf = (name) => {
      const p = path.join(slugDir, name);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    };
    const manifestOf = (name) => {
      const p = path.join(slugDir, name, 'export-manifest.json');
      return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
    };
    const m1 = manifestOf('app');
    const m2 = manifestOf('verify2');
    const run1 = parseContractLog(logOf('export.log'));
    const run2 = parseContractLog(logOf('verify2.log'));
    if (!run1.found || !run2.found) {
      console.log(`[stage112a] ${target.slug}: log kontrak belum lengkap (run1=${run1.found} run2=${run2.found}) — dilewati`);
      continue;
    }
    const summary = summarizeTarget(target, {
      run1,
      run2,
      offline: m1?.offlineVerification
        ? { ok: Boolean(m1.offlineVerification.ok), deterministic: Boolean(m1.offlineVerification.deterministic), run2Deterministic: Boolean(m2?.offlineVerification?.deterministic) }
        : null,
    });
    summary.export = {
      run1: m1 ? {
        source: m1.source,
        mediaCopied: m1.mediaAudit?.copied ?? null,
        mediaReferenced: m1.mediaAudit?.referenced ?? null,
        mediaMissing: m1.mediaAudit?.missing?.length ?? null,
        fontsCaptured: m1.fonts?.captured ?? null,
        offline: m1.offlineVerification
          ? {
              ok: m1.offlineVerification.ok,
              deterministic: m1.offlineVerification.deterministic,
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
      run2: m2 ? {
        source: m2.source,
        offline: m2.offlineVerification ? { ok: m2.offlineVerification.ok, deterministic: m2.offlineVerification.deterministic } : null,
      } : null,
    };
    results.push(summary);

    console.log(`\n[stage112a] ${target.slug}`);
    console.log(`  verdict   : ${summary.before.verdict?.toUpperCase()} ${summary.before.pass}/${summary.before.fail}/${summary.before.unverified}/${summary.before.vacuous}  →  ${summary.after.verdict?.toUpperCase()} ${summary.after.pass}/${summary.after.fail}/${summary.after.unverified}/${summary.after.vacuous}  (det×2=${summary.deterministic})`);
    console.log(`  layoutFail: ${summary.before.layoutFailCount} → ${summary.after.layoutFailCount}` + (target.columnCollapseMinDx ? `  (kolaps kolom |dx|≥${target.columnCollapseMinDx}px: ${summary.before.columnCollapseLayoutFails} → ${summary.after.columnCollapseLayoutFails})` : ''));
    for (const [name, s] of Object.entries(summary.watchVisual)) {
      if (!s.before && !s.after) continue;
      const fmt = (v) => (v ? `${v.status.toUpperCase().padEnd(7)} score=${v.score ?? '-'} lift=${v.lift ?? '-'}` : '(tidak diukur)').padEnd(46);
      console.log(`  ${name.padEnd(12)} ${fmt(s.before)} → ${fmt(s.after)} Δlift=${s.liftDelta ?? '-'}`);
    }
    for (const [id, s] of Object.entries(summary.watchLayout)) {
      const fmt = (v) => (v ? `${v.status.toUpperCase()} Δ=${JSON.stringify(v.delta)}` : '(tidak diukur)');
      console.log(`  ${id.padEnd(12)} ${fmt(s.before)} → ${fmt(s.after)}`);
    }
    if (summary.export.run1?.source) console.log(`  REPORT.md : Source URL = ${summary.export.run1.source.url} | Title = ${summary.export.run1.source.title}`);
    console.log('');
  }

  // ── Bukti pendukung (dibaca dari berkas bila ada; tidak menghalangi penulisan proof) ──
  const readJsonSafe = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
  const readTextSafe = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const LOG_DIR = path.join(OUT_ROOT, 'logs');
  // (a) A/B atribusi: trace RAW beku + kode baru (hanya builder yang berubah).
  const abLog = readTextSafe(path.join(LOG_DIR, 'ab-rawtrace-newcode.log'));
  const ab = abLog ? parseContractLog(abLog) : null;
  // (b) Test final vs kode baseline: setiap blok test baru harus gagal dengan asersinya.
  const baselineSummary = readTextSafe(path.join(LOG_DIR, 'unit-on-baseline-SUMMARY.txt'));
  const unitTestsOnBaseline = baselineSummary
    ? baselineSummary.split('\n').filter((l) => l.includes(' :: ')).map((l) => {
        const [file, first] = l.split(' :: ');
        return { log: `runs/stage112a/logs/${file}.log`, passedOnBaseline: !first, firstFailureOnBaseline: first || null };
      })
    : [];
  // (c) Variansi lift two26 (stop ber-animasi-waktu): repetisi BASELINE vs SESUDAH.
  const repsOf = (proof) => {
    const site = proof?.sites?.find((x) => x.slug === 'two26');
    return (site?.visualContract?.runs ?? []).map((r) => Object.fromEntries(Object.entries(r.visuals).map(([k, v]) => [k.replace('visual:', ''), v.lift])));
  };
  const VAR_DIR = path.join(OUT_ROOT, 'variance-two26');
  const stat = (xs) => ({
    n: xs.length,
    min: Math.min(...xs),
    max: Math.max(...xs),
    mean: Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100000) / 100000,
  });
  const two26LiftNoise = (() => {
    if (!fs.existsSync(path.join(VAR_DIR, 'base-1.json'))) return null;
    const baseReps = [readJsonSafe(path.join(OUT_ROOT, 'baseline', 'head-78923a6', 'stage96-proof.json')), ...[1, 2, 3].map((i) => readJsonSafe(path.join(VAR_DIR, `base-${i}.json`)))].flatMap(repsOf);
    const afterReps = [readJsonSafe(path.join(OUT_ROOT, 'stage96', 'proof.json')), ...[1, 2, 3].map((i) => readJsonSafe(path.join(VAR_DIR, `after-${i}.json`)))].flatMap(repsOf);
    const out = {};
    for (const stop of ['0.00', '0.25', '0.50', '0.75', '1.00']) {
      const b = baseReps.map((r) => r[stop]).filter(Number.isFinite);
      const a = afterReps.map((r) => r[stop]).filter(Number.isFinite);
      if (b.length && a.length) out[stop] = { baseline: stat(b), after: stat(a), afterMinNotBelowBaselineMin: Math.min(...a) >= Math.min(...b) - 1e-9 };
    }
    return out;
  })();

  // proof.json — mencakup bukti target + (bila ada) hasil regresi stage95/96 run baru.
  const proofPath = assertWritableOut(path.join(OUT_ROOT, 'proof.json'));
  const proof = {
    stage: 'STAGE112A',
    title: 'Perbaikan umum layout (transform statis translasi-murni + basis drift settle), teks <style>/<script>/<noscript>/<template>, & media (fallback poster <video>, raster SVG kecil, varian SVG tersembunyi-CSS), serta Source URL REPORT.md',
    generatedAt: new Date().toISOString(),
    baselineHead: '78923a6',
    frozenThresholds: { MIN_LIFT: 0.25, VACUOUS_BASELINE: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, scrollWTolerancePx: 2 },
    siteHardcoding: false,
    targets: results,
    regression: {
      stage96: readJsonSafe(path.join(OUT_ROOT, 'stage96', 'proof.json')),
      stage95: readJsonSafe(path.join(OUT_ROOT, 'stage95', 'proof.json')),
    },
    evidence: {
      attributionBuilderOnly: ab && ab.found ? {
        description: 'Trace RAW beku polpharmabiologics (runs/raw-*, read-only) diekspor ulang dengan kode STAGE112A — HANYA builder/compiler yang berubah (trace identik).',
        verdict: ab.verdict, pass: ab.pass, fail: ab.fail, unverified: ab.unverified, vacuous: ab.vacuous,
        fails: ab.fails,
        visual: ab.visual,
      } : null,
      unitTestsOnBaseline,
      two26LiftNoise,
      two26LiftNoiseNote: 'Stop two26 0.75 & 1.00 berlatar swirl beranimasi-waktu: lift bervariasi antar-run pada BASELINE maupun SESUDAH (lihat histogram di variance-two26/NOISE-STATS.txt). Rata-rata identik sampai 5 desimal; minimum SESUDAH ≥ minimum BASELINE.',
    },
    baseline: {
      head78923a6: {
        stage96: readJsonSafe(path.join(OUT_ROOT, 'baseline', 'head-78923a6', 'stage96-proof.json')),
        stage95: readJsonSafe(path.join(OUT_ROOT, 'baseline', 'head-78923a6', 'stage95-proof.json')),
      },
    },
  };
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  console.log(`[stage112a] proof → ${path.relative(REPO, proofPath)} (targets=${results.length})`);
}

main();
