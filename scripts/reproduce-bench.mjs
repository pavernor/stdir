#!/usr/bin/env node
/**
 * One-command mini-reproduction of the Bench-93 pipeline (Fase 4.6 review item 5).
 *
 * Rebuilds the deterministic and LLM-hybrid arms for a small site cohort from
 * the committed reference traces/specs (no network re-probing), then evaluates
 * both arms with the full instrument (KTF_win, KVF, RCI/RCIw, TCA, GBP/GBPem,
 * text overflow, docH) and prints a result table.
 *
 *   npm run reproduce:bench                    # default cohort: numa, apc, anveril
 *   npm run reproduce:bench -- --sites numa,disko   # custom cohort
 *
 * Requires: `npm install` (root) and `npm install` in playground/ (once).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const SITES = option('sites', 'numa,apc,anveril').split(',').map((slug) => slug.trim()).filter(Boolean);
const REF_DIR = option('ref-dir', 'runs/bench');
const OUT_DIR = option('out-dir', 'runs/replicate');
const PLAYGROUND = option('playground', 'playground');

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: options.stdio ?? 'inherit', env: { ...process.env, ...options.env } });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${commandArgs.join(' ')} exited ${code}`))));
    child.on('error', reject);
  });
}

function exists(file) {
  return fs.existsSync(file);
}

async function buildArms(slug) {
  const siteDir = path.join(REF_DIR, slug);
  if (!exists(path.join(siteDir, 'trace.json'))) throw new Error(`missing reference trace: ${siteDir}/trace.json`);
  const outDir = path.join(OUT_DIR, slug);
  await fs.promises.mkdir(outDir, { recursive: true });

  // Arm A: deterministic sensor -> ST-DIR -> React.
  await run('npx', ['tsx', 'src/dsl/run.ts', '--trace', path.join(siteDir, 'trace.json'), '--out', path.join(outDir, 'stdir.json')]);
  await run('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(outDir, 'stdir.json'), '--out', path.join('src/generated', `${slug}-det`)]);

  // Arm B: LLM semantics + sensor kinetics (only when a committed raw exists).
  const raw = path.join(siteDir, 'stdir-llm-raw.json');
  if (exists(raw)) {
    await run('npx', ['tsx', 'src/agent/merge.ts', '--trace', path.join(siteDir, 'trace.json'), '--raw', raw, '--out', path.join(outDir, 'stdir-llm.json')]);
    await run('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(outDir, 'stdir-llm.json'), '--out', path.join('src/generated', `${slug}-llm`)]);
  }
}

async function evaluate(slug, suffix) {
  await run('npx', ['tsx', 'src/eval/run.ts', '--variants', slug, '--ref-dir', REF_DIR, '--spec-ref-dir', OUT_DIR, '--suffix', suffix], {
    env: { EVAL_OUT_DIR: OUT_DIR, EVAL_PLAYGROUND: PLAYGROUND },
  });
}

function reportOf(slug, suffix) {
  const file = path.join(OUT_DIR, slug, `report${suffix}.json`);
  if (!exists(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const armSpecs = [
  { label: 'det', suffix: '-det' },
  { label: 'llm', suffix: '-llm' },
];

let failures = 0;
console.log(`[reproduce] cohort=[${SITES.join(', ')}] ref=${REF_DIR} out=${OUT_DIR}`);

for (const slug of SITES) {
  try {
    console.log(`\n[reproduce] === ${slug} ===`);
    await buildArms(slug);
    for (const arm of armSpecs) {
      if (arm.suffix === '-llm' && !exists(path.join(OUT_DIR, slug, 'stdir-llm.json'))) continue;
      await evaluate(slug, arm.suffix);
    }
  } catch (error) {
    failures += 1;
    console.error(`[reproduce] ${slug} FAILED: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const rows = [];
for (const slug of SITES) {
  for (const arm of armSpecs) {
    const report = reportOf(slug, arm.suffix);
    if (!report) continue;
    if ((report.errors ?? []).length > 0 && (report.gbpSamples ?? 0) === 0) {
      rows.push([slug, arm.label, 'ERROR', ...Array(7).fill('-')]);
      continue;
    }
    const spill390 = report.overflowByWidth?.['390']?.rate;
    rows.push([
      slug,
      arm.label,
      (report.kvf ?? 0).toFixed(3),
      (report.ktfWin ?? 0).toFixed(3),
      (report.rci ?? 0).toFixed(3),
      typeof report.rciWidths === 'number' ? report.rciWidths.toFixed(3) : '-',
      typeof spill390 === 'number' ? spill390.toFixed(3) : '-',
      (report.gbpEm ?? 0).toFixed(3),
      `${report.textOverflowNodes ?? 0}/${report.textNodes ?? 0}`,
      `${report.referenceDocHeight ?? 0}->${report.candidateDocHeight ?? 0}`,
    ]);
  }
}

const header = ['slug', 'arm', 'KVF', 'KTFwin', 'RCIh', 'RCIw', 'spill390', 'GBPem', 'overflow', 'docH'];
const widths = header.map((title, index) => Math.max(title.length, ...rows.map((row) => String(row[index] ?? '').length)));
const line = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join('  ');
console.log('\n[reproduce] results');
console.log(line(header));
console.log(widths.map((width) => '-'.repeat(width)).join('  '));
for (const row of rows) console.log(line(row));

await fs.promises.mkdir(OUT_DIR, { recursive: true });
await fs.promises.writeFile(
  path.join(OUT_DIR, 'summary-reproduce.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), cohort: SITES, refDir: REF_DIR, rows: rows.map((row) => Object.fromEntries(header.map((key, index) => [key, row[index]]))) }, null, 2),
);
console.log(`[reproduce] wrote ${OUT_DIR}/summary-reproduce.json (${rows.length} arm-reports, ${failures} failures)`);
if (failures > 0) process.exitCode = 1;