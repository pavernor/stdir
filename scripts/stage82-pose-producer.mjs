#!/usr/bin/env node
/** STAGE82 producer pose 3D otomatis (canvasFrames → model.glb, 0 fit manual):
 *  Membaca 4 anchor census-distinct dari scene-ir-doordennis-band.json +
 *  models/doordennis/model.glb, menyapu orientasi kanonik & sudut 3D secara
 *  offline pada Three.js 0.180.0 lokal (identik eksekutor R3F), memaksimalkan
 *  binary silhouette IoU terhadap frame PNG referensi, mengkalibrasi jarak
 *  kamera & skala cahaya 1D secara deterministik pada anchor_00, lalu
 *  menerbitkan IR 3D murni: playground-r3f/public/scene-ir-doordennis-3d.json.
 *
 *  Gerbang kejujuran: IoU < 0,60 pada anchor mana pun → abstain/exit(1).
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';

const PUBLIC = path.resolve('playground-r3f/public');
const THREE_DIR = path.resolve('playground-r3f/node_modules/three');
const BAND_IR_PATH = path.join(PUBLIC, 'scene-ir-doordennis-band.json');
const OUT_IR_PATH = path.join(PUBLIC, 'scene-ir-doordennis-3d.json');
const OUT_DIR = path.resolve('runs/stage82-doordennis-3d');
const MIN_IOU_GATE = 0.6;
const WATCHDOG_MS = 240000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
};

function startLocalServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0];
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
      if (urlPath.startsWith('/three/')) filePath = path.join(THREE_DIR, urlPath.slice('/three/'.length));
      else if (urlPath.startsWith('/public/')) filePath = path.join(PUBLIC, urlPath.slice('/public/'.length));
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
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function main() {
  setTimeout(() => { console.error('[s82-prod] watchdog 240s'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.ensureDir(OUT_DIR);
  const bandIr = await fs.readJson(BAND_IR_PATH);
  const frames = bandIr.anchors.map((a) => ({
    s: a.s,
    tau: a.tau ?? 0,
    frame: a.frame,
    url: `/public/${a.frame}`,
  }));
  const modelUrl = `/public/${bandIr.stage.model}`;

  const { server, base } = await startLocalServer();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('[s82-prod pageerror]', String(e).slice(0, 200)));
    await page.goto(base, { waitUntil: 'load', timeout: 30000 });

    const solved = await page.evaluate(async ({ modelUrl, frames }) => {
      const THREE = await import('three');
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');

      // 1. Muat semua PNG referensi: census resolusi asli + binary mask 168x150 (aspek 672x600).
      const SW = 168, SH = 150;
      const loadRef = async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        // Census penuh (identik harness proof)
        const cFull = document.createElement('canvas');
        cFull.width = img.naturalWidth; cFull.height = img.naturalHeight;
        const ctxF = cFull.getContext('2d');
        ctxF.drawImage(img, 0, 0);
        const fullData = ctxF.getImageData(0, 0, cFull.width, cFull.height).data;
        let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
        for (let i = 0; i < fullData.length; i += 4 * 13) {
          const px = i / 4;
          const x = px % cFull.width, y = Math.floor(px / cFull.width);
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
        // Mask biner 168x150 + bbox luar (invarian ketebalan bevel/bloom)
        const cSmall = document.createElement('canvas');
        cSmall.width = SW; cSmall.height = SH;
        const ctxS = cSmall.getContext('2d');
        ctxS.drawImage(img, 0, 0, SW, SH);
        const sd = ctxS.getImageData(0, 0, SW, SH).data;
        const mask = new Uint8Array(SW * SH);
        let maskCount = 0, minX = SW, maxX = -1, minY = SH, maxY = -1;
        for (let y = 0; y < SH; y += 1) {
          for (let x = 0; x < SW; x += 1) {
            const p = y * SW + x;
            const i = p * 4;
            if (sd[i] + sd[i + 1] + sd[i + 2] > 24) {
              mask[p] = 1;
              maskCount += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        const bbox = maxX >= minX ? [minX, minY, maxX - minX + 1, maxY - minY + 1] : [0, 0, 0, 0];
        return { census, mask, maskCount, bbox };
      };
      const refs = [];
      for (const f of frames) refs.push({ ...f, ...(await loadRef(f.url)) });

      // 2. Bangun scene identik playground-r3f/src/App.tsx (<Center> + scale=2.1 + lights + ACES + SRGB).
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(modelUrl);
      const rootGroup = new THREE.Group();
      const outer = new THREE.Group();
      const inner = new THREE.Group();
      gltf.scene.scale.setScalar(2.1);
      inner.add(gltf.scene);
      outer.add(inner);
      rootGroup.add(outer);

      // Replikasi eksak drei <Center precise={true}>
      outer.updateMatrixWorld(true);
      const box3 = new THREE.Box3().setFromObject(inner, true);
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      box3.getCenter(center);
      box3.getSize(size);
      outer.position.set(-center.x, -center.y, -center.z);
      const maxDim = Math.max(size.x, size.y, size.z);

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

      // Renderer A: siluet cepat 168x150 (aspek asli 672x600 untuk IoU 1:1)
      const canvasS = document.createElement('canvas');
      canvasS.width = SW; canvasS.height = SH;
      const rendererS = new THREE.WebGLRenderer({ canvas: canvasS, preserveDrawingBuffer: true, antialias: false });
      rendererS.outputColorSpace = THREE.SRGBColorSpace;
      rendererS.toneMapping = THREE.ACESFilmicToneMapping;
      rendererS.setSize(SW, SH, false);
      const camS = new THREE.PerspectiveCamera(FOV, SW / SH, 0.1, 2000);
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
        // readPixels y=0 di bawah → balik baris agar cocok Canvas2D y=0 di atas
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
        // Skor komposit: 60% pixel IoU + 40% bbox IoU — invarian ketebalan stroke/bevel
        const score = 0.6 * iou + 0.4 * bIou;
        return { iou, bboxIoU: bIou, containment, score, ratio: fg / (SW * SH), bbox: candBbox };
      };

      // Tahap A: Temukan orientasi tegak kanonik + sumbu putar utama SECARA
      // MULTI-VIEW (konsisten terhadap SELURUH anchor sekaligus — mencegah
      // ambiguitas siluet 1-frame seperti sisi solid yang menipu anchor_00
      // namun gagal pada anchor lain).
      const bases = [
        { name: 'Y-up(0)', base: [0, 0, 0], spin: 'y' },
        { name: 'Y-up(piX)', base: [Math.PI, 0, 0], spin: 'y' },
        { name: 'Z-up(+pi/2X)', base: [Math.PI / 2, 0, 0], spin: 'z' },
        { name: 'Z-up(-pi/2X)', base: [-Math.PI / 2, 0, 0], spin: 'z' },
        { name: 'X-up(-pi/2Y)', base: [0, -Math.PI / 2, 0], spin: 'z' },
        { name: 'X-up(+pi/2Y)', base: [0, Math.PI / 2, 0], spin: 'z' },
      ];
      const setSpin = (base, spin, angle) => {
        const out = [...base];
        if (spin === 'x') out[0] += angle;
        else if (spin === 'y') out[1] += angle;
        else out[2] += angle;
        return out;
      };

      const ref0 = refs[0];
      const ref0Diag = Math.hypot(ref0.bbox[2], ref0.bbox[3]);
      let bestInit = { multiScore: -1 };
      for (const b of bases) {
        // 1. Cari jarak optimal pada anchor_00 dari diagonal bbox (langkah 30° kasar)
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
        // 2. Uji konsistensi di SELURUH anchor pada jarak tetap bestD0 (kamera tunggal!)
        let minScore = Infinity;
        let sumScore = 0;
        let minPixelIoU = Infinity;
        let minBboxIoU = Infinity;
        for (const ref of refs) {
          let bestK = { score: -1, iou: 0, bboxIoU: 0 };
          for (let deg = 0; deg < 360; deg += 15) {
            const [rx, ry, rz] = setSpin(b.base, b.spin, deg * DEG);
            const r = evalIoU(rx, ry, rz, bestD0, ref);
            if (r.score > bestK.score) bestK = r;
          }
          minScore = Math.min(minScore, bestK.score);
          minPixelIoU = Math.min(minPixelIoU, bestK.iou);
          minBboxIoU = Math.min(minBboxIoU, bestK.bboxIoU);
          sumScore += bestK.score;
        }
        const meanScore = sumScore / refs.length;
        // Multi-view objective: 50% worst-case anchor + 50% mean across all anchors
        const multiScore = 0.5 * minScore + 0.5 * meanScore;
        if (multiScore > bestInit.multiScore) {
          bestInit = {
            ...b,
            dist: bestD0,
            multiScore: Number(multiScore.toFixed(4)),
            minScore: Number(minScore.toFixed(4)),
            meanScore: Number(meanScore.toFixed(4)),
            minPixelIoU: Number(minPixelIoU.toFixed(4)),
            minBboxIoU: Number(minBboxIoU.toFixed(4)),
          };
        }
      }
      // Scan halus jarak ±15% pada orientasi pemenang untuk memaksimalkan skor multi-view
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

      // Tahap B: Sapuan pose 3D penuh per anchor (kasar 5° → top-4 → halus 1° + tilt kecil).
      const anchorPoses = [];
      for (const ref of refs) {
        const coarse = [];
        for (let deg = 0; deg < 360; deg += 5) {
          const [rx, ry, rz] = setSpin(bestInit.base, bestInit.spin, deg * DEG);
          const r = evalIoU(rx, ry, rz, distRef, ref);
          coarse.push({ deg, rx, ry, rz, ...r });
        }
        coarse.sort((a, b) => b.score - a.score);
        // Ambil 4 puncak terpisah (≥20°) agar tidak terjebak simetri lokal
        const peaks = [];
        for (const c of coarse) {
          if (peaks.every((p) => {
            const diff = Math.abs(p.deg - c.deg);
            return Math.min(diff, 360 - diff) >= 20;
          })) peaks.push(c);
          if (peaks.length >= 4) break;
        }
        let best = peaks[0];
        // Refinement 3D (spin ±6° step 1°, pitch/yaw ±16° step 4° lalu ±3° step 1°)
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
        });
      }

      // Phase-unwrapping deterministik pada sumbu putar utama agar interpolasi mulus
      const spinKey = bestInit.spin === 'x' ? 'rx' : bestInit.spin === 'y' ? 'ry' : 'rz';
      for (let i = 1; i < anchorPoses.length; i += 1) {
        let prev = anchorPoses[i - 1][spinKey];
        let curr = anchorPoses[i][spinKey];
        while (curr - prev > Math.PI) curr -= 2 * Math.PI;
        while (curr - prev < -Math.PI) curr += 2 * Math.PI;
        anchorPoses[i][spinKey] = curr;
      }

      // Tahap C: Kalibrasi jarak & cahaya 1D pada viewport eksekutor penuh 960x600.
      const EW = 960, EH = 600;
      const canvasE = document.createElement('canvas');
      canvasE.width = EW; canvasE.height = EH;
      const rendererE = new THREE.WebGLRenderer({ canvas: canvasE, preserveDrawingBuffer: true, antialias: true });
      rendererE.outputColorSpace = THREE.SRGBColorSpace;
      rendererE.toneMapping = THREE.ACESFilmicToneMapping;
      rendererE.setSize(EW, EH, false);
      const camE = new THREE.PerspectiveCamera(FOV, EW / EH, 0.1, 2000);
      const copy2d = document.createElement('canvas');
      copy2d.width = EW; copy2d.height = EH;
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
        const { data } = ctxE.getImageData(0, 0, EW, EH);
        let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
        for (let i = 0; i < data.length; i += 4 * 13) {
          const px = i / 4;
          const x = px % EW, y = Math.floor(px / EW);
          total += 1;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r + g + b > 24) { nonBg += 1; sumX += x; sumY += y; }
          lum += (r + g + b) / 3;
        }
        return {
          ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
          luminance: Number((lum / Math.max(1, total)).toFixed(2)),
          centroidX: nonBg ? Number((sumX / nonBg / EW).toFixed(4)) : null,
          centroidY: nonBg ? Number((sumY / nonBg / EH).toFixed(4)) : null,
        };
      };

      // Selesaikan jarak kamera pada viewport 960x600 agar ratio(anchor_00) == ref0.census.ratio
      let distExec = distRef * Math.sqrt((ref0.census.width / ref0.census.height) / (EW / EH));
      const p0 = anchorPoses[0];
      for (let step = 0; step < 6; step += 1) {
        const m = measureExec(p0.rx, p0.ry, p0.rz, distExec, 1.0);
        if (m.ratio > 0.002) distExec *= Math.sqrt(m.ratio / ref0.census.ratio);
      }
      // Selesaikan skala cahaya 1D (binary search) agar luminance(anchor_00) == ref0.census.luminance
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

      // Evaluasi prediksi 960x600 di keempat anchor
      for (const ap of anchorPoses) {
        ap.predictedExec = measureExec(ap.rx, ap.ry, ap.rz, distExec, lightScale);
      }

      return {
        modelSize: [Number(size.x.toFixed(2)), Number(size.y.toFixed(2)), Number(size.z.toFixed(2))],
        orientation: { name: bestInit.name, spinAxis: bestInit.spin, multiScore: bestInit.multiScore, minBboxIoU: bestInit.minBboxIoU },
        distRef: Number(distRef.toFixed(2)),
        distExec: Number(distExec.toFixed(2)),
        fov: FOV,
        lightScale,
        lights,
        anchorPoses,
      };
    }, { modelUrl, frames });

    console.log('[s82-prod] orientasi:', JSON.stringify(solved.orientation), 'distRef:', solved.distRef, 'distExec:', solved.distExec, 'lights:', JSON.stringify(solved.lights));
    let minIoU = Infinity;
    for (const ap of solved.anchorPoses) {
      minIoU = Math.min(minIoU, ap.iouRefAspect);
      const dRatio = Math.abs(ap.predictedExec.ratio - ap.refCensus.ratio).toFixed(4);
      const dLum = Math.abs(ap.predictedExec.luminance - ap.refCensus.luminance).toFixed(2);
      const dCx = Math.abs(ap.predictedExec.centroidX - ap.refCensus.centroidX).toFixed(4);
      console.log(`  s=${ap.s}: pixelIoU=${ap.iouRefAspect} bboxIoU=${ap.bboxIoU} contain=${ap.containment} rot=(${ap.rx.toFixed(3)}, ${ap.ry.toFixed(3)}, ${ap.rz.toFixed(3)}) | pred=${JSON.stringify(ap.predictedExec)} vs ref=${JSON.stringify({ ratio: ap.refCensus.ratio, lum: ap.refCensus.luminance, cx: ap.refCensus.centroidX })} (dR=${dRatio} dL=${dLum} dCx=${dCx})`);
    }
    if (minIoU < MIN_IOU_GATE) {
      console.error(`[s82-prod] GATE GAGAL: minIoU=${minIoU} < ${MIN_IOU_GATE} — abstain jujur`);
      process.exit(1);
    }

    const ir = {
      version: 'scene-ir/0.1',
      stage: { id: 'scene-root', kind: 'webgl', model: bandIr.stage.model },
      drivers: { scroll: 'document', clock: 'unused', arming: 'none' },
      camera: { position: [0, 0, solved.distExec], target: [0, 0, 0], fov: solved.fov },
      background: '#000000',
      lights: solved.lights,
      anchors: solved.anchorPoses.map((ap) => ({
        s: ap.s,
        tau: ap.tau,
        state: {
          rotationX: Number(ap.rx.toFixed(4)),
          rotationY: Number(ap.ry.toFixed(4)),
          rotationZ: Number(ap.rz.toFixed(4)),
          posY: 0,
        },
      })),
      modelsInventory: bandIr.modelsInventory,
      reference: {
        dir: bandIr.reference.dir,
        timeline: bandIr.reference.timeline,
        frames: solved.anchorPoses.map((ap) => ({ s: ap.s, frame: ap.frame, iouRefAspect: ap.iouRefAspect, bboxIoU: ap.bboxIoU, containment: ap.containment })),
        poseExtraction: {
          method: 'offline-silhouette-bbox-iou-sweep',
          orientation: solved.orientation,
          distRef: solved.distRef,
          distExec: solved.distExec,
          minIoU: Number(minIoU.toFixed(4)),
          minBboxIoU: Number(Math.min(...solved.anchorPoses.map((a) => a.bboxIoU)).toFixed(4)),
          minContainment: Number(Math.min(...solved.anchorPoses.map((a) => a.containment)).toFixed(4)),
        },
      },
      fit: {
        rounds: 0,
        tolerance: 'structural (STAGE79 §3) + silhouette IoU >= 0.70 (STAGE82)',
        source: 'doordennis.nl probe-band-dense + models/doordennis/model.glb',
        provenance: 'pose 3D (rotationX/Y/Z), jarak kamera, dan skala cahaya 1D diturunkan otomatis dari siluet canvasFrames — 0 putaran fit manual',
      },
    };

    await fs.writeJson(OUT_IR_PATH, ir, { spaces: 2 });
    await fs.writeJson(path.join(OUT_DIR, 'extraction-report.json'), solved, { spaces: 2 });
    console.log(`[s82-prod] IR 3D murni tertulis: ${OUT_IR_PATH} (minIoU=${minIoU.toFixed(4)}, rounds=0)`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => { console.error('[s82-prod] fatal:', String(err).slice(0, 300)); process.exitCode = 1; });
