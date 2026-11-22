import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import type {
  CanvasFrameCandidate,
  DistinctSelectionResult,
  FrameCensus,
  PoseExtractionResult,
  SceneIR,
} from './types.js';
import { validateSceneIR } from './validate.js';
import { extract3DPoseFromFrames } from './pose-extractor.js';
import { copyLocalDracoDecoders, glbUsesDraco } from './draco.js';

export const SCENE_TOLERANCES = { ratio: 0.05, luminance: 8, centroid: 0.08 } as const;

export function censusDistance(a: FrameCensus, b: FrameCensus): number {
  const dLum = Math.abs(a.luminance - b.luminance) / SCENE_TOLERANCES.luminance;
  const dRatio = Math.abs(a.ratio - b.ratio) / SCENE_TOLERANCES.ratio;
  const dCx = a.centroidX !== null && b.centroidX !== null
    ? Math.abs(a.centroidX - b.centroidX) / SCENE_TOLERANCES.centroid
    : 0;
  const dCy = a.centroidY !== null && b.centroidY !== null
    ? Math.abs(a.centroidY - b.centroidY) / SCENE_TOLERANCES.centroid
    : 0;
  return Math.max(dLum, dRatio, dCx, dCy);
}

/**
 * Seleksi greedy farthest-point berbasis jarak census ternormalisasi terhadap
 * toleransi beku §3 (STAGE81 §2.6): memilih anchor paling bermakna berbeda dan
 * meng-abstain stop se-fase/duplikat secara deterministik.
 */
export function selectDistinctAnchors(
  candidates: CanvasFrameCandidate[],
  options: { minDistinctNorm?: number; maxAnchors?: number } = {},
): DistinctSelectionResult {
  const minDistinctNorm = options.minDistinctNorm ?? 0.5;
  const maxAnchors = options.maxAnchors ?? 4;
  const inputStops = candidates.length;

  const unique: CanvasFrameCandidate[] = [];
  const seenHashes = new Set<string>();
  for (const item of candidates) {
    if (seenHashes.has(item.hash)) continue;
    seenHashes.add(item.hash);
    unique.push(item);
  }
  if (unique.length === 0) {
    return { chosen: [], inputStops, uniqueHashes: 0, abstainedStops: inputStops, minPairwiseNormDist: 0 };
  }

  const chosen: CanvasFrameCandidate[] = [unique[0]!];
  while (chosen.length < Math.min(maxAnchors, unique.length)) {
    let best: CanvasFrameCandidate | null = null;
    let bestDist = -1;
    for (const candidate of unique) {
      if (chosen.includes(candidate)) continue;
      const dist = Math.min(...chosen.map((c) => censusDistance(c.census, candidate.census)));
      if (dist > bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }
    if (!best || bestDist < minDistinctNorm) break;
    chosen.push(best);
  }
  chosen.sort((a, b) => a.s - b.s);

  let minPairwise = Infinity;
  for (let i = 0; i < chosen.length; i += 1) {
    for (let j = i + 1; j < chosen.length; j += 1) {
      minPairwise = Math.min(minPairwise, censusDistance(chosen[i]!.census, chosen[j]!.census));
    }
  }

  return {
    chosen,
    inputStops,
    uniqueHashes: unique.length,
    abstainedStops: inputStops - chosen.length,
    minPairwiseNormDist: Number((minPairwise === Infinity ? 0 : minPairwise).toFixed(3)),
  };
}

async function computeMissingCensuses(buffers: Buffer[]): Promise<FrameCensus[]> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 320 } });
    await page.goto('about:blank');
    const out: FrameCensus[] = [];
    for (const buf of buffers) {
      const dataUrl = `data:image/png;base64,${buf.toString('base64')}`;
      const c = await page.evaluate(
        new Function('src', `return (async (s) => {
          const img = new Image();
          img.src = s;
          await img.decode();
          const copy = document.createElement('canvas');
          copy.width = img.naturalWidth;
          copy.height = img.naturalHeight;
          const ctx = copy.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
          let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
          const cols = copy.width;
          for (let i = 0; i < data.length; i += 4 * 13) {
            const px = i / 4;
            const x = px % cols;
            const y = Math.floor(px / cols);
            total += 1;
            const r = data[i], g = data[i + 1], b = data[i + 2];
            if (r + g + b > 24) { nonBg += 1; sumX += x; sumY += y; }
            lum += (r + g + b) / 3;
          }
          return {
            width: copy.width,
            height: copy.height,
            ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
            luminance: Number((lum / Math.max(1, total)).toFixed(2)),
            centroidX: nonBg ? Number((sumX / nonBg / cols).toFixed(4)) : null,
            centroidY: nonBg ? Number((sumY / nonBg / copy.height).toFixed(4)) : null,
          };
        })(src);`) as (src: string) => Promise<FrameCensus>,
        dataUrl,
      );
      out.push(c);
    }
    return out;
  } finally {
    await browser.close();
  }
}

