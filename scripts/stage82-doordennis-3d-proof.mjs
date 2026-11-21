#!/usr/bin/env node
/** STAGE82 bukti 3D murni: eksekutor R3F (GLTFScene — BUKAN FrameSwapLayer)
 *  menjalankan playground-r3f/public/scene-ir-doordennis-3d.json (dihasilkan
 *  otomatis dari canvasFrames oleh stage82-pose-producer.mjs, 0 fit manual).
 *
 *  Pengadilan per anchor (4 anchor census-distinct STAGE81, 2× fresh-load):
 *   1. Mode mesh 3D murni: triangles > 0 & !frameDriven
 *   2. 4 kanal struktural §3 (toleransi beku): ratio ±0,05, lum ±8, centroid ±0,08
 *   3. Paritas gerak diskriminatif: rotationX/Y/Z aktual cocok IR (±0,05 rad)
 *   4. Bukti geometris diskriminatif: binary silhouette IoU (aspek-normalisasi
 *      parameter-bebas k = sqrt(refAspect/execAspect)) >= 0,70
 * Output: runs/stage82-doordennis-3d/proof.json + executor_s*_run*.png
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PLAYGROUND = path.resolve('playground-r3f');
const OUT = path.resolve('runs/stage82-doordennis-3d');
const PORT = 4445;
const BASE = `http://127.0.0.1:${PORT}`;
const WATCHDOG_MS = 420000;
const TOL = { ratio: 0.05, luminance: 8, centroid: 0.08, rotationRad: 0.05, minSilhouetteIoU: 0.7 };

const run = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'ignore', ...options });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))));
});

const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80)));
}));

const measureAndCompare = async (page, refDataUrl) => page.evaluate(async (src) => {
  const canvas = document.querySelector('canvas');
  if (!canvas) return null;

  // 1. Census penuh pada canvas eksekutor (960x600) — identik harness §3
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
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
  const measured = {
    ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
    luminance: Number((lum / Math.max(1, total)).toFixed(2)),
    centroidX: nonBg ? Number((sumX / nonBg / cols).toFixed(4)) : null,
    centroidY: nonBg ? Number((sumY / nonBg / copy.height).toFixed(4)) : null,
  };

  // 2. Muat referensi PNG: census penuh + mask siluet 168x150
  const img = new Image();
  img.src = src;
  await img.decode();
  const refC = document.createElement('canvas');
  refC.width = img.naturalWidth; refC.height = img.naturalHeight;
  const rctx = refC.getContext('2d');
  rctx.drawImage(img, 0, 0);
  const rdata = rctx.getImageData(0, 0, refC.width, refC.height).data;
  let rNonBg = 0, rTotal = 0, rLum = 0, rSumX = 0, rSumY = 0;
  for (let index = 0; index < rdata.length; index += 4 * 13) {
    const px = index / 4;
    const x = px % refC.width, y = Math.floor(px / refC.width);
    rTotal += 1;
    const r = rdata[index], g = rdata[index + 1], b = rdata[index + 2];
    if (r + g + b > 24) { rNonBg += 1; rSumX += x; rSumY += y; }
    rLum += (r + g + b) / 3;
  }
  const reference = {
    ratio: Number((rNonBg / Math.max(1, rTotal)).toFixed(4)),
    luminance: Number((rLum / Math.max(1, rTotal)).toFixed(2)),
    centroidX: rNonBg ? Number((rSumX / rNonBg / refC.width).toFixed(4)) : null,
    centroidY: rNonBg ? Number((rSumY / rNonBg / refC.height).toFixed(4)) : null,
  };

  // 3. Binary silhouette IoU & bbox IoU pada grid 168x150 (aspek asli referensi,
  //    skala seragam parameter-bebas k = sqrt(refAspect / execAspect)).
  const SW = 168, SH = 150;
  const refS = document.createElement('canvas');
  refS.width = SW; refS.height = SH;
  refS.getContext('2d').drawImage(img, 0, 0, SW, SH);
  const refSd = refS.getContext('2d').getImageData(0, 0, SW, SH).data;

  const refAspect = refC.width / refC.height;
  const execAspect = copy.width / copy.height;
  const k = Math.sqrt(refAspect / execAspect);
  const drawW = (copy.width / refC.width) * SW * k;
  const drawH = (copy.height / refC.height) * SH * k;
  const candS = document.createElement('canvas');
  candS.width = SW; candS.height = SH;
  const csCtx = candS.getContext('2d');
  csCtx.fillStyle = '#000000';
  csCtx.fillRect(0, 0, SW, SH);
  csCtx.drawImage(copy, (SW - drawW) / 2, (SH - drawH) / 2, drawW, drawH);
  const candSd = csCtx.getImageData(0, 0, SW, SH).data;

  let inter = 0, union = 0, fgA = 0;
  let aMinX = SW, aMaxX = -1, aMinY = SH, aMaxY = -1;
  let bMinX = SW, bMaxX = -1, bMinY = SH, bMaxY = -1;
  for (let y = 0; y < SH; y += 1) {
    for (let x = 0; x < SW; x += 1) {
      const i = (y * SW + x) * 4;
      const a = (candSd[i] + candSd[i + 1] + candSd[i + 2]) > 24 ? 1 : 0;
      const b = (refSd[i] + refSd[i + 1] + refSd[i + 2]) > 24 ? 1 : 0;
      if (a) { fgA += 1; if (x < aMinX) aMinX = x; if (x > aMaxX) aMaxX = x; if (y < aMinY) aMinY = y; if (y > aMaxY) aMaxY = y; }
      if (b) { if (x < bMinX) bMinX = x; if (x > bMaxX) bMaxX = x; if (y < bMinY) bMinY = y; if (y > bMaxY) bMaxY = y; }
      if (a && b) inter += 1;
      if (a || b) union += 1;
    }
  }
  const silhouetteIoU = Number((union ? inter / union : 0).toFixed(4));
  const containment = Number((fgA ? inter / fgA : 0).toFixed(4));
  const ax1 = Math.max(aMinX, bMinX), ay1 = Math.max(aMinY, bMinY);
  const ax2 = Math.min(aMaxX + 1, bMaxX + 1), ay2 = Math.min(aMaxY + 1, bMaxY + 1);
  const bInter = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
  const aArea = aMaxX >= aMinX ? (aMaxX - aMinX + 1) * (aMaxY - aMinY + 1) : 0;
  const bArea = bMaxX >= bMinX ? (bMaxX - bMinX + 1) * (bMaxY - bMinY + 1) : 0;
  const bboxIoU = Number(((aArea + bArea - bInter) ? bInter / (aArea + bArea - bInter) : 0).toFixed(4));

  const proof = window.__proof ?? {};
  return {
    measured,
    reference,
    silhouetteIoU,
    bboxIoU,
    containment,
    proof: {
      triangles: proof.triangles ?? 0,
      frameDriven: Boolean(proof.frameDriven),
      rotationX: proof.rotationX ?? null,
      rotationY: proof.rotationY ?? null,
      rotationZ: proof.rotationZ ?? null,
    },
  };
}, refDataUrl);

async function runOnce(browser, ir, runIndex) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/?ir=scene-ir-doordennis-3d.json`, { waitUntil: 'load', timeout: 60000 });
  const loaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!loaded) {
    await page.close();
    return { run: runIndex, status: 'unverified', why: 'IR/model 3D tidak termuat', anchors: [] };
  }
  await settle(page);
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  const refFrames = ir.reference?.frames ?? [];
  const anchors = [];

  for (const anchor of ir.anchors) {
    await page.evaluate(({ f, max }) => window.scrollTo({ top: Math.round(max * f), behavior: 'instant' }), { f: anchor.s, max });
    await settle(page);
    await page.waitForTimeout(400);
    const refMeta = refFrames.find((r) => r.s === anchor.s);
    if (!refMeta) { anchors.push({ s: anchor.s, status: 'unverified', why: 'referensi frame tidak ada' }); continue; }
    const b64 = (await fs.readFile(path.join(PLAYGROUND, 'public', refMeta.frame))).toString('base64');
    const res = await measureAndCompare(page, `data:image/png;base64,${b64}`);
    if (!res) { anchors.push({ s: anchor.s, status: 'unverified', why: 'canvas hilang' }); continue; }

    const d = {
      ratio: Number(Math.abs(res.measured.ratio - res.reference.ratio).toFixed(4)),
      luminance: Number(Math.abs(res.measured.luminance - res.reference.luminance).toFixed(2)),
      centroidX: Number(Math.abs((res.measured.centroidX ?? 0) - (res.reference.centroidX ?? 0)).toFixed(4)),
      centroidY: Number(Math.abs((res.measured.centroidY ?? 0) - (res.reference.centroidY ?? 0)).toFixed(4)),
      rotationX: Number(Math.abs((res.proof.rotationX ?? 0) - (anchor.state.rotationX ?? 0)).toFixed(4)),
      rotationY: Number(Math.abs((res.proof.rotationY ?? 0) - (anchor.state.rotationY ?? 0)).toFixed(4)),
      rotationZ: Number(Math.abs((res.proof.rotationZ ?? 0) - (anchor.state.rotationZ ?? 0)).toFixed(4)),
    };
    const isMesh3D = res.proof.triangles > 0 && !res.proof.frameDriven;
    const structuralPass = d.ratio <= TOL.ratio && d.luminance <= TOL.luminance && d.centroidX <= TOL.centroid && d.centroidY <= TOL.centroid;
    const rotationPass = d.rotationX <= TOL.rotationRad && d.rotationY <= TOL.rotationRad && d.rotationZ <= TOL.rotationRad;
    const geometryPass = res.silhouetteIoU >= TOL.minSilhouetteIoU;
    const pass = isMesh3D && structuralPass && rotationPass && geometryPass;

    anchors.push({
      s: anchor.s,
      status: pass ? 'pass' : 'fail',
      isMesh3D,
      triangles: res.proof.triangles,
      measured: res.measured,
      reference: res.reference,
      deltas: d,
      silhouetteIoU: res.silhouetteIoU,
      bboxIoU: res.bboxIoU,
      containment: res.containment,
      measuredRotation: { x: Number((res.proof.rotationX ?? 0).toFixed(4)), y: Number((res.proof.rotationY ?? 0).toFixed(4)), z: Number((res.proof.rotationZ ?? 0).toFixed(4)) },
      expectedRotation: { x: anchor.state.rotationX ?? 0, y: anchor.state.rotationY ?? 0, z: anchor.state.rotationZ ?? 0 },
    });
    await page.screenshot({ path: path.join(OUT, `executor_s${String(anchor.s).replace('.', '_')}_run${runIndex}.png`), timeout: 15000 });
  }
  await page.close();
  const distinctAngles = new Set(anchors.map((a) => JSON.stringify(a.measuredRotation))).size;
  const status = anchors.every((a) => a.status === 'pass') && distinctAngles >= 3 ? 'pass' : 'fail';
  return { run: runIndex, status, distinctAngles, anchors };
}

async function main() {
  setTimeout(() => { console.error('[s82p] watchdog 420s'); process.exit(1); }, WATCHDOG_MS).unref();
  const ir = await fs.readJson(path.join(PLAYGROUND, 'public', 'scene-ir-doordennis-3d.json'));
  await fs.ensureDir(OUT);
  console.log('[s82p] build playground-r3f');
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
      console.log(`[s82p] run ${index}: ${result.status} (distinctAngles=${result.distinctAngles}) ${result.anchors.map((a) => `s=${a.s}:${a.status}(IoU=${a.silhouetteIoU})`).join(' ')}`);
    }
    await browser.close();
    const sig = (r) => JSON.stringify(r.anchors.map((a) => [a.s, a.status, a.measured, a.silhouetteIoU, a.measuredRotation]));
    const proof = {
      generatedAt: new Date().toISOString(),
      ir: { version: ir.version, model: ir.stage.model, drivers: ir.drivers, camera: ir.camera, lights: ir.lights },
      tolerances: TOL,
      runs,
      deterministic: sig(runs[0]) === sig(runs[1]),
      allPass: runs.every((r) => r.status === 'pass'),
    };
    await fs.writeJson(path.join(OUT, 'proof.json'), proof, { spaces: 2 });
    console.log(`[s82p] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/stage82-doordennis-3d/proof.json`);
  } finally {
    server.kill();
  }
}

main().catch((error) => { console.error('[s82p] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
