#!/usr/bin/env node
/** STAGE85 bukti generalisasi producer generik `src/scene/` lintas 4 rezim:
 *  - R1 (doordennis, Z-up live 3D): merujuk bukti terverifikasi runs/stage84-hybrid/proof.json
 *  - R2 (octopus, Y-up held-out 3D): render 4 frame referensi Y-up → `scene:produce --mode auto`
 *    wajib mendeteksi orientasi `Y-up` dan naik ke `3d-mesh` (0 fit) → build & proof ×2
 *  - R3 (honda-wing-mark, live multi-emblem opak): 5 stop live → seleksi 4 distinct (abstain 0,5)
 *    → fallback jujur ke `band` (`minIoU < 0,60`) → build & proof 4-kanal ×2 (termasuk 0,75/1,0)
 *  - R4 (locomotive, trace kohor mentah + Draco .compressed.glb): tanpa adapter → hitung census,
 *    tangkap galat Draco → fallback jujur ke `band` → kompilasi hybrid `locomotive/stdir.json`
 *    → build & proof 4-kanal + phase-parity ×2
 * Output: runs/stage85-generalization/proof.json
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const OUT = path.resolve('runs/stage85-generalization');
const DEMO_NM = fs.existsSync(path.resolve('playground/node_modules/.bin/vite'))
  ? path.resolve('playground/node_modules')
  : path.resolve('playground-demo/node_modules');
const R3F_THREE = path.resolve('playground-r3f/node_modules/three');
const VITE_BIN = path.join(DEMO_NM, '.bin', 'vite');
const TOL = { ratio: 0.05, luminance: 8, centroid: 0.08, rotationRad: 0.05 };
const WATCHDOG_MS = 480000;

const run = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'inherit', ...options });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exit ${code}`))));
});

const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100)));
}));

const waitServer = async (url) => {
  for (let i = 0; i < 60; i += 1) {
    try { await fetch(url); return; } catch { await new Promise((r) => setTimeout(r, 300)); }
  }
  throw new Error(`server timeout: ${url}`);
};

const minimalSpec = (title, height = 1800) => ({
  version: '2.0',
  theme: {
    colors: { ground: '#0a0a0a', ink: '#f0f0f0', accent: '#7dd3fc' },
    typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
    scaleRange: 12,
  },
  root: {
    id: 'root',
    tag: 'main',
    kind: 'container',
    role: 'section',
    children: [
      { id: 'elem_title', tag: 'h1', kind: 'leaf', role: 'text', layout: { position: 'absolute', inset: 'top-[24px] left-[24px]', zIndex: 10 }, content: title, children: [] },
    ],
  },
  kinetics: [],
  metadata: { title, viewport: [960, 600], totalScrollHeight: height, layoutMode: 'measured' },
});

async function buildHybridApp(appDir, specPath, sceneIrPath) {
  await fs.emptyDir(appDir);
  await fs.ensureDir(path.join(appDir, 'src'));
  await fs.ensureDir(path.join(appDir, 'public'));
  await run('npx', [
    'tsx', 'src/compiler/run.ts',
    '--spec', specPath,
    '--scene-ir', sceneIrPath,
    '--out', path.join(appDir, 'src'),
    '--public-dir', path.join(appDir, 'public'),
    '--no-fonts',
  ]);
  await fs.writeFile(path.join(appDir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n');
  await fs.writeFile(path.join(appDir, 'src/index.css'), '@import "tailwindcss";\nhtml,body{margin:0;padding:0;background:#000;}\n');
  await fs.writeFile(path.join(appDir, 'src/main.tsx'), 'import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport GeneratedPage from "./GeneratedPage";\nimport "./index.css";\ncreateRoot(document.getElementById("root")!).render(<StrictMode><GeneratedPage /></StrictMode>);\n');
  await fs.writeFile(path.join(appDir, 'vite.config.ts'), `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  resolve: { alias: { three: ${JSON.stringify(R3F_THREE)} } },
  server: { fs: { allow: [${JSON.stringify(ROOT)}] } },
  build: { outDir: 'dist', assetsInlineLimit: 0 },
});\n`);
  await fs.symlink(DEMO_NM, path.join(appDir, 'node_modules'), 'dir');
  await run(VITE_BIN, ['build'], { cwd: appDir });
}

// ── R2 Helper: Render 4 frame Y-up terkontrol dari octopus.glb (sumbu Y berbeda dari Z-up doordennis) ──
async function renderOctopusFixture(fixtureDir) {
  await fs.emptyDir(path.join(fixtureDir, 'frames'));
  const modelAbs = path.resolve('playground-r3f/public/models/octopus.glb');
  const server = http.createServer(async (req, res) => {
    const u = (req.url ?? '/').split('?')[0];
    if (u === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><body style="margin:0;background:#000"></body>');
      return;
    }
    const fp = u === '/model.glb' ? modelAbs : path.join(R3F_THREE, u.slice('/three/'.length));
    if (!(await fs.pathExists(fp))) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': fp.endsWith('.js') ? 'application/javascript' : 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    // 4 pose Y-up berbeda kuat (dengan variasi sudut Y + sedikit pitch agar census terpisah >=0,5)
    const poses = [
      { s: 0, rx: 0.0, ry: 0.0, rz: 0.0 },
      { s: 0.3333, rx: 0.15, ry: 1.35, rz: 0.0 },
      { s: 0.6667, rx: -0.15, ry: 2.85, rz: 0.0 },
      { s: 1.0, rx: 0.0, ry: 4.55, rz: 0.0 },
    ];
    const rendered = await page.evaluate(async (poses) => {
      const THREE = await import('three');
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const gltf = await new GLTFLoader().loadAsync('/model.glb');
      const root = new THREE.Group(), outer = new THREE.Group(), inner = new THREE.Group();
      gltf.scene.scale.setScalar(2.1);
      inner.add(gltf.scene); outer.add(inner);
      outer.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(inner, true);
      const ctr = new THREE.Vector3(), sz = new THREE.Vector3();
      box.getCenter(ctr); box.getSize(sz);
      outer.position.set(-ctr.x, -ctr.y, -ctr.z);
      root.add(outer);

      const scene = new THREE.Scene(); scene.background = new THREE.Color('#000000');
      const k = new THREE.DirectionalLight(0xffffff, 1.8); k.position.set(4, 7, 5);
      const fl = new THREE.DirectionalLight(0xffffff, 0.7); fl.position.set(-5, -3, -4);
      scene.add(new THREE.AmbientLight(0xffffff, 1.1), k, fl, root);

      const W = 960, H = 600;
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
      const rend = new THREE.WebGLRenderer({ canvas, preserveDrawingBuffer: true, antialias: true });
      rend.outputColorSpace = THREE.SRGBColorSpace;
      rend.toneMapping = THREE.ACESFilmicToneMapping;
      rend.setSize(W, H, false);
      const cam = new THREE.PerspectiveCamera(40, W / H, 0.1, 2000);
      const dist = Math.max(sz.x, sz.y, sz.z) * 1.9;
      cam.position.set(0, 0, dist); cam.lookAt(0, 0, 0);

      const copy = document.createElement('canvas'); copy.width = W; copy.height = H;
      const ctx = copy.getContext('2d');
      const out = [];
      for (const p of poses) {
        root.rotation.set(p.rx, p.ry, p.rz, 'XYZ');
        rend.render(scene, cam);
        ctx.drawImage(canvas, 0, 0);
        const { data } = ctx.getImageData(0, 0, W, H);
        let nonBg = 0, total = 0, lum = 0, sx = 0, sy = 0;
        for (let i = 0; i < data.length; i += 4 * 13) {
          const px = i / 4; total += 1;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r + g + b > 24) { nonBg += 1; sx += px % W; sy += Math.floor(px / W); }
          lum += (r + g + b) / 3;
        }
        out.push({
          ...p,
          dataUrl: canvas.toDataURL('image/png'),
          census: {
            width: W, height: H,
            ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
            luminance: Number((lum / Math.max(1, total)).toFixed(2)),
            centroidX: nonBg ? Number((sx / nonBg / W).toFixed(4)) : null,
            centroidY: nonBg ? Number((sy / nonBg / H).toFixed(4)) : null,
          },
        });
      }
      return { dist: Number(dist.toFixed(2)), out };
    }, poses);

    const canvasFrames = [];
    for (const [idx, item] of rendered.out.entries()) {
      const rel = `frames/stop_${String(idx).padStart(2, '0')}.png`;
      await fs.writeFile(path.join(fixtureDir, rel), Buffer.from(item.dataUrl.split(',')[1], 'base64'));
      canvasFrames.push({ s: item.s, progress: Math.round(item.s * 1200), path: rel, census: item.census });
    }
    const tracePath = path.join(fixtureDir, 'trace.json');
    await fs.writeJson(tracePath, {
      url: 'synthetic://octopus-y-up',
      metadata: { viewport: [960, 600], totalScrollHeight: 1800, maxScroll: 1200 },
      elements: [{ id: 'octopusStage', tag: 'canvas', canvasFrames }],
    }, { spaces: 2 });
    return { tracePath, modelAbs, groundTruthDist: rendered.dist, groundTruthPoses: poses };
  } finally {
    await browser.close();
    server.close();
  }
}

async function verify3DApp(browser, baseUrl, ir, sceneOutDir, minIoU) {
  const runs = [];
  for (let runIndex = 1; runIndex <= 2; runIndex += 1) {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 });
    await settle(page);
    const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
    const refFrames = ir.reference?.frames ?? [];
    const anchors = [];
    for (const anchor of ir.anchors) {
      await page.evaluate(({ f, max }) => window.scrollTo({ top: Math.round(max * f), behavior: 'instant' }), { f: anchor.s, max });
      await settle(page);
      await page.waitForTimeout(250);
      const refMeta = refFrames.find((r) => r.s === anchor.s);
      const b64 = (await fs.readFile(path.join(sceneOutDir, refMeta.frame))).toString('base64');
      const res = await page.evaluate(async (src) => {
        const canvas = document.querySelector('canvas[data-scene-canvas="true"]');
        const copy = document.createElement('canvas'); copy.width = canvas.width; copy.height = canvas.height;
        const ctx = copy.getContext('2d'); ctx.drawImage(canvas, 0, 0);
        const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
        let nonBg = 0, total = 0, lum = 0, sx = 0, sy = 0;
        for (let i = 0; i < data.length; i += 4 * 13) {
          const px = i / 4; total += 1;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r + g + b > 24) { nonBg += 1; sx += px % copy.width; sy += Math.floor(px / copy.width); }
          lum += (r + g + b) / 3;
        }
        const measured = {
          ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
          luminance: Number((lum / Math.max(1, total)).toFixed(2)),
          centroidX: nonBg ? Number((sx / nonBg / copy.width).toFixed(4)) : null,
          centroidY: nonBg ? Number((sy / nonBg / copy.height).toFixed(4)) : null,
        };
        const img = new Image(); img.src = src; await img.decode();
        const refC = document.createElement('canvas'); refC.width = img.naturalWidth; refC.height = img.naturalHeight;
        refC.getContext('2d').drawImage(img, 0, 0);
        const rdata = refC.getContext('2d').getImageData(0, 0, refC.width, refC.height).data;
        let rn = 0, rt = 0, rl = 0, rsx = 0, rsy = 0;
        for (let i = 0; i < rdata.length; i += 4 * 13) {
          const px = i / 4; rt += 1;
          const r = rdata[i], g = rdata[i + 1], b = rdata[i + 2];
          if (r + g + b > 24) { rn += 1; rsx += px % refC.width; rsy += Math.floor(px / refC.width); }
          rl += (r + g + b) / 3;
        }
        const reference = {
          ratio: Number((rn / Math.max(1, rt)).toFixed(4)),
          luminance: Number((rl / Math.max(1, rt)).toFixed(2)),
          centroidX: rn ? Number((rsx / rn / refC.width).toFixed(4)) : null,
          centroidY: rn ? Number((rsy / rn / refC.height).toFixed(4)) : null,
        };
        const SW = 168, SH = 150;
        const rS = document.createElement('canvas'); rS.width = SW; rS.height = SH; rS.getContext('2d').drawImage(img, 0, 0, SW, SH);
        const cS = document.createElement('canvas'); cS.width = SW; cS.height = SH; cS.getContext('2d').drawImage(copy, 0, 0, SW, SH);
        const rd = rS.getContext('2d').getImageData(0, 0, SW, SH).data;
        const cd = cS.getContext('2d').getImageData(0, 0, SW, SH).data;
        let inter = 0, un = 0;
        for (let i = 0; i < rd.length; i += 4) {
          const a = (cd[i] + cd[i + 1] + cd[i + 2]) > 24 ? 1 : 0;
          const b = (rd[i] + rd[i + 1] + rd[i + 2]) > 24 ? 1 : 0;
          if (a && b) inter += 1;
          if (a || b) un += 1;
        }
        return { measured, reference, iou: Number((un ? inter / un : 0).toFixed(4)), proof: window.__proof };
      }, `data:image/png;base64,${b64}`);
      const d = {
        ratio: Number(Math.abs(res.measured.ratio - res.reference.ratio).toFixed(4)),
        luminance: Number(Math.abs(res.measured.luminance - res.reference.luminance).toFixed(2)),
        centroidX: Number(Math.abs((res.measured.centroidX ?? 0) - (res.reference.centroidX ?? 0)).toFixed(4)),
        centroidY: Number(Math.abs((res.measured.centroidY ?? 0) - (res.reference.centroidY ?? 0)).toFixed(4)),
        rotationY: Number(Math.abs((res.proof.rotationY ?? 0) - (anchor.state.rotationY ?? 0)).toFixed(4)),
      };
      const pass = res.proof.triangles > 0 && !res.proof.frameDriven
        && d.ratio <= TOL.ratio && d.luminance <= TOL.luminance
        && d.centroidX <= TOL.centroid && d.centroidY <= TOL.centroid
        && d.rotationY <= TOL.rotationRad && res.iou >= minIoU;
      anchors.push({ s: anchor.s, status: pass ? 'pass' : 'fail', triangles: res.proof.triangles, iou: res.iou, deltas: d });
    }
    await page.close();
    runs.push({ run: runIndex, status: anchors.every((a) => a.status === 'pass') ? 'pass' : 'fail', anchors });
  }
  const sig = (r) => JSON.stringify(r.anchors);
  return { deterministic: sig(runs[0]) === sig(runs[1]), allPass: runs.every((r) => r.status === 'pass'), runs };
}

async function verifyBandApp(browser, baseUrl, ir, sceneOutDir) {
  const runs = [];
  for (let runIndex = 1; runIndex <= 2; runIndex += 1) {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__SCENE_IR__ && window.__proof?.loaded), undefined, { timeout: 60000 });
    await settle(page);
    const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
    const anchors = [];
    for (const anchor of ir.anchors) {
      await page.evaluate(({ f, max }) => window.scrollTo({ top: Math.round(max * f), behavior: 'instant' }), { f: anchor.s, max });
      await settle(page);
      await page.waitForTimeout(200);
      const b64 = (await fs.readFile(path.join(sceneOutDir, anchor.frame))).toString('base64');
      const res = await page.evaluate(async ({ expectedFrame, refSrc }) => {
        const imgs = Array.from(document.querySelectorAll('img[data-scene-frame]'));
        const visible = imgs.filter((img) => getComputedStyle(img).opacity === '1');
        const active = visible[0];
        if (!active || visible.length !== 1) return { ok: false, why: `visible=${visible.length}` };
        if (!active.complete) await active.decode();
        const censusOf = (el) => {
          const c = document.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight;
          const ctx = c.getContext('2d'); ctx.drawImage(el, 0, 0);
          const { data } = ctx.getImageData(0, 0, c.width, c.height);
          let nb = 0, t = 0, l = 0, sx = 0, sy = 0;
          for (let i = 0; i < data.length; i += 4 * 13) {
            const px = i / 4; t += 1;
            const r = data[i], g = data[i + 1], b = data[i + 2];
            if (r + g + b > 24) { nb += 1; sx += px % c.width; sy += Math.floor(px / c.width); }
            l += (r + g + b) / 3;
          }
          return {
            ratio: Number((nb / Math.max(1, t)).toFixed(4)),
            luminance: Number((l / Math.max(1, t)).toFixed(2)),
            centroidX: nb ? Number((sx / nb / c.width).toFixed(4)) : null,
            centroidY: nb ? Number((sy / nb / c.height).toFixed(4)) : null,
          };
        };
        const measured = censusOf(active);
        const refImg = new Image(); refImg.src = refSrc; await refImg.decode();
        const reference = censusOf(refImg);
        return {
          ok: true,
          phaseParity: active.dataset.sceneFrame === expectedFrame && visible.length === 1,
          activeFrame: active.dataset.sceneFrame,
          domNodes: document.querySelectorAll('[data-node]').length,
          measured,
          reference,
        };
      }, { expectedFrame: anchor.frame, refSrc: `data:image/png;base64,${b64}` });
      if (!res.ok) { anchors.push({ s: anchor.s, status: 'fail', why: res.why }); continue; }
      const d = {
        ratio: Number(Math.abs(res.measured.ratio - res.reference.ratio).toFixed(4)),
        luminance: Number(Math.abs(res.measured.luminance - res.reference.luminance).toFixed(2)),
        centroidX: Number(Math.abs((res.measured.centroidX ?? 0) - (res.reference.centroidX ?? 0)).toFixed(4)),
        centroidY: Number(Math.abs((res.measured.centroidY ?? 0) - (res.reference.centroidY ?? 0)).toFixed(4)),
      };
      const pass = res.phaseParity && d.ratio <= TOL.ratio && d.luminance <= TOL.luminance && d.centroidX <= TOL.centroid && d.centroidY <= TOL.centroid;
      anchors.push({ s: anchor.s, status: pass ? 'pass' : 'fail', phaseParity: res.phaseParity, activeFrame: res.activeFrame, domNodes: res.domNodes, deltas: d });
    }
    await page.close();
    runs.push({ run: runIndex, status: anchors.every((a) => a.status === 'pass') ? 'pass' : 'fail', anchors });
  }
  const sig = (r) => JSON.stringify(r.anchors);
  return { deterministic: sig(runs[0]) === sig(runs[1]), allPass: runs.every((r) => r.status === 'pass'), runs };
}

async function main() {
  setTimeout(() => { console.error('[s85] watchdog 480s'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.emptyDir(OUT);
  const browser = await chromium.launch({ headless: true });
  const results = {};

  try {
    // ── R1: doordennis (merujuk bukti terverifikasi STAGE84) ──
    const s84 = await fs.readJson(path.resolve('runs/stage84-hybrid/proof.json'));
    results.R1_doordennis_Zup_3D = {
      regime: 'Z-up live 3D rotating mesh',
      resolvedMode: '3d-mesh',
      orientation: 'Z-up(+pi/2X)',
      deterministic: s84.deterministic,
      allPass: s84.allPass,
      minIoU: Math.min(...s84.runs[0].anchors.map((a) => a.silhouetteIoU)),
      source: 'runs/stage84-hybrid/proof.json',
    };

    // ── R2: octopus (held-out Y-up 3D mesh, 0 fit) ──
    console.log('\n[s85] === R2: octopus.glb (Y-up held-out 3D) ===');
    const r2Dir = path.join(OUT, 'r2-octopus');
    const fix2 = await renderOctopusFixture(path.join(r2Dir, 'fixture'));
    const r2SceneOut = path.join(r2Dir, 'scene-ir-out');
    await run('npx', ['tsx', 'src/scene/run.ts', '--trace', fix2.tracePath, '--model', fix2.modelAbs, '--out', r2SceneOut, '--mode', 'auto', '--min-distinct', '0.1']);
    const r2Ir = await fs.readJson(path.join(r2SceneOut, 'scene-ir.json'));
    const r2SpecPath = path.join(r2Dir, 'stdir.json');
    await fs.writeJson(r2SpecPath, minimalSpec('STAGE85 R2 Octopus Y-up Hybrid'), { spaces: 2 });
    const r2AppDir = path.join(r2Dir, 'app');
    await buildHybridApp(r2AppDir, r2SpecPath, path.join(r2SceneOut, 'scene-ir.json'));
    const srv2 = spawn(VITE_BIN, ['preview', '--port', '4448', '--strictPort'], { cwd: r2AppDir, stdio: 'ignore' });
    try {
      await waitServer('http://127.0.0.1:4448');
      const proof2 = await verify3DApp(browser, 'http://127.0.0.1:4448', r2Ir, r2SceneOut, 0.85);
      results.R2_octopus_Yup_3D = {
        regime: 'Y-up held-out 3D mesh (18,560 triangles)',
        resolvedMode: r2Ir.anchors.some((a) => a.frame) ? 'band' : '3d-mesh',
        orientation: r2Ir.reference?.poseExtraction?.orientation ?? null,
        minIoU: r2Ir.reference?.poseExtraction?.minIoU ?? null,
        anchors: r2Ir.anchors.length,
        ...proof2,
      };
      console.log(`[s85] R2: mode=${results.R2_octopus_Yup_3D.resolvedMode} orient=${results.R2_octopus_Yup_3D.orientation?.name} minIoU=${results.R2_octopus_Yup_3D.minIoU} deterministic=${proof2.deterministic} allPass=${proof2.allPass}`);
    } finally { srv2.kill(); }

    // ── R3: honda-wing-mark-history (live opaque multi-emblem → honest fallback band) ──
    console.log('\n[s85] === R3: honda-wing-mark-history (live multi-emblem opak) ===');
    const r3Dir = path.join(OUT, 'r3-honda');
    await fs.ensureDir(r3Dir);
    const hondaRef = await fs.readJson(path.resolve('runs/stage80-honda/reference/census.json'));
    const r3TracePath = path.join(r3Dir, 'trace.json');
    await fs.writeJson(r3TracePath, {
      url: hondaRef.url,
      metadata: { viewport: [960, 600], totalScrollHeight: 14639, maxScroll: 14039 },
      elements: [{
        id: 'hondaWebglCanvas',
        tag: 'canvas',
        canvasFrames: hondaRef.anchors.map((a) => ({
          s: a.s,
          progress: Math.round(a.s * 14039),
          path: path.relative(r3Dir, path.resolve('runs/stage80-honda/reference', a.file)),
          census: a.census,
        })),
      }],
    }, { spaces: 2 });
    const r3SceneOut = path.join(r3Dir, 'scene-ir-out');
    await run('npx', ['tsx', 'src/scene/run.ts', '--trace', r3TracePath, '--model', 'playground-r3f/public/models/honda/a.glb', '--out', r3SceneOut, '--mode', 'auto']);
    const r3Ir = await fs.readJson(path.join(r3SceneOut, 'scene-ir.json'));
    const r3SpecPath = path.join(r3Dir, 'stdir.json');
    await fs.writeJson(r3SpecPath, minimalSpec('STAGE85 R3 Honda Band Hybrid', 2400), { spaces: 2 });
    const r3AppDir = path.join(r3Dir, 'app');
    await buildHybridApp(r3AppDir, r3SpecPath, path.join(r3SceneOut, 'scene-ir.json'));
    const srv3 = spawn(VITE_BIN, ['preview', '--port', '4449', '--strictPort'], { cwd: r3AppDir, stdio: 'ignore' });
    try {
      await waitServer('http://127.0.0.1:4449');
      const proof3 = await verifyBandApp(browser, 'http://127.0.0.1:4449', r3Ir, r3SceneOut);
      results.R3_honda_multiEmblem_fallback = {
        regime: 'Live opaque multi-emblem WebGL (5 stops, 0.5 same-phase)',
        resolvedMode: r3Ir.anchors.some((a) => a.frame) ? 'band' : '3d-mesh',
        selectedAnchors: r3Ir.anchors.map((a) => a.s),
        selection: r3Ir.reference?.selection ?? null,
        fallbackReason: r3Ir.reference?.fallbackReason ?? null,
        ...proof3,
      };
      console.log(`[s85] R3: mode=${results.R3_honda_multiEmblem_fallback.resolvedMode} anchors=${JSON.stringify(results.R3_honda_multiEmblem_fallback.selectedAnchors)} fallback=${results.R3_honda_multiEmblem_fallback.fallbackReason} deterministic=${proof3.deterministic} allPass=${proof3.allPass}`);
    } finally { srv3.kill(); }

    // ── R4: locomotive (unmodified cohort trace + Draco .compressed.glb + real stdir.json) ──
    console.log('\n[s85] === R4: locomotive.ca/en (trace kohor mentah + Draco GLB) ===');
    const r4Dir = path.join(OUT, 'r4-locomotive');
    const r4SceneOut = path.join(r4Dir, 'scene-ir-out');
    await run('npx', ['tsx', 'src/scene/run.ts', '--trace', 'runs/cohort75/locomotive/trace.json', '--out', r4SceneOut, '--mode', 'auto']);
    const r4Ir = await fs.readJson(path.join(r4SceneOut, 'scene-ir.json'));
    const r4AppDir = path.join(r4Dir, 'app');
    await buildHybridApp(r4AppDir, 'runs/cohort75/locomotive/stdir.json', path.join(r4SceneOut, 'scene-ir.json'));
    const srv4 = spawn(VITE_BIN, ['preview', '--port', '4450', '--strictPort'], { cwd: r4AppDir, stdio: 'ignore' });
    try {
      await waitServer('http://127.0.0.1:4450');
      const proof4 = await verifyBandApp(browser, 'http://127.0.0.1:4450', r4Ir, r4SceneOut);
      results.R4_locomotive_cohortDraco_fallback = {
        regime: 'Unmodified cohort trace + Draco .compressed.glb + real stdir.json',
        resolvedMode: r4Ir.anchors.some((a) => a.frame) ? 'band' : '3d-mesh',
        selectedAnchors: r4Ir.anchors.map((a) => a.s),
        modelsInventory: r4Ir.modelsInventory,
        selection: r4Ir.reference?.selection ?? null,
        fallbackReason: r4Ir.reference?.fallbackReason ?? null,
        ...proof4,
      };
      console.log(`[s85] R4: mode=${results.R4_locomotive_cohortDraco_fallback.resolvedMode} anchors=${JSON.stringify(results.R4_locomotive_cohortDraco_fallback.selectedAnchors)} fallback=${results.R4_locomotive_cohortDraco_fallback.fallbackReason} deterministic=${proof4.deterministic} allPass=${proof4.allPass}`);
    } finally { srv4.kill(); }

    const allRegimesPass =
      results.R1_doordennis_Zup_3D.allPass &&
      results.R2_octopus_Yup_3D.resolvedMode === '3d-mesh' &&
      results.R2_octopus_Yup_3D.orientation?.spinAxis === 'y' &&
      results.R2_octopus_Yup_3D.allPass && results.R2_octopus_Yup_3D.deterministic &&
      results.R3_honda_multiEmblem_fallback.resolvedMode === 'band' &&
      Boolean(results.R3_honda_multiEmblem_fallback.fallbackReason) &&
      results.R3_honda_multiEmblem_fallback.allPass && results.R3_honda_multiEmblem_fallback.deterministic &&
      results.R4_locomotive_cohortDraco_fallback.resolvedMode === 'band' &&
      Boolean(results.R4_locomotive_cohortDraco_fallback.fallbackReason) &&
      results.R4_locomotive_cohortDraco_fallback.allPass && results.R4_locomotive_cohortDraco_fallback.deterministic;

    const summary = { generatedAt: new Date().toISOString(), allRegimesPass, results };
    await fs.writeJson(path.join(OUT, 'proof.json'), summary, { spaces: 2 });
    console.log(`\n[s85] allRegimesPass=${allRegimesPass} → runs/stage85-generalization/proof.json`);
    if (!allRegimesPass) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((err) => { console.error('[s85] fatal:', String(err).slice(0, 300)); process.exitCode = 1; });
