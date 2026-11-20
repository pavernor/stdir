#!/usr/bin/env node
/** STAGE80/81 bukti: eksekutor menjalankan scene-ir-doordennis.json
 *  (scroll-driven) dan paritas struktural diadili per anchor terhadap
 *  census referensi situs hidup (§3: ratio ±0.05, lum ±8, centroid ±0.08).
 *  Dua run fresh-load → deterministik. Output: runs/stage81-doordennis/proof.json */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PLAYGROUND = path.resolve('playground-r3f');
const OUT = path.resolve('runs/stage81-doordennis');
const PORT = 4445;
const BASE = `http://127.0.0.1:${PORT}`;
const WATCHDOG_MS = 420000;
const TOL = { ratio: 0.05, luminance: 8, centroid: 0.08 };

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

async function runOnce(browser, ir, refs, runIndex) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/?ir=scene-ir-doordennis.json`, { waitUntil: 'load', timeout: 60000 });
  const loaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!loaded) {
    await page.close();
    return { run: runIndex, status: 'unverified', why: 'IR/model tidak termuat dalam 60 dtk', anchors: [] };
  }
  await settle(page);
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  const anchors = [];
  for (const anchor of ir.anchors) {
    const s = anchor.s;
    const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
    await page.evaluate(({ f, max }) => window.scrollTo(0, Math.round(max * f)), { f: s, max });
    await settle(page);
    await page.waitForTimeout(600);
    const c = await census(page);
    const ref = refs.find((r) => r.s === s);
    if (!c || !ref) { anchors.push({ s, status: 'unverified', why: !c ? 'census timeout' : 'referensi tidak ada' }); continue; }
    const d = {
      ratio: Math.abs(c.ratio - ref.census.ratio),
      luminance: Math.abs(c.luminance - ref.census.luminance),
      centroidX: c.centroidX !== null && ref.census.centroidX !== null ? Math.abs(c.centroidX - ref.census.centroidX) : null,
      centroidY: c.centroidY !== null && ref.census.centroidY !== null ? Math.abs(c.centroidY - ref.census.centroidY) : null,
    };
    const pass = d.ratio <= TOL.ratio && d.luminance <= TOL.luminance
      && (d.centroidX ?? 0) <= TOL.centroid && (d.centroidY ?? 0) <= TOL.centroid;
    anchors.push({ s, status: pass ? 'pass' : 'fail', measured: c, reference: ref.census, deltas: { ratio: Number(d.ratio.toFixed(4)), luminance: Number(d.luminance.toFixed(2)), centroidX: d.centroidX === null ? null : Number(d.centroidX.toFixed(4)), centroidY: d.centroidY === null ? null : Number(d.centroidY.toFixed(4)) } });
    await page.screenshot({ path: path.join(OUT, `executor_s${String(s).replace('.', '_')}_run${runIndex}.png`), timeout: 15000 });
  }
  await page.close();
  const status = anchors.every((a) => a.status === 'pass') ? 'pass' : anchors.some((a) => a.status === 'fail') ? 'fail' : 'unverified';
  return { run: runIndex, status, anchors };
}

async function main() {
  setTimeout(() => { console.error('[p80d] watchdog 420s'); process.exit(1); }, WATCHDOG_MS).unref();
  const ir = await fs.readJson(path.join(PLAYGROUND, 'public', 'scene-ir-doordennis.json'));
  const capture = await fs.readJson(path.resolve('runs/stage81-doordennis/capture/samples.json'));
  const refs = capture.chosenAnchors;
  await fs.ensureDir(OUT);
  console.log('[p80d] build playground-r3f');
  await run('npm', ['run', 'build'], { cwd: PLAYGROUND, stdio: 'inherit' });
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
  try {
    await new Promise((resolve) => {
      const probe = async () => { try { await fetch(BASE); resolve(); } catch { setTimeout(probe, 500); } };
      probe();
    });
    const browser = await chromium.launch({ headless: true });
    const runs = [];
    for (let index = 1; index <= 2; index += 1) {
      const result = await runOnce(browser, ir, refs, index);
      runs.push(result);
      console.log(`[p80d] run ${index}: ${result.status} ${result.anchors.map((a) => `s=${a.s}:${a.status}`).join(' ')}`);
    }
    await browser.close();
    const sig = (r) => JSON.stringify(r.anchors.map((a) => [a.s, a.status, a.measured]));
    const proof = {
      generatedAt: new Date().toISOString(),
      ir: { version: ir.version, model: ir.stage.model, drivers: ir.drivers, camera: ir.camera },
      tolerances: TOL,
      runs,
      deterministic: sig(runs[0]) === sig(runs[1]),
      allPass: runs.every((r) => r.status === 'pass'),
    };
    await fs.writeJson(path.join(OUT, 'proof.json'), proof, { spaces: 2 });
    console.log(`[p80d] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/stage81-doordennis/proof.json`);
  } finally {
    server.kill();
  }
}

main().catch((error) => { console.error('[p80d] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
