#!/usr/bin/env tsx
/**
 * Score ONE already-rendered arm directory through the same metrics as `eval_v31_upgrade.ts`
 * (craft-v1 from the probe trace, SigLIP from `score-craft-visual.py`, `computeAntiGoodhartReward`
 * with and without batch context) and pair it against a legacy per-domain report.
 *
 * Exists because the v3 arm on the grammar compiler is rendered by `render_grammar.ts` (no
 * evaluator of its own), and a hand-assembled summary of it once carried one craft-v1 number
 * broadcast to all 21 domains. This script replaces that: every number is per-domain, recomputed
 * from the artifacts, and a constant column is treated as an error.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/eval_v3_grammar.ts \
 *     --arm v3_dpo_offline_7b=rendered/grammar_v3/v3_dpo_offline \
 *     --legacy results/ablation_v3_eval.json \
 *     --out results_v31/eval_v3_dpo_offline_grammar.json
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import type { BlueprintQaReport } from '../../src/compiler/blueprint-qa.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';
import { computeAntiGoodhartReward } from '../../src/eval/design-reward.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');

interface LegacyRow {
  domain: string;
  schemaValid: boolean;
  craftV1Full: number | null;
  craftV2SiglipFull: number | null;
  craftV2SiglipHero: number | null;
  antiGoodhartReward: number | null;
  antiGoodhartDiversityReward: number | null;
}
interface LegacyReport {
  summary: Record<string, unknown>;
  perDomain: Record<string, LegacyRow[]>;
}

interface Row extends LegacyRow {
  grammar: string;
  renderer: 'legacy' | 'grammar';
  qaPassed: boolean;
  renderDir: string;
}

interface Loaded {
  row: Row;
  bp: DesignBlueprint;
  qa: BlueprintQaReport;
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
}

function findCraftPython(): string {
  for (const p of [process.env.CRAFT_PYTHON, path.join(os.homedir(), '.cache', 'opencode-craft-venv', 'bin', 'python3')]) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'python3';
}

function runVisualScorer(dirs: string[], recipe: string): Map<string, number> {
  const py = findCraftPython();
  const out = execFileSync(py, [path.join(ROOT, 'scripts', 'score-craft-visual.py'), '--json', '--recipe', recipe, ...dirs], {
    env: { ...process.env, HF_HUB_OFFLINE: '1' },
    maxBuffer: 80 * 1024 * 1024,
    encoding: 'utf-8',
  });
  const map = new Map<string, number>();
  for (const row of JSON.parse(out) as Array<{ target: string; score: number }>) {
    const abs = path.resolve(row.target);
    map.set(abs, row.score);
    if (abs.endsWith('trace.json')) map.set(path.dirname(abs), row.score);
  }
  return map;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round4 = (v: number): number => Math.round(v * 10000) / 10000;

function pairedStats(a: number[], b: number[]) {
  const d = a.map((x, i) => b[i]! - x);
  let wins = 0;
  let losses = 0;
  for (const x of d) {
    if (x > 1e-6) wins++;
    else if (x < -1e-6) losses++;
  }
  return { delta: round4(mean(d)), wins, losses, n: d.length };
}

function main(): void {
  const armSpec = arg('--arm', 'v3_dpo_offline_7b=rendered/grammar_v3/v3_dpo_offline')!;
  const [tag, relDir] = armSpec.split('=') as [string, string];
  const dir = path.resolve(EXP, relDir);
  const legacyPath = path.resolve(EXP, arg('--legacy', 'results/ablation_v3_eval.json')!);
  const outPath = path.resolve(EXP, arg('--out', 'results_v31/eval_v3_dpo_offline_grammar.json')!);
  const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf-8')) as LegacyReport;
  const legacyRows = legacy.perDomain[tag] ?? [];

  const loaded: Loaded[] = [];
  const dirs: string[] = [];
  for (const domain of fs.readdirSync(dir).sort()) {
    const d = path.join(dir, domain);
    const bpPath = path.join(d, 'blueprint.json');
    const tracePath = path.join(d, 'trace.json');
    const qaPath = path.join(d, 'qa', 'qa-report.json');
    const metaPath = path.join(d, 'compile-meta.json');
    if (!fs.existsSync(bpPath) || !fs.existsSync(tracePath) || !fs.existsSync(qaPath)) continue;
    const bp = JSON.parse(fs.readFileSync(bpPath, 'utf-8')) as DesignBlueprint;
    const qa = JSON.parse(fs.readFileSync(qaPath, 'utf-8')) as BlueprintQaReport;
    const meta = fs.existsSync(metaPath) ? (JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, string>) : {};
    loaded.push({
      bp,
      qa,
      row: {
        domain,
        schemaValid: true,
        craftV1Full: scoreCraftFromTrace(JSON.parse(fs.readFileSync(tracePath, 'utf-8')), { profile: 'full' }).score,
        craftV2SiglipFull: null,
        craftV2SiglipHero: null,
        antiGoodhartReward: null,
        antiGoodhartDiversityReward: null,
        grammar: String(meta.grammar ?? '—'),
        renderer: meta.compiledWith === 'grammar' ? 'grammar' : 'legacy',
        qaPassed: qa.passed,
        renderDir: d,
      },
    });
    dirs.push(d);
  }

  const sigFull = runVisualScorer(dirs, 'siglip_full');
  const sigHero = runVisualScorer(dirs, 'siglip_static_hero');
  const bump = (m: Map<string, number>, k: string): number => m.get(k) ?? 0;
  const fCnt = new Map<string, number>();
  const hCnt = new Map<string, number>();
  const sCnt = new Map<string, number>();
  for (const { row, bp } of loaded) {
    row.craftV2SiglipFull = sigFull.get(row.renderDir) ?? null;
    row.craftV2SiglipHero = sigHero.get(row.renderDir) ?? null;
    const f = bp.theme.typography.displayFamily.toLowerCase();
    const h = String(bp.composition.heroStrategy).toLowerCase();
    const sm = String(bp.theme.surfaceMode).toLowerCase();
    fCnt.set(f, bump(fCnt, f) + 1);
    hCnt.set(h, bump(hCnt, h) + 1);
    sCnt.set(sm, bump(sCnt, sm) + 1);
  }
  const nV = Math.max(1, loaded.length);
  for (const { row, bp, qa } of loaded) {
    const base = { blueprint: bp, qa, craftV1Full: row.craftV1Full ?? 0, craftV2SiglipFull: row.craftV2SiglipFull ?? 0 };
    row.antiGoodhartReward = computeAntiGoodhartReward(base).total;
    row.antiGoodhartDiversityReward = computeAntiGoodhartReward({
      ...base,
      batchContext: {
        displayFontFreq: bump(fCnt, bp.theme.typography.displayFamily.toLowerCase()) / nV,
        heroStrategyFreq: bump(hCnt, String(bp.composition.heroStrategy).toLowerCase()) / nV,
        surfaceModeFreq: bump(sCnt, String(bp.theme.surfaceMode).toLowerCase()) / nV,
      },
    }).total;
  }
  const rows: Row[] = loaded.map((x) => x.row);

  // A column with zero variance is not a measurement.
  const v1 = rows.map((r) => r.craftV1Full ?? 0);
  const spread = Math.max(...v1) - Math.min(...v1);
  if (rows.length > 2 && spread < 1e-6) {
    throw new Error(`craft-v1 is constant across ${rows.length} domains (${v1[0]}) — refusing to write a broadcast value`);
  }

  const perDomain = rows.map(({ _qa, _bp, ...r }) => ({ ...r, renderDir: path.relative(ROOT, r.renderDir) }));
  const summarize = (xs: Row[]) => ({
    n: xs.length,
    qaPass: xs.filter((r) => r.qaPassed).length,
    antiGoodhartReward: round4(mean(xs.map((r) => r.antiGoodhartReward ?? 0))),
    antiGoodhartDiversityReward: round4(mean(xs.map((r) => r.antiGoodhartDiversityReward ?? 0))),
    craftV1Full: round4(mean(xs.map((r) => r.craftV1Full ?? 0))),
    craftV2SiglipFull: round4(mean(xs.map((r) => r.craftV2SiglipFull ?? 0))),
    craftV2SiglipHero: round4(mean(xs.map((r) => r.craftV2SiglipHero ?? 0))),
  });
  const byLegacy = new Map(legacyRows.map((r) => [r.domain, r]));
  const pair = (key: 'craftV1Full' | 'craftV2SiglipFull' | 'antiGoodhartDiversityReward') => {
    const pairs = rows.filter((r) => byLegacy.has(r.domain)).map((r) => [byLegacy.get(r.domain)![key] ?? 0, r[key] ?? 0] as const);
    return pairedStats(
      pairs.map((p) => p[0]),
      pairs.map((p) => p[1]),
    );
  };

  // Same definitions as `eval_v31_upgrade.ts`: conditional = over rendered (schema-valid) pages,
  // unconditional = over the arm's full N with every non-rendered page counted as 0.
  const nFull = Math.max(rows.length, legacyRows.length);
  const pct = (c: number, d: number): number => Math.round((c / Math.max(1, d)) * 1000) / 10;
  const uncond = (key: 'craftV1Full' | 'craftV2SiglipFull' | 'craftV2SiglipHero' | 'antiGoodhartReward' | 'antiGoodhartDiversityReward'): number =>
    round4(rows.reduce((acc, r) => acc + (r[key] ?? 0), 0) / Math.max(1, nFull));
  const cond = summarize(rows);
  const out = {
    evaluatedAt: new Date().toISOString(),
    arm: tag,
    compiler: 'grammar',
    heroVariants: (JSON.parse(fs.readFileSync(path.join(rows[0]!.renderDir, 'compile-meta.json'), 'utf-8')) as { heroVariants?: string }).heroVariants ?? 'strategy',
    renderDir: path.relative(ROOT, dir),
    legacyReport: path.relative(ROOT, legacyPath),
    n: nFull,
    nRendered: rows.length,
    qaPass: perDomain.filter((r) => r.qaPassed).length,
    qa8of8PassUncondPct: pct(perDomain.filter((r) => r.qaPassed).length, nFull),
    qa8of8PassCondPct: pct(perDomain.filter((r) => r.qaPassed).length, rows.length),
    craftV1Spread: round4(spread),
    conditionalValid: cond,
    unconditional: {
      antiGoodhartReward: uncond('antiGoodhartReward'),
      antiGoodhartDiversityReward: uncond('antiGoodhartDiversityReward'),
      craftV1Full: uncond('craftV1Full'),
      craftV2SiglipFull: uncond('craftV2SiglipFull'),
      craftV2SiglipHero: uncond('craftV2SiglipHero'),
    },
    pairedGrammarMinusLegacy: {
      craftV1Full: pair('craftV1Full'),
      craftV2SiglipFull: pair('craftV2SiglipFull'),
      antiGoodhartDiversityReward: pair('antiGoodhartDiversityReward'),
    },
    perDomain,
  };
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(`[${tag} · grammar · heroVariants=${out.heroVariants}] n=${out.n} rendered=${out.nRendered} qaPass=${out.qaPass} (${out.qa8of8PassUncondPct}%/${out.qa8of8PassCondPct}%) craft-v1 U/C=${out.unconditional.craftV1Full}/${out.conditionalValid.craftV1Full} (spread ${out.craftV1Spread}) siglip U/C=${out.unconditional.craftV2SiglipFull}/${out.conditionalValid.craftV2SiglipFull} AGDiv U/C=${out.unconditional.antiGoodhartDiversityReward}/${out.conditionalValid.antiGoodhartDiversityReward}`);
  console.log(`paired grammar − legacy: ${JSON.stringify(out.pairedGrammarMinusLegacy)}`);
  console.log(`saved -> ${path.relative(ROOT, outPath)}`);
}

main();
