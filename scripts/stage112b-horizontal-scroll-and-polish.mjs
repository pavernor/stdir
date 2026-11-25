#!/usr/bin/env node
/**
 * STAGE112B — bukti terukur (1) driver gulir horizontal pada halaman tanpa rentang
 * vertikal (maxScrollY === 0) dan (2) perbaikan umum sisi kandidat/probe yang
 * terbuka darinya, pada 2 situs target:
 *   - garonzi1925  : arsip horizontal (Lenis, `overflow:hidden`) — sebelumnya
 *                    static-fallback + 5 stop VACUOUS + 3 gagal layout soft-wrap.
 *   - polpharmabiologics : residual tunggal `visual:0.25` (strip kanvas 15px, wordmark
 *                    svg ber-currentColor, chevron ber-mask CSS).
 *
 * Jalur yang direplikasi persis = jalur RAW: `stdir export --trace <trace>
 * --out <dir> --build --verify-offline --verify-visual --portable` ×2
 * (app = run 1 + REPORT.md, verify2 = run 2 determinisme).
 *
 *   node scripts/stage112b-horizontal-scroll-and-polish.mjs --with-probe   # probe live 2 situs + export ×2 + ringkasan
 *   node scripts/stage112b-horizontal-scroll-and-polish.mjs                # export ×2 dari trace yang ada + ringkasan
 *   node scripts/stage112b-horizontal-scroll-and-polish.mjs --summary-only # hanya menulis proof.json
 *
 * Angka BEFORE dibaca dari log STAGE112A (read-only: `runs/stage112a/<slug>/verify2.log`),
 * yaitu HEAD baseline 390bfcd. Batasan keras: `runs/raw-*`, `runs/cohort75/*`,
 * `runs/stage95-*`, `runs/stage96-*`, `runs/stage112a/*` TIDAK PERNAH ditulis.
 * Semua keluaran ke `runs/stage112b/`. Ambang beku tidak disentuh.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_ROOT = path.join(REPO, 'runs', 'stage112b');
const STAGE112A_ROOT = path.join(REPO, 'runs', 'stage112a');
const STDIR_BIN = path.join(REPO, 'crates', 'stdir-cli', 'target', 'release', 'stdir');
const WITH_PROBE = process.argv.includes('--with-probe');
const SUMMARY_ONLY = process.argv.includes('--summary-only');

/** Profil probe `strict` — identik dengan preset STAGE102 (parameter teruji STAGE95–112A). */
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
    /** Log STAGE112A (read-only, HEAD 390bfcd) — sumber angka BEFORE. */
    beforeLog: path.join(STAGE112A_ROOT, 'polpharmabiologics', 'verify2.log'),
    watchVisual: ['visual:0.00', 'visual:0.25', 'visual:0.50', 'visual:0.75', 'visual:1.00'],
  },
  {
    slug: 'garonzi1925',
    url: 'https://archivio.garonzi1925.com/',
    mode: 'live',
    beforeLog: path.join(STAGE112A_ROOT, 'garonzi1925', 'verify2.log'),
    watchVisual: ['visual:0.00', 'visual:0.25', 'visual:0.50', 'visual:0.75', 'visual:1.00'],
  },
];

const FROZEN_ROOTS = ['raw-', 'cohort75', 'stage95-', 'stage96-', 'stage112a']
  .map((name) => path.join(REPO, 'runs', name));

