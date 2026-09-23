#!/usr/bin/env node
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { generateSTDIR, type GeneratorProvider } from './generator.js';
import type { ProbeOutput } from '../probe/types.js';

interface CliOptions {
  trace?: string;
  screenshots?: string;
  provider?: string;
  model?: string;
  mode?: string;
  out?: string;
}

const program = new Command()
  .name('stdir-llm')
  .description('Neurosymbolic stage: LLM design-intent extraction into ST-DIR v2 (schema-constrained, kinetics-locked)')
  .option('--trace <path>', 'probe trace.json input')
  .option('--screenshots <dir>', 'Set-of-Marks screenshot directory', '')
  .option('--provider <name>', 'auto | qwen | zai | openai | deterministic', 'auto')
  .option('--model <name>', 'override model id')
  .option('--mode <name>', 'hybrid | raw', 'hybrid')
  .option('--out <path>', 'output spec path');

program.parse(process.argv);
const options = program.opts<CliOptions>();

async function main(): Promise<void> {
  if (!options.trace) {
    program.help({ error: true });
    return;
  }
  const trace: ProbeOutput = await fs.readJson(options.trace);
  const traceDir = path.dirname(options.trace);
  const screenshotDir = options.screenshots && options.screenshots.length > 0
    ? options.screenshots
    : path.join(traceDir, 'screenshots');
  const screenshotPaths = (await fs.pathExists(screenshotDir))
    ? (await fs.readdir(screenshotDir))
        .filter((file) => file.endsWith('.png'))
        .sort()
        .map((file) => path.join(screenshotDir, file))
    : [];

  const result = await generateSTDIR(trace, {
    provider: (options.provider ?? 'auto') as GeneratorProvider,
    mode: options.mode === 'raw' ? 'raw' : 'hybrid',
    model: options.model,
    screenshotPaths,
  });

  const outPath = options.out ?? path.join(traceDir, 'stdir-llm.json');
  await fs.writeJson(outPath, result.spec, { spaces: 2 });

  console.log(
    `[stdir-llm] wrote    : ${outPath} (generatedBy=${result.generatedBy}` +
      `${result.provider ? ` provider=${result.provider}` : ''}${result.model ? ` model=${result.model}` : ''}` +
      `${result.attempts ? ` attempts=${result.attempts}` : ''})`,
  );
  console.log(
    `[stdir-llm] tree     : root children=${result.spec.root.children.length} ` +
      `kinetics=${result.spec.kinetics.length} scaleRange=${result.spec.theme.scaleRange}`,
  );
  for (const warning of result.warnings) console.log(`[stdir-llm] warning  : ${warning}`);
}

void main().catch((error) => {
  console.error(`[stdir-llm] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