export interface ProduceSceneIROptions {
  tracePath: string;
  outDir: string;
  mode?: 'auto' | '3d' | 'band';
  modelPath?: string;
  minDistinctNorm?: number;
  minIoUGate?: number;
  threeDir?: string;
}

export interface ProduceSceneIRResult {
  irPath: string;
  ir: SceneIR;
  resolvedMode: '3d-mesh' | 'band';
  selection: DistinctSelectionResult;
  poseReport?: PoseExtractionResult;
  fallbackReason?: string;
}

interface RawTraceShape {
  url?: string;
  metadata?: { viewport?: [number, number]; totalScrollHeight?: number; maxScroll?: number };
  assets?: { models?: Array<{ path?: string }> };
  elements?: Array<{
    id?: string;
    tag?: string;
    canvasFrames?: Array<{
      s?: number;
      progress: number;
      path: string;
      hash?: string;
      census?: FrameCensus;
    }>;
  }>;
}

async function discoverModels(trace: RawTraceShape, traceDir: string, explicitModel?: string): Promise<string[]> {
  const found: string[] = [];
  if (explicitModel) {
    const abs = path.resolve(explicitModel);
    if (await fs.pathExists(abs)) found.push(abs);
  }
  for (const m of trace.assets?.models ?? []) {
    if (!m.path) continue;
    const abs = path.resolve(traceDir, m.path);
    if ((await fs.pathExists(abs)) && !found.includes(abs)) found.push(abs);
  }
  const modelsDir = path.join(traceDir, 'assets', 'models');
  if (await fs.pathExists(modelsDir)) {
    for (const file of (await fs.readdir(modelsDir)).sort()) {
      if (!/\.glb$/i.test(file)) continue;
      const abs = path.join(modelsDir, file);
      if (!found.includes(abs)) found.push(abs);
    }
  }
  return found;
}

/**
 * Producer generik `trace.json -> scene-ir/0.1`:
 * Tanpa hardcoding situs — menyeleksi ≥3 anchor census-distinct (§2.6),
 * menyalin aset self-contained ke `outDir`, dan dalam mode `auto`/`3d`
 * mengekstrak pose 3D multi-view (STAGE82) dengan fallback jujur ke mode band
 * bila IoU < ambang gerbang.
 */