/** Penjaga: jalur keluaran tidak boleh berada di dalam direktori beku. */
function assertWritableOut(target) {
  const abs = path.resolve(target);
  for (const frozen of FROZEN_ROOTS) {
    if (abs === frozen || abs.startsWith(frozen + path.sep)) {
      throw new Error(`STAGE112B menolak menulis ke direktori beku: ${abs}`);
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
  const reference = {};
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
    m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED|NOT-APPLICABLE): (visual:\S+) \((.*)\)\s*$/.exec(line);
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
      continue;
    }
    m = /^\[demo\] contract (PASS|FAIL|VACUOUS|UNVERIFIED|NOT-APPLICABLE): (reference:\S+ [^(]+?) \((.*)\)\s*$/.exec(line);
    if (m) reference[m[2].trim()] = { status: m[1].toLowerCase(), detail: m[3] };
  }
  const verdict = /\[demo\] VERDICT (\w+): (\d+) pass, (\d+) fail, (\d+) unverified(?:, (\d+) vacuous)?/.exec(text);
  const offline = /\[export\] offline : ok=(\w+) det=(\w+)/.exec(text);
  const fails = [...text.matchAll(/^\[demo\] contract FAIL: (\S+)/gm)].map((x) => x[1]);
  const vacuous = [...text.matchAll(/^\[demo\] contract VACUOUS: (\S+)/gm)].map((x) => x[1]);
  const unverified = [...text.matchAll(/^\[demo\] contract UNVERIFIED: (\S+)/gm)].map((x) => x[1]);
  const timeContracts = [...text.matchAll(/^\[demo\] contract (PASS|FAIL|UNVERIFIED): time:\S+/gm)];
  return {
    found: Boolean(verdict),
    verdict: verdict ? verdict[1].toLowerCase() : null,
    pass: verdict ? Number(verdict[2]) : null,
    fail: verdict ? Number(verdict[3]) : null,
    unverified: verdict ? Number(verdict[4]) : null,
    vacuous: verdict ? Number(verdict[5] ?? 0) : 0,
    fails,
    vacuousChecks: vacuous,
    unverifiedChecks: unverified,
    layoutPass: Object.values(layout).filter((v) => v.status === 'pass').length,
    timeContractPass: timeContracts.filter((x) => x[1] === 'PASS').length,
    layout,
    visual,
    reference,
    offline: offline ? { ok: offline[1] === 'true', deterministic: offline[2] === 'true' } : null,
  };
}

/** Ringkasan satu situs: before (log STAGE112A) vs after (2 run baru). */
function summarizeTarget(target, after) {
  const beforeText = fs.existsSync(target.beforeLog) ? fs.readFileSync(target.beforeLog, 'utf8') : '';
  const before = parseContractLog(beforeText);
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
  const visualKeys = Object.keys({ ...before.visual, ...r1.visual });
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
      fails: before.fails,
      vacuousChecks: before.vacuousChecks,
      unverifiedChecks: before.unverifiedChecks,
      visual: before.visual,
      reference: before.reference,
      offline: before.offline,
    },
    after: {
      verdict: r1.verdict,
      pass: r1.pass,
      fail: r1.fail,
      unverified: r1.unverified,
      vacuous: r1.vacuous,
      layoutFailCount: afterLayoutFails.length,
      layoutPass: r1.layoutPass,
      timeContractPass: r1.timeContractPass,
      fails: r1.fails,
      vacuousChecks: r1.vacuousChecks,
      unverifiedChecks: r1.unverifiedChecks,
      visual: r1.visual,
      reference: r1.reference,
      offline: after.offline,
    },
    deterministic: r1.verdict === r2.verdict && r1.pass === r2.pass && r1.fail === r2.fail
      && r1.unverified === r2.unverified && r1.vacuous === r2.vacuous
      && JSON.stringify(r1.fails) === JSON.stringify(r2.fails)
      && JSON.stringify(Object.entries(r1.visual).map(([k, v]) => [k, v.status, v.lift]))
        === JSON.stringify(Object.entries(r2.visual).map(([k, v]) => [k, v.status, v.lift]))
      && JSON.stringify(Object.entries(r1.reference).map(([k, v]) => [k, v.status]))
        === JSON.stringify(Object.entries(r2.reference).map(([k, v]) => [k, v.status])),
    watchVisual: Object.fromEntries((target.watchVisual ?? visualKeys).map((name) => [name, stop(name)])),
    residualLayoutFails: afterLayoutFails.map(([id, v]) => ({ id, delta: v.delta })),
  };
}

