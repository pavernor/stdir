/**
 * Kanonik tipe TypeScript untuk Scene IR `scene-ir/0.1` (docs/SCENE_IR_SCHEMA.md).
 * Satu sumber kebenaran bagi producer generik (`src/scene/`), validator, dan
 * integrasi compiler utama (`src/compiler/`).
 */

export interface SceneIRAnchorState {
  rotationY?: number;
  rotationX?: number;
  rotationZ?: number;
  posY?: number;
}

export interface SceneIRAnchor {
  s?: number;
  tau: number;
  state?: SceneIRAnchorState;
  background?: string;
  frame?: string;
}

export interface SceneIRCamera {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export interface SceneIRLights {
  ambient?: number;
  key?: number;
  fill?: number;
}

export interface SceneIRAmbientBand {
  ratio: [number, number];
  luminance: [number, number];
  centroidX: [number, number];
  centroidY: [number, number];
}

export interface SceneIR {
  version: 'scene-ir/0.1';
  stage: {
    id: string;
    kind: 'webgl';
    model: string;
    draco?: boolean;
  };
  drivers: {
    scroll: 'document' | 'none';
    clock?: 'wall' | 'synthetic' | 'unused' | 'synthetic-reserved';
    arming?: string;
  };
  camera?: SceneIRCamera;
  background?: string;
  lights?: SceneIRLights;
  anchors: SceneIRAnchor[];
  ambientBand?: SceneIRAmbientBand;
  modelsInventory?: string[];
  reference?: Record<string, unknown>;
  fit?: Record<string, unknown>;
}

export interface FrameCensus {
  width?: number;
  height?: number;
  ratio: number;
  luminance: number;
  centroidX: number | null;
  centroidY: number | null;
}

export interface CanvasFrameCandidate {
  s: number;
  progress: number;
  path: string;
  hash: string;
  buffer: Buffer;
  census: FrameCensus;
}

export interface DistinctSelectionResult {
  chosen: CanvasFrameCandidate[];
  inputStops: number;
  uniqueHashes: number;
  abstainedStops: number;
  minPairwiseNormDist: number;
}

export interface PoseExtractionAnchorResult {
  s: number;
  tau: number;
  frame: string;
  refCensus: FrameCensus;
  rx: number;
  ry: number;
  rz: number;
  iouRefAspect: number;
  bboxIoU: number;
  containment: number;
  predictedExec: FrameCensus;
}

export interface PoseExtractionResult {
  modelSize: [number, number, number];
  orientation: {
    name: string;
    spinAxis: 'x' | 'y' | 'z';
    multiScore: number;
    minBboxIoU: number;
  };
  distRef: number;
  distExec: number;
  fov: number;
  lightScale: number;
  lights: Required<SceneIRLights>;
  minIoU: number;
  minBboxIoU: number;
  minContainment: number;
  anchorPoses: PoseExtractionAnchorResult[];
}
