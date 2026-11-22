import http from 'node:http';
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import type { FrameCensus, PoseExtractionResult } from './types.js';
import { resolveLocalThreeDir } from './draco.js';

export interface PoseExtractionInputFrame {
  s: number;
  tau: number;
  frameRel: string;
  absPath: string;
}

export interface PoseExtractionOptions {
  modelAbsPath: string;
  frames: PoseExtractionInputFrame[];
  threeDir?: string;
  viewport?: [number, number];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
};

function startAssetServer(
  threeDir: string,
  modelAbsPath: string,
  frames: PoseExtractionInputFrame[],
): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const frameMap = new Map<string, string>();
    frames.forEach((f, idx) => frameMap.set(`/frames/f_${idx}.png`, f.absPath));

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
      let filePath: string | null = null;
      if (urlPath === '/model.glb') filePath = modelAbsPath;
      else if (frameMap.has(urlPath)) filePath = frameMap.get(urlPath) ?? null;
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
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

/**
 * Ekstraksi pose 3D multi-view offline (generalisasi STAGE82):
 * Menemukan orientasi tegak kanonik yang konsisten melintasi seluruh anchor,
 * jarak kamera bbox-invarian, sudut 3D per anchor (silhouette + bbox IoU),
 * phase-unwrapping, dan kalibrasi cahaya 1D otomatis — 0 putaran fit manual.
 */
