#!/usr/bin/env node
/**
 * STAGE109 — Zero-Touch Blind Held-Out Wave 3 (4 situs produksi baru)
 *
 * Blind measurement ONLY: tidak mengubah src/ atau scripts/demo-run.ts.
 * Runs per situs (try/catch per situs — 1 kegagalan tidak menghentikan batch):
 *   1. Probe: src/probe/run.ts — parameter IDENTIK STAGE96 (1440x900,
 *      --max-elements 600, --max-keyframes 80, --max-text-length 0,
 *      --dense-step 25, --time-window 6000, --time-runs 2,
 *      --interaction-discover, --channel chrome, timeout 600000).
 *      Fallback framer.com HANYA untuk blokir anti-bot/HTTP 403/429/CAPTCHA.
 *   2. Gate A ×2: scripts/demo-run.ts --offline --channel chrome (toleransi beku).
 *   3. Gate B ×2: src/compiler/export-app.ts --build --verify-offline
 *      (1440/1024/768/390, spill < 5%, scrollW <= vw+2, 0 broken/bad/err).
 *
 * Env: STAGE109_REUSE_PROBE=1 (lewati probe bila trace sudah ada),
 *      STAGE109_ONLY=<csv-slug> (filter situs).
 *
 * Output: runs/stage109-blind-wave3/proof.json (selalu tertulis lengkap),
 *         runs/stage109-blind-wave3/shots/<slug>/ (Run-1 screenshots + contract.json),
 *         runs/stage109-blind-wave3/traces/<slug>/trace.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, 'runs', 'stage109-blind-wave3');
const TARGETS = [
  { slug: 'stripe', url: 'https://stripe.com/' },
  { slug: 'vercel', url: 'https://vercel.com/' },
  { slug: 'raycast', url: 'https://www.raycast.com/' },
  { slug: 'supabase', url: 'https://supabase.com/' },
  { slug: 'dixonbaxi', url: 'https://www.dixonbaxi.com/' },
  { slug: 'clerk', url: 'https://clerk.com/' },
];
/** Fallback pra-deklarasi TUNGGAL — hanya untuk blokir HTTP/anti-bot/CAPTCHA saat probe. */
const FALLBACK = { slugSuffix: '-via-framer', url: 'https://www.framer.com/' };
const ANTI_BOT_RE = /(403|429|captcha|challenge|access denied|blocked|bot[- ]?detect|attention required|cf-mitigated|datadome|cloudflare|are you a robot|verify you are human)/i;

