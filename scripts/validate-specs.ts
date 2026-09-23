#!/usr/bin/env node
/**
 * Batch-validate ST-DIR v2 specs across the Bench-93 cohort.
 *
 * Usage:
 *   npx tsx scripts/validate-specs.ts [--dir runs/bench] [--file stdir-llm.json]
 *                                     [--also stdir.json] [--quiet]
 */
import fs from 'fs-extra';
import path from 'node:path';
import { validateSTDIR } from '../src/dsl/validate.js';

function parseArgs(argv: string[]) {
  const options: { dir: string; files: string[]; quiet: boolean } = {
    dir: 'runs/bench',
    files: ['stdir-llm.json'],
    quiet: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    const [flag, inline] = token.includes('=') ? token.split('=', 2) : [token, undefined];
    const value = inline ?? argv[++i];
    if (flag === '--dir' && value) options.dir = value;
    else if (flag === '--file' && value) options.files = [value];
    else if (flag === '--also' && value) options.files.push(value);
    else if (flag === '--quiet') options.quiet = true;
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv);
  const dirs = (await fs.readdir(options.dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const stats = new Map<string, { valid: number; invalid: number; bad: Array<[string, string[]]> }>();
  for (const file of options.files) stats.set(file, { valid: 0, invalid: 0, bad: [] });

  for (const dir of dirs) {
    for (const file of options.files) {
      const filePath = path.join(options.dir, dir.name, file);
      if (!fs.existsSync(filePath)) continue;
      const bucket = stats.get(file)!;
      try {
        const result = validateSTDIR(await fs.readJson(filePath));
        if (result.valid) bucket.valid += 1;
        else {
          bucket.invalid += 1;
          bucket.bad.push([dir.name, result.errors.slice(0, 3)]);
        }
      } catch (error) {
        bucket.invalid += 1;
        bucket.bad.push([dir.name, [error instanceof Error ? error.message : String(error)]]);
      }
    }
  }

  for (const [file, bucket] of stats) {
    console.log(`[validate] ${file}: valid=${bucket.valid} invalid=${bucket.invalid}`);
    if (!options.quiet) {
      for (const [slug, errors] of bucket.bad) console.log(`[validate]   ${slug}: ${errors.join(' | ')}`);
    }
  }
  const totalInvalid = [...stats.values()].reduce((sum, bucket) => sum + bucket.invalid, 0);
  if (totalInvalid > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(`[validate] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});