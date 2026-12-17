#!/usr/bin/env node
/** STAGE84 bukti hybrid DOM + WebGL satu halaman:
 *  1. Jalankan producer generik `src/scene/run.ts` (--mode auto → 3d-mesh, 0 fit)
 *  2. Jalankan compiler utama `src/compiler/run.ts` (--spec doordennis stdir.json
 *     --scene-ir ... --out app/src --public-dir app/public) → menerbitkan
 *     GeneratedPage.tsx + SceneStage.tsx + kinetics.json + assets/scene/
 *  3. Build nyata dengan Vite + Tailwind + GSAP + vanilla Three.js (nol R3F)
 *  4. Verifikasi ×2 fresh-load deterministik di Playwright:
 *     - DOM nyata aktif di atas kanvas (domNodeCount >= 30, teks nyata, zIndex > 0)
 *     - Kanvas WebGL 3D aktif di halaman yang sama (3.220 segitiga, !frameDriven)
 *     - 4 anchor census-distinct lulus penuh 4 kanal §3 + rotasi ±0,05 rad + IoU >= 0,70
 * Output: runs/stage84-hybrid/proof.json + hybrid_s*_run*.png
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const OUT = path.resolve('runs/stage84-hybrid');
const SCENE_OUT = path.join(OUT, 'scene-ir-out');
const APP_DIR = path.join(OUT, 'app');
const DEMO_NM = fs.existsSync(path.resolve('playground/node_modules/.bin/vite'))
  ? path.resolve('playground/node_modules')
  : path.resolve('playground-demo/node_modules');
const R3F_THREE = path.resolve('playground-r3f/node_modules/three');
const PORT = 4447;
const BASE = `http://127.0.0.1:${PORT}`;
const WATCHDOG_MS = 420000;
const TOL = { ratio: 0.05, luminance: 8, centroid: 0.08, rotationRad: 0.05, minSilhouetteIoU: 0.7 };

const run = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'inherit', ...options });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exit ${code}`))));
});

const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100)));
}));

const measureHybrid = async (page, refDataUrl) => page.evaluate(async (src) => {
  const stageHost = document.querySelector('[data-scene-stage="true"]');
  const canvas = document.querySelector('canvas[data-scene-canvas="true"]');
  const domNodes = document.querySelectorAll('[data-node]');
  if (!stageHost || !canvas) return null;

  const scope = stageHost.nextElementSibling;
  const stageZ = Number.parseInt(getComputedStyle(stageHost).zIndex || '0', 10);
  const scopeZ = scope ? Number.parseInt(getComputedStyle(scope).zIndex || '0', 10) : 0;
  const bodyText = (scope?.textContent ?? '').trim();

  // 1. Census penuh pada canvas WebGL live di dalam halaman hybrid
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
    const x = px % cols;
    const y = Math.floor(px / cols);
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

  // 2. Census & siluet referensi PNG
  const img = new Image();
  img.src = src;
  await img.decode();
  const refC = document.createElement('canvas');
  refC.width = img.naturalWidth;
  refC.height = img.naturalHeight;
  const rctx = refC.getContext('2d');
  rctx.drawImage(img, 0, 0);
  const rdata = rctx.getImageData(0, 0, refC.width, refC.height).data;
  let rNonBg = 0, rTotal = 0, rLum = 0, rSumX = 0, rSumY = 0;
  for (let index = 0; index < rdata.length; index += 4 * 13) {
    const px = index / 4;
    const x = px % refC.width;
    const y = Math.floor(px / refC.width);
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

  const SW = 168, SH = 150;
  const refS = document.createElement('canvas');
  refS.width = SW;
  refS.height = SH;
  refS.getContext('2d').drawImage(img, 0, 0, SW, SH);
  const refSd = refS.getContext('2d').getImageData(0, 0, SW, SH).data;

  const refAspect = refC.width / refC.height;
  const execAspect = copy.width / copy.height;
  const k = Math.sqrt(refAspect / execAspect);
  const drawW = (copy.width / refC.width) * SW * k;
  const drawH = (copy.height / refC.height) * SH * k;
  const candS = document.createElement('canvas');
  candS.width = SW;
  candS.height = SH;
  const csCtx = candS.getContext('2d');
  csCtx.fillStyle = '#000000';
  csCtx.fillRect(0, 0, SW, SH);
  csCtx.drawImage(copy, (SW - drawW) / 2, (SH - drawH) / 2, drawW, drawH);
  const candSd = csCtx.getImageData(0, 0, SW, SH).data;

  let inter = 0, union = 0, fgA = 0;
  for (let y = 0; y < SH; y += 1) {
    for (let x = 0; x < SW; x += 1) {
      const i = (y * SW + x) * 4;
      const a = (candSd[i] + candSd[i + 1] + candSd[i + 2]) > 24 ? 1 : 0;
      const b = (refSd[i] + refSd[i + 1] + refSd[i + 2]) > 24 ? 1 : 0;
      if (a) fgA += 1;
      if (a && b) inter += 1;
      if (a || b) union += 1;
    }
  }

  const proof = window.__proof ?? {};
  return {
    dom: {
      nodeCount: domNodes.length,
      stageZ,
      scopeZ,
      hasRealText: bodyText.includes('MAATWERK WEBSITES') || bodyText.includes('WEBDESIGN'),
      textSample: bodyText.slice(0, 80),
      canvasSize: [canvas.width, canvas.height],
    },
    measured,
    reference,
    silhouetteIoU: Number((union ? inter / union : 0).toFixed(4)),
    containment: Number((fgA ? inter / fgA : 0).toFixed(4)),
    proof: {
      triangles: proof.triangles ?? 0,
      frameDriven: Boolean(proof.frameDriven),
      sceneMode: proof.sceneMode ?? null,
      rotationX: proof.rotationX ?? null,
      rotationY: proof.rotationY ?? null,
      rotationZ: proof.rotationZ ?? null,
    },
  };
}, refDataUrl);

async function runOnce(browser, ir, runIndex) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  const loaded = await page
    .waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 })
    .then(() => true)
    .catch(() => false);
  if (!loaded) {
    await page.close();
    return { run: runIndex, status: 'unverified', why: `halaman hybrid gagal muat (errors=${errors.join('; ')})`, anchors: [] };
  }
  await settle(page);
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  const refFrames = ir.reference?.frames ?? [];
  const anchors = [];

  for (const anchor of ir.anchors) {
    await page.evaluate(({ f, max }) => window.scrollTo({ top: Math.round(max * f), behavior: 'instant' }), { f: anchor.s, max });
    await settle(page);
    await page.waitForTimeout(350);
    const refMeta = refFrames.find((r) => r.s === anchor.s);
    const refAbs = refMeta ? path.join(SCENE_OUT, refMeta.frame) : null;
    if (!refAbs || !(await fs.pathExists(refAbs))) {
      anchors.push({ s: anchor.s, status: 'unverified', why: 'frame referensi hilang' });
      continue;
    }
    const b64 = (await fs.readFile(refAbs)).toString('base64');
    const res = await measureHybrid(page, `data:image/png;base64,${b64}`);
    if (!res) { anchors.push({ s: anchor.s, status: 'unverified', why: 'stage/canvas hilang' }); continue; }

    const d = {
      ratio: Number(Math.abs(res.measured.ratio - res.reference.ratio).toFixed(4)),
      luminance: Number(Math.abs(res.measured.luminance - res.reference.luminance).toFixed(2)),
      centroidX: Number(Math.abs((res.measured.centroidX ?? 0) - (res.reference.centroidX ?? 0)).toFixed(4)),
      centroidY: Number(Math.abs((res.measured.centroidY ?? 0) - (res.reference.centroidY ?? 0)).toFixed(4)),
      rotationX: Number(Math.abs((res.proof.rotationX ?? 0) - (anchor.state.rotationX ?? 0)).toFixed(4)),
      rotationY: Number(Math.abs((res.proof.rotationY ?? 0) - (anchor.state.rotationY ?? 0)).toFixed(4)),
      rotationZ: Number(Math.abs((res.proof.rotationZ ?? 0) - (anchor.state.rotationZ ?? 0)).toFixed(4)),
    };
    const domPass = res.dom.nodeCount >= 30 && res.dom.hasRealText && res.dom.scopeZ > res.dom.stageZ;
    const isMesh3D = res.proof.triangles > 0 && !res.proof.frameDriven && res.proof.sceneMode === '3d-mesh';
    const structuralPass = d.ratio <= TOL.ratio && d.luminance <= TOL.luminance && d.centroidX <= TOL.centroid && d.centroidY <= TOL.centroid;
    const rotationPass = d.rotationX <= TOL.rotationRad && d.rotationY <= TOL.rotationRad && d.rotationZ <= TOL.rotationRad;
    const geometryPass = res.silhouetteIoU >= TOL.minSilhouetteIoU;
    const pass = domPass && isMesh3D && structuralPass && rotationPass && geometryPass;

    anchors.push({
      s: anchor.s,
      status: pass ? 'pass' : 'fail',
      domPass,
      isMesh3D,
      triangles: res.proof.triangles,
      dom: res.dom,
      measured: res.measured,
      reference: res.reference,
      deltas: d,
      silhouetteIoU: res.silhouetteIoU,
      containment: res.containment,
      measuredRotation: { x: Number((res.proof.rotationX ?? 0).toFixed(4)), y: Number((res.proof.rotationY ?? 0).toFixed(4)), z: Number((res.proof.rotationZ ?? 0).toFixed(4)) },
      expectedRotation: { x: anchor.state.rotationX ?? 0, y: anchor.state.rotationY ?? 0, z: anchor.state.rotationZ ?? 0 },
    });
    await page.screenshot({ path: path.join(OUT, `hybrid_s${String(anchor.s).replace('.', '_')}_run${runIndex}.png`), timeout: 15000 });
  }
  // Verifikasi komposit DOM-di-atas-WebGL nyata: gulir ke elemen teks terang
  // (mis. elem_1 "MAATWERK WEBSITES" / elem_31 "DEVELOPMENT") dan pastikan
  // elementFromPoint mengenai simpul DOM di atas kanvas WebGL.
  const domOverlayCheck = await page.evaluate(async () => {
    const target = document.querySelector('[data-node="elem_31"]') ?? document.querySelector('[data-node="elem_1"]');
    if (!target) return { ok: false, why: 'target DOM tidak ditemukan' };
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
    const rect = target.getBoundingClientRect();
    const cx = Math.min(window.innerWidth - 2, Math.max(2, rect.left + rect.width / 2));
    const cy = Math.min(window.innerHeight - 2, Math.max(2, rect.top + rect.height / 2));
    const topEl = document.elementFromPoint(cx, cy);
    const hitDom = Boolean(topEl && topEl.tagName.toLowerCase() !== 'canvas');
    return {
      ok: rect.width > 0 && rect.height > 0 && hitDom,
      node: target.getAttribute('data-node'),
      text: (target.textContent ?? '').trim(),
      rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
      topTag: topEl?.tagName?.toLowerCase() ?? null,
    };
  });
  await page.screenshot({ path: path.join(OUT, `hybrid_dom_overlay_run${runIndex}.png`), timeout: 15000 });
  await page.close();
  const distinctAngles = new Set(anchors.map((a) => JSON.stringify(a.measuredRotation))).size;
  const status = errors.length === 0 && domOverlayCheck.ok && anchors.every((a) => a.status === 'pass') && distinctAngles >= 3 ? 'pass' : 'fail';
  return { run: runIndex, status, pageErrors: errors, distinctAngles, domOverlayCheck, anchors };
}

async function main() {
  setTimeout(() => { console.error('[s84p] watchdog 420s'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.emptyDir(OUT);
  await fs.ensureDir(path.join(APP_DIR, 'src'));
  await fs.ensureDir(path.join(APP_DIR, 'public'));

  console.log('[s84p] 1. Jalankan producer generik (src/scene/run.ts --mode auto)');
  await run('npx', [
    'tsx', 'src/scene/run.ts',
    '--trace', 'runs/stage81-doordennis/probe-band-dense/trace.json',
    '--model', 'playground-r3f/public/models/doordennis/model.glb',
    '--out', SCENE_OUT,
    '--mode', 'auto',
  ]);

  console.log('[s84p] 2. Jalankan compiler utama (src/compiler/run.ts --scene-ir)');
  await run('npx', [
    'tsx', 'src/compiler/run.ts',
    '--spec', 'runs/bench2/door-dennis/stdir.json',
    '--scene-ir', path.join(SCENE_OUT, 'scene-ir.json'),
    '--out', path.join(APP_DIR, 'src'),
    '--public-dir', path.join(APP_DIR, 'public'),
    '--no-fonts',
  ]);

  // 3. Scaffold minimal Vite + Tailwind + vanilla Three.js menggunakan node_modules lokal (nol jaringan)
  await fs.writeFile(path.join(APP_DIR, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>STAGE84 Hybrid DOM + WebGL</title></head>
<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`);
  await fs.writeFile(path.join(APP_DIR, 'src/index.css'), '@import "tailwindcss";\nhtml,body{margin:0;padding:0;background:#000;}\n');
  await fs.writeFile(path.join(APP_DIR, 'src/main.tsx'), `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import GeneratedPage from './GeneratedPage';
import './index.css';
createRoot(document.getElementById('root')!).render(<StrictMode><GeneratedPage /></StrictMode>);
`);
  await fs.writeFile(path.join(APP_DIR, 'vite.config.ts'), `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  resolve: {
    alias: {
      three: ${JSON.stringify(R3F_THREE)},
    },
  },
  server: { fs: { allow: [${JSON.stringify(ROOT)}] } },
  build: { outDir: 'dist', assetsInlineLimit: 0 },
});
`);
  const nmLink = path.join(APP_DIR, 'node_modules');
  if (!(await fs.pathExists(nmLink))) await fs.symlink(DEMO_NM, nmLink, 'dir');

  console.log('[s84p] 3. Build halaman hybrid nyata (vite build)');
  const viteBin = path.join(DEMO_NM, '.bin', 'vite');
  await run(viteBin, ['build'], { cwd: APP_DIR });

  const ir = await fs.readJson(path.join(SCENE_OUT, 'scene-ir.json'));
  const server = spawn(viteBin, ['preview', '--port', String(PORT), '--strictPort'], { cwd: APP_DIR, stdio: 'ignore' });
  try {
    await new Promise((resolve) => {
      const probe = async () => { try { await fetch(BASE); resolve(); } catch { setTimeout(probe, 400); } };
      probe();
    });
    const browser = await chromium.launch({ headless: true });
    const runs = [];
    for (let index = 1; index <= 2; index += 1) {
      const result = await runOnce(browser, ir, index);
      runs.push(result);
      console.log(`[s84p] run ${index}: ${result.status} (distinctAngles=${result.distinctAngles}, domNodes=${result.anchors[0]?.dom?.nodeCount ?? 0}) ${result.anchors.map((a) => `s=${a.s}:${a.status}(IoU=${a.silhouetteIoU})`).join(' ')}`);
    }
    await browser.close();
    const sig = (r) => JSON.stringify(r.anchors.map((a) => [a.s, a.status, a.domPass, a.isMesh3D, a.measured, a.silhouetteIoU, a.measuredRotation]));
    const proof = {
      generatedAt: new Date().toISOString(),
      spec: 'runs/bench2/door-dennis/stdir.json',
      sceneIr: { version: ir.version, model: ir.stage.model, mode: '3d-mesh', camera: ir.camera, lights: ir.lights },
      tolerances: TOL,
      runs,
      deterministic: sig(runs[0]) === sig(runs[1]),
      allPass: runs.every((r) => r.status === 'pass'),
    };
    await fs.writeJson(path.join(OUT, 'proof.json'), proof, { spaces: 2 });
    console.log(`[s84p] deterministic=${proof.deterministic} allPass=${proof.allPass} → runs/stage84-hybrid/proof.json`);
    if (!proof.deterministic || !proof.allPass) process.exitCode = 1;
  } finally {
    server.kill();
  }
}

main().catch((err) => { console.error('[s84p] fatal:', String(err).slice(0, 300)); process.exitCode = 1; });
