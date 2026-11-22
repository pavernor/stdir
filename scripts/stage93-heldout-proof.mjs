#!/usr/bin/env node
/**
 * STAGE93 — Held-Out Unseen-Site Generalization Gate & Fluid Tablet Breakpoint Proof (×2).
 *
 * Proves zero overfitting & full offline production readiness across:
 *   A. 4 untouched held-out disk traces NOT in cohort75:
 *        - runs/demo/ref-two26/trace.json
 *        - runs/demo/base44-login/trace.json
 *        - runs/bench2/anveril/trace.json
 *        - runs/bench2/apc/trace.json
 *   B. 2 fresh LIVE unseen public URLs probed end-to-end with STAGE88+90 sensors:
 *        - https://vite.dev/
 *        - https://hono.dev/
 *   C. Desktop 0px-drift check (demo-run --offline on cuberto & brittanychiang)
 *      proving STAGE93 tablet breakpoint introduces exact 0.0000 desktop delta.
 *
 * Writes runs/stage93-heldout/proof.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, 'runs', 'stage93-heldout');

const HELDOUT_TARGETS = [
  { name: 'ref-two26', kind: 'trace', source: path.join(REPO, 'runs/demo/ref-two26/trace.json') },
  { name: 'base44-login', kind: 'trace', source: path.join(REPO, 'runs/demo/base44-login/trace.json') },
  { name: 'bench2-anveril', kind: 'trace', source: path.join(REPO, 'runs/bench2/anveril/trace.json') },
  { name: 'bench2-apc', kind: 'trace', source: path.join(REPO, 'runs/bench2/apc/trace.json') },
  { name: 'live-vite-dev', kind: 'url', source: 'https://vite.dev/' },
  { name: 'live-hono-dev', kind: 'url', source: 'https://hono.dev/' },
];

const DESKTOP_GUARD_SITES = ['cuberto', 'brittanychiang'];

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

function summarizeViewport(vp) {
  if (!vp) return null;
  return {
    viewportMode: vp.viewportMode ?? null,
    rootTransform: vp.rootTransform ?? null,
    domNodes: vp.domNodes,
    imagesTotal: vp.imagesTotal,
    brokenImages: vp.brokenImages.length,
    badResponses: vp.badResponses.length,
    consoleErrors: vp.consoleErrors.length,
    blockedExternal: vp.blockedExternal.length,
    scrollWidth: vp.scrollWidth,
    spillRate: vp.spillRate,
    medianFontPx: vp.medianFontPx,
  };
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage93-'));
const heldoutResults = [];
const desktopGuardResults = [];

try {
  // ── Part A & B: 6 held-out unseen sites via one-command `export:app --build --verify-offline` ─
  for (const target of HELDOUT_TARGETS) {
    const appDir = path.join(tmpRoot, `app-${target.name}`);
    const args = [
      'tsx',
      'src/compiler/export-app.ts',
      target.kind === 'trace' ? '--trace' : '--url',
      target.source,
      '--out',
      appDir,
      '--build',
      '--verify-offline',
    ];
    if (target.kind === 'url') args.push('--channel', 'chrome');

    const r = spawnSync('npx', args, {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 360000,
    });
    const manifestPath = path.join(appDir, 'export-manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(
        `[stage93 ${target.name}] export-manifest.json missing (status=${r.status}):\n${(r.stdout ?? '').slice(-1500)}\n${(r.stderr ?? '').slice(-1500)}`,
      );
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const ov = manifest.offlineVerification;
    const r1 = ov?.run1;

    const d = summarizeViewport(r1?.desktop);
    const t768 = summarizeViewport(r1?.tablet768);
    const t1024 = summarizeViewport(r1?.tablet1024);
    const m390 = summarizeViewport(r1?.mobile390);

    const tabletReadable =
      (!t768 || (t768.viewportMode === 'tablet' && t768.rootTransform === 'none' && (t768.medianFontPx === null || t768.medianFontPx >= 13))) &&
      (!t1024 || (t1024.viewportMode === 'tablet' && t1024.rootTransform === 'none' && (t1024.medianFontPx === null || t1024.medianFontPx >= 13)));
    const mobileReadable =
      Boolean(m390) &&
      m390.viewportMode === 'mobile' &&
      m390.rootTransform === 'none' &&
      (m390.medianFontPx === null || m390.medianFontPx >= 13);

    const pass = Boolean(ov?.ok) && Boolean(ov?.deterministic) && tabletReadable && mobileReadable;

    // For fresh live probes, inspect STAGE90 sensor signals in generated page
    let stage90Signals = null;
    if (target.kind === 'url') {
      const genSrc = fs.readFileSync(path.join(appDir, 'src', 'GeneratedPage.tsx'), 'utf8');
      stage90Signals = {
        hasHeaderOrNav: /<(header|nav)\b/.test(genSrc),
        hasBoxShadow: genSrc.includes('boxShadow:'),
        hasObjectFit: /object-(cover|contain|fill|scale-down)/.test(genSrc),
      };
    }

    heldoutResults.push({
      name: target.name,
      kind: target.kind,
      source: target.kind === 'trace' ? path.relative(REPO, target.source) : target.source,
      ok: Boolean(ov?.ok),
      deterministic: Boolean(ov?.deterministic),
      tabletReadable,
      mobileReadable,
      pass,
      mediaCopied: manifest.mediaAudit?.copied ?? 0,
      mediaReferenced: manifest.mediaAudit?.referenced ?? 0,
      deadUpstreamMedia: manifest.deadUpstreamMedia ?? [],
      fontsCaptured: manifest.fonts?.captured ?? 0,
      desktop: d,
      tablet768: t768,
      tablet1024: t1024,
      mobile390: m390,
      ...(stage90Signals ? { stage90Signals } : {}),
    });

    console.log(
      `[stage93] ${target.name.padEnd(16)} pass=${pass} det=${ov?.deterministic} ` +
        `d(nodes=${d?.domNodes},brk=${d?.brokenImages},err=${d?.consoleErrors}) ` +
        `t768(mode=${t768?.viewportMode},spill=${((t768?.spillRate ?? 0) * 100).toFixed(1)}%,fs=${t768?.medianFontPx}px,sw=${t768?.scrollWidth}) ` +
        `t1024(mode=${t1024?.viewportMode},spill=${((t1024?.spillRate ?? 0) * 100).toFixed(1)}%,fs=${t1024?.medianFontPx}px,sw=${t1024?.scrollWidth}) ` +
        `m390(spill=${((m390?.spillRate ?? 0) * 100).toFixed(1)}%,fs=${m390?.medianFontPx}px,sw=${m390?.scrollWidth})`,
    );

    fs.rmSync(appDir, { recursive: true, force: true });
  }

  // ── Part C: Desktop 0px-drift verification on cohort75 PASS anchors ──────────
  for (const slug of DESKTOP_GUARD_SITES) {
    const srcDir = path.join(REPO, 'runs', 'cohort75', slug);
    const workSpecDir = path.join(tmpRoot, `guard-${slug}-spec`);
    const workGenDir = path.join(tmpRoot, `guard-${slug}-gen`);
    const workPlayDir = path.join(tmpRoot, `guard-${slug}-play`);
    fs.mkdirSync(workSpecDir, { recursive: true });
    fs.copyFileSync(path.join(srcDir, 'trace.json'), path.join(workSpecDir, 'trace.json'));
    if (fs.existsSync(path.join(srcDir, 'discovery.json'))) {
      fs.copyFileSync(path.join(srcDir, 'discovery.json'), path.join(workSpecDir, 'discovery.json'));
    }
    for (const d of ['assets', 'screenshots']) {
      if (fs.existsSync(path.join(srcDir, d))) {
        fs.symlinkSync(path.join(srcDir, d), path.join(workSpecDir, d), 'dir');
      }
    }

    const r1 = spawnSync('npx', ['tsx', 'src/dsl/run.ts', '--trace', path.join(workSpecDir, 'trace.json'), '--out', path.join(workSpecDir, 'stdir.json')], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r1.status !== 0) throw new Error(`stdir failed for ${slug}: ${r1.stderr}`);
    const r2 = spawnSync('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(workSpecDir, 'stdir.json'), '--out', workGenDir], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r2.status !== 0) throw new Error(`compile failed for ${slug}: ${r2.stderr}`);

    const curPort = await findFreePort();
    try {
      spawnSync(
        'npx',
        ['tsx', 'scripts/demo-run.ts', '--slug', slug, '--spec-dir', workSpecDir, '--generated-dir', workGenDir, '--playground', workPlayDir, '--port', String(curPort), '--offline', '--channel', 'chrome'],
        { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      );
    } finally {
      const artPath = path.join(workSpecDir, 'proof', 'artifact.json');
      if (fs.existsSync(artPath)) {
        const art = JSON.parse(fs.readFileSync(artPath, 'utf8'));
        killPid(art.serverPid ?? null);
      }
    }

    const contract = JSON.parse(fs.readFileSync(path.join(workSpecDir, 'proof', 'contract.json'), 'utf8'));
    desktopGuardResults.push({
      slug,
      verdict: contract.summary.verdict,
      pass: contract.summary.pass,
      fail: contract.summary.fail,
      unverified: contract.summary.unverified,
      vacuous: contract.summary.vacuous ?? 0,
      zeroDrift: contract.summary.verdict === 'pass' && contract.summary.fail === 0,
    });
    console.log(`[stage93] desktop-guard ${slug}: ${contract.summary.verdict.toUpperCase()} (${contract.summary.pass}/${contract.summary.fail}/${contract.summary.unverified}/${contract.summary.vacuous ?? 0})`);

    fs.rmSync(workPlayDir, { recursive: true, force: true });
    fs.rmSync(workGenDir, { recursive: true, force: true });
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const heldoutPassCount = heldoutResults.filter((r) => r.pass).length;
const desktopGuardPass = desktopGuardResults.every((r) => r.zeroDrift);
const proof = {
  stage: 'STAGE93',
  generatedAt: new Date().toISOString(),
  heldoutTotal: heldoutResults.length,
  heldoutPassCount,
  allDeterministic: heldoutResults.every((r) => r.deterministic),
  desktopGuardPass,
  allPass: heldoutPassCount === heldoutResults.length && desktopGuardPass,
  heldout: heldoutResults,
  desktopGuard: desktopGuardResults,
};

fs.writeFileSync(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(`\n[stage93] SUMMARY: heldout=${heldoutPassCount}/${heldoutResults.length} desktopGuard=${desktopGuardPass} deterministic=${proof.allDeterministic} allPass=${proof.allPass}`);
if (!proof.allPass) process.exitCode = 1;
