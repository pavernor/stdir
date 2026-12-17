#!/usr/bin/env tsx
/**
 * Score a zero-training proposer arm with the *paper's own* Table 6 protocol, on CPU, no GPU, no
 * render: schema validity, grammar-compiler override count, exact/class font match, and
 * blueprint-space diversity (bpDist / twins / effFonts) for greedy, random, and Brief-Fit selectors.
 *
 * Companion to `zero_shot_baseline.py` (review item R1: the paper claimed frontier transferability
 * without ever running a frontier or untrained arm). This evaluator answers the actual question —
 * "does the QLoRA + DPO stack buy anything over a zero-shot proposer through the same compiler and
 * ranker?" — for any arm whose candidates follow the same K=4/T=0.7 + 1 greedy shape.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/eval_zero_shot_baseline.ts \
 *     --arm experiments/design-lora-03/results_v31/zeroshot_glm45flash \
 *     --out experiments/design-lora-03/results_v31/zeroshot_glm45flash_eval.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJsonObject, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import { resolveDesignGrammar, resolveGrammarDesign } from '../../src/compiler/design-grammar.js';
import {
  DEFAULT_BRIEF_FIT_WEIGHTS,
  briefFitComponentValue,
  combineWithinPool,
  evaluateBriefFit,
  fitBriefDesignPrior,
  grammarFit,
  type BriefFitBreakdown,
} from '../../src/eval/brief-fit.js';
import { blueprintDistance, blueprintDiversityReport, fontClass } from '../../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA = path.join(EXP, 'data_v31');

interface Candidate {
  domain: string;
  kind: 'greedy' | 'sample';
  k: number;
  raw: string;
  bp: DesignBlueprint | null;
  /** Grammar-compiler resolution for this candidate (what the renderer would actually use). */
  resolved: ReturnType<typeof resolveDesignGrammar> | null;
  design: ReturnType<typeof resolveGrammarDesign> | null;
  overrides: string[];
  fontExact: boolean;
  fontClassMatch: boolean;
  surfaceMode: string;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pctStr = (x: number): string => `${(100 * x).toFixed(1)}%`;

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

/** Two-sided exact binomial sign test. */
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

