#!/usr/bin/env node
/**
 * STAGE78 bukti (docs/STAGE78_SCENE_IR.md): WebGL = eksekutor kontrak yang
 * sama. Replay anchor (s, τ) dari scene IR di halaman R3F, adili parity
 * keadaan + stabilitas census, dua run fresh-load → deterministik.
 *
 *   node scripts/scene-ir-proof.mjs
 *
 * Artefak: runs/scene-ir/proof.json + runs/scene-ir/anchor_<s>.png
 * Status per anchor: pass / fail (konteks terbangun, keadaan salah) /
 * unverified (konteks mustahil) — disiplin yang sama dengan R-A/R-C/STAGE77.
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PLAYGROUND = path.resolve('playground-r3f');
const OUT_DIR = path.resolve('runs/scene-ir');
const PORT = 4444;
const BASE = `http://127.0.0.1:${PORT}`;
const PARITY_TOL_RAD = 0.05;
const SETTLE_CENSUS_EPS = 0.002;

const run = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'ignore', ...options });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))));
});
const waitForServer = async (base) => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { await fetch(base); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error(`server tidak siap: ${base}`);
};

async function census(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return null;
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const ctx = copy.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
    let nonBackground = 0;
    let total = 0;
    for (let index = 0; index < data.length; index += 4 * 13) {
      total += 1;
      if (data[index] + data[index + 1] + data[index + 2] > 24) nonBackground += 1;
    }
    return { nonBackgroundRatio: nonBackground / Math.max(1, total) };
  });
}

const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80)));
}));

async function replayRun(browser, ir) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE, { waitUntil: 'load', timeout: 45000 });
  await page.waitForFunction(() => Boolean(window.__proof?.loaded), undefined, { timeout: 45000 });
  // Eksekutor WAJIB mengonsumsi IR: tunggu __SCENE_IR__ (fetch async —
  // loaded bisa mendahului); tak termuat dalam tenggang = abstain jujur.
  const irLoaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__), undefined, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  const anchors = [];
  for (const anchor of ir.anchors) {
    const entry = { s: anchor.s, tau: anchor.tau, expected: anchor.state.rotationY };
    const targetPx = Math.round(max * anchor.s);
    const reachable = targetPx >= 0 && targetPx <= max;
    const canvasPresent = await page.evaluate(() => Boolean(document.querySelector('canvas')));
    if (!irLoaded || !reachable || !canvasPresent) {
      anchors.push({ ...entry, status: 'unverified', why: !irLoaded ? 'IR tidak terkonsumsi eksekutor (__SCENE_IR__ absen dalam 5s)' : !canvasPresent ? 'host canvas hilang' : `px ${targetPx} di luar maxScroll=${max}` });
      continue;
    }
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), targetPx);
    await settle(page);
    // Stabilitas rotasi: dua sampel berjarak 250 ms harus nyaris beku.
    const r1 = await page.evaluate(() => window.__proof?.rotationY ?? null);
    await page.waitForTimeout(250);
    const r2 = await page.evaluate(() => window.__proof?.rotationY ?? null);
    const rotationStable = r1 !== null && r2 !== null && Math.abs(r2 - r1) < 0.001;
    const c1 = await census(page);
    await page.waitForTimeout(250);
    const c2 = await census(page);
    const pixelStable = c1 && c2 && Math.abs(c1.nonBackgroundRatio - c2.nonBackgroundRatio) < SETTLE_CENSUS_EPS;
    const measured = r2;
    const parity = measured !== null && Math.abs(measured - anchor.state.rotationY) <= PARITY_TOL_RAD;
    anchors.push({
      ...entry,
      targetPx,
      measured,
      rotationStable,
      pixelStable,
      nonBackgroundRatio: Number((c2?.nonBackgroundRatio ?? 0).toFixed(4)),
      status: parity && rotationStable && pixelStable ? 'pass' : 'fail',
      why: !parity ? `keadaan salah: measured=${measured?.toFixed(4)} ≠ ${anchor.state.rotationY}`
        : !rotationStable ? 'rotasi belum beku dalam settle'
        : !pixelStable ? 'census piksel belum stabil' : 'parity ok',
    });
    await page.screenshot({ path: path.join(OUT_DIR, `anchor_${String(anchor.s).replace('.', '_')}.png`) });
  }
  await page.close();
  return anchors;
}

async function main() {
  const ir = await fs.readJson(path.join(PLAYGROUND, 'public', 'scene-ir.json'));
  await fs.ensureDir(OUT_DIR);
  if (!(await fs.pathExists(path.join(PLAYGROUND, 'dist', 'index.html')))) {
    await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: PLAYGROUND, stdio: 'inherit' });
    await run('npm', ['run', 'build'], { cwd: PLAYGROUND, stdio: 'inherit' });
  } else {
    console.log('[s78] dist ada — build dilewati (hapus playground-r3f/dist untuk rebuild)');
  }
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
  try {
    await waitForServer(BASE);
    const browser = await chromium.launch({ headless: true });
    const runs = [];
    for (let index = 1; index <= 2; index += 1) {
      const anchors = await replayRun(browser, ir);
      const pass = anchors.filter((a) => a.status === 'pass').length;
      const fail = anchors.filter((a) => a.status === 'fail').length;
      const unverified = anchors.filter((a) => a.status === 'unverified').length;
      runs.push({ run: index, pass, fail, unverified, anchors });
      console.log(`[s78] run ${index}: pass ${pass}/${ir.anchors.length} fail ${fail} unverified ${unverified}`);
    }
    await browser.close();
    const signature = (r) => JSON.stringify(r.anchors.map((a) => [a.s, a.status, a.measured]));
    const proof = {
      generatedAt: new Date().toISOString(),
      ir: { version: ir.version, anchors: ir.anchors.length },
      parityTolRad: PARITY_TOL_RAD,
      runs,
      deterministic: signature(runs[0]) === signature(runs[1]),
      allPass: runs.every((r) => r.fail === 0 && r.unverified === 0 && r.pass === ir.anchors.length),
    };
    await fs.writeJson(path.join(OUT_DIR, 'proof.json'), proof, { spaces: 2 });
    console.log(`[s78] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/scene-ir/proof.json`);
  } finally {
    server.kill();
  }
}

main().catch((error) => { console.error('[s78] fatal:', error.message); process.exitCode = 1; });
