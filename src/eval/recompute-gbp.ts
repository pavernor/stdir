#!/usr/bin/env node
/**
 * Offline GBP recomputation (Fase 4.5, Tahap 5).
 *
 * Recomputes Glyph Box Parity for any evaluation directory from stored
 * artifacts - reference `textWidths` (`runs/bench/{slug}/assets/manifest.json`),
 * candidate `textWidths` (`{evalDir}/{slug}/candidate/assets/manifest.json`) and
 * the reference trace's text set - and patches the existing `report{suffix}.json`
 * files in place. This keeps GBP reproducible without re-running the browser.
 *
 * GBP (primary) is evaluated on the texts present in the pruned trace; GBPAll
 * keeps the full-page reference set for transparency.
 *
 * Usage:
 *   npx tsx src/eval/recompute-gbp.ts [--eval-dir runs/eval-fonts] [--ref-dir runs/bench]
 *                                     [--suffix -det] [--dry-run]
 */
import fs from 'fs-extra';
import path from 'node:path';
import { Command } from 'commander';
import { computeGBP, computeGBPEm } from './metrics.js';
import type { ProbeOutput } from '../probe/types.js';

const program = new Command()
  .name('recompute-gbp')
  .description('Recompute GBP/GBPem for stored evaluation reports')
  .option('--eval-dir <dir>', 'evaluation directory containing {slug}/report*.json', 'runs/eval-fonts')
  .option('--ref-dir <dir>', 'reference directory containing {slug}/trace.json', 'runs/bench')
  .option('--suffix <suffix>', 'report suffix (e.g. -det, -llm, or -det-nofonts)', '-det')
  .option('--font-mode <mode>', 'candidate arm: on | off', 'on')
  .option('--dry-run', 'report only, do not patch report files', false);

program.parse(process.argv);
const options = program.opts<{ evalDir: string; refDir: string; suffix: string; fontMode: string; dryRun: boolean }>();

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

async function loadJson<T>(file: string): Promise<T | null> {
  if (!(await fs.pathExists(file))) return null;
  try {
    return (await fs.readJson(file)) as T;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const entries = await fs.readdir(options.evalDir, { withFileTypes: true });
  let patched = 0;
  let skipped = 0;
  const scores: Array<{ slug: string; gbp: number; samples: number; coverage: number; gbpEm: number }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const reportFile = path.join(
      options.evalDir,
      slug,
      `report${options.suffix}${options.fontMode === 'off' ? '-nofonts' : ''}.json`,
    );
    const report = await loadJson<Record<string, unknown>>(reportFile);
    if (!report) continue;

    const refManifest = await loadJson<{ textWidths?: Record<string, number> }>(
      path.join(options.refDir, slug, 'assets', 'manifest.json'),
    );
    const armSuffix = options.fontMode === 'off' ? '-nofonts' : '';
    const candidateDir = path.join(options.evalDir, slug, `candidate${options.suffix}${armSuffix}`);
    const legacyCandidateDir = path.join(options.evalDir, slug, 'candidate');
    const candManifest = (await loadJson<{ textWidths?: Record<string, number> }>(
      path.join(candidateDir, 'assets', 'manifest.json'),
    )) ?? (await loadJson<{ textWidths?: Record<string, number> }>(
      path.join(legacyCandidateDir, 'assets', 'manifest.json'),
    ));
    const trace = await loadJson<ProbeOutput>(path.join(options.refDir, slug, 'trace.json'));
    if (!refManifest?.textWidths || !candManifest?.textWidths || !trace) {
      skipped += 1;
      continue;
    }

    const traceTexts = new Set(
      trace.elements.map((element) => normalizeText(element.text ?? '')).filter((text) => text.length > 0),
    );
    const traceTextsFolded = new Set([...traceTexts].map((text) => text.toLowerCase()));
    const traceFiltered: Record<string, number> = {};
    for (const [key, value] of Object.entries(refManifest.textWidths)) {
      const separator = key.indexOf('|');
      const text = separator >= 0 ? key.slice(separator + 1) : key;
      if (traceTexts.has(text) || traceTextsFolded.has(text.toLowerCase())) traceFiltered[key] = value;
    }

    const gbp = computeGBP(traceFiltered, candManifest.textWidths);
    const gbpEm = computeGBPEm(traceFiltered, candManifest.textWidths);
    const gbpAll = computeGBP(refManifest.textWidths, candManifest.textWidths);
    const gbpEmAll = computeGBPEm(refManifest.textWidths, candManifest.textWidths);

    const updated = {
      ...report,
      gbp: gbp.score,
      gbpSamples: gbp.samples,
      gbpMatches: gbp.matches,
      gbpCoverage: gbp.coverage,
      gbpMeanAbsErrPx: gbp.meanAbsErrPx,
      gbpWorst: gbp.worst,
      gbpEm: gbpEm.score,
      gbpEmSamples: gbpEm.samples,
      gbpEmMatches: gbpEm.matches,
      gbpEmCoverage: gbpEm.coverage,
      gbpEmWorst: gbpEm.worst,
      gbpAll: gbpAll.score,
      gbpAllSamples: gbpAll.samples,
      gbpEmAll: gbpEmAll.score,
      gbpEmAllSamples: gbpEmAll.samples,
      gbpRecomputedAt: new Date().toISOString(),
    };
    if (!options.dryRun) await fs.writeJson(reportFile, updated, { spaces: 2 });
    patched += 1;
    scores.push({ slug, gbp: gbp.score, samples: gbp.samples, coverage: gbp.coverage, gbpEm: gbpEm.score });
  }

  const eligible = scores.filter((entry) => entry.samples > 0);
  const mean = (pick: (entry: (typeof scores)[number]) => number) =>
    eligible.length > 0 ? eligible.reduce((sum, entry) => sum + pick(entry), 0) / eligible.length : 0;
  console.log(
    `[recompute-gbp] patched=${patched} skipped=${skipped} eligible=${eligible.length} ` +
      `meanGBP=${mean((entry) => entry.gbp).toFixed(3)} meanGBPem=${mean((entry) => entry.gbpEm).toFixed(3)} ` +
      `meanCoverage=${mean((entry) => entry.coverage).toFixed(3)} totalKeys=${eligible.reduce((sum, entry) => sum + entry.samples, 0)}`,
  );
  const worst = [...eligible].sort((a, b) => a.gbp - b.gbp).slice(0, 8);
  for (const entry of worst) {
    console.log(`[recompute-gbp]   low: ${entry.slug.padEnd(32)} GBP=${entry.gbp.toFixed(3)} em=${entry.gbpEm.toFixed(3)} cov=${entry.coverage.toFixed(2)} keys=${entry.samples}`);
  }
}

void main().catch((error) => {
  console.error(`[recompute-gbp] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});