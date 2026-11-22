import fs from 'node:fs';
import path from 'node:path';
import type { SceneIR } from './types.js';

export interface SceneIRValidationResult {
  valid: boolean;
  errors: string[];
}

const HEX = /^#[0-9a-f]{6}$/i;
const SCROLL_ENUM = new Set(['document', 'none']);
const CLOCK_ENUM = new Set(['wall', 'synthetic', 'unused', 'synthetic-reserved']);

/**
 * Validasi mesin terhadap kontrak beku `scene-ir/0.1` (docs/SCENE_IR_SCHEMA.md).
 * Jika `baseDir` diberikan, eksistensi berkas `stage.model` dan `anchors[].frame`
 * juga diverifikasi di disk.
 */
export function validateSceneIR(ir: unknown, baseDir?: string): SceneIRValidationResult {
  const errors: string[] = [];
  if (!ir || typeof ir !== 'object') {
    return { valid: false, errors: ['Scene IR harus berupa objek'] };
  }
  const candidate = ir as Partial<SceneIR>;

  if (candidate.version !== 'scene-ir/0.1') {
    errors.push(`version harus "scene-ir/0.1" (dapat ${JSON.stringify(candidate.version)})`);
  }
  if (
    !candidate.stage ||
    typeof candidate.stage.id !== 'string' ||
    candidate.stage.kind !== 'webgl' ||
    typeof candidate.stage.model !== 'string'
  ) {
    errors.push('stage: {id, kind:"webgl", model} wajib');
  } else {
    if (candidate.stage.draco !== undefined && typeof candidate.stage.draco !== 'boolean') {
      errors.push(`stage.draco harus boolean (dapat ${JSON.stringify(candidate.stage.draco)})`);
    }
    if (baseDir) {
      const modelPath = path.resolve(baseDir, candidate.stage.model);
      if (!fs.existsSync(modelPath)) {
        errors.push(`stage.model tidak ditemukan di disk: ${candidate.stage.model}`);
      }
    }
  }

  const drivers = candidate.drivers;
  if (!drivers || !SCROLL_ENUM.has(drivers.scroll)) {
    errors.push(`drivers.scroll harus ["document","none"] (dapat ${JSON.stringify(drivers?.scroll)})`);
  }
  if (drivers?.clock !== undefined && !CLOCK_ENUM.has(drivers.clock)) {
    errors.push(`drivers.clock tidak valid: ${JSON.stringify(drivers.clock)}`);
  }

  if (!Array.isArray(candidate.anchors) || candidate.anchors.length === 0) {
    errors.push('anchors: array >=1 wajib');
    return { valid: false, errors };
  }

  const scrollDriven = drivers?.scroll !== 'none';
  let prevS = -1;
  candidate.anchors.forEach((anchor, index) => {
    if (scrollDriven && typeof anchor.s !== 'number') {
      errors.push(`anchors[${index}].s wajib number untuk scroll-driver`);
    }
    if (typeof anchor.s === 'number') {
      if (anchor.s < prevS) errors.push(`anchors[${index}].s tidak urut naik (${anchor.s} < ${prevS})`);
      prevS = anchor.s;
    }
    if (typeof anchor.tau !== 'number') {
      errors.push(`anchors[${index}].tau wajib number`);
    }
    const state = anchor.state ?? {};
    for (const key of ['rotationY', 'rotationX', 'rotationZ', 'posY'] as const) {
      if (state[key] !== undefined && typeof state[key] !== 'number') {
        errors.push(`anchors[${index}].state.${key} harus number`);
      }
    }
    if (anchor.background !== undefined && !HEX.test(anchor.background)) {
      errors.push(`anchors[${index}].background harus #rrggbb`);
    }
    if (anchor.frame !== undefined) {
      if (typeof anchor.frame !== 'string' || !anchor.frame.endsWith('.png')) {
        errors.push(`anchors[${index}].frame harus string path .png`);
      } else if (baseDir) {
        const framePath = path.resolve(baseDir, anchor.frame);
        if (!fs.existsSync(framePath)) {
          errors.push(`anchors[${index}].frame file tidak ada: ${anchor.frame}`);
        }
      }
    }
  });

  if (!scrollDriven) {
    const cam = candidate.camera;
    if (
      !cam ||
      !Array.isArray(cam.position) ||
      cam.position.length !== 3 ||
      !Array.isArray(cam.target) ||
      cam.target.length !== 3 ||
      typeof cam.fov !== 'number'
    ) {
      errors.push('camera: {position[3], target[3], fov} wajib untuk drivers.scroll=none');
    }
  }

  const band = candidate.ambientBand;
  if (band !== undefined) {
    for (const key of ['ratio', 'luminance', 'centroidX', 'centroidY'] as const) {
      const pair = band[key];
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== 'number' ||
        typeof pair[1] !== 'number' ||
        pair[0] > pair[1]
      ) {
        errors.push(`ambientBand.${key} harus [min,max] dengan min<=max`);
      }
    }
  }

  if (candidate.modelsInventory !== undefined && !Array.isArray(candidate.modelsInventory)) {
    errors.push('modelsInventory harus array string');
  }

  return { valid: errors.length === 0, errors };
}

export function isBandModeSceneIR(ir: SceneIR): boolean {
  return ir.anchors.some((anchor) => typeof anchor.frame === 'string' && anchor.frame.length > 0);
}