export async function extract3DPoseFromFrames(options: PoseExtractionOptions): Promise<PoseExtractionResult> {
  const threeDir = resolveLocalThreeDir(options.threeDir);
  const viewport = options.viewport ?? [960, 600];
  if (!threeDir) {
    throw new Error(`Three.js lokal tidak ditemukan di ${options.threeDir ?? 'playground-r3f/node_modules/three'}`);
  }
  if (options.frames.length < 3) {
    throw new Error(`Ekstraksi pose multi-view membutuhkan >=3 frame (dapat ${options.frames.length})`);
  }

  const { server, base } = await startAssetServer(threeDir, options.modelAbsPath, options.frames);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: viewport[0], height: viewport[1] }, deviceScaleFactor: 1 });
    await page.goto(base, { waitUntil: 'load', timeout: 30000 });

    const payload = {
      ew: viewport[0],
      eh: viewport[1],
      frames: options.frames.map((f, idx) => ({
        s: f.s,
        tau: f.tau,
        frame: f.frameRel,
        url: `/frames/f_${idx}.png`,
      })),
    };

    const solved = await page.evaluate(
      new Function('args', `return (async ({ ew, eh, frames }) => {
      const THREE = await import('three');
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js');
      const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');

      const SW = 168;
      const SH = 150;
      const loadRef = async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const cFull = document.createElement('canvas');
        cFull.width = img.naturalWidth;
        cFull.height = img.naturalHeight;
        const ctxF = cFull.getContext('2d');
        ctxF.drawImage(img, 0, 0);
        const fullData = ctxF.getImageData(0, 0, cFull.width, cFull.height).data;
        let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
        for (let i = 0; i < fullData.length; i += 4 * 13) {
          const px = i / 4;
          const x = px % cFull.width;
          const y = Math.floor(px / cFull.width);
          total += 1;
          const r = fullData[i], g = fullData[i + 1], b = fullData[i + 2];
          if (r + g + b > 24) { nonBg += 1; sumX += x; sumY += y; }
          lum += (r + g + b) / 3;
        }
        const census = {
          width: cFull.width,
          height: cFull.height,
          ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
          luminance: Number((lum / Math.max(1, total)).toFixed(2)),
          centroidX: nonBg ? Number((sumX / nonBg / cFull.width).toFixed(4)) : null,
          centroidY: nonBg ? Number((sumY / nonBg / cFull.height).toFixed(4)) : null,
        };
        const cSmall = document.createElement('canvas');
        cSmall.width = SW;
        cSmall.height = SH;
        const ctxS = cSmall.getContext('2d');
        ctxS.drawImage(img, 0, 0, SW, SH);
        const sd = ctxS.getImageData(0, 0, SW, SH).data;
        const mask = new Uint8Array(SW * SH);
        let minX = SW, maxX = -1, minY = SH, maxY = -1;
        for (let y = 0; y < SH; y += 1) {
          for (let x = 0; x < SW; x += 1) {
            const p = y * SW + x;
            const i = p * 4;
            if (sd[i] + sd[i + 1] + sd[i + 2] > 24) {
              mask[p] = 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        const bbox = maxX >= minX ? [minX, minY, maxX - minX + 1, maxY - minY + 1] : [0, 0, 0, 0];
        return { census, mask, bbox };
      };

      const refs = [];
      for (const f of frames) refs.push({ ...f, ...(await loadRef(f.url)) });

      const loader = new GLTFLoader();
      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath('/three/examples/jsm/libs/draco/gltf/');
      loader.setDRACOLoader(dracoLoader);
      const gltf = await loader.loadAsync('/model.glb');
      dracoLoader.dispose();
      const rootGroup = new THREE.Group();
      const outer = new THREE.Group();
      const inner = new THREE.Group();
      gltf.scene.scale.setScalar(2.1);
      inner.add(gltf.scene);
      outer.add(inner);
      rootGroup.add(outer);

      outer.updateMatrixWorld(true);
      const box3 = new THREE.Box3().setFromObject(inner, true);
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      box3.getCenter(center);
      box3.getSize(size);
      outer.position.set(-center.x, -center.y, -center.z);
      const maxDim = Math.max(size.x, size.y, size.z);
      let hasMetallicPbr = false;
      gltf.scene.traverse((obj) => {
        if (!obj.isMesh) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && typeof m.metalness === 'number' && m.metalness >= 0.4) hasMetallicPbr = true;
        }
      });

      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#000000');
      const amb = new THREE.AmbientLight(0xffffff, 1.0);
      const key = new THREE.DirectionalLight(0xffffff, 1.6);
      key.position.set(4, 7, 5);
      const fill = new THREE.DirectionalLight(0xffffff, 0.6);
      fill.position.set(-5, -3, -4);
      scene.add(amb, key, fill, rootGroup);

      const FOV = 40;
      const DEG = Math.PI / 180;
      const ref0 = refs[0];
      const refAspect = (ref0.census.width || 672) / (ref0.census.height || 600);
      const nearPlane = Math.max(0.01, Math.min(0.1, maxDim * 0.01));

      const canvasS = document.createElement('canvas');
      canvasS.width = SW;
      canvasS.height = SH;
      const rendererS = new THREE.WebGLRenderer({ canvas: canvasS, preserveDrawingBuffer: true, antialias: false });
      rendererS.outputColorSpace = THREE.SRGBColorSpace;
      rendererS.toneMapping = THREE.ACESFilmicToneMapping;
      rendererS.setSize(SW, SH, false);
      let envS = null;
      if (hasMetallicPbr) {
        const pmremS = new THREE.PMREMGenerator(rendererS);
        envS = pmremS.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environment = envS;
        pmremS.dispose();
      }
      const camS = new THREE.PerspectiveCamera(FOV, refAspect, nearPlane, 4000);
      const glS = rendererS.getContext();
      const pixS = new Uint8Array(SW * SH * 4);

      const bboxIoU = (a, b) => {
        if (!a[2] || !a[3] || !b[2] || !b[3]) return 0;
        const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
        const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
        const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        const union = a[2] * a[3] + b[2] * b[3] - inter;
        return union ? inter / union : 0;
      };

      const evalIoU = (rx, ry, rz, dist, ref) => {
        camS.position.set(0, 0, dist);
        camS.lookAt(0, 0, 0);
        rootGroup.rotation.set(rx, ry, rz, 'XYZ');
        rendererS.render(scene, camS);
        glS.readPixels(0, 0, SW, SH, glS.RGBA, glS.UNSIGNED_BYTE, pixS);
        let inter = 0, union = 0, fg = 0, minX = SW, maxX = -1, minY = SH, maxY = -1;
        for (let y = 0; y < SH; y += 1) {
          const srcRow = (SH - 1 - y) * SW;
          const dstRow = y * SW;
          for (let x = 0; x < SW; x += 1) {
            const p = dstRow + x;
            const i = (srcRow + x) * 4;
            const a = (pixS[i] + pixS[i + 1] + pixS[i + 2]) > 24 ? 1 : 0;
            const b = ref.mask[p];
            if (a) {
              fg += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
            if (a && b) inter += 1;
            if (a || b) union += 1;
          }
        }
        const candBbox = maxX >= minX ? [minX, minY, maxX - minX + 1, maxY - minY + 1] : [0, 0, 0, 0];
        const iou = union ? inter / union : 0;
        const bIou = bboxIoU(candBbox, ref.bbox);
        const containment = fg ? inter / fg : 0;
        return { iou, bboxIoU: bIou, containment, score: 0.6 * iou + 0.4 * bIou, bbox: candBbox };
      };

      const bases = [
        { name: 'Y-up(0)', base: [0, 0, 0], spin: 'y' },
        { name: 'Y-up(piX)', base: [Math.PI, 0, 0], spin: 'y' },
        { name: 'Z-up(+pi/2X)', base: [Math.PI / 2, 0, 0], spin: 'z' },
        { name: 'Z-up(-pi/2X)', base: [-Math.PI / 2, 0, 0], spin: 'z' },
        { name: 'X-up(-pi/2Y)', base: [0, -Math.PI / 2, 0], spin: 'z' },
        { name: 'X-up(+pi/2Y)', base: [0, Math.PI / 2, 0], spin: 'z' },
      ];
      const setSpin = (base, spin, angle) => [
        base[0] + (spin === 'x' ? angle : 0),
        base[1] + (spin === 'y' ? angle : 0),
        base[2] + (spin === 'z' ? angle : 0),
      ];

      const ref0Diag = Math.hypot(ref0.bbox[2], ref0.bbox[3]);
      let bestInit = { ...bases[0], dist: maxDim * 2.3, multiScore: -1, minBboxIoU: 0 };
      for (const b of bases) {
        let bestD0 = maxDim * 2.3;
        let bestS0 = -1;
        for (let deg = 0; deg < 360; deg += 30) {
          const [rx, ry, rz] = setSpin(b.base, b.spin, deg * DEG);
          let d = maxDim * 2.3;
          for (let step = 0; step < 4; step += 1) {
            const r = evalIoU(rx, ry, rz, d, ref0);
            const diag = Math.hypot(r.bbox[2], r.bbox[3]);
            if (diag > 5) d *= diag / ref0Diag;
          }
          const r = evalIoU(rx, ry, rz, d, ref0);
          if (r.score > bestS0) { bestS0 = r.score; bestD0 = d; }
        }
        let minScore = Infinity, sumScore = 0, minBbox = Infinity;
        for (const ref of refs) {
          let bestK = { score: -1, bboxIoU: 0 };
          for (let deg = 0; deg < 360; deg += 15) {
            const [rx, ry, rz] = setSpin(b.base, b.spin, deg * DEG);
            const r = evalIoU(rx, ry, rz, bestD0, ref);
            if (r.score > bestK.score) bestK = r;
          }
          minScore = Math.min(minScore, bestK.score);
          minBbox = Math.min(minBbox, bestK.bboxIoU);
          sumScore += bestK.score;
        }
        const multiScore = 0.5 * minScore + 0.5 * (sumScore / refs.length);
        if (multiScore > bestInit.multiScore) {
          bestInit = {
            ...b,
            dist: bestD0,
            multiScore: Number(multiScore.toFixed(4)),
            minBboxIoU: Number(minBbox.toFixed(4)),
          };
        }
      }

      let distRef = bestInit.dist;
      let bestDistMulti = bestInit.multiScore;
      for (let factor = 0.86; factor <= 1.14; factor += 0.04) {
        const d = bestInit.dist * factor;
        let minS = Infinity, sumS = 0;
        for (const ref of refs) {
          let bestK = -1;
          for (let deg = 0; deg < 360; deg += 15) {
            const [rx, ry, rz] = setSpin(bestInit.base, bestInit.spin, deg * DEG);
            const r = evalIoU(rx, ry, rz, d, ref);
            if (r.score > bestK) bestK = r.score;
          }
          minS = Math.min(minS, bestK);
          sumS += bestK;
        }
        const ms = 0.5 * minS + 0.5 * (sumS / refs.length);
        if (ms > bestDistMulti) { bestDistMulti = ms; distRef = d; }
      }

      const anchorPoses = [];
      for (const ref of refs) {
        const coarse = [];
        for (let deg = 0; deg < 360; deg += 5) {
          const [rx, ry, rz] = setSpin(bestInit.base, bestInit.spin, deg * DEG);
          const r = evalIoU(rx, ry, rz, distRef, ref);
          coarse.push({ deg, rx, ry, rz, ...r });
        }
        coarse.sort((a, b) => b.score - a.score);
        const peaks = [];
        for (const c of coarse) {
          if (peaks.every((p) => {
            const diff = Math.abs(p.deg - c.deg);
            return Math.min(diff, 360 - diff) >= 20;
          })) peaks.push(c);
          if (peaks.length >= 4) break;
        }
        let best = peaks[0];
        for (const p of peaks) {
          let cur = { ...p };
          for (let dSpin = -6; dSpin <= 6; dSpin += 1) {
            const [rx, ry, rz] = setSpin(bestInit.base, bestInit.spin, (p.deg + dSpin) * DEG);
            const r = evalIoU(rx, ry, rz, distRef, ref);
            if (r.score > cur.score) cur = { deg: p.deg + dSpin, rx, ry, rz, ...r };
          }
          const baseRx = cur.rx, baseRy = cur.ry, baseRz = cur.rz;
          for (let d1 = -16; d1 <= 16; d1 += 4) {
            for (let d2 = -16; d2 <= 16; d2 += 4) {
              const rx = bestInit.spin === 'x' ? baseRx : baseRx + d1 * DEG;
              const ry = bestInit.spin === 'y' ? baseRy : (bestInit.spin === 'x' ? baseRy + d1 * DEG : baseRy + d2 * DEG);
              const rz = bestInit.spin === 'z' ? baseRz : baseRz + d2 * DEG;
              const r = evalIoU(rx, ry, rz, distRef, ref);
              if (r.score > cur.score) cur = { deg: cur.deg, rx, ry, rz, ...r };
            }
          }
          const r0x = cur.rx, r0y = cur.ry, r0z = cur.rz;
          for (let dx = -3; dx <= 3; dx += 1) {
            for (let dy = -3; dy <= 3; dy += 1) {
              for (let dz = -3; dz <= 3; dz += 1) {
                const r = evalIoU(r0x + dx * DEG, r0y + dy * DEG, r0z + dz * DEG, distRef, ref);
                if (r.score > cur.score) cur = { deg: cur.deg, rx: r0x + dx * DEG, ry: r0y + dy * DEG, rz: r0z + dz * DEG, ...r };
              }
            }
          }
          if (cur.score > best.score) best = cur;
        }
        anchorPoses.push({
          s: ref.s,
          tau: ref.tau,
          frame: ref.frame,
          refCensus: ref.census,
          rx: best.rx,
          ry: best.ry,
          rz: best.rz,
          iouRefAspect: Number(best.iou.toFixed(4)),
          bboxIoU: Number(best.bboxIoU.toFixed(4)),
          containment: Number(best.containment.toFixed(4)),
          predictedExec: { ratio: 0, luminance: 0, centroidX: null, centroidY: null },
        });
      }

      const spinKey = bestInit.spin === 'x' ? 'rx' : bestInit.spin === 'y' ? 'ry' : 'rz';
      for (let i = 1; i < anchorPoses.length; i += 1) {
        const prev = anchorPoses[i - 1][spinKey];
        let curr = anchorPoses[i][spinKey];
        while (curr - prev > Math.PI) curr -= 2 * Math.PI;
        while (curr - prev < -Math.PI) curr += 2 * Math.PI;
        anchorPoses[i][spinKey] = curr;
      }

      const canvasE = document.createElement('canvas');
      canvasE.width = ew;
      canvasE.height = eh;
      const rendererE = new THREE.WebGLRenderer({ canvas: canvasE, preserveDrawingBuffer: true, antialias: true });
      rendererE.outputColorSpace = THREE.SRGBColorSpace;
      rendererE.toneMapping = THREE.ACESFilmicToneMapping;
      rendererE.setSize(ew, eh, false);
      if (hasMetallicPbr) {
        if (envS) { envS.dispose(); envS = null; }
        const pmremE = new THREE.PMREMGenerator(rendererE);
        scene.environment = pmremE.fromScene(new RoomEnvironment(), 0.04).texture;
        pmremE.dispose();
      }
      const camE = new THREE.PerspectiveCamera(FOV, ew / eh, nearPlane, 4000);
      const copy2d = document.createElement('canvas');
      copy2d.width = ew;
      copy2d.height = eh;
      const ctxE = copy2d.getContext('2d');

      const measureExec = (rx, ry, rz, dist, lightScale) => {
        amb.intensity = 1.0 * lightScale;
        key.intensity = 1.6 * lightScale;
        fill.intensity = 0.6 * lightScale;
        camE.position.set(0, 0, dist);
        camE.lookAt(0, 0, 0);
        rootGroup.rotation.set(rx, ry, rz, 'XYZ');
        rendererE.render(scene, camE);
        ctxE.drawImage(canvasE, 0, 0);
        const { data } = ctxE.getImageData(0, 0, ew, eh);
        let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
        for (let i = 0; i < data.length; i += 4 * 13) {
          const px = i / 4;
          const x = px % ew;
          const y = Math.floor(px / ew);
          total += 1;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r + g + b > 24) { nonBg += 1; sumX += x; sumY += y; }
          lum += (r + g + b) / 3;
        }
        return {
          ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
          luminance: Number((lum / Math.max(1, total)).toFixed(2)),
          centroidX: nonBg ? Number((sumX / nonBg / ew).toFixed(4)) : null,
          centroidY: nonBg ? Number((sumY / nonBg / eh).toFixed(4)) : null,
        };
      };

      const p0 = anchorPoses[0];
      let distExec = distRef * Math.sqrt(refAspect / (ew / eh));
      for (let step = 0; step < 6; step += 1) {
        const m = measureExec(p0.rx, p0.ry, p0.rz, distExec, 1.0);
        if (m.ratio > 0.002) distExec *= Math.sqrt(m.ratio / ref0.census.ratio);
      }
      let lo = 0.1, hi = 12.0;
      for (let iter = 0; iter < 16; iter += 1) {
        const mid = (lo + hi) / 2;
        const m = measureExec(p0.rx, p0.ry, p0.rz, distExec, mid);
        if (m.luminance < ref0.census.luminance) lo = mid;
        else hi = mid;
      }
      const lightScale = Number(((lo + hi) / 2).toFixed(3));
      const lights = {
        ambient: Number((1.0 * lightScale).toFixed(3)),
        key: Number((1.6 * lightScale).toFixed(3)),
        fill: Number((0.6 * lightScale).toFixed(3)),
      };

      for (const ap of anchorPoses) {
        ap.predictedExec = measureExec(ap.rx, ap.ry, ap.rz, distExec, lightScale);
      }

      const minIoU = Number(Math.min(...anchorPoses.map((a) => a.iouRefAspect)).toFixed(4));
      const minBboxIoU = Number(Math.min(...anchorPoses.map((a) => a.bboxIoU)).toFixed(4));
      const minContainment = Number(Math.min(...anchorPoses.map((a) => a.containment)).toFixed(4));

      return {
        modelSize: [Number(size.x.toFixed(2)), Number(size.y.toFixed(2)), Number(size.z.toFixed(2))],
        orientation: {
          name: bestInit.name,
          spinAxis: bestInit.spin,
          multiScore: bestInit.multiScore,
          minBboxIoU: bestInit.minBboxIoU,
        },
        distRef: Number(distRef.toFixed(2)),
        distExec: Number(distExec.toFixed(2)),
        fov: FOV,
        lightScale,
        lights,
        minIoU,
        minBboxIoU,
        minContainment,
        anchorPoses,
      };
    })(args);`) as (args: typeof payload) => Promise<PoseExtractionResult>,
      payload,
    );

    return solved;
  } finally {
    await browser.close();
    server.close();
  }
}