export async function produceSceneIR(options: ProduceSceneIROptions): Promise<ProduceSceneIRResult> {
  const traceAbs = path.resolve(options.tracePath);
  const traceDir = path.dirname(traceAbs);
  const outDir = path.resolve(options.outDir);
  const mode = options.mode ?? 'auto';
  const minDistinctNorm = options.minDistinctNorm ?? 0.5;
  const minIoUGate = options.minIoUGate ?? 0.6;

  const trace: RawTraceShape = await fs.readJson(traceAbs);
  const viewport: [number, number] = trace.metadata?.viewport ?? [960, 600];
  const maxScroll = trace.metadata?.maxScroll ?? Math.max(1, (trace.metadata?.totalScrollHeight ?? viewport[1] + 1) - viewport[1]);

  let stage: { id: string; frames: NonNullable<NonNullable<RawTraceShape['elements']>[number]['canvasFrames']> } | null = null;
  for (const el of trace.elements ?? []) {
    const frames = el.canvasFrames ?? [];
    if (frames.length > (stage?.frames.length ?? 0)) {
      stage = { id: el.id ?? 'scene-root', frames };
    }
  }
  if (!stage || stage.frames.length < 3) {
    throw new Error(`Producer abstain: canvasFrames < 3 (${stage?.frames.length ?? 0})`);
  }

  const rawLoaded: Array<{
    s: number;
    progress: number;
    path: string;
    hash: string;
    buffer: Buffer;
    census?: FrameCensus;
  }> = [];
  for (const frame of stage.frames) {
    const abs = path.resolve(traceDir, frame.path);
    const buffer = await fs.readFile(abs).catch(() => null);
    if (!buffer) continue;
    const hash = frame.hash ?? crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const s = typeof frame.s === 'number'
      ? Number(Math.min(1, Math.max(0, frame.s)).toFixed(4))
      : Number(Math.min(1, Math.max(0, frame.progress / maxScroll)).toFixed(4));
    rawLoaded.push({ s, progress: frame.progress, path: frame.path, hash, buffer, census: frame.census });
  }

  const missingIdx = rawLoaded.map((item, idx) => (item.census ? -1 : idx)).filter((idx) => idx >= 0);
  if (missingIdx.length > 0) {
    const computed = await computeMissingCensuses(missingIdx.map((idx) => rawLoaded[idx]!.buffer));
    missingIdx.forEach((idx, j) => {
      rawLoaded[idx]!.census = computed[j]!;
    });
  }

  const candidates: CanvasFrameCandidate[] = rawLoaded.map((item) => ({
    s: item.s,
    progress: item.progress,
    path: item.path,
    hash: item.hash,
    buffer: item.buffer,
    census: item.census!,
  }));

  const selection = selectDistinctAnchors(candidates, { minDistinctNorm });
  if (selection.chosen.length < 3) {
    throw new Error(`Producer abstain (§2.6): hanya ${selection.chosen.length} anchor census-distinct (<3)`);
  }

  const models = await discoverModels(trace, traceDir, options.modelPath);
  if (models.length === 0) {
    throw new Error('Producer abstain: tidak ada model .glb ditemukan (gunakan --model <path>)');
  }

  await fs.ensureDir(outDir);
  const modelsOutDir = path.join(outDir, 'models');
  const framesOutDir = path.join(outDir, 'frames');
  await fs.emptyDir(modelsOutDir);
  await fs.emptyDir(framesOutDir);

  const copiedModels: string[] = [];
  for (const mAbs of models) {
    const name = path.basename(mAbs);
    await fs.copyFile(mAbs, path.join(modelsOutDir, name));
    copiedModels.push(`models/${name}`);
  }
  const primaryModelAbs = path.join(modelsOutDir, path.basename(models[0]!));
  const primaryModelRel = copiedModels[0]!;
  const usesDraco = glbUsesDraco(primaryModelAbs);

  const copiedFrames: Array<{ s: number; tau: number; frameRel: string; absPath: string }> = [];
  for (const [idx, item] of selection.chosen.entries()) {
    const name = `anchor_${String(idx).padStart(2, '0')}.png`;
    const absPath = path.join(framesOutDir, name);
    await fs.writeFile(absPath, item.buffer);
    copiedFrames.push({ s: item.s, tau: 0, frameRel: `frames/${name}`, absPath });
  }

  const selectionSummary = {
    method: 'greedy-farthest-census',
    minDistinctNorm,
    inputStops: selection.inputStops,
    uniqueHashes: selection.uniqueHashes,
    distinctAnchors: selection.chosen.length,
    abstainedStops: selection.abstainedStops,
    minPairwiseNormDist: selection.minPairwiseNormDist,
  };

  let resolvedMode: '3d-mesh' | 'band' = 'band';
  let poseReport: PoseExtractionResult | undefined;
  let fallbackReason: string | undefined;

  if (mode === '3d' || mode === 'auto') {
    // Gerbang separabilitas siluet (STAGE85): ekstraktor siluet biner (r+g+b>24)
    // hanya bermakna bila frame referensi memiliki latar gelap/transparan yang
    // terseparasi. Frame berlatar opak penuh (maxRatio >= 0,85, mis. latar merah
    // penuh atau video fullscreen) akan menghasilkan IoU semu (=1,0) hanya dengan
    // mendekatkan kamera — wajib ditolak / fallback jujur ke kanal band.
    const maxRefRatio = Number(Math.max(...selection.chosen.map((c) => c.census.ratio)).toFixed(4));
    if (maxRefRatio >= 0.85) {
      const reason = `referensi berlatar opak penuh (maxRatio=${maxRefRatio} >= 0,85 — siluet tidak terseparasi dari latar) → fallback jujur ke kanal band`;
      if (mode === '3d') throw new Error(`Producer 3D abstain: ${reason}`);
      fallbackReason = reason;
    } else {
      try {
        const solved = await extract3DPoseFromFrames({
          modelAbsPath: primaryModelAbs,
          frames: copiedFrames,
          threeDir: options.threeDir,
          viewport,
        });
        if (solved.minIoU >= minIoUGate) {
          resolvedMode = '3d-mesh';
          poseReport = solved;
        } else if (mode === '3d') {
          throw new Error(`Producer 3D abstain: minIoU=${solved.minIoU} < ${minIoUGate}`);
        } else {
          fallbackReason = `ekstraksi pose 3D di bawah gerbang (minIoU=${solved.minIoU} < ${minIoUGate}) → fallback jujur ke kanal band`;
          poseReport = solved;
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message.split('\n')[0] : String(error);
        if (mode === '3d') throw error;
        fallbackReason = `ekstraksi pose 3D tidak dapat dimuat (${msg}) → fallback jujur ke kanal band`;
      }
    }
  }

  if (resolvedMode === '3d-mesh' && usesDraco) {
    await copyLocalDracoDecoders(path.join(outDir, 'draco'), { threeDir: options.threeDir });
  }

  const stageMeta = {
    id: 'scene-root',
    kind: 'webgl' as const,
    model: primaryModelRel,
    ...(usesDraco ? { draco: true } : {}),
  };

  const ir: SceneIR = resolvedMode === '3d-mesh' && poseReport
    ? {
      version: 'scene-ir/0.1',
      stage: stageMeta,
      drivers: { scroll: maxScroll > 1 ? 'document' : 'none', clock: 'unused', arming: 'none' },
      camera: { position: [0, 0, poseReport.distExec], target: [0, 0, 0], fov: poseReport.fov },
      background: '#000000',
      lights: poseReport.lights,
      anchors: poseReport.anchorPoses.map((ap) => ({
        s: ap.s,
        tau: ap.tau,
        state: {
          rotationX: Number(ap.rx.toFixed(4)),
          rotationY: Number(ap.ry.toFixed(4)),
          rotationZ: Number(ap.rz.toFixed(4)),
          posY: 0,
        },
      })),
      modelsInventory: copiedModels,
      reference: {
        dir: path.relative(process.cwd(), traceDir),
        timeline: path.relative(process.cwd(), traceAbs),
        selection: selectionSummary,
        frames: poseReport.anchorPoses.map((ap) => ({
          s: ap.s,
          frame: ap.frame,
          iouRefAspect: ap.iouRefAspect,
          bboxIoU: ap.bboxIoU,
          containment: ap.containment,
        })),
        poseExtraction: {
          method: 'offline-silhouette-bbox-iou-sweep',
          orientation: poseReport.orientation,
          distRef: poseReport.distRef,
          distExec: poseReport.distExec,
          minIoU: poseReport.minIoU,
          minBboxIoU: poseReport.minBboxIoU,
          minContainment: poseReport.minContainment,
        },
      },
      fit: {
        rounds: 0,
        tolerance: 'structural (STAGE79 §3) + silhouette IoU >= 0.70 (STAGE82)',
        source: trace.url ?? path.basename(traceDir),
        provenance: 'producer generik (src/scene/producer.ts): seleksi census-distinct §2.6 + ekstraksi pose 3D multi-view — 0 putaran fit manual',
      },
    }
    : {
      version: 'scene-ir/0.1',
      stage: stageMeta,
      drivers: { scroll: maxScroll > 1 ? 'document' : 'none', clock: 'unused', arming: 'none' },
      camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 40 },
      background: '#0a0a0a',
      anchors: copiedFrames.map((f) => ({ s: f.s, tau: f.tau, frame: f.frameRel })),
      modelsInventory: copiedModels,
      reference: {
        dir: path.relative(process.cwd(), traceDir),
        timeline: path.relative(process.cwd(), traceAbs),
        selection: selectionSummary,
        ...(fallbackReason ? { fallbackReason } : {}),
      },
      fit: {
        rounds: 0,
        tolerance: 'structural (STAGE79 §3) + phase-parity (STAGE77)',
        source: trace.url ?? path.basename(traceDir),
        provenance: 'producer generik (src/scene/producer.ts): seleksi census-distinct §2.6 kanal band — 0 putaran fit manual',
      },
    };

  const validation = validateSceneIR(ir, outDir);
  if (!validation.valid) {
    throw new Error(`Scene IR hasil produksi tidak valid: ${validation.errors.join('; ')}`);
  }

  const irPath = path.join(outDir, 'scene-ir.json');
  await fs.writeJson(irPath, ir, { spaces: 2 });
  return { irPath, ir, resolvedMode, selection, poseReport, fallbackReason };
}
