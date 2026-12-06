#!/usr/bin/env tsx
/**
 * CLI siap pakai untuk Craft Verifier (v1) — nol Python, nol GPU.
 *
 * Contoh pemakaian:
 *   npm run craft:score -- runs/cohort75/lume-land/trace.json
 *   npm run craft:score -- --rank runs/cohort75/lume-land runs/cohort-new/linear runs/eval-direct/apc/candidate-direct-qwen-nofonts
 *   npm run craft:score -- --profile static --feedback runs/cohort-new/linear/trace.json
 *   npm run craft:score -- --json runs/cohort75/cuberto/trace.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import type { ProbeOutput } from '../src/probe/types.js';
import {
  craftToFeedbackViolations,
  formatCraftReport,
  scoreCraftFromTrace,
  type CraftProfileName,
  type CraftScoreResult,
} from '../src/eval/craft-verifier.js';

function resolveTracePath(input: string): string {
  const full = path.resolve(input);
  if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
    const direct = path.join(full, 'trace.json');
    if (fs.existsSync(direct)) return direct;
    const probe = path.join(full, '.probe', 'trace.json');
    if (fs.existsSync(probe)) return probe;
    throw new Error(`Direktori tidak memuat trace.json: ${input}`);
  }
  if (!fs.existsSync(full)) {
    throw new Error(`Berkas tidak ditemukan: ${input}`);
  }
  return full;
}

const program = new Command();
program
  .name('craft-score')
  .description('Skor kualitas & karakter UI (Craft Verifier v1) dari trace.json ST-DIR — white-box, tanpa GPU')
  .argument('<targets...>', 'Satu atau lebih berkas trace.json atau direktori hasil probe')
  .option('-p, --profile <name>', 'Profil model: auto | full | static | geometry_minimal', 'auto')
  .option('-m, --model <path>', 'Path kustom ke berkas bobot JSON (default: models/craft-verifier-v1.json)')
  .option('--rank', 'Urutkan kandidat dari skor tertinggi ke terendah (mode Best-of-N reranker)', false)
  .option('--feedback', 'Tampilkan daftar DiagnosticFeedbackViolation untuk loop kritik LLM', false)
  .option('--json', 'Keluaran JSON terstruktur', false)
  .action((targets: string[], opts: { profile: string; model?: string; rank: boolean; feedback: boolean; json: boolean }) => {
    const validProfiles = new Set(['auto', 'full', 'static', 'geometry_minimal']);
    if (!validProfiles.has(opts.profile)) {
      console.error(`Profil tidak dikenal: ${opts.profile} (pilih: auto | full | static | geometry_minimal)`);
      process.exit(2);
    }
    const profileOpt = opts.profile === 'auto' ? undefined : (opts.profile as CraftProfileName);

    const results: Array<{ target: string; result: CraftScoreResult; violations?: ReturnType<typeof craftToFeedbackViolations> }> = [];
    for (const target of targets) {
      const tracePath = resolveTracePath(target);
      const trace = JSON.parse(fs.readFileSync(tracePath, 'utf-8')) as ProbeOutput;
      const result = scoreCraftFromTrace(trace, {
        ...(profileOpt ? { profile: profileOpt } : {}),
        ...(opts.model ? { modelPath: opts.model } : {}),
      });
      const entry: (typeof results)[number] = { target, result };
      if (opts.feedback) entry.violations = craftToFeedbackViolations(result);
      results.push(entry);
    }

    if (opts.rank) {
      results.sort((a, b) => b.result.score - a.result.score);
    }

    if (opts.json) {
      console.log(JSON.stringify(results.length === 1 && !opts.rank ? results[0] : results, null, 2));
      return;
    }

    if (opts.rank && results.length > 1) {
      console.log(`=== Best-of-N Ranking (${results.length} kandidat) ===`);
      results.forEach((item, idx) => {
        const r = item.result;
        console.log(
          `${idx + 1}. ${r.score.toFixed(3)} [${r.band.padEnd(10)}] (${r.confidence.padEnd(6)}, ${r.profile})  ${item.target}`,
        );
      });
      console.log('');
    }

    for (const item of results) {
      console.log(formatCraftReport(item.result));
      if (opts.feedback) {
        const vs = item.violations ?? [];
        if (vs.length === 0) {
          console.log('  [feedback] Tidak ada pelanggaran (sudah di pita curated).');
        } else {
          console.log('  [feedback] Saran untuk loop perbaikan LLM:');
          for (const v of vs) {
            console.log(`    * [${v.severity}] ${v.type}: ${v.message}`);
          }
        }
      }
      if (results.length > 1) console.log('');
    }
  });

program.parse(process.argv);
