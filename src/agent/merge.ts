#!/usr/bin/env node
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { buildSTDIR } from '../dsl/build-stdir.js';
import { mergeSpecs, normalizeSTDIR } from './generator.js';
import { validateSTDIR } from '../dsl/validate.js';
import type { STDIRSpec } from '../dsl/types.js';
import type { ProbeOutput } from '../probe/types.js';

const program = new Command()
  .name('merge-stdir')
  .description('Kinetics-lock merge: LLM semantics + deterministic sensor kinetics/geometry')
  .option('--trace <path>', 'probe trace.json (sensor ground truth)')
  .option('--raw <path>', 'raw LLM ST-DIR JSON')
  .option('--out <path>', 'merged spec output path');

program.parse(process.argv);
const options = program.opts<{ trace?: string; raw?: string; out?: string }>();

async function main(): Promise<void> {
  if (!options.trace || !options.raw) {
    program.help({ error: true });
    return;
  }
  const trace: ProbeOutput = await fs.readJson(options.trace);
  const raw = normalizeSTDIR(await fs.readJson(options.raw));

  const rawValidation = validateSTDIR(raw);
  console.log(`[merge] raw llm  : ${rawValidation.valid ? 'VALID' : 'INVALID'}`);
  for (const error of rawValidation.errors.slice(0, 8)) console.log(`[merge]   error  : ${error}`);

  const det = buildSTDIR(trace, { slugDir: path.dirname(options.trace) });
  const merged = mergeSpecs(raw, det.spec, trace);
  const mergedValidation = validateSTDIR(merged);

  const outPath = options.out ?? path.join(path.dirname(options.raw), 'stdir-llm.json');
  await fs.writeJson(outPath, merged, { spaces: 2 });

  console.log(`[merge] merged   : ${outPath}`);
  console.log(
    `[merge] tree     : root children=${merged.root.children.length} kinetics=${merged.kinetics.length} ` +
      `scaleRange=${merged.theme.scaleRange}`,
  );
  console.log(`[merge] schema   : ${mergedValidation.valid ? 'VALID' : 'INVALID'}`);
  for (const error of mergedValidation.errors.slice(0, 8)) console.log(`[merge]   error  : ${error}`);
  for (const warning of mergedValidation.warnings.slice(0, 5)) console.log(`[merge]   warning: ${warning}`);
  if (!mergedValidation.valid) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(`[merge] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
