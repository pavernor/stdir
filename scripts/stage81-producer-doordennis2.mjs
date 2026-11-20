#!/usr/bin/env node
/** STAGE81 producer v2 (doordennis, kanal band): membaca
 *  probe-band/trace.json → canvasFrames (progress px + path PNG) →
 *  IR `scene-ir/0.1` anchors ber-`frame` — jadwal dari capture, tanpa fit.
 * Gate: ≥3 frame, konten antar-frame tidak identik (hash berbeda).
 * Output: public/scene-ir-doordennis-band.json + public/frames/doordennis/
 */
import fs from 'fs-extra';
import path from 'node:path';
import crypto from 'node:crypto';

const PROBE_DIR = path.resolve('runs/stage81-doordennis/probe-band');
const TRACE = path.join(PROBE_DIR, 'trace.json');
const PUBLIC = path.resolve('playground-r3f/public');
const IR_PATH = path.join(PUBLIC, 'scene-ir-doordennis-band.json');

async function main() {
  const trace = await fs.readJson(TRACE);
  const md = trace.metadata ?? {};
  const viewport = md.viewport ?? [960, 600];
  const maxScroll = Math.max(1, (md.totalScrollHeight ?? viewport[1] + 1) - viewport[1]);
  const elements = trace.elements ?? [];
  let stage = null;
  for (const element of elements) {
    const frames = element.canvasFrames ?? [];
    if (frames.length > (stage?.frames.length ?? 0)) stage = { id: element.id, tag: element.tag, frames };
  }
  if (!stage || stage.frames.length < 3) {
    console.error(`[producer2] GATE GAGAL: canvasFrames < 3 (${stage?.frames.length ?? 0}) — diagnosa clip/settle, jangan lanjut fit`);
    process.exit(1);
  }
  console.log(`[producer2] stage elem=${stage.id} frames=${stage.frames.length} | maxScroll=${maxScroll}`);

  const framesDir = path.join(PUBLIC, 'frames', 'doordennis');
  await fs.ensureDir(framesDir);
  const anchors = [];
  const hashes = new Set();
  let dup = 0;
  for (const [index, frame] of stage.frames.entries()) {
    const srcAbs = path.resolve(PROBE_DIR, frame.path);
    const buffer = await fs.readFile(srcAbs).catch(() => null);
    if (!buffer) { console.log(`[producer2] frame ${index}: file hilang (${frame.path})`); continue; }
    const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    if (hashes.has(hash)) { dup += 1; continue; }
    hashes.add(hash);
    const name = `anchor_${String(index).padStart(2, '0')}.png`;
    await fs.writeFile(path.join(framesDir, name), buffer);
    const s = Number(Math.min(1, Math.max(0, frame.progress / maxScroll)).toFixed(3));
    anchors.push({ s, tau: 0, frame: `frames/doordennis/${name}` });
  }
  anchors.sort((a, b) => a.s - b.s);
  console.log(`[producer2] anchor unik: ${anchors.length} (duplikat konten dilewati: ${dup})`);
  console.log('[producer2] s anchors:', anchors.map((a) => a.s).join(', '));
  if (anchors.length < 3) {
    console.error('[producer2] GATE GAGAL: <3 anchor unik — frame identik antar stop (diagnosa: scene tak berubah per scroll)');
    process.exit(1);
  }

  const ir = {
    version: 'scene-ir/0.1',
    stage: { id: 'scene-root', kind: 'webgl', model: 'models/doordennis/model.glb' },
    drivers: { scroll: 'document', clock: 'unused', arming: 'none' },
    camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 40 },
    background: '#0a0a0a',
    anchors,
    modelsInventory: ['models/doordennis/model.glb'],
    reference: {
      dir: 'runs/stage81-doordennis/probe-band',
      timeline: 'runs/stage81-doordennis/probe-band/trace.json',
      note: 'frame = canvasFrames capture per stop dari probe modern (kanal band STAGE77/80)',
    },
    fit: { rounds: 0, tolerance: 'structural (STAGE79 §3) + phase-parity (STAGE77)', source: 'doordennis.nl probe-band 2026-11-20', provenance: 'jadwal dari canvasFrames capture — tanpa fit; frame per-anchor dari capture' },
  };
  await fs.writeJson(IR_PATH, ir, { spaces: 2 });
  console.log(`[producer2] IR: ${IR_PATH} (anchors ber-frame: ${anchors.length})`);
}

main().catch((error) => { console.error('[producer2] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
