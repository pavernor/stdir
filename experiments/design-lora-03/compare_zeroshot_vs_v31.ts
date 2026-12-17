#!/usr/bin/env tsx
/**
 * Paired test: zero-shot hosted proposer vs the paper's frozen `v3.1` 7B arm, same protocol.
 *
 * Review item R1 asked the decisive question the paper never answered: does the QLoRA + DPO stack
 * buy anything over a proposer that was never trained on design-intent data, once both run through
 * the same Grammar Compiler and Brief-Fit ranker? This script answers it with a paired exact test on
 * the only quantity both arms share without rendering: the number of compiler overrides per page
 * (`grammarFit`), which is what `--no font override` in Table 6 counts.
 *
 * Overrides are a discrete, deterministic function of (blueprint, domain) — no rasterizer, no OS,
 * no verifier — so this comparison is not confounded by the continuous-score drift the paper
 * documents elsewhere.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/compare_zeroshot_vs_v31.ts \
 *     --arm results_v31/zeroshot_glm45flash \
 *     --eval results_v31/zeroshot_glm45flash_eval.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJsonObject, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import { grammarFit } from '../../src/eval/brief-fit.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const RESULTS = path.join(EXP, 'results_v31');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

function readJsonl<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function parseBp(raw: string): DesignBlueprint | null {
  if (!raw) return null;
  try {
    const v = validateBlueprint(extractJsonObject(raw));
    return v.ok && v.blueprint ? v.blueprint : null;
  } catch {
    return null;
  }
}

/** Two-sided exact binomial sign test over discordant pairs. */
function signP(pos: number, neg: number): number {
  const n = pos + neg;
  if (n === 0) return 1;
  let cdf = 0;
  let c = 1;
  for (let i = 0; i <= Math.min(pos, neg); i++) {
    if (i > 0) c = (c * (n - i + 1)) / i;
    cdf += c;
  }
  return Math.min(1, (2 * cdf) / 2 ** n);
}

interface ArmPage {
  domain: string;
  overrides: number;
  fontOverride: boolean;
}

function loadArm(dir: string): Map<string, ArmPage> {
  const out = new Map<string, ArmPage>();
  for (const row of readJsonl<{ domain: string; raw_output: string }>(path.join(dir, 'greedy.jsonl'))) {
    const bp = parseBp(row.raw_output);
    if (!bp) continue;
    const ov = grammarFit(bp, { domain: row.domain }).overrides;
    out.set(row.domain, { domain: row.domain, overrides: ov.length, fontOverride: ov.includes('displayFamily') });
  }
  return out;
}

function main(): void {
  const armDir = path.resolve(ROOT, arg('--arm', 'experiments/design-lora-03/results_v31/zeroshot_glm45flash'));
  const zero = loadArm(armDir);

  // v3.1 arm: the greedy T=0 candidates the paper ranks. `rank_probe_legacy_pcb.json` keeps only
  // scalars, so the raw greedy outputs are read from eval_v3_dpo_offline_7b.jsonl (same candidates).
  const v31 = new Map<string, ArmPage>();
  for (const row of readJsonl<{ domain: string; raw_output: string; sample_idx?: number }>(
    path.join(RESULTS, 'eval_v3_dpo_offline_7b.jsonl'),
  )) {
    const bp = parseBp(row.raw_output);
    if (!bp) continue;
    const ov31 = grammarFit(bp, { domain: row.domain }).overrides;
    v31.set(row.domain, { domain: row.domain, overrides: ov31.length, fontOverride: ov31.includes('displayFamily') });
  }

  const zeroFontOverride = new Map([...zero.values()].map((p) => [p.domain, p.fontOverride]));
  const v31FontOverride = new Map([...v31.values()].map((p) => [p.domain, p.fontOverride]));
  const domains = [...zero.keys()].filter((d) => v31.has(d)).sort();
  let zWin = 0;
  let vWin = 0;
  let tie = 0;
  const rows: Array<{ domain: string; zero: number; v31: number; delta: number }> = [];
  for (const d of domains) {
    const z = zero.get(d)!.overrides;
    const v = v31.get(d)!.overrides;
    if (z < v) zWin++;
    else if (z > v) vWin++;
    else tie++;
    rows.push({ domain: d, zero: z, v31: v, delta: z - v });
  }
  const meanZ = rows.reduce((s, r) => s + r.zero, 0) / Math.max(1, rows.length);
  const meanV = rows.reduce((s, r) => s + r.v31, 0) / Math.max(1, rows.length);
  const overrideFreeZ = rows.filter((r) => r.zero === 0).length;
  const overrideFreeV = rows.filter((r) => r.v31 === 0).length;

  const out = {
    evaluatedAt: new Date().toISOString(),
    arm: path.relative(ROOT, armDir),
    comparedAgainst: 'results_v31/eval_v3_dpo_offline_7b.jsonl (v3.1 greedy T=0)',
    n: rows.length,
    metric: 'compiler overrides per page (grammarFit; discrete, OS-invariant)',
    // Two distinct definitions, never mixed:
    //   zeroOverridePct      -> overrides.length === 0        (font + CTA + accent all clean)
    //   fontOverrideFreePct  -> no 'displayFamily' override   (the column Tabel 6 calls "No Ov.")
    zeroShot: {
      meanOverrides: Number(meanZ.toFixed(3)),
      zeroOverridePct: Number(((100 * overrideFreeZ) / rows.length).toFixed(1)),
      fontOverrideFreePct: Number(((100 * rows.filter((r) => !zeroFontOverride.get(r.domain)).length) / rows.length).toFixed(1)),
    },
    v31: {
      meanOverrides: Number(meanV.toFixed(3)),
      zeroOverridePct: Number(((100 * overrideFreeV) / rows.length).toFixed(1)),
      fontOverrideFreePct: Number(((100 * rows.filter((r) => !v31FontOverride.get(r.domain)).length) / rows.length).toFixed(1)),
    },
    paired: { zeroShotFewer: zWin, v31Fewer: vWin, ties: tie, signP: Number(signP(zWin, vWin).toExponential(3)) },
    perDomain: rows,
  };
  const outPath = path.join(RESULTS, `${path.basename(armDir)}_vs_v31_overrides.json`);
  fs.writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`, 'utf-8');

  console.log(`\n[zero-shot vs v3.1] ${out.arm}  N=${rows.length} (paired, greedy T=0)`);
  console.log(`  mean overrides/page : zero-shot ${out.zeroShot.meanOverrides}   v3.1 ${out.v31.meanOverrides}`);
  console.log(`  zero-override pages : zero-shot ${out.zeroShot.zeroOverridePct}%   v3.1 ${out.v31.zeroOverridePct}% (font+CTA+accent)`);
  console.log(`  font-override-free  : zero-shot ${out.zeroShot.fontOverrideFreePct}%   v3.1 ${out.v31.fontOverrideFreePct}% (display font only)`);
  console.log(`  paired sign test    : zero-shot fewer ${zWin}, v3.1 fewer ${vWin}, ties ${tie}, p = ${out.paired.signP}`);
  console.log(`  saved -> ${path.relative(ROOT, outPath)}`);
}

main();
