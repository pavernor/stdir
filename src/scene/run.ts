#!/usr/bin/env node
import { Command } from 'commander';
import { produceSceneIR } from './producer.js';

interface CliOptions {
  trace?: string;
  out?: string;
  mode?: 'auto' | '3d' | 'band';
  model?: string;
  minDistinct?: string;
  minIou?: string;
}

const program = new Command()
  .name('scene-produce')
  .description('Producer generik Scene IR scene-ir/0.1 dari trace capture (seleksi census-distinct §2.6 + ekstraksi pose 3D multi-view)')
  .option('--trace <path>', 'path ke trace.json yang memiliki canvasFrames')
  .option('--out <dir>', 'direktori keluaran self-contained (scene-ir.json + models/ + frames/)')
  .option('--mode <mode>', 'auto (coba 3D, fallback band jujur) | 3d | band', 'auto')
  .option('--model <path>', 'path opsional ke berkas .glb bila di luar direktori trace')
  .option('--min-distinct <num>', 'jarak census ternormalisasi minimal antar-anchor (default 0.5)', '0.5')
  .option('--min-iou <num>', 'ambang gerbang silhouette IoU untuk mode 3D (default 0.6)', '0.6');

program.parse(process.argv);
const opts = program.opts<CliOptions>();

async function main(): Promise<void> {
  if (!opts.trace || !opts.out) {
    program.help({ error: true });
    return;
  }
  const mode = opts.mode === '3d' || opts.mode === 'band' ? opts.mode : 'auto';
  const result = await produceSceneIR({
    tracePath: opts.trace,
    outDir: opts.out,
    mode,
    modelPath: opts.model,
    minDistinctNorm: Number(opts.minDistinct ?? '0.5'),
    minIoUGate: Number(opts.minIou ?? '0.6'),
  });
  console.log(`[scene:produce] mode     : ${result.resolvedMode} (requested=${mode})`);
  console.log(`[scene:produce] anchors  : ${result.ir.anchors.length} distinct / ${result.selection.inputStops} stops (abstain=${result.selection.abstainedStops}, minPairwiseNormDist=${result.selection.minPairwiseNormDist})`);
  if (result.poseReport) {
    console.log(`[scene:produce] pose 3D  : orient=${result.poseReport.orientation.name} minIoU=${result.poseReport.minIoU} minBboxIoU=${result.poseReport.minBboxIoU} distExec=${result.poseReport.distExec}`);
  }
  if (result.fallbackReason) {
    console.log(`[scene:produce] fallback : ${result.fallbackReason}`);
  }
  console.log(`[scene:produce] wrote    : ${result.irPath}`);
}

void main().catch((err) => {
  console.error(`[scene:produce] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
