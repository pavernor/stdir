#!/usr/bin/env node
/**
 * STAGE80 bukti: eksekutor menjalankan scene-ir-honda.json (scroll-driven
 * hybrid — layer WebGL saja; DOM teks dideklarasikan di luar cakupan) dan
 * paritas struktural diadili per anchor terhadap census referensi situs
 * hidup (runs/stage80-honda/reference/census.json). Ambang STAGE79 §3
 * (frozen): ratio ±0.05, luminans ±8, centroid ±0.08. Dua run fresh-load
 * → deterministik. Output: runs/stage80-honda/proof.json
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PLAYGROUND = path.resolve('playground-r3f');
const OUT = path.resolve('runs/stage80-honda');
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

async function runOnce(browser, ir, reference, runIndex) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/?ir=scene-ir-honda.json`, { waitUntil: 'load', timeout: 60000 });
  const loaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!loaded) {
    await page.close();
    return { run: runIndex, status: 'unverified', why: 'IR/model tidak termuat dalam 60 dtk', anchors: [] };
  }
  await settle(page);
  const anchors = [];
  for (const ref of reference.anchors) {
    const s = ref.s;
    await page.evaluate((f) => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.round(max * f));
    }, s);
    await settle(page);
    await page.waitForTimeout(400);
    const c = await census(page);
    if (!c) { anchors.push({ s, status: 'unverified', why: 'census timeout' }); continue; }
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
  return { run: runIndex, status: anchors.every((a) => a.status === 'pass') ? 'pass' : anchors.some((a) => a.status === 'fail') ? 'fail' : 'unverified', anchors };
}

async function main() {
  setTimeout(() => { console.error('[s80p] watchdog 420s — hentikan jujur'); process.exit(1); }, WATCHDOG_MS).unref();
  const ir = await fs.readJson(path.join(PLAYGROUND, 'public', 'scene-ir-honda.json'));
  const reference = await fs.readJson(path.join(OUT, 'reference', 'census.json'));
  // Anchor eksekutor = ir.anchors yang punya s; referensi dicocokkan per s.
  const refByS = new Map(reference.anchors.filter((a) => a.census).map((a) => [a.s, a]));
  const refs = ir.anchors
    .filter((a) => typeof a.s === 'number' && refByS.has(a.s))
    .map((a) => ({ s: a.s, census: refByS.get(a.s).census }));
  await fs.ensureDir(OUT);
  console.log('[s80p] build playground-r3f');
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
      const result = await runOnce(browser, ir, { anchors: refs.map((r) => ({ s: r.s, census: r.census })) }, index);
      runs.push(result);
      console.log(`[s80p] run ${index}: ${result.status} ${result.anchors.map((a) => `s=${a.s}:${a.status}`).join(' ')}`);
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
    console.log(`[s80p] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/stage80-honda/proof.json`);
  } finally {
    server.kill();
  }
}

main().catch((error) => { console.error('[s80p] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
