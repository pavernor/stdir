#!/usr/bin/env node
/**
 * STAGE92 — Native 3D WebGL Draco Offline Decoding Proof (×2 deterministic).
 *
 * Proves end-to-end offline decoding, multi-view pose extraction (IoU >= 0.90),
 * and standalone offline Vite app rendering (sceneMode='3d-mesh', triangles > 0,
 * 0 external requests, 0 console/HTTP errors) on BOTH real Draco-compressed GLBs
 * captured from cohort75/locomotive:
 *   1. 33b115d8b7f5_ring.compressed.glb
 *   2. 976d3c3b0c80_xavier-rigged.compressed.glb
 *
 * Also verifies the honest-abstain guardrail on locomotive's full-opaque video
 * trace (resolvedMode='band' when maxRatio >= 0.85).
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import { glbUsesDraco, resolveLocalThreeDir, DRACO_DECODER_FILES } from '../src/scene/draco.ts';
import { produceSceneIR } from '../src/scene/producer.ts';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, 'runs', 'stage92-draco');
const MIN_IOU = 0.90;
const MODELS = [
  {
    name: 'locomotive-ring',
    glbPath: path.join(REPO, 'runs/cohort75/locomotive/assets/models/33b115d8b7f5_ring.compressed.glb'),
    rotationsY: [0.0, 0.75, 1.55, 2.35],
    rotX: 0.20,
    camDistFactor: 2.15,
  },
  {
    name: 'locomotive-xavier',
    glbPath: path.join(REPO, 'runs/cohort75/locomotive/assets/models/976d3c3b0c80_xavier-rigged.compressed.glb'),
    rotationsY: [0.0, 0.55, 1.05, 1.57, 2.15],
    rotX: 0.12,
    camDistFactor: 1.55,
  },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
};

function startThreeServer(threeDir, modelAbsPath) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
      if (urlPath === '/' || urlPath === '/index.html') {
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{
          "imports": {
            "three": "/three/build/three.module.js",
            "three/addons/": "/three/examples/jsm/"
          }
        }</script></head><body style="margin:0;background:#000"></body></html>`);
        return;
      }
      let filePath = null;
      if (urlPath === '/model.glb') filePath = modelAbsPath;
      else if (urlPath.startsWith('/three/')) filePath = path.join(threeDir, urlPath.slice('/three/'.length));
      if (!filePath || !(await fs.pathExists(filePath))) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function renderGroundTruthFrames(modelAbsPath, outTraceDir, rotationsY, rotX, camDistFactor = 2.15) {
  const threeDir = resolveLocalThreeDir();
  if (!threeDir) throw new Error('Local three dir not found');
  const { server, base } = await startThreeServer(threeDir, modelAbsPath);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 672, height: 600 }, deviceScaleFactor: 1 });
    await page.goto(base, { waitUntil: 'load', timeout: 30000 });
    const rendered = await page.evaluate(
      new Function('args', `return (async ({ rotationsY, rotX, camDistFactor }) => {
        const THREE = await import('three');
        const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
        const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js');
        const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');

        const loader = new GLTFLoader();
        const draco = new DRACOLoader();
        draco.setDecoderPath('/three/examples/jsm/libs/draco/gltf/');
        loader.setDRACOLoader(draco);
        const gltf = await loader.loadAsync('/model.glb');
        draco.dispose();

        const root = new THREE.Group();
        const outer = new THREE.Group();
        const inner = new THREE.Group();
        gltf.scene.scale.setScalar(2.1);
        inner.add(gltf.scene);
        outer.add(inner);
        root.add(outer);
        outer.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(inner, true);
        const center = new THREE.Vector3();
        const size = new THREE.Vector3();
        box.getCenter(center);
        box.getSize(size);
        outer.position.set(-center.x, -center.y, -center.z);
        const maxDim = Math.max(size.x, size.y, size.z);

        let triangles = 0;
        gltf.scene.traverse((obj) => {
          const geom = obj.geometry;
          if (!geom) return;
          triangles += geom.index ? geom.index.count / 3 : (geom.attributes.position?.count ?? 0) / 3;
        });

        const canvas = document.createElement('canvas');
        canvas.width = 672;
        canvas.height = 600;
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.setSize(672, 600, false);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color('#000000');
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environment = envTex;
        pmrem.dispose();
        const amb = new THREE.AmbientLight(0xffffff, 1.2);
        const key = new THREE.DirectionalLight(0xffffff, 1.9);
        key.position.set(4, 7, 5);
        const fill = new THREE.DirectionalLight(0xffffff, 0.7);
        fill.position.set(-5, -3, -4);
        scene.add(amb, key, fill, root);

        const cam = new THREE.PerspectiveCamera(40, 672 / 600, Math.max(0.01, maxDim * 0.01), 4000);
        cam.position.set(0, 0, maxDim * camDistFactor);
        cam.lookAt(0, 0, 0);

        const frames = [];
        for (let i = 0; i < rotationsY.length; i += 1) {
          root.rotation.set(rotX, rotationsY[i], 0, 'XYZ');
          renderer.render(scene, cam);
          frames.push(canvas.toDataURL('image/png'));
        }
        envTex.dispose();
        renderer.dispose();
        return { triangles: Math.round(triangles), frames };
      })(args);`),
      { rotationsY, rotX, camDistFactor },
    );

    const mediaDir = path.join(outTraceDir, 'assets', 'media');
    const modelsDir = path.join(outTraceDir, 'assets', 'models');
    await fs.ensureDir(mediaDir);
    await fs.ensureDir(modelsDir);
    const modelBase = path.basename(modelAbsPath);
    await fs.copyFile(modelAbsPath, path.join(modelsDir, modelBase));

    const canvasFrames = [];
    for (let i = 0; i < rendered.frames.length; i += 1) {
      const s = Number((i / Math.max(1, rendered.frames.length - 1)).toFixed(4));
      const b64 = rendered.frames[i].replace(/^data:image\/png;base64,/, '');
      const rel = `assets/media/gt_${i}.png`;
      await fs.writeFile(path.join(outTraceDir, rel), Buffer.from(b64, 'base64'));
      canvasFrames.push({ s, progress: Math.round(s * 2400), path: rel });
    }
    const trace = {
      url: `offline://draco-gt/${path.basename(modelAbsPath)}`,
      metadata: { viewport: [960, 600], totalScrollHeight: 3000, maxScroll: 2400 },
      assets: { models: [{ path: `assets/models/${modelBase}` }] },
      elements: [{ id: 'elem_0', tag: 'canvas', canvasFrames }],
    };
    const tracePath = path.join(outTraceDir, 'trace.json');
    await fs.writeJson(tracePath, trace, { spaces: 2 });
    return { tracePath, triangles: rendered.triangles };
  } finally {
    await browser.close();
    server.close();
  }
}

function makeMinimalStdir(title) {
  return {
    version: '2.0',
    metadata: { title, viewport: [960, 600], totalScrollHeight: 2400 },
    theme: {
      colors: { ground: '#000000', ink: '#ffffff', accent: '#ff4400' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
      scaleRange: 12,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      layout: { display: 'block', position: 'relative' },
      sizing: { width: '960px', minHeight: '2400px' },
      children: [
        {
          id: 'hero_title',
          tag: 'h1',
          kind: 'leaf',
          role: 'text',
          content: title,
          layout: { position: 'absolute', inset: 'top-[32px] left-[32px]' },
          sizing: { width: '360px', minHeight: '44px' },
          visual: { color: '#ffffff' },
          children: [],
        },
      ],
    },
    kinetics: [],
  };
}

await fs.ensureDir(OUT_DIR);
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-stage92-'));
const modelResults = [];

try {
  for (const cfg of MODELS) {
    const detectedDraco = glbUsesDraco(cfg.glbPath);
    const runs = [];
    for (let rep = 1; rep <= 2; rep += 1) {
      const repDir = path.join(tmpRoot, `${cfg.name}-r${rep}`);
      const traceDir = path.join(repDir, 'trace');
      const sceneDir = path.join(repDir, 'scene');
      const appDir = path.join(repDir, 'app');
      const specPath = path.join(repDir, 'stdir.json');

      const gt = await renderGroundTruthFrames(cfg.glbPath, traceDir, cfg.rotationsY, cfg.rotX, cfg.camDistFactor);
      const produced = await produceSceneIR({
        tracePath: gt.tracePath,
        outDir: sceneDir,
        mode: '3d',
        minIoUGate: MIN_IOU,
      });

      const bundledDracoInScene = DRACO_DECODER_FILES.every((f) =>
        fs.existsSync(path.join(sceneDir, 'draco', f)),
      );

      await fs.writeJson(specPath, makeMinimalStdir(cfg.name), { spaces: 2 });
      const exp = spawnSync(
        'npx',
        [
          'tsx',
          'src/compiler/export-app.ts',
          '--spec',
          specPath,
          '--scene-ir',
          produced.irPath,
          '--out',
          appDir,
          '--build',
          '--verify-offline',
        ],
        { cwd: REPO, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
      );
      if (exp.status !== 0) {
        throw new Error(
          `[export:app ${cfg.name} r${rep}] exited ${exp.status}:\n${(exp.stdout ?? '').slice(-1000)}\n${(exp.stderr ?? '').slice(-1000)}`,
        );
      }

      const manifest = await fs.readJson(path.join(appDir, 'export-manifest.json'));
      const bundledDracoInApp = DRACO_DECODER_FILES.every((f) =>
        fs.existsSync(path.join(appDir, 'dist', 'assets', 'scene', 'draco', f)),
      );
      const desktop = manifest.offlineVerification?.run1?.desktop;
      const mobile = manifest.offlineVerification?.run1?.mobile390;

      runs.push({
        resolvedMode: produced.resolvedMode,
        stageDraco: produced.ir.stage.draco === true,
        minIoU: produced.poseReport?.minIoU ?? 0,
        minBboxIoU: produced.poseReport?.minBboxIoU ?? 0,
        minContainment: produced.poseReport?.minContainment ?? 0,
        gtTriangles: gt.triangles,
        runtimeTriangles: desktop?.sceneProof?.triangles ?? 0,
        runtimeSceneMode: desktop?.sceneProof?.sceneMode ?? null,
        runtimeDraco: desktop?.sceneProof?.draco === true,
        bundledDracoInScene,
        bundledDracoInApp,
        offlineOk: manifest.offlineVerification?.ok === true,
        offlineDet: manifest.offlineVerification?.deterministic === true,
        externalBlocked: (desktop?.blockedExternal?.length ?? 0) + (mobile?.blockedExternal?.length ?? 0),
        badResponses: (desktop?.badResponses?.length ?? 0) + (mobile?.badResponses?.length ?? 0),
        consoleErrors: (desktop?.consoleErrors?.length ?? 0) + (mobile?.consoleErrors?.length ?? 0),
      });

      console.log(
        `[stage92] ${cfg.name} r${rep}: mode=${produced.resolvedMode} minIoU=${produced.poseReport?.minIoU} tris=${desktop?.sceneProof?.triangles} draco=${desktop?.sceneProof?.draco} offlineOk=${manifest.offlineVerification?.ok}`,
      );
    }

    const deterministic =
      runs[0].resolvedMode === runs[1].resolvedMode &&
      runs[0].runtimeTriangles === runs[1].runtimeTriangles &&
      Math.abs(runs[0].minIoU - runs[1].minIoU) <= 0.01 &&
      runs[0].offlineOk === runs[1].offlineOk;

    const pass =
      detectedDraco &&
      deterministic &&
      runs.every(
        (r) =>
          r.resolvedMode === '3d-mesh' &&
          r.stageDraco &&
          r.minIoU >= MIN_IOU &&
          r.runtimeTriangles > 0 &&
          r.runtimeTriangles === r.gtTriangles &&
          r.runtimeSceneMode === '3d-mesh' &&
          r.runtimeDraco &&
          r.bundledDracoInScene &&
          r.bundledDracoInApp &&
          r.offlineOk &&
          r.offlineDet &&
          r.externalBlocked === 0 &&
          r.badResponses === 0 &&
          r.consoleErrors === 0,
      );

    modelResults.push({
      name: cfg.name,
      glb: path.relative(REPO, cfg.glbPath),
      detectedDraco,
      deterministic,
      pass,
      runs,
    });
  }

  // Honest-abstain guardrail on locomotive's real opaque red video trace
  const locoAbstainDir = path.join(tmpRoot, 'locomotive-abstain');
  const locoAbstain = await produceSceneIR({
    tracePath: path.join(REPO, 'runs/cohort75/locomotive/trace.json'),
    outDir: locoAbstainDir,
    mode: 'auto',
  });
  const honestAbstainGuardPass =
    locoAbstain.resolvedMode === 'band' &&
    locoAbstain.ir.stage.draco === true &&
    typeof locoAbstain.fallbackReason === 'string' &&
    locoAbstain.fallbackReason.includes('maxRatio=');

  const proof = {
    stage: 'STAGE92',
    generatedAt: new Date().toISOString(),
    minIoUGate: MIN_IOU,
    models: modelResults,
    honestAbstainGuard: {
      trace: 'runs/cohort75/locomotive/trace.json',
      resolvedMode: locoAbstain.resolvedMode,
      stageDracoDetected: locoAbstain.ir.stage.draco === true,
      fallbackReason: locoAbstain.fallbackReason ?? null,
      pass: honestAbstainGuardPass,
    },
    allPass: modelResults.every((m) => m.pass) && honestAbstainGuardPass,
    allDeterministic: modelResults.every((m) => m.deterministic),
  };

  await fs.writeJson(path.join(OUT_DIR, 'proof.json'), proof, { spaces: 2 });
  console.log(
    `\n[stage92] SUMMARY: models=${modelResults.filter((m) => m.pass).length}/${modelResults.length} honestAbstain=${honestAbstainGuardPass} deterministic=${proof.allDeterministic} allPass=${proof.allPass}`,
  );
  if (!proof.allPass) process.exitCode = 1;
} finally {
  await fs.remove(tmpRoot);
}