/** Bukti driver gulir dari trace (metadata.scrollDriver + referenceFrames + kanal baru). */
function traceEvidence(tracePath) {
  if (!fs.existsSync(tracePath)) return null;
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  const md = trace.metadata ?? {};
  const driver = md.scrollDriver ?? null;
  const frames = Array.isArray(md.referenceFrames) ? md.referenceFrames : [];
  return {
    elements: Array.isArray(trace.elements) ? trace.elements.length : null,
    totalScrollHeight: md.totalScrollHeight ?? null,
    viewport: md.viewport ?? null,
    scrollDriver: driver
      ? {
          driver: driver.driver,
          method: driver.method,
          selector: driver.selector ?? null,
          readyAfterMs: driver.readyAfterMs ?? null,
          wheelMovedPx: driver.wheelMovedPx ?? null,
          windowMax: driver.windowMax ?? null,
          horizontal: driver.horizontal ?? null,
          transform: driver.transform ?? null,
        }
      : null,
    referenceFrames: frames.map((f) => ({ progress: f.progress, offsetY: f.offsetY, stable: f.stable, settleClass: f.settleClass ?? null })),
    scrollSettle: md.scrollSettle
      ? { samples: md.scrollSettle.samples, converged: md.scrollSettle.converged, offTarget: md.scrollSettle.offTarget ?? 0 }
      : null,
    canvasBackground: md.canvasBackground ?? null,
    styleHiddenElements: trace.elements?.filter((e) => e.hid === 1).length ?? 0,
    revealAggregateElements: trace.elements?.filter((e) => e.agg === 1).length ?? 0,
    maskedIconElements: trace.elements?.filter((e) => e.mask).length ?? 0,
    multiPhaseSvg: (trace.elements ?? [])
      .filter((e) => e.tag === 'svg' && Array.isArray(e.canvasFrames) && e.canvasFrames.length >= 2)
      .map((e) => ({ id: e.id, rect: e.rect, frames: e.canvasFrames.length })),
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
    const traceDir = slugDir;
    const tracePath = path.join(traceDir, 'trace.json');

    if (!SUMMARY_ONLY) {
      fs.mkdirSync(slugDir, { recursive: true });
      if (WITH_PROBE || !fs.existsSync(tracePath)) {
        // Probe live (profil strict) — seluruh artefak ke runs/stage112b/<slug>.
        for (const name of fs.readdirSync(slugDir)) {
          if (['app', 'verify2'].includes(name)) continue;
          fs.rmSync(path.join(slugDir, name), { recursive: true, force: true });
        }
        console.log(`[stage112b] probing ${target.slug} (${target.url}) → ${traceDir}`);
        const probe = run('npx', ['tsx', 'src/probe/run.ts', '--url', target.url, '--out', traceDir, ...STRICT_PROBE_ARGS, '--channel', 'chrome'], { timeout: 2400000 });
        fs.writeFileSync(path.join(slugDir, 'probe.log'), probe.text);
        process.stdout.write(probe.text.split('\n').filter((l) => l.startsWith('[probe]')).join('\n') + '\n');
      }
      if (!fs.existsSync(tracePath)) throw new Error(`trace tidak ada: ${tracePath}`);

      for (const [name, logName] of [['app', 'export.log'], ['verify2', 'verify2.log']]) {
        const outDir = assertWritableOut(path.join(slugDir, name));
        console.log(`[stage112b] export ${target.slug} → ${outDir}`);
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
      console.log(`[stage112b] ${target.slug}: log kontrak belum lengkap (run1=${run1.found} run2=${run2.found}) — dilewati`);
      continue;
    }
    const summary = summarizeTarget(target, {
      run1,
      run2,
      offline: m1?.offlineVerification
        ? { ok: Boolean(m1.offlineVerification.ok), deterministic: Boolean(m1.offlineVerification.deterministic), run2Deterministic: Boolean(m2?.offlineVerification?.deterministic) }
        : null,
    });
    summary.trace = traceEvidence(tracePath);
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

    console.log(`\n[stage112b] ${target.slug}`);
    console.log(`  verdict   : ${summary.before.verdict?.toUpperCase()} ${summary.before.pass}/${summary.before.fail}/${summary.before.unverified}/${summary.before.vacuous}  →  ${summary.after.verdict?.toUpperCase()} ${summary.after.pass}/${summary.after.fail}/${summary.after.unverified}/${summary.after.vacuous}  (det×2=${summary.deterministic})`);
    console.log(`  layoutFail: ${summary.before.layoutFailCount} → ${summary.after.layoutFailCount}  (layout PASS=${summary.after.layoutPass}, time PASS=${summary.after.timeContractPass})`);
    for (const [name, s] of Object.entries(summary.watchVisual)) {
      if (!s.before && !s.after) continue;
      const fmt = (v) => (v ? `${v.status.toUpperCase().padEnd(7)} score=${v.score ?? '-'} lift=${v.lift ?? '-'}` : '(tidak diukur)').padEnd(46);
      console.log(`  ${name.padEnd(12)} ${fmt(s.before)} → ${fmt(s.after)} Δlift=${s.liftDelta ?? '-'}`);
    }
    const driver = summary.trace?.scrollDriver;
    if (driver) console.log(`  driver    : ${driver.driver} (${driver.method}) selector=${driver.selector ?? '-'}${driver.horizontal ? ` axis=x range=${driver.horizontal.range}px wheel=${driver.horizontal.movedPx}px` : ''}${driver.windowMax !== null ? ` windowMax=${driver.windowMax}` : ''}`);
    console.log(`  refFrames : ${summary.trace?.referenceFrames.map((f) => `${f.progress}:${f.stable ? 'stable' : 'UNSTABLE'}@${f.offsetY}`).join(' ')}`);
    if (summary.export.run1?.source) console.log(`  REPORT.md : Source URL = ${summary.export.run1.source.url} | Title = ${summary.export.run1.source.title}`);
    console.log('');
  }

  // ── Bukti pendukung (dibaca dari berkas bila ada; tidak menghalangi penulisan proof) ──
  const readJsonSafe = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
  const readTextSafe = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const LOG_DIR = path.join(OUT_ROOT, 'logs');
  // (a) Test final vs kode baseline: setiap blok test baru harus gagal dengan asersinya.
  const baselineSummary = readTextSafe(path.join(LOG_DIR, 'unit-on-baseline-SUMMARY.txt'));
  const unitTestsOnBaseline = baselineSummary
    ? baselineSummary.split('\n').filter((l) => l.includes(' :: ')).map((l) => {
        const [file, first] = l.split(' :: ');
        return { log: `runs/stage112b/logs/${file}.log`, passedOnBaseline: !first, firstFailureOnBaseline: first || null };
      })
    : [];
  // (b) Evaluasi stash@{0} (wip-dupTextHiddenIds-illoca): A/B aturan terhadap trace di disk.
  const stashLog = readTextSafe(path.join(LOG_DIR, 'stash-ab.log'));
  const stashEvaluation = stashLog
    ? stashLog.split('\n').filter((l) => /elements=\d+/.test(l)).map((l) => {
        const m = /^(\S+)\s+elements=(\d+)\s+dupPairs=(\d+)/.exec(l);
        return m ? { trace: m[1], elements: Number(m[2]), dupPairs: Number(m[3]) } : null;
      }).filter(Boolean)
    : [];

  // (c) Perbandingan regresi per situs/stop: BASELINE (STAGE112A) vs SESUDAH.
  // Bukti stage96 membungkus kontrak di `visualContract`; stage95 meletakkannya di
  // level situs — satu akses untuk keduanya.
  const contractOf = (site) => site?.visualContract ?? site;
  const liftsOf = (site) => Object.fromEntries(
    (contractOf(site)?.runs ?? []).flatMap((r, i) => Object.entries(r.visuals ?? {}).map(([k, v]) => [`${k.replace('visual:', '')}#${i}`, v])),
  );
  const compareRegression = (baselineProof, afterProof) => {
    if (!baselineProof || !afterProof) return null;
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
  };

  const baselineProofs = {
    head390bfcd: {
      // Kode 33ff7d6 → 390bfcd identik (hanya docs) → bukti regresi STAGE112A
      // (read-only) adalah pengukuran BASELINE pada trace beku yang sama.
      source: 'runs/stage112a/stage96/proof.json, runs/stage112a/stage95/proof.json (HEAD 33ff7d6 ≡ 390bfcd: hanya docs)',
      stage96: readJsonSafe(path.join(STAGE112A_ROOT, 'stage96', 'proof.json')),
      stage95: readJsonSafe(path.join(STAGE112A_ROOT, 'stage95', 'proof.json')),
    },
  };
  const regressionProofs = {
    stage96: readJsonSafe(path.join(OUT_ROOT, 'stage96', 'proof.json')),
    stage95: readJsonSafe(path.join(OUT_ROOT, 'stage95', 'proof.json')),
  };

  const proofPath = assertWritableOut(path.join(OUT_ROOT, 'proof.json'));
  const proof = {
    stage: 'STAGE112B',
    title: 'Driver gulir horizontal pada halaman tanpa rentang vertikal (maxScrollY === 0), reproduksi setara di kandidat, & perbaikan umum polish (agregat reveal, sub-pohon tersembunyi-gaya, presisi metrik teks, warna kanvas dokumen, frame wordmark svg kecil, ikon ber-mask CSS)',
    generatedAt: new Date().toISOString(),
    baselineHead: '390bfcd',
    frozenThresholds: { MIN_LIFT: 0.25, VACUOUS_BASELINE: 0.985, stabilityThreshold: 0.995, spillMax: 0.05, scrollWTolerancePx: 2 },
    siteHardcoding: false,
    targets: results,
    regression: regressionProofs,
    baseline: baselineProofs,
    evidence: {
      unitTestsOnBaseline,
      stashEvaluation,
      stashDecision: 'stash@{0} (wip-dupTextHiddenIds-illoca) TIDAK diintegrasikan dan tidak di-drop: aturan "teks sama + parent sama + rect ≤ 40px" menyembunyikan teks sah pada kohort regresi (14islands huruf split-text ll/ff, lume-land kata kunci kode, resend tumpukan HTTP 200:) — lihat logs/stash-ab.log.',
      regressionComparison: {
        stage96: compareRegression(baselineProofs.head390bfcd.stage96, regressionProofs.stage96),
        stage95: compareRegression(baselineProofs.head390bfcd.stage95, regressionProofs.stage95),
      },
    },
  };
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  console.log(`[stage112b] proof → ${path.relative(REPO, proofPath)} (targets=${results.length})`);

  for (const [name, cmp] of Object.entries(proof.evidence.regressionComparison)) {
    if (!cmp) continue;
    console.log(`[stage112b] regresi ${name}: ${JSON.stringify(cmp.afterSummary)} statusDowngrade=${JSON.stringify(cmp.statusDowngrades)} liftDropsBeyondNoise=${JSON.stringify(cmp.liftDropsBeyondNoise)}`);
    for (const site of cmp.sites) {
      const lifts = site.stops.filter((s) => s.stop.endsWith('#0'))
        .map((s) => `${s.stop.split('#')[0]}:${s.before?.lift ?? '-'}→${s.after?.lift ?? '-'}`).join(' ');
      console.log(`  ${site.slug.padEnd(14)} ${String(site.verdict.before).padEnd(5)}→${String(site.verdict.after).padEnd(5)} ${site.pass.before}/${site.fail.before}→${site.pass.after}/${site.fail.after} vac=${site.vacuous.after} det=${site.deterministic.after}  ${lifts}`);
    }
  }
}

main();
