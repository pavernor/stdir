#!/usr/bin/env node
/**
 * Validasi Scene IR `scene-ir/0.1` (docs/SCENE_IR_SCHEMA.md — beku 2026-11-19).
 * Pemakaian: node scripts/validate-scene-ir.mjs <ir1.json> [ir2.json ...]
 * Tanpa argumen: memvalidasi ketiga IR eksemplar.
 */
import fs from 'fs-extra';
import path from 'node:path';

const HEX = /^#[0-9a-f]{6}$/i;
const errorsOf = (ir, baseDir) => {
  const errors = [];
  if (ir.version !== 'scene-ir/0.1') errors.push(`version harus "scene-ir/0.1" (dapat ${JSON.stringify(ir.version)})`);
  if (!ir.stage || typeof ir.stage.id !== 'string' || ir.stage.kind !== 'webgl' || typeof ir.stage.model !== 'string') {
    errors.push('stage: {id, kind:"webgl", model} wajib');
  }
  const d = ir.drivers ?? {};
  const scrollEnum = ['document', 'none'];
  if (!scrollEnum.includes(d.scroll)) errors.push(`drivers.scroll harus ${JSON.stringify(scrollEnum)} (dapat ${JSON.stringify(d.scroll)})`);
  const clockEnum = ['wall', 'synthetic', 'unused', 'synthetic-reserved'];
  if (d.clock !== undefined && !clockEnum.includes(d.clock)) errors.push(`drivers.clock harus ${JSON.stringify(clockEnum)}`);
  if (!Array.isArray(ir.anchors) || ir.anchors.length === 0) {
    errors.push('anchors: array ≥1 wajib');
    return errors;
  }
  const scrollDriven = d.scroll !== 'none';
  let prevS = -1;
  ir.anchors.forEach((anchor, index) => {
    if (scrollDriven && typeof anchor.s !== 'number') errors.push(`anchors[${index}].s wajib number untuk scroll-driver`);
    if (typeof anchor.s === 'number') {
      if (anchor.s < prevS) errors.push(`anchors[${index}].s tidak urut naik (${anchor.s} < ${prevS})`);
      prevS = anchor.s;
    }
    if (typeof anchor.tau !== 'number') errors.push(`anchors[${index}].tau wajib number`);
    const state = anchor.state ?? {};
    for (const key of ['rotationY', 'rotationX', 'rotationZ', 'posY']) {
      if (state[key] !== undefined && typeof state[key] !== 'number') errors.push(`anchors[${index}].state.${key} harus number`);
    }
    if (anchor.background !== undefined && !HEX.test(anchor.background)) errors.push(`anchors[${index}].background harus #rrggbb`);
    if (anchor.frame !== undefined) {
      if (typeof anchor.frame !== 'string' || !anchor.frame.endsWith('.png')) errors.push(`anchors[${index}].frame harus string path .png`);
      else if (baseDir) {
        const framePath = path.resolve(baseDir, anchor.frame);
        if (!fs.existsSync(framePath)) errors.push(`anchors[${index}].frame file tidak ada: ${anchor.frame}`);
      }
    }
  });
  if (!scrollDriven) {
    const cam = ir.camera;
    if (!cam || !Array.isArray(cam.position) || cam.position.length !== 3 || !Array.isArray(cam.target) || cam.target.length !== 3 || typeof cam.fov !== 'number') {
      errors.push('camera: {position[3], target[3], fov} wajib untuk drivers.scroll=none');
    }
  }
  const band = ir.ambientBand;
  if (band !== undefined) {
    for (const key of ['ratio', 'luminance', 'centroidX', 'centroidY']) {
      const b = band[key];
      if (!Array.isArray(b) || b.length !== 2 || typeof b[0] !== 'number' || typeof b[1] !== 'number' || b[0] > b[1]) {
        errors.push(`ambientBand.${key} harus [min,max] dengan min≤max`);
      }
    }
  }
  for (const field of ['modelsInventory', 'reference', 'fit']) {
    if (ir[field] === undefined) continue;
    if (field === 'modelsInventory' && !Array.isArray(ir.modelsInventory)) errors.push('modelsInventory harus array string');
  }
  return errors;
};

const args = process.argv.slice(2);
const targets = args.length > 0 ? args : [
  'playground-r3f/public/scene-ir.json',
  'playground-r3f/public/scene-ir-zacamil.json',
  'playground-r3f/public/scene-ir-honda.json',
];
let failed = 0;
for (const target of targets) {
  const ir = await fs.readJson(target);
  const errors = errorsOf(ir, path.dirname(target));
  const modelPath = path.resolve(path.dirname(target), ir.stage?.model ?? '');
  const modelExists = await fs.pathExists(modelPath);
  if (!modelExists) errors.push(`stage.model tidak ditemukan di disk: ${ir.stage?.model}`);
  if (errors.length > 0) { failed += 1; console.error(`✗ ${target}`); for (const e of errors) console.error('   ', e); }
  else console.log(`✓ ${target} (${ir.stage.model}, ${ir.anchors.length} anchor)`);
}
process.exit(failed > 0 ? 1 : 0);