const REUSE_PROBE = process.env.STAGE109_REUSE_PROBE === '1';
const FILTER = process.env.STAGE109_ONLY ? new Set(process.env.STAGE109_ONLY.split(',')) : null;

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
    const tail = `${(r.stdout ?? '').slice(-1500)}\n${(r.stderr ?? '').slice(-1500)}`;
    const err = new Error(`[${label}] exited status=${r.status} signal=${r.signal} (timeout=${timeout}ms):\n${tail}`);
    err.label = label;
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
      visuals[c.name] = {
        status: c.status,
        score: sm ? Number(sm[1]) : null,
        lift: m ? Number(m[1]) : null,
        detail: c.detail?.slice(0, 300),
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

/** Taksonomi §5 kontrak — klasifikasi fail/error ke kategori jujur. */
function classify(contractSummary, exportSummary) {
  const cats = new Set();
  if (contractSummary?.runs) {
    for (const r of contractSummary.runs) {
      for (const f of r.fails ?? []) {
        if (f.startsWith('visual:')) cats.add('visual-lift');
        else if (f.startsWith('layout:')) cats.add('layout');
        else if (f.startsWith('occlusion:')) cats.add('occlusion');
        else if (f.startsWith('media')) cats.add('media');
        else cats.add('other-contract');
      }
      for (const v of r.vacuousChecks ?? []) if (v.startsWith('visual:')) cats.add('vacuous');
    }
    if (contractSummary.deterministic === false) cats.add('nondeterministic');
  }
  if (exportSummary && exportSummary.ok === false && !exportSummary.error) cats.add('export-spill');
  if (exportSummary?.deterministic === false) cats.add('nondeterministic');
  return [...cats];
}

/** Telemetri diagnostik baca-saja dari trace.json hasil probe. */
function traceTelemetry(tracePath) {
  try {
    const t = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
    const els = Array.isArray(t.elements) ? t.elements : [];
    const meta = t.metadata ?? {};
    const denseRasterCount = els.filter((e) => e && e.denseRaster).length;
    const canvasFramesCount = els.reduce((a, e) => a + (Array.isArray(e?.canvasFrames) ? e.canvasFrames.length : 0), 0);
    let maxOffsetDelta = null;
    const refs = Array.isArray(meta.referenceFrames) ? meta.referenceFrames : [];
    const settled = Array.isArray(meta.settledGeometry) ? meta.settledGeometry : [];
    const byProg = new Map(settled.map((s) => [s.progress, s.scrollY]));
    let max = 0;
    let any = false;
    for (const r of refs) {
      const sy = byProg.get(r.progress);
      if (typeof sy === 'number' && typeof r.offsetY === 'number') {
        any = true;
        max = Math.max(max, Math.abs(r.offsetY - sy));
      }
    }
    maxOffsetDelta = any ? Number(max.toFixed(3)) : null;
    return {
      url: meta.url ?? null,
      rawDomNodeCount: meta.rawDomNodeCount ?? null,
      elementCount: meta.elementCount ?? null,
      denseRasterCount,
      canvasFramesCount,
      maxRefOffsetVsSettledScrollY: maxOffsetDelta,
      scrollSteps: Array.isArray(meta.scrollSteps) ? meta.scrollSteps.length : null,
      totalScrollHeight: meta.totalScrollHeight ?? null,
      renderingParadigm: meta.renderingParadigm ?? null,
    };
  } catch (e) {
    return { error: shortErr(e) };
  }
}

async function probeSite(target, probeDir) {
  const tracePath = path.join(probeDir, 'trace.json');
  if (REUSE_PROBE && fs.existsSync(tracePath)) {
    const t = traceTelemetry(tracePath);
    let usedUrl = target.url;
    try { usedUrl = JSON.parse(fs.readFileSync(tracePath, 'utf8'))?.metadata?.url ?? target.url; } catch { /* keep */ }
    return { usedUrl, usedFallback: false, probeDurationSec: null, parityPassTriggered: null, telemetry: t, reused: true };
  }
  const candidates = [target.url];
  let usedFallback = false;
  let lastErr = null;
  let lastOut = '';
  let probeDurationSec = null;
  let parityPassTriggered = null;
  let usedUrl = target.url;
  for (const candidateUrl of candidates) {
    fs.rmSync(probeDir, { recursive: true, force: true });
    fs.mkdirSync(probeDir, { recursive: true });
    console.log(`[stage109] probing ${target.slug} (${candidateUrl})...`);
    const t0 = Date.now();
    try {
      const r = run('npx', ['tsx', 'src/probe/run.ts', '--url', candidateUrl, '--out', probeDir, ...PROBE_ARGS], `${target.slug}:probe`, { timeout: PROBE_TIMEOUT });
      probeDurationSec = Number(((Date.now() - t0) / 1000).toFixed(1));
      parityPassTriggered = (r.stdout.match(/parity pass/g) ?? []).length;
      usedUrl = candidateUrl;
      lastOut = r.stdout;
      break;
    } catch (err) {
      lastErr = err;
      lastOut = err.output ?? '';
      console.error(`[stage109] probe failed for ${candidateUrl}: ${shortErr(err)}`);
      // Fallback framer HANYA untuk blokir anti-bot/HTTP — bukan kegagalan visual.
      if (!usedFallback && ANTI_BOT_RE.test(`${shortErr(err)}\n${lastOut.slice(-2000)}`)) {
        usedFallback = true;
        candidates.push(FALLBACK.url);
        console.error(`[stage109] anti-bot/HTTP block terdeteksi pada ${target.slug} — mencoba fallback pra-deklarasi ${FALLBACK.url}`);
      } else {
        break;
      }
    }
  }
  if (!fs.existsSync(tracePath)) {
    const e = new Error(`[${target.slug}:probe] trace.json missing after all candidates. lastErr=${shortErr(lastErr)}`);
    e.category = usedFallback || ANTI_BOT_RE.test(shortErr(lastErr)) ? 'anti-bot' : 'probe-crash';
    throw e;
  }
  return { usedUrl, usedFallback, probeDurationSec, parityPassTriggered, telemetry: traceTelemetry(tracePath), reused: false, probeLogTail: lastOut.slice(-800) };
}

async function evaluateVisualContract(slug, srcDir, reps, tmpRoot) {
  const runs = [];
  const errors = [];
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
        demoOut = run(
          'npx',
          ['tsx', 'scripts/demo-run.ts', '--slug', slug, '--spec-dir', workSpecDir, '--generated-dir', workGenDir, '--playground', workPlayDir, '--port', String(curPort), '--offline', '--channel', 'chrome'],
          `${slug}:r${rep}:demo`,
          { allowExit1: true, timeout: 480000 },
        );
      } finally {
        const artPath = path.join(workSpecDir, 'proof', 'artifact.json');
        if (fs.existsSync(artPath)) {
          try {
            const art = JSON.parse(fs.readFileSync(artPath, 'utf8'));
            killPid(art.serverPid ?? null);
          } catch { /* best effort */ }
        }
      }

      const contractPath = path.join(workSpecDir, 'proof', 'contract.json');
      if (!fs.existsSync(contractPath)) {
        throw new Error(`[${slug}:r${rep}:demo] contract.json missing:\n${(demoOut?.stdout ?? '').slice(-1200)}\n${(demoOut?.stderr ?? '').slice(-1200)}`);
      }
      const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
      const summary = summarizeRun(contract);
      runs.push(summary);

      if (rep === 1) {
        const shotDest = path.join(OUT_DIR, 'shots', slug);
        fs.mkdirSync(shotDest, { recursive: true });
        const proofDir = path.join(workSpecDir, 'proof');
        for (const f of fs.readdirSync(proofDir)) {
          fs.copyFileSync(path.join(proofDir, f), path.join(shotDest, f));
        }
      }
      console.log(`[stage109] ${slug} demo r${rep}: ${summary.verdict.toUpperCase()} (${summary.pass}/${summary.fail}/${summary.unverified}/${summary.vacuous}) fails=[${summary.fails.join(', ')}] vac=[${summary.vacuousChecks.join(', ')}]`);
    } catch (err) {
      errors.push(`r${rep}: ${shortErr(err)}`);
      console.error(`[stage109] ${slug} demo r${rep} ERROR: ${shortErr(err)}`);
    } finally {
      fs.rmSync(workPlayDir, { recursive: true, force: true });
      fs.rmSync(workGenDir, { recursive: true, force: true });
    }
  }
  if (runs.length === 0) {
    const e = new Error(`demo-error: ${errors.join(' | ')}`);
    e.category = 'demo-error';
    throw e;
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
    errors: errors.length ? errors : undefined,
  };
}

