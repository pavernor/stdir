#!/usr/bin/env node
/**
 * STAGE79 bukti: eksekutor WebGL menjalankan scene-ir-zacamil.json (IR v0.1 —
 * clock-driven, arming immediate, kamera dari IR) dan paritas struktural
 * diadili terhadap band ambient referensi situs hidup (STAGE79 §3, frozen):
 *   ratio ±0.05 dari tengah band, luminans ±8, centroid ±0.08 (8% dimensi).
 * Settle: komposisi (ratio) stabil dua-sampel < 0.002; luminans boleh beredar
 * dalam band (ambient scene, pola R-D). Dua run fresh-load → deterministik.
 * Output: runs/stage79-zacamil/proof.json
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PLAYGROUND = path.resolve('playground-r3f');
const OUT = path.resolve('runs/stage79-zacamil');
const PORT = 4445;
const BASE = `http://127.0.0.1:${PORT}`;
const WATCHDOG_MS = 420000;

const run = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'ignore', ...options });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))));
});

const census = (page) => page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  if (!canvas) return null;
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
  let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
  const cols = copy.width;
  for (let index = 0; index < data.length; index += 4 * 13) {
    const px = index / 4;
    const x = px % cols, y = Math.floor(px / cols);
    total += 1;
    const r = data[index], g = data[index + 1], b = data[index + 2];
    if (r + g + b > 24) { nonBg += 1; sumX += x; sumY += y; }
    lum += (r + g + b) / 3;
  }
  return {
    ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
    luminance: Number((lum / Math.max(1, total)).toFixed(2)),
    centroidX: nonBg ? Number((sumX / nonBg / cols).toFixed(4)) : null,
    centroidY: nonBg ? Number((sumY / nonBg / copy.height).toFixed(4)) : null,
  };
});
const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80)));
}));

async function runOnce(browser, ir, runIndex) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/?ir=scene-ir-zacamil.json`, { waitUntil: 'load', timeout: 60000 });
  const irLoaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!irLoaded) {
    await page.close();
    return { run: runIndex, status: 'unverified', why: 'IR/model tidak termuat dalam 60 dtk', anchors: [] };
  }
  await settle(page);
  await page.waitForTimeout(1200);
  const c1 = await census(page);
  await page.waitForTimeout(400);
  const c2 = await census(page);
  const compositionStable = c1 && c2 && Math.abs(c1.ratio - c2.ratio) < 0.002;
  const measured = c2 ?? c1;
  const mid = (band) => (band ? (band[0] + band[1]) / 2 : null);
  const band = ir.ambientBand;
  const within = (value, key) => {
    const b = band?.[key];
    return b !== undefined && value >= b[0] - 0 && value <= b[1] + 0;
  };
  // Paritas struktural §3: deviasi dari tengah band vs toleransi beku.
  const checks = {
    ratio: measured && mid(band?.ratio) !== null && Math.abs(measured.ratio - mid(band.ratio)) <= 0.05,
    luminance: measured && mid(band?.luminance) !== null && Math.abs(measured.luminance - mid(band.luminance)) <= 8,
    centroidX: measured && measured.centroidX !== null && mid(band?.centroidX) !== null && Math.abs(measured.centroidX - mid(band.centroidX)) <= 0.08,
    centroidY: measured && measured.centroidY !== null && mid(band?.centroidY) !== null && Math.abs(measured.centroidY - mid(band.centroidY)) <= 0.08,
    compositionStable: Boolean(compositionStable),
  };
  const status = Object.values(checks).every(Boolean) ? 'pass' : 'fail';
  await page.screenshot({ path: path.join(OUT, `executor_run${runIndex}.png`), timeout: 15000 });
  await page.close();
  return { run: runIndex, status, checks, measured };
}

async function main() {
  setTimeout(() => { console.error('[s79p] watchdog 420s — hentikan jujur'); process.exit(1); }, WATCHDOG_MS).unref();
  const ir = await fs.readJson(path.join(PLAYGROUND, 'public', 'scene-ir-zacamil.json'));
  await fs.ensureDir(OUT);
  console.log('[s79p] build playground-r3f');
  await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: PLAYGROUND, stdio: 'inherit' }).catch(() => {});
  await run('npm', ['run', 'build'], { cwd: PLAYGROUND, stdio: 'inherit' });
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
  try {
    await new Promise((resolve) => {
      const probe = async () => {
        try { await fetch(BASE); resolve(); } catch { setTimeout(probe, 500); }
      };
      probe();
    });
    const browser = await chromium.launch({ headless: true });
    const runs = [];
    for (let index = 1; index <= 2; index += 1) {
      const result = await runOnce(browser, ir, index);
      runs.push(result);
      console.log(`[s79p] run ${index}: ${result.status} ${JSON.stringify(result.measured ?? result.why)} checks=${JSON.stringify(result.checks ?? {})}`);
    }
    await browser.close();
    const status = (r) => JSON.stringify([r.status, r.checks]);
    const proof = {
      generatedAt: new Date().toISOString(),
      ir: { version: ir.version, model: ir.stage.model, drivers: ir.drivers },
      referenceBand: ir.ambientBand,
      tolerances: { ratio: 0.05, luminance: 8, centroid: 0.08 },
      runs,
      deterministic: status(runs[0]) === status(runs[1]),
      allPass: runs.every((r) => r.status === 'pass'),
    };
    await fs.writeJson(path.join(OUT, 'proof.json'), proof, { spaces: 2 });
    console.log(`[s79p] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/stage79-zacamil/proof.json`);
  } finally {
    server.kill();
  }
}

main().catch((error) => { console.error('[s79p] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
