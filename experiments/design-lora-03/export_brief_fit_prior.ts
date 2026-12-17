#!/usr/bin/env tsx
/**
 * Freeze the Brief-Fit design prior into `models/brief-fit-prior-v31.json`.
 *
 * Why this exists: `experiments/design-lora-03/data_v31/sft_train.jsonl` is gitignored (it carries
 * third-party page copy), so on a fresh clone `loadDefaultPrior()` fell back to
 * `fitBriefDesignPrior([])` with `trainCount = 0`. In that state every `designFit` probability is
 * uniform, the `designFit` z-score is identically 0, and the public CLI silently runs something
 * that is NOT the ranker the paper evaluated. This script exports the fitted prior (idf, marginals,
 * per-row category/industry/tokens/TF-IDF vectors — no page copy) so the CLI can reproduce it.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/export_brief_fit_prior.ts \
 *     [--train experiments/design-lora-03/data_v31/sft_train.jsonl] \
 *     [--out models/brief-fit-prior-v31.json]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJsonObject, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import { fitBriefDesignPrior, serializeBriefDesignPrior } from '../../src/eval/brief-fit.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const trainPath = path.resolve(ROOT, arg('--train', 'experiments/design-lora-03/data_v31/sft_train.jsonl'));
const outPath = path.resolve(ROOT, arg('--out', 'models/brief-fit-prior-v31.json'));

if (!fs.existsSync(trainPath)) {
  console.error(`export_brief_fit_prior: missing ${path.relative(ROOT, trainPath)} (restricted corpus, not in git)`);
  process.exit(1);
}

const raw = fs.readFileSync(trainPath, 'utf-8');
const examples: Array<{ domain: string; brief: string; blueprint: DesignBlueprint }> = [];
for (const line of raw.split('\n')) {
  if (!line.trim()) continue;
  let row: { task?: string; domain?: string; messages?: Array<{ role: string; content: string }> };
  try {
    row = JSON.parse(line);
  } catch {
    continue;
  }
  if (row.task !== 'brief_to_blueprint' || !row.messages || row.messages.length < 3) continue;
  const val = validateBlueprint(extractJsonObject(row.messages[2]!.content));
  if (!val.ok || !val.blueprint) continue;
  examples.push({ domain: String(row.domain ?? ''), brief: String(row.messages[1]!.content ?? ''), blueprint: val.blueprint });
}

const prior = fitBriefDesignPrior(examples);
const serialized = serializeBriefDesignPrior(prior, {
  source: path.relative(ROOT, trainPath),
  sourceSha256: crypto.createHash('sha256').update(raw).digest('hex'),
  exportedAt: new Date().toISOString(),
  note: 'Exported by experiments/design-lora-03/export_brief_fit_prior.ts; no page copy is included.',
});

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(serialized, null, 2)}\n`, 'utf-8');

const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`export_brief_fit_prior: ${examples.length} training briefs -> ${path.relative(ROOT, outPath)} (${kb} KB)`);
console.log(`  dims=${JSON.stringify(serialized.dims)} rows=${serialized.rows.length} idfTerms=${Object.keys(serialized.idf).length}`);