async function main(): Promise<void> {
  const armDir = path.resolve(ROOT, arg('--arm', 'experiments/design-lora-03/results_v31/zeroshot_glm45flash'));
  const outPath = path.resolve(ROOT, arg('--out', `${armDir}_eval.json`.replace(ROOT + '/', '')));
  const refArmPath = path.resolve(EXP, arg('--reference-train', 'data_v31/sft_train.jsonl'));

  // 1) Prior: frozen JSON first (fresh-clone safe), then the restricted training JSONL.
  const trainRows = readJsonl<{ task: string; domain: string; messages: Array<{ role: string; content: string }> }>(refArmPath)
    .filter((r) => r.task === 'brief_to_blueprint')
    .map((r) => ({ domain: r.domain, brief: r.messages[1]!.content, blueprint: parseBp(r.messages[2]!.content)! }))
    .filter((e) => Boolean(e.blueprint));
  const frozenPath = path.join(ROOT, 'models', 'brief-fit-prior-v31.json');
  let prior;
  let priorSource: string;
  if (trainRows.length > 0) {
    prior = fitBriefDesignPrior(trainRows);
    priorSource = `train-jsonl (${trainRows.length})`;
  } else if (fs.existsSync(frozenPath)) {
    const { deserializeBriefDesignPrior } = await import('../../src/eval/brief-fit.js');
    const frozen = JSON.parse(fs.readFileSync(frozenPath, 'utf-8'));
    prior = deserializeBriefDesignPrior(frozen);
    priorSource = `frozen-json (${prior.rows.length})`;
  } else {
    prior = fitBriefDesignPrior([]);
    priorSource = 'empty';
  }

  const heldout = readJsonl<{ domain: string; brief: string; reference_blueprint: DesignBlueprint }>(
    path.join(DATA, 'heldout_test.jsonl'),
  );
  const briefByDomain = new Map(heldout.map((h) => [h.domain, h.brief]));
  const refByDomain = new Map(heldout.map((h) => [h.domain, h.reference_blueprint]));

  // 2) Load arm candidates and resolve each exactly as the compiler would.
  const rawCandidates: Array<{ domain: string; kind: 'greedy' | 'sample'; k: number; raw: string }> = [
    ...readJsonl<{ domain: string; raw_output: string }>(path.join(armDir, 'greedy.jsonl')).map((r) => ({
      domain: r.domain,
      kind: 'greedy' as const,
      k: 0,
      raw: r.raw_output,
    })),
    ...readJsonl<{ domain: string; k: number; raw_output: string; error?: string }>(path.join(armDir, 'samples.jsonl'))
      .filter((r) => !r.error && r.raw_output)
      .map((r) => ({ domain: r.domain, kind: 'sample' as const, k: r.k, raw: r.raw_output })),
  ];

  const candidates: Candidate[] = rawCandidates.map((r) => {
    const bp = parseBp(r.raw);
    if (!bp) {
      return { ...r, bp: null, resolved: null, design: null, overrides: [], fontExact: false, fontClassMatch: false, surfaceMode: '' };
    }
    const resolved = resolveDesignGrammar(bp, { domain: r.domain });
    const design = resolveGrammarDesign(bp, resolved, { contextualFallbacks: true });
    const gfit = grammarFit(bp, { domain: r.domain });
    const ref = refByDomain.get(r.domain);
    return {
      ...r,
      bp,
      resolved,
      design,
      overrides: gfit.overrides,
      fontExact: Boolean(ref && bp.theme.typography.displayFamily === ref.theme.typography.displayFamily),
      fontClassMatch: Boolean(ref && fontClass(bp.theme.typography.displayFamily) === fontClass(ref.theme.typography.displayFamily)),
      surfaceMode: String(bp.theme.surfaceMode ?? ''),
    };
  });

  const domains = [...new Set(candidates.map((c) => c.domain))].sort();
  const byDomain = new Map(domains.map((d) => [d, candidates.filter((c) => c.domain === d)]));

  // 3) Selectors: greedy, random expectation, brief-fit (pure), brief-fit + AG (AG term absent here).
  const enriched = domains.map((domain) => {
    const pool = byDomain.get(domain)!.filter((c) => c.bp) as Array<Candidate & { bp: DesignBlueprint; bf: BriefFitBreakdown; scores: Record<string, number> }>;
    const brief = briefByDomain.get(domain) ?? '';
    const withFit = pool.map((c) => ({
      ...c,
      bf: evaluateBriefFit({ brief, blueprint: c.bp, prior, domain }),
    }));
    const compOf = (c: (typeof withFit)[number]): Record<string, number | null> => ({
      grammar: briefFitComponentValue(c.bf, 'grammar'),
      designFit: briefFitComponentValue(c.bf, 'designFit'),
      content: briefFitComponentValue(c.bf, 'content'),
      consistency: briefFitComponentValue(c.bf, 'consistency'),
      explicit: briefFitComponentValue(c.bf, 'explicit'),
    });
    const pure = combineWithinPool(withFit.map(compOf), { grammar: 1.5, designFit: 1.0, content: 1.0, consistency: 0.5, explicit: 2.0 });
    const hybrid = combineWithinPool(withFit.map(compOf), DEFAULT_BRIEF_FIT_WEIGHTS);
    withFit.forEach((c, i) => {
      c.scores = { 'brief-fit (pure)': pure[i]!, 'brief-fit + AG': hybrid[i]! };
    });
    return { domain, pool: withFit, greedy: withFit.find((c) => c.kind === 'greedy') ?? null };
  });

  const sampledPool = enriched.flatMap((e) => e.pool.filter((c) => c.kind === 'sample'));

  function pick(e: (typeof enriched)[number], key: string) {
    const pool = e.pool.filter((c) => c.kind === 'sample');
    let best = -Infinity;
    let out: typeof pool = [];
    for (const c of pool) {
      const s = c.scores[key] ?? -Infinity;
      if (s > best + 1e-12) {
        best = s;
        out = [c];
      } else if (Math.abs(s - best) <= 1e-12) out.push(c);
    }
    return out;
  }

  const criteria: Record<string, (c: Candidate) => boolean> = {
    'schema valid': (c) => Boolean(c.bp),
    'font (exact)': (c) => c.fontExact,
    'font class': (c) => c.fontClassMatch,
    'no font override': (c) => !c.overrides.includes('displayFamily'),
    'no override (any)': (c) => c.overrides.length === 0,
  };

  const summary: Record<string, unknown> = {};
  for (const [name, crit] of Object.entries(criteria)) {
    const row: Record<string, number | string> = {
      greedy: mean(enriched.filter((e) => e.greedy).map((e) => (crit(e.greedy!) ? 1 : 0))),
      random: mean(enriched.map((e) => mean(e.pool.filter((c) => c.kind === 'sample').map((c) => (crit(c) ? 1 : 0))))),
      oracle: mean(enriched.map((e) => (e.pool.some((c) => c.kind === 'sample' && crit(c)) ? 1 : 0))),
    };
    for (const key of ['brief-fit (pure)', 'brief-fit + AG']) {
      row[key] = mean(enriched.map((e) => mean(pick(e, key).map((c) => (crit(c) ? 1 : 0)))));
    }
    summary[name] = row;
  }

  // 4) Diversity of the selected set per selector (the paper's bpDist / twins / effFonts).
  const health: Record<string, unknown> = {};
  const refSet = domains.map((d) => ({ domain: d, blueprint: refByDomain.get(d)! })).filter((r) => Boolean(r.blueprint));
  const refDiv = blueprintDiversityReport(refSet);
  health.reference = {
    bpMeanDist: refDiv.meanPairwiseDistance,
    bpTwins: `${refDiv.twinPairCount}/${refDiv.pairs}`,
    effFonts: refDiv.dimensions.displayFont.effectiveCount,
    meanOverrides: Number(mean(refSet.map((r) => grammarFit(r.blueprint, { domain: r.domain }).overrides.length)).toFixed(2)),
  };
  const greedySet = enriched.filter((e) => e.greedy).map((e) => ({ domain: e.domain, blueprint: e.greedy!.bp }));
  const greedyDiv = blueprintDiversityReport(greedySet);
  health.greedy = {
    bpMeanDist: greedyDiv.meanPairwiseDistance,
    bpTwins: `${greedyDiv.twinPairCount}/${greedyDiv.pairs}`,
    effFonts: greedyDiv.dimensions.displayFont.effectiveCount,
    meanOverrides: Number(mean(enriched.filter((e) => e.greedy).map((e) => e.greedy!.overrides.length)).toFixed(2)),
  };
  for (const key of ['brief-fit (pure)', 'brief-fit + AG']) {
    const chosen = enriched.map((e) => ({ domain: e.domain, pick: pick(e, key)[0]! })).filter((c) => c.pick);
    const div = blueprintDiversityReport(chosen.map((c) => ({ domain: c.domain, blueprint: c.pick.bp })));
    health[key] = {
      bpMeanDist: div.meanPairwiseDistance,
      bpTwins: `${div.twinPairCount}/${div.pairs}`,
      effFonts: div.dimensions.displayFont.effectiveCount,
      meanOverrides: Number(mean(chosen.map((c) => c.pick.overrides.length)).toFixed(2)),
    };
  }

  // 5) Mean blueprint distance to the held-out reference (quality-of-fit proxy the paper also uses).
  const distToRef = [
    ...enriched.filter((e) => e.greedy).map((e) => blueprintDistance(e.greedy!.bp, refByDomain.get(e.domain)!).total),
  ];

  const meta = fs.existsSync(path.join(armDir, 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(armDir, 'meta.json'), 'utf-8')) : {};
  const out = {
    evaluatedAt: new Date().toISOString(),
    arm: path.relative(ROOT, armDir),
    armMeta: meta,
    priorSource,
    nDomains: domains.length,
    nGreedyResolved: enriched.filter((e) => e.greedy).length,
    nSamplesResolved: sampledPool.length,
    nSamplesTotal: rawCandidates.filter((c) => c.kind === 'sample').length,
    greedyMeanDistToRef: Number(mean(distToRef).toFixed(4)),
    selectionSummary: summary,
    health,
    provider: { fonts: [...new Set(sampledPool.map((c) => c.bp.theme.typography.displayFamily))].sort() },
  };
  fs.writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`, 'utf-8');

  console.log(`\n[zero-shot eval] arm=${path.relative(ROOT, armDir)}  prior=${priorSource}  briefs=${domains.length}`);
  console.log(`  resolved: greedy ${out.nGreedyResolved}/${domains.length}, samples ${out.nSamplesResolved}`);
  console.log('\n=== Selection accuracy ===');
  for (const [name, row] of Object.entries(summary as Record<string, Record<string, number>>)) {
    console.log(
      `  ${name.padEnd(20)} greedy ${pctStr(row.greedy ?? 0).padStart(6)}  random ${pctStr(row.random ?? 0).padStart(6)}  ` +
        `brief-fit ${pctStr(row['brief-fit (pure)'] ?? 0).padStart(6)}  oracle ${pctStr(row.oracle ?? 0).padStart(6)}`,
    );
  }
  console.log('\n=== Selected-set diversity ===');
  for (const [name, row] of Object.entries(health as Record<string, Record<string, number | string>>)) {
    console.log(
      `  ${name.padEnd(18)} bpDist ${String(row.bpMeanDist).padStart(6)}  twins ${String(row.bpTwins).padStart(8)}  ` +
        `effFonts ${String(row.effFonts).padStart(5)}  meanOv ${row.meanOverrides}`,
    );
  }
  console.log(`\nSaved -> ${path.relative(ROOT, outPath)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