function evaluateExportApp(slug, tracePath, tmpRoot) {
  const appDir = path.join(tmpRoot, `${slug}-app`);
  try {
    const res = run(
      'npx',
      ['tsx', 'src/compiler/export-app.ts', '--trace', tracePath, '--out', appDir, '--build', '--verify-offline'],
      `${slug}:export-app`,
      { allowExit1: true, timeout: 600000 },
    );
    const manifestPath = path.join(appDir, 'export-manifest.json');
    if (!fs.existsSync(manifestPath)) {
      const e = new Error(`export-error: export-manifest.json missing: ${(res.stderr ?? '').slice(-800)}`);
      e.category = 'export-error';
      throw e;
    }
    // Simpan manifest sebagai bukti baca-saja untuk diagnosa.
    const shotDest = path.join(OUT_DIR, 'shots', slug);
    fs.mkdirSync(shotDest, { recursive: true });
    fs.copyFileSync(manifestPath, path.join(shotDest, 'export-manifest.json'));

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
      `[stage109] ${slug} export: ok=${summary.ok} det=${summary.deterministic} fonts=${summary.fontsCaptured} media=${summary.mediaCopied}/${summary.mediaReferenced} ` +
        `t768=${summary.tablet768 ? `${(summary.tablet768.spillRate * 100).toFixed(1)}%/${summary.tablet768.scrollWidth}` : '-'} ` +
        `t1024=${summary.tablet1024 ? `${(summary.tablet1024.spillRate * 100).toFixed(1)}%/${summary.tablet1024.scrollWidth}` : '-'} ` +
        `m390=${summary.mobile390 ? `${(summary.mobile390.spillRate * 100).toFixed(1)}%/${summary.mobile390.scrollWidth}` : '-'}`,
    );
    return summary;
  } catch (err) {
    if (err.category === 'export-error') throw err;
    const e = new Error(`export-error: ${shortErr(err)}`);
    e.category = 'export-error';
    throw e;
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage109-'));
const results = [];

try {
  for (const target of TARGETS) {
    if (FILTER && !FILTER.has(target.slug)) continue;
    const probeDir = path.join(OUT_DIR, 'traces', target.slug);
    const tracePath = path.join(probeDir, 'trace.json');
    const entry = { slug: target.slug, declaredUrl: target.url, status: 'ok', taxonomy: [] };
    try {
      // ── Probe (dengan fallback anti-bot pra-deklarasi) ──
      let probeInfo;
      try {
        probeInfo = await probeSite(target, probeDir);
      } catch (err) {
        entry.status = err.category === 'anti-bot' ? 'probe-error-antibot' : 'probe-error';
        entry.taxonomy.push(err.category ?? 'probe-crash');
        entry.probe = { error: shortErr(err) };
        results.push(entry);
        continue;
      }
      entry.url = probeInfo.usedUrl;
      entry.usedFallback = probeInfo.usedFallback;
      entry.probe = {
        durationSec: probeInfo.probeDurationSec,
        parityPassTriggered: probeInfo.parityPassTriggered,
        reused: probeInfo.reused ?? false,
        ...probeInfo.telemetry,
      };

      // ── Gate A: visual scroll fidelity ×2 ──
      try {
        entry.visualContract = await evaluateVisualContract(target.slug, probeDir, 2, tmpRoot);
      } catch (err) {
        entry.status = 'demo-error';
        entry.taxonomy.push('demo-error');
        entry.visualContract = { error: shortErr(err) };
      }

      // ── Gate B: export multi-viewport offline ×2 ──
      try {
        entry.exportApp = evaluateExportApp(target.slug, tracePath, tmpRoot);
      } catch (err) {
        if (entry.status === 'ok') entry.status = 'export-error';
        entry.taxonomy.push('export-error');
        entry.exportApp = { ok: false, error: shortErr(err) };
      }

      entry.taxonomy = [...new Set([...entry.taxonomy, ...classify(entry.visualContract, entry.exportApp)])];
      results.push(entry);
    } catch (err) {
      // Pengaman terakhir per situs — batch tidak pernah berhenti.
      entry.status = entry.status === 'ok' ? 'error' : entry.status;
      entry.taxonomy = [...new Set([...entry.taxonomy, 'unexpected-error'])];
      entry.fatalError = shortErr(err);
      results.push(entry);
      console.error(`[stage109] ${target.slug} unexpected error (dicatat, lanjut batch): ${shortErr(err)}`);
    }
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// Bukti zero-touch: diff src/ + scripts/demo-run.ts harus kosong.
let zeroTouchDiffEmpty = null;
try {
  const g = spawnSync('git', ['diff', '--quiet', '--', 'src/', 'scripts/demo-run.ts'], { cwd: REPO, encoding: 'utf8' });
  zeroTouchDiffEmpty = g.status === 0;
} catch { /* abaikan */ }

const visualFullPass = results.filter((r) => r.visualContract?.verdict === 'pass').length;
const exportPass = results.filter((r) => r.exportApp?.ok === true).length;
const measured = results.filter((r) => r.visualContract?.runs?.length).length;
let visualStopsPass = 0;
let visualStopsTotal = 0;
let vacuousTotal = 0;
let unverifiedTotal = 0;
for (const r of results) {
  const run1 = r.visualContract?.runs?.[0];
  if (!run1) continue;
  for (const [k, v] of Object.entries(run1.visuals)) {
    visualStopsTotal += 1;
    if (v.status === 'pass') visualStopsPass += 1;
  }
  vacuousTotal += run1.vacuous ?? 0;
  unverifiedTotal += run1.unverified ?? 0;
}
const allDeterministic = results.every((r) => (r.visualContract?.runs?.length ? r.visualContract.deterministic : true) && (r.exportApp?.deterministic !== undefined ? r.exportApp.deterministic : true));

let baselineHead = 'unknown';
try {
  baselineHead = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim() || 'unknown';
} catch { /* abaikan */ }

const proof = {
  stage: 'STAGE109',
  kind: 'zero-touch blind held-out wave 3 — first-shot blind pass rate, tanpa perubahan kode',
  generatedAt: new Date().toISOString(),
  baselineHead,
  frozen: {
    minLift: 0.25,
    vacuousBaseline: 0.985,
    stabilityThreshold: 0.995,
    spillMax: 0.05,
    scrollWTolerancePx: 2,
    viewports: ['1440x900', '1024x768', '768x1024', '390x844'],
  },
  probeParams: { viewport: '1440x900', args: PROBE_ARGS, timeoutMs: PROBE_TIMEOUT, nodeOptions: '--max-old-space-size=8192' },
  env: { reuseProbe: REUSE_PROBE, only: process.env.STAGE109_ONLY ?? null },
  fallbackDeclared: { url: FALLBACK.url, onlyFor: 'HTTP 403/429/CAPTCHA/anti-bot saat probe — bukan kegagalan visual/layout' },
  zeroTouch: { srcAndDemoRunDiffEmpty: zeroTouchDiffEmpty },
  totals: {
    sitesDeclared: TARGETS.length,
    sitesMeasured: results.length,
    visualFullPass,
    visualFullPassOfMeasured: `${visualFullPass}/${measured}`,
    visualStopsPass: `${visualStopsPass}/${visualStopsTotal}`,
    exportPass,
    exportPassOfMeasured: `${exportPass}/${results.filter((r) => r.exportApp && !r.exportApp.error).length}`,
    vacuousTotal,
    unverifiedTotal,
    allDeterministic,
    errors: results.filter((r) => r.status !== 'ok').map((r) => ({ slug: r.slug, status: r.status, taxonomy: r.taxonomy })),
  },
  sites: results,
};
fs.writeFileSync(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(
  `\n[stage109] SUMMARY: measured=${results.length}/${TARGETS.length} visualFullPass=${visualFullPass} visualStops=${visualStopsPass}/${visualStopsTotal} ` +
    `exportPass=${exportPass} vacuous=${vacuousTotal} unverified=${unverifiedTotal} deterministic=${allDeterministic} zeroTouchDiffEmpty=${zeroTouchDiffEmpty}`,
);
for (const s of results) {
  const r1 = s.visualContract?.runs?.[0];
  const lifts = r1
    ? Object.entries(r1.visuals).map(([k, v]) => `${k.replace('visual:', '')}:${v.status === 'pass' ? '✓' : v.status === 'vacuous' ? '~' : '✗'}${v.lift ?? '-'}`).join(' ')
    : '-';
  console.log(
    `  - ${s.slug.padEnd(12)} (${(s.url ?? s.declaredUrl).padEnd(34)}) status=${s.status.padEnd(12)} visual=${(s.visualContract?.verdict ?? 'ERR').toUpperCase().padEnd(10)} ` +
      (r1 ? `${r1.pass}/${r1.fail}/${r1.unverified}/${r1.vacuous} det=${s.visualContract.deterministic} ` : '') +
      `export=${s.exportApp ? (s.exportApp.ok ? 'PASS' : 'FAIL') : 'ERR'} tax=[${(s.taxonomy ?? []).join(',')}] ${r1 ? `[${lifts}]` : ''}`,
  );
}
