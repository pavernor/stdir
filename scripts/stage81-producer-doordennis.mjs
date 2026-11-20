#!/usr/bin/env node
/** STAGE81 producer doordennis: derivasi scene-ir/0.1 otomatis dari capture
 *  (aturan docs/STAGE81_PRODUCER_IR.md §2 — tanpa fit manual; kamera =
 *  auto-framing dari bbox GLB). Output: public/scene-ir-doordennis.json */
import fs from 'fs-extra';
import path from 'node:path';

const CAPTURE = path.resolve('runs/stage81-doordennis/capture');
const MODEL_SRC = path.resolve('runs/bench2/door-dennis/assets/models/model.glb');
const MODEL_DIR = path.resolve('playground-r3f/public/models/doordennis');
const IR_PATH = path.resolve('playground-r3f/public/scene-ir-doordennis.json');

// — parse GLB JSON chunk: bbox dari accessor min/max POSITION —
function glbBBox(buffer) {
  const jsonLength = buffer.readUInt32LE(12);
  const jsonStart = 20;
  const json = JSON.parse(buffer.slice(jsonStart, jsonStart + jsonLength).toString());
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (const accessor of json.accessors ?? []) {
    if (accessor.type === 'VEC3' && accessor.min && accessor.max && accessor.componentType !== undefined) {
      if (accessor.min.length === 3) {
        for (let i = 0; i < 3; i += 1) {
          min[i] = Math.min(min[i], accessor.min[i]);
          max[i] = Math.max(max[i], accessor.max[i]);
        }
      }
    }
  }
  if (min[0] === Infinity) return null;
  return { min, max };
}

async function main() {
  const capture = await fs.readJson(path.join(CAPTURE, 'samples.json'));
  const buffer = await fs.readFile(MODEL_SRC);
  const bbox = glbBBox(buffer);
  if (!bbox) throw new Error('bbox GLB tidak terbaca');
  const center = bbox.min.map((v, i) => Number((((v + bbox.max[i]) / 2)).toFixed(3)));
  const size = bbox.max.map((v, i) => Number((bbox.max[i] - bbox.min[i]).toFixed(3)));
  const maxDim = Math.max(...size);
  // Auto-framing deterministik: kamera pada diagonal, jarak = 1.4 × maxDim.
  const distance = Number((maxDim * 1.4).toFixed(2));
  const camera = {
    position: [Number((center[0] + distance * 0.7).toFixed(2)), Number((center[1] + distance * 0.45).toFixed(2)), Number((center[2] + distance * 0.7).toFixed(2))],
    target: center,
    fov: 40,
  };

  // Salin model ke public executor.
  await fs.ensureDir(MODEL_DIR);
  await fs.copy(MODEL_SRC, path.join(MODEL_DIR, 'model.glb'), { overwrite: true });

  const ir = {
    version: 'scene-ir/0.1',
    stage: { id: 'scene-root', kind: 'webgl', model: 'models/doordennis/model.glb' },
    drivers: { scroll: 'document', clock: 'unused', arming: 'none' },
    camera,
    background: '#ffffff',
    lights: { ambient: 1.0, key: 1.3, fill: 0.6 },
    anchors: [
      { s: 0, tau: 0, state: { rotationY: 0, rotationX: 0, posY: 0 } },
      { s: 0.5, tau: 0, state: { rotationY: 0, rotationX: 0, posY: 0 } },
      { s: 1, tau: 0, state: { rotationY: 0, rotationX: 0, posY: 0 } },
    ],
    modelsInventory: ['models/doordennis/model.glb'],
    reference: {
      dir: 'runs/stage81-doordennis/capture',
      anchors: capture.chosenAnchors,
      samples: 'capture/samples.json',
    },
    fit: { rounds: 0, tolerance: 'structural (STAGE79 §3)', source: 'doordennis.nl live capture 2026-11-20 (headless software-GL)', provenance: 'IR dihasilkan producer otomatis dari capture; kamera = auto-framing bbox GLB' },
  };
  await fs.writeJson(IR_PATH, ir, { spaces: 2 });
  console.log('[producer] IR tertulis:', IR_PATH);
  console.log('[producer] bbox center:', center, 'size:', size, '| kamera jarak:', distance);
}

main().catch((error) => { console.error('[producer] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
