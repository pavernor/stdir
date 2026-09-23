#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { buildSystemPrompt, buildUserPrompt, type FontContext } from './prompt-templates.js';
import { rankCapturedFamilies } from '../dsl/font-family.js';
import type { ProbeOutput } from '../probe/types.js';

const program = new Command()
  .name('export-prompt')
  .description('Export the LLM design-intent prompt (schema + trace + captured fonts) for external model execution')
  .option('--traces <csv>', 'comma separated trace paths')
  .option('--out-dir <dir>', 'output directory for prompt files', '/tmp/opencode/prompts');

program.parse(process.argv);
const options = program.opts<{ traces?: string; outDir: string }>();

async function loadFontContext(tracePath: string, trace: ProbeOutput): Promise<FontContext> {
  const manifestPath = path.join(path.dirname(tracePath), 'assets', 'manifest.json');
  const context: FontContext = { dominantFamily: trace.metadata.dominantFontFamily };
  if (!(await fs.pathExists(manifestPath))) return context;
  try {
    const manifest = (await fs.readJson(manifestPath)) as {
      fonts?: Array<{ family?: string; url?: string; bytes?: number }>;
    };
    context.capturedFamilies = rankCapturedFamilies(manifest.fonts ?? []);
  } catch {
    /* a corrupt manifest must not block prompt export */
  }
  return context;
}

async function main(): Promise<void> {
  if (!options.traces) {
    program.help({ error: true });
    return;
  }
  const schema = readFileSync(new URL('../dsl/schema.json', import.meta.url), 'utf8');
  await fs.ensureDir(options.outDir);
  for (const tracePath of options.traces.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    const trace: ProbeOutput = await fs.readJson(tracePath);
    const slug = trace.metadata.slug;
    const fontContext = await loadFontContext(tracePath, trace);
    const text = [
      buildSystemPrompt(schema),
      '',
      '---',
      '',
      buildUserPrompt(trace, 0, fontContext),
    ].join('\n');
    const outPath = path.join(options.outDir, `${slug}.txt`);
    await fs.writeFile(outPath, text, 'utf8');
    console.log(
      `[export-prompt] ${slug.padEnd(22)} chars=${text.length} ` +
        `fonts=[${(fontContext.capturedFamilies ?? []).slice(0, 3).join(', ')}] -> ${outPath}`,
    );
  }
}

void main().catch((error) => {
  console.error(`[export-prompt] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
