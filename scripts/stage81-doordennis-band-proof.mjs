#!/usr/bin/env node
/** STAGE81 bukti band: eksekutor FrameSwapLayer menjalankan
 *  scene-ir-doordennis-band.json (anchors ber-`frame` dari capture) dan
 *  paritas diadili per anchor: census kandidat (canvas) vs census frame
 *  referensi (PNG dari capture) — toleransi §3. Dua run fresh-load.
 * Output: runs/stage81-doordennis/band-proof.json */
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

const censusImage = async (helper, file) => {
  const b64 = (await fs.readFile(file)).toString('base64');
  return Promise.race([
    helper.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const copy = document.createElement('canvas');
      copy.width = img.naturalWidth;
      copy.height = img.naturalHeight;
      const ctx = copy.getContext('2d');
      ctx.drawImage(img, 0, 0);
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
    }, `data:image/png;base64,${b64}`),
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
};

const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80)));
}));

async function runOnce(browser, ir, runIndex) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const helper = await browser.newPage({ viewport: { width: 320, height: 320 } });
  await helper.goto('about:blank');
  await page.goto(`${BASE}/?ir=scene-ir-doordennis-band.json`, { waitUntil: 'load', timeout: 60000 });
  const loaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  const anchors = [];
  if (!loaded) {
    await helper.close();
    await page.close();
    return { run: runIndex, status: 'unverified', why: 'IR/FrameSwapLayer tidak termuat', anchors: [] };
  }
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  for (const anchor of ir.anchors) {
    await page.evaluate(({ f, max }) => window.scrollTo(0, Math.round(max * f)), { f: anchor.s, max });
    await settle(page);
    await page.waitForTimeout(500);
    const measured = await census(page);
    const activeFrame = await page.evaluate(() => window.__proof?.activeFrame ?? null);
    const frameFile = path.join(PLAYGROUND, 'public', anchor.frame);
    const ref = await censusImage(helper, frameFile).catch(() => null);
    if (!measured || !ref) {
      anchors.push({ s: anchor.s, status: 'unverified', activeFrame, measured, reference: ref });
      continue;
    }
    const deltas = {
      ratio: Number(Math.abs(measured.ratio - ref.ratio).toFixed(4)),
      luminance: Number(Math.abs(measured.luminance - ref.luminance).toFixed(2)),
      centroidX: measured.centroidX !== null && ref.centroidX !== null ? Number(Math.abs(measured.centroidX - ref.centroidX).toFixed(4)) : null,
      centroidY: measured.centroidY !== null && ref.centroidY !== null ? Number(Math.abs(measured.centroidY - ref.centroidY).toFixed(4)) : null,
    };
    const pass = deltas.ratio <= TOL.ratio
      && deltas.luminance <= TOL.luminance
      && (deltas.centroidX ?? 0) <= TOL.centroid
      && (deltas.centroidY ?? 0) <= TOL.centroid;
    anchors.push({
      s: anchor.s,
      status: pass ? 'pass' : 'fail',
      activeFrame,
      measured,
      reference: ref,
      deltas,
    });
  }
  await page.screenshot({ path: path.join(OUT, `band_executor_run${runIndex}.png`), timeout: 15000 });
  await helper.close();
  await page.close();
  return { run: runIndex, anchors, status: anchors.every((a) => a.status === 'pass') ? 'pass' : 'fail' };
}

async function main() {
  setTimeout(() => { console.error('[bandp] watchdog 420s'); process.exit(1); }, WATCHDOG_MS).unref();
  const ir = await fs.readJson(path.join(PLAYGROUND, 'public', 'scene-ir-doordennis-band.json'));
  await fs.ensureDir(OUT);
  console.log('[bandp] build playground-r3f (selalu — pelajaran dist basi STAGE79)');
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
      const result = await runOnce(browser, ir, index);
      runs.push(result);
      console.log(`[bandp] run ${index}: ${result.status} ${result.anchors.map((a) => `s=${a.s}:${a.status}`).join(' ')}`);
    }
    await browser.close();
    const sig = (r) => JSON.stringify(r.anchors.map((a) => [a.s, a.status, a.measured]));
    const proof = {
      generatedAt: new Date().toISOString(),
      ir: { version: ir.version, drivers: ir.drivers, anchors: ir.anchors.map((a) => ({ s: a.s, frame: a.frame })) },
      tolerances: TOL,
      runs,
      deterministic: sig(runs[0]) === sig(runs[1]),
      allPass: runs.every((r) => r.status === 'pass'),
    };
    await fs.writeJson(path.join(OUT, 'band-proof.json'), proof, { spaces: 2 });
    console.log(`[bandp] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/stage81-doordennis/band-proof.json`);
  } finally {
    server.kill();
  }
}

main().catch((error) => { console.error('[bandp] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
