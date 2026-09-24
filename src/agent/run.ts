#!/usr/bin/env node
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { generateSTDIR, type GeneratorProvider } from './generator.js';
import { feedbackFromReport, violationTargetIds } from './feedback.js';
import type { EvaluationReportV3 } from '../eval/metrics-v3.js';
import type { ProbeOutput } from '../probe/types.js';

interface CliOptions {
  trace?: string;
  screenshots?: string;
  provider?: string;
  model?: string;
  mode?: string;
  out?: string;
  feedback?: string;
  feedbackImages?: string;
  unlock?: string;
}

const program = new Command()
  .name('stdir-llm')
  .description('Neurosymbolic stage: LLM design-intent extraction into ST-DIR v2 (schema-constrained, kinetics-locked)')
  .option('--trace <path>', 'probe trace.json input')
  .option('--screenshots <dir>', 'Set-of-Marks screenshot directory', '')
  .option('--provider <name>', 'auto | qwen | zai | openai | deterministic', 'auto')
  .option('--model <name>', 'override model id')
  .option('--mode <name>', 'hybrid | raw', 'hybrid')
  .option('--out <path>', 'output spec path')
  .option('--feedback <path>', 'evaluator v3 report JSON → diagnostic critique round (opens kinetics for its targets)')
  .option('--feedback-images <paths>', 'comma-separated ground-truth vs generated proof images for the critique round')
  .option('--unlock <ids>', 'comma-separated node ids to unlock, or "auto" (default: auto from feedback)');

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

  // Pilar 4: ronde kritik dari laporan evaluator (bila diberikan).
  let feedback = null;
  if (options.feedback) {
    const report = (await fs.readJson(options.feedback)) as EvaluationReportV3 & {
      visualDiffImages?: string[];
      referenceImages?: string[];
    };
    const visualDiffImages = (options.feedbackImages ?? '')
      .split(',')
      .map((file) => file.trim())
      .filter(Boolean);
    feedback = feedbackFromReport(report, {
      ...(visualDiffImages.length > 0 ? { visualDiffImages } : { visualDiffImages: report.visualDiffImages }),
      ...(report.referenceImages && report.referenceImages.length > 0 ? { referenceImages: report.referenceImages } : {}),
    });
    console.log(`[stdir-llm] feedback: ${feedback.violations.length} violation(s) from ${options.feedback}`);
  }
  const unlocked = (() => {
    if (options.unlock === 'none') return [];
    if (options.unlock && options.unlock !== 'auto') {
      return options.unlock.split(',').map((id) => id.trim()).filter(Boolean);
    }
    return feedback ? violationTargetIds(feedback) : [];
  })();

  const result = await generateSTDIR(trace, {
    provider: (options.provider ?? 'auto') as GeneratorProvider,
    mode: options.mode === 'raw' ? 'raw' : 'hybrid',
    model: options.model,
    screenshotPaths,
    feedback: feedback ?? undefined,
    ...(unlocked.length > 0 ? { unlockedKinetics: unlocked } : {}),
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
