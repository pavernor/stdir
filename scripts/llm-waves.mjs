#!/usr/bin/env node
/**
 * Split the pending LLM extraction manifest into subagent waves (Fase 4.5, Tahap 4).
 *
 * Reads `runs/bench/_llm-manifest.json` (regenerate it first with
 * `node scripts/bench93.mjs --phase prompts`), drops entries whose `out` file
 * already exists, and writes `/tmp/opencode/llm-waves.json` with waves of at
 * most `--size` sites each (agent policy: 4-5 sites per subagent, <=8 in parallel).
 *
 * Usage:
 *   node scripts/llm-waves.mjs [--size 5] [--waves 8] [--out /tmp/opencode/llm-waves.json]
 */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const MANIFEST = 'runs/bench/_llm-manifest.json';

function parseArgs(argv) {
  const options = { size: 5, waves: 8, out: '/tmp/opencode/llm-waves.json' };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    const eq = token.indexOf('=');
    let flag = token;
    let value = null;
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    }
    const next = () => {
      if (value !== null) return value;
      i += 1;
      return argv[i];
    };
    if (flag === '--size') options.size = Number(next());
    else if (flag === '--waves') options.waves = Number(next());
    else if (flag === '--out') options.out = String(next());
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv);
  const manifest = JSON.parse(await fs.readFile(MANIFEST, 'utf8'));
  const pending = manifest.filter((entry) => entry?.out && !existsSync(entry.out));

  const waves = [];
  for (let i = 0; i < pending.length; i += options.size) {
    waves.push({ wave: waves.length + 1, sites: pending.slice(i, i + options.size) });
  }

  await fs.mkdir(path.dirname(options.out), { recursive: true });
  await fs.writeFile(options.out, JSON.stringify({
    generatedAt: new Date().toISOString(),
    manifestTotal: manifest.length,
    pending: pending.length,
    waveSize: options.size,
    waves,
  }, null, 2));

  console.log(`[llm-waves] manifest=${manifest.length} pending=${pending.length} waves=${waves.length} (size<=${options.size})`);
  for (const wave of waves) {
    console.log(`[llm-waves]   wave ${String(wave.wave).padStart(2)}: ${wave.sites.map((s) => s.slug).join(', ')}`);
  }
  console.log(`[llm-waves] wrote ${options.out}`);
}

void main().catch((error) => {
  console.error(`[llm-waves] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});