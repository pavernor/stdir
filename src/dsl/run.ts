#!/usr/bin/env node
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { buildSTDIR } from './build-stdir.js';
import { validateSTDIR } from './validate.js';
import type { ProbeOutput } from '../probe/types.js';

interface CliOptions {
  trace?: string;
  out?: string;
  validate?: string;
  layout?: string;
}

const program = new Command()
  .name('stdir')
  .description('Build and validate ST-DIR v2 specs from Playwright probe traces')
  .option('--trace <path>', 'probe trace.json to convert into an ST-DIR v2 spec')
  .option('--out <path>', 'output spec path (default: alongside the trace as stdir.json)')
  .option('--validate <path>', 'validate an existing ST-DIR v2 spec JSON and exit')
  .option('--layout <mode>', "layout mode: 'measured' (absolute dari rect trace, default) | 'flow' (lama)", 'measured');

program.parse(process.argv);
const options = program.opts<CliOptions>();

async function main(): Promise<void> {
  if (options.validate) {
    const spec = await fs.readJson(options.validate);
    const result = validateSTDIR(spec);
    console.log(`[stdir] validation: ${result.valid ? 'VALID' : 'INVALID'}`);
    for (const error of result.errors) console.log(`[stdir]   error  : ${error}`);
    for (const warning of result.warnings) console.log(`[stdir]   warning: ${warning}`);
    process.exitCode = result.valid ? 0 : 1;
    return;
  }

  if (!options.trace) {
    program.help({ error: true });
    return;
  }

  const trace: ProbeOutput = await fs.readJson(options.trace);
  const layoutMode = options.layout === 'flow' ? 'flow' : 'measured';
  const { spec, report } = buildSTDIR(trace, { slugDir: path.dirname(options.trace), layoutMode });

  const outPath = options.out ?? path.join(path.dirname(options.trace), 'stdir.json');
  await fs.writeJson(outPath, spec, { spaces: 2 });

  console.log(`[stdir] built  : ${outPath}`);
  console.log(
    `[stdir] tree   : nodes=${report.nodeCount} depth=${report.depth} timelines=${report.timelineCount} tracks=${report.trackCount}`,
  );
  console.log(
    `[stdir] theme  : scaleRange=${report.scaleRange}x (M4 ${report.m4Pass ? 'PASS' : 'FAIL'}) typeScale=[${report.typeScale.join(', ')}]`,
  );
  console.log(`[stdir] theme  : colors=${JSON.stringify(spec.theme.colors)} families=${spec.theme.typography.displayFamily} / ${spec.theme.typography.bodyFamily}`);
  console.log(
    `[stdir] fonts  : captured=[${report.capturedFamilies.join(', ')}]`,
  );
  console.log(`[stdir] schema : ${report.validation.valid ? 'VALID' : 'INVALID'}`);
  for (const error of report.validation.errors) console.log(`[stdir]   error  : ${error}`);
  for (const warning of report.validation.warnings) console.log(`[stdir]   warning: ${warning}`);
  for (const locked of report.lockedCompensationTracks ?? []) {
    console.log(`[stdir]   warning: scroll-compensation track on viewport-locked node: ${locked}`);
  }
  for (const dup of report.duplicateTextNodes ?? []) {
    console.log(`[stdir]   warning: host content fully composed by children (duplicate render): ${dup}`);
  }
  if (report.invariants) {
    const { repairs, warnings } = report.invariants;
    console.log(`[stdir] invariants: repairs=${repairs.length} warnings=${warnings.length}`);
    for (const r of repairs) {
      console.log(`[stdir]   repair [${r.code}] ${r.nodeId}: ${r.detail}`);
    }
    for (const w of warnings) {
      console.log(`[stdir]   warning [${w.code}] ${w.nodeId}: ${w.detail}`);
    }
  }
  if ((report.inlineGlyphHosts?.length ?? 0) > 0) {
    console.log(`[stdir] inline-glyph flow: ${(report.inlineGlyphHosts ?? []).length} host(s) — huruf statis dialirkan inline: ${(report.inlineGlyphHosts ?? []).join(', ')}`);
  }
  if ((report.synthesizedSegmentHosts?.length ?? 0) > 0) {
    console.log(`[stdir] synthesized inline segments: ${(report.synthesizedSegmentHosts ?? []).length} host(s) dari bukti penanda: ${(report.synthesizedSegmentHosts ?? []).join(', ')}`);
  }
  if (!report.validation.valid) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(`[stdir] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
