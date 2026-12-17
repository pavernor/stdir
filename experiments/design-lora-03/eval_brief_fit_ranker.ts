#!/usr/bin/env tsx
/**
 * Head-to-head evaluation of the Brief-Fit / Grammar-Fit Ranker against the legacy anti-Goodhart
 * ranker on the PC-B T=0.7 probe samples (`n = 21` unseen held-out briefs, K=4 samples/brief).
 *
 * Strictly zero reference leakage:
 *   - `BriefDesignPrior` is fitted ONLY on the 122 training rows (`data_v31/sft_train.jsonl`).
 *   - Held-out `reference_blueprint` is used ONLY for final read-out comparison, never as an input.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/eval_brief_fit_ranker.ts \
 *     [--pcb results_v31/rank_probe_legacy_pcb.json] \
 *     [--out results_v31/rank_brief_fit_pcb.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJsonObject, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import {
  DEFAULT_BRIEF_FIT_WEIGHTS,
  briefFitComponentValue,
  combineWithinPool,
  deserializeBriefDesignPrior,
  evaluateBriefFit,
  fitBriefDesignPrior,
  type BriefFitBreakdown,
  type SerializedBriefDesignPrior,
} from '../../src/eval/brief-fit.js';
import { blueprintDiversityReport } from '../../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA = path.join(EXP, 'data_v31');
const RESULTS = path.join(EXP, 'results_v31');
const FROZEN_PRIOR = path.join(ROOT, 'models', 'brief-fit-prior-v31.json');

interface HeldoutRow {
  domain: string;
  brief: string;
  reference_blueprint: DesignBlueprint;
}
interface SampleRow {
  domain: string;
  k: number;
  raw_output: string;
  error?: string;
}
interface GreedyRow {
  domain: string;
  raw_output: string;
}
interface PcbRow {
  domain: string;
  id: string;
  font: string;
  fontClass: string;
  hero: string;
  mode: string;
  grammar: string;
  qaPassed: boolean;
  craftV1Full: number;
  siglipFull: number | null;
  agSingle: number | null;
  agDiv: number | null;
  dist: { total: number };
  fontExact: boolean;
  fontClassMatch: boolean;
  heroMatch: boolean;
  modeMatch: boolean;
  grammarMatch: boolean;
}

interface EnrichedRow extends PcbRow {
  bp: DesignBlueprint;
  bf: BriefFitBreakdown;
  scores: Record<string, number | null>;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (x: number): string => `${(100 * x).toFixed(0)}%`;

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

function readJsonl<T>(filePath: string): T[] {
  return fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function parseBp(raw: string): DesignBlueprint | null {
  try {
    const v = validateBlueprint(extractJsonObject(raw));
    return v.ok && v.blueprint ? v.blueprint : null;
  } catch {
    return null;
  }
}

/** When set, no domain is passed anywhere: measures how much the `.shop`/`.dev`/`.app` TLD hint leaks. */
const NO_DOMAIN_HINT = process.argv.includes('--no-domain-hint');
const hintFor = (domain: string): string | undefined => (NO_DOMAIN_HINT ? undefined : domain);

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : def;
}

function topPicks(cands: readonly EnrichedRow[], key: string): EnrichedRow[] {
  let best = -Infinity;
  let out: EnrichedRow[] = [];
  for (const r of cands) {
    const qaBonus = r.qaPassed ? 0 : -1e6;
    const raw = r.scores[key];
    if (raw === null || raw === undefined) continue;
    const s = qaBonus + raw;
    if (s > best + 1e-12) {
      best = s;
      out = [r];
    } else if (Math.abs(s - best) <= 1e-12) {
      out.push(r);
    }
  }
  return out;
}

function main(): void {
  const pcbPath = path.resolve(EXP, arg('--pcb', 'results_v31/rank_probe_legacy_pcb.json'));
  const outPath = path.resolve(EXP, arg('--out', 'results_v31/rank_brief_fit_pcb.json'));

  // 1) Prior, fitted STRICTLY on the 122 training briefs (zero held-out access).
  //    A fresh clone has no `data_v31/sft_train.jsonl`, so fall back to the frozen prior exported by
  //    `export_brief_fit_prior.ts`. Without this fallback every `designFit` probability is uniform
  //    (trainCount = 0) and the script silently reproduces a different ranker than the paper.
  const trainPath = path.join(DATA, 'sft_train.jsonl');
  let prior: ReturnType<typeof fitBriefDesignPrior>;
  let priorSource: string;
  if (fs.existsSync(trainPath)) {
    const trainExamples = readJsonl<{ task: string; domain: string; messages: Array<{ role: string; content: string }> }>(trainPath)
      .filter((r) => r.task === 'brief_to_blueprint')
      .map((r) => ({
        domain: r.domain,
        brief: r.messages[1]!.content,
        blueprint: parseBp(r.messages[2]!.content)!,
      }))
      .filter((e) => Boolean(e.blueprint));
    prior = fitBriefDesignPrior(trainExamples);
    priorSource = `train-jsonl (${trainExamples.length})`;
  } else if (fs.existsSync(FROZEN_PRIOR)) {
    prior = deserializeBriefDesignPrior(JSON.parse(fs.readFileSync(FROZEN_PRIOR, 'utf-8')) as SerializedBriefDesignPrior);
    priorSource = `frozen-json (${prior.rows.length})`;
  } else {
    console.error(`eval_brief_fit_ranker: no prior available (${path.relative(ROOT, trainPath)} and ${path.relative(ROOT, FROZEN_PRIOR)} both missing)`);
    process.exit(1);
  }

  // 2) Load held-out briefs + raw candidate blueprints (T=0.7 samples + T=0 greedy + reference).
  //    The full `heldout_test.jsonl` carries restricted `reference_blueprint` objects; a fresh clone
  //    uses the brief-only release (`export_heldout_briefs.ts`) and the run degrades cleanly to the
  //    metrics that do not need a reference (override-free, Gloock bias, diversity, concordance is
  //    skipped because it is defined against the reference distance).
  const fullHeldout = path.join(DATA, 'heldout_test.jsonl');
  const releasedHeldout = path.join(EXP, 'heldout_briefs_v31.jsonl');
  const hasReferences = fs.existsSync(fullHeldout);
  const heldout: HeldoutRow[] = hasReferences
    ? readJsonl<HeldoutRow>(fullHeldout)
    : readJsonl<{ domain: string; brief: string }>(releasedHeldout).map((r) => ({ ...r, reference_blueprint: null }) as unknown as HeldoutRow);
  const briefByDomain = new Map(heldout.map((h) => [h.domain, h.brief]));
  const bpMap = new Map<string, DesignBlueprint>();
  if (hasReferences) for (const h of heldout) bpMap.set(`${h.domain}::ref`, h.reference_blueprint);
  for (const g of readJsonl<GreedyRow>(path.join(RESULTS, 'eval_v3_dpo_offline_7b.jsonl'))) {
    const bp = parseBp(g.raw_output);
    if (bp) bpMap.set(`${g.domain}::greedy`, bp);
  }
  for (const s of readJsonl<SampleRow>(path.join(RESULTS, 'probe_t07_v31_dpo.jsonl'))) {
    if (s.error) continue;
    const bp = parseBp(s.raw_output);
    if (bp) bpMap.set(`${s.domain}::k${s.k}`, bp);
  }

  // 3) Join with PC-B rank_probe measurements
  const pcb = JSON.parse(fs.readFileSync(pcbPath, 'utf-8')) as { rows: PcbRow[] };
  const byDomain = new Map<string, EnrichedRow[]>();
  for (const row of pcb.rows) {
    const bp = bpMap.get(`${row.domain}::${row.id}`);
    const brief = briefByDomain.get(row.domain);
    if (!bp || !brief) continue;
    const bf = evaluateBriefFit({ brief, blueprint: bp, prior, domain: hintFor(row.domain) });
    const enriched: EnrichedRow = {
      ...row,
      bp,
      bf,
      scores: {
        'anti-Goodhart': row.agSingle,
        grammarFit: briefFitComponentValue(bf, 'grammar'),
        designFit: briefFitComponentValue(bf, 'designFit'),
        'brief-fit (pure)': null,
        'brief-fit + AG': null,
      },
    };
    byDomain.set(row.domain, [...(byDomain.get(row.domain) ?? []), enriched]);
  }

  // Compute within-pool standardized combinations per brief (over the K sampled candidates + greedy pool)
  const pureWeights = { grammar: 1.5, designFit: 1.0, content: 1.0, consistency: 0.5, explicit: 2.0 };
  const briefs = [...byDomain.entries()]
    .map(([domain, rs]) => {
      const ref = rs.find((r) => r.id === 'ref') ?? null;
      const greedy = rs.find((r) => r.id === 'greedy') ?? null;
      const sampled = rs.filter((r) => r.id.startsWith('k'));
      const pool = rs.filter((r) => r.id !== 'ref');

      // Standardize within the K sampled candidates for Best-of-N selection (and over pool for concordance)
      const compOf = (r: EnrichedRow): Record<string, number | null> => ({
        grammar: briefFitComponentValue(r.bf, 'grammar'),
        designFit: briefFitComponentValue(r.bf, 'designFit'),
        content: briefFitComponentValue(r.bf, 'content'),
        consistency: briefFitComponentValue(r.bf, 'consistency'),
        explicit: briefFitComponentValue(r.bf, 'explicit'),
        antiGoodhart: r.agSingle,
      });
      const purePoolScores = combineWithinPool(pool.map(compOf), pureWeights);
      const hybridPoolScores = combineWithinPool(pool.map(compOf), DEFAULT_BRIEF_FIT_WEIGHTS);
      pool.forEach((r, i) => {
        r.scores['brief-fit (pure)'] = purePoolScores[i]!;
        r.scores['brief-fit + AG'] = hybridPoolScores[i]!;
      });
      return { domain, ref, greedy, sampled, pool };
    })
    .filter((b) => b.sampled.length > 0 && (hasReferences ? b.ref !== null : true))
    .sort((a, b) => a.domain.localeCompare(b.domain));

  const RANKERS = ['anti-Goodhart', 'grammarFit', 'designFit', 'brief-fit (pure)', 'brief-fit + AG'] as const;
  const CRITERIA: Record<string, (r: EnrichedRow) => boolean> = {
    'font class': (r) => r.fontClassMatch,
    'resolved grammar': (r) => r.grammarMatch,
    'hero strategy': (r) => r.heroMatch,
    'surface mode': (r) => r.modeMatch,
    'font (exact)': (r) => r.fontExact,
    'no font override': (r) => !r.bf.grammar.overrides.includes('displayFamily'),
  };

  console.log(`\neval_brief_fit_ranker — Prior: ${priorSource} (dims=${JSON.stringify(prior.dims)}); evaluated on ${briefs.length} PC-B held-out briefs; references: ${hasReferences ? "full (restricted)" : "briefs only"}`);
  console.log('\n=== 1. Top-1 Selection Accuracy (share of 21 briefs; ties split) ===');
  const cols = ['greedy', 'random', 'oracle', ...RANKERS];
  console.log(`${'criterion'.padEnd(20)}${cols.map((c) => c.padEnd(18)).join('')}`);

  const selectionSummary: Record<string, Record<string, number>> = {};
  for (const [cname, crit] of Object.entries(CRITERIA)) {
    selectionSummary[cname] = {};
    const vals: Record<string, number> = {
      greedy: mean(briefs.filter((b) => b.greedy).map((b) => (crit(b.greedy!) ? 1 : 0))),
      random: mean(briefs.map((b) => mean(b.sampled.map((r) => (crit(r) ? 1 : 0))))),
      oracle: mean(briefs.map((b) => (b.sampled.some(crit) ? 1 : 0))),
    };
    for (const rk of RANKERS) {
      vals[rk] = mean(
        briefs.map((b) => {
          const picks = topPicks(b.sampled, rk);
          return mean(picks.map((r) => (crit(r) ? 1 : 0)));
        }),
      );
    }
    selectionSummary[cname] = Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, Number(v.toFixed(4))]));
    console.log(`${cname.padEnd(20)}${cols.map((c) => pct(vals[c]!).padEnd(18)).join('')}`);
  }

  // 2) Gloock bias, Gloock pick count, override count, concordance, and blueprint diversity of selected set!
  console.log('\n=== 2. Ranker Health: Gloock Bias, Overrides, Concordance & Selected Blueprint Diversity ===');
  const isGloock = (r: EnrichedRow): boolean => r.font.toLowerCase() === 'gloock';
  const health: Record<string, Record<string, number | string>> = {};

  // Baseline rows: reference & greedy
  const withRef = briefs.filter((b) => b.ref !== null);
  if (withRef.length > 0) {
    const refDiv = blueprintDiversityReport(withRef.map((b) => ({ domain: b.domain, blueprint: b.ref!.bp })));
    health['reference'] = {
      gloockPicks: `${withRef.filter((b) => isGloock(b.ref!)).length}/${withRef.length}`,
      meanOverrides: Number(mean(withRef.map((b) => b.ref!.bf.grammar.overrides.length)).toFixed(2)),
      bpMeanDist: refDiv.meanPairwiseDistance,
      bpTwins: `${refDiv.twinPairCount}/${refDiv.pairs}`,
      effFonts: refDiv.dimensions.displayFont.effectiveCount,
    };
  }
  const greedyDiv = blueprintDiversityReport(briefs.filter((b) => b.greedy).map((b) => ({ domain: b.domain, blueprint: b.greedy!.bp })));
  health['greedy (T=0)'] = {
    gloockPicks: `${briefs.filter((b) => b.greedy && isGloock(b.greedy)).length}/${briefs.filter((b) => b.greedy).length}`,
    meanOverrides: Number(mean(briefs.filter((b) => b.greedy).map((b) => b.greedy!.bf.grammar.overrides.length)).toFixed(2)),
    bpMeanDist: greedyDiv.meanPairwiseDistance,
    bpTwins: `${greedyDiv.twinPairCount}/${greedyDiv.pairs}`,
    effFonts: greedyDiv.dimensions.displayFont.effectiveCount,
  };

  for (const rk of RANKERS) {
    // Within-brief Gloock bias
    const deltas: number[] = [];
    for (const b of briefs) {
      const g = b.pool.filter(isGloock).map((r) => r.scores[rk]).filter((x): x is number => x !== null && x !== undefined);
      const o = b.pool.filter((r) => !isGloock(r)).map((r) => r.scores[rk]).filter((x): x is number => x !== null && x !== undefined);
      if (g.length && o.length) deltas.push(mean(g) - mean(o));
    }
    const pos = deltas.filter((d) => d > 1e-9).length;
    const neg = deltas.filter((d) => d < -1e-9).length;

    // Concordance with blueprintDistance(candidate, reference)
    let conc = 0;
    let pairs = 0;
    for (const b of briefs) {
      for (let i = 0; i < b.pool.length; i++) {
        for (let j = i + 1; j < b.pool.length; j++) {
          const si = b.pool[i]!.scores[rk];
          const sj = b.pool[j]!.scores[rk];
          if (si === null || sj === null || si === undefined || sj === undefined || Math.abs(si - sj) < 1e-12) continue;
          const dd = b.pool[i]!.dist.total - b.pool[j]!.dist.total;
          if (Math.abs(dd) < 1e-12) continue;
          pairs++;
          if ((si - sj) * dd < 0) conc++;
        }
      }
    }

    // Selected set (first top pick per brief for blueprint diversity; expected Gloock share across ties)
    const expGloock = briefs.reduce((s, b) => {
      const picks = topPicks(b.sampled, rk);
      return s + mean(picks.map((r) => (isGloock(r) ? 1 : 0)));
    }, 0);
    const chosen = briefs.map((b) => ({ domain: b.domain, row: topPicks(b.sampled, rk)[0]! }));
    const div = blueprintDiversityReport(chosen.map((c) => ({ domain: c.domain, blueprint: c.row.bp })));
    const meanOv = mean(briefs.map((b) => mean(topPicks(b.sampled, rk).map((r) => r.bf.grammar.overrides.length))));

    health[rk] = {
      gloockBiasDelta: Number(mean(deltas).toFixed(3)),
      gloockBiasPosNeg: `${pos}/${neg} (p=${signP(pos, neg).toFixed(3)})`,
      gloockPicks: `${expGloock.toFixed(1)}/${briefs.length}`,
      meanOverrides: Number(meanOv.toFixed(2)),
      concordance: `${(100 * (pairs ? conc / pairs : 0)).toFixed(1)}% (${pairs}p)`,
      bpMeanDist: div.meanPairwiseDistance,
      bpTwins: `${div.twinPairCount}/${div.pairs}`,
      effFonts: div.dimensions.displayFont.effectiveCount,
    };
  }
  console.table(health);

  // 3) Spot check on the 6 audited showcase domains
  const auditDomains = ['supabase.com', 'reapi.ai', 'wearecollins.com', 'nightkidz.shop', 'vercel.com', 'mimosaagency.com'];
  console.log('\n=== 3. Per-Domain Top Pick Comparison (Audited Domains) ===');
  const perDomain: Record<string, Record<string, string>> = {};
  for (const b of briefs) {
    const fmtRow = (r: EnrichedRow | null): string => (r ? `${r.font} [${r.mode}/${r.grammar}] (ov=${r.bf.grammar.overrides.length})` : '—');
    perDomain[b.domain] = {
      ref: fmtRow(b.ref),
      greedy: fmtRow(b.greedy),
      'anti-Goodhart': fmtRow(topPicks(b.sampled, 'anti-Goodhart')[0] ?? null),
      'brief-fit + AG': fmtRow(topPicks(b.sampled, 'brief-fit + AG')[0] ?? null),
    };
    if (auditDomains.includes(b.domain)) {
      console.log(`  ${b.domain.padEnd(18)} | greedy: ${perDomain[b.domain]!.greedy.padEnd(46)} | AG: ${perDomain[b.domain]!['anti-Goodhart'].padEnd(46)} | BF+AG: ${perDomain[b.domain]!['brief-fit + AG']}`);
    }
  }

  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        evaluatedAt: new Date().toISOString(),
        sourcePcb: path.relative(EXP, pcbPath),
        trainExamples: trainExamples.length,
        priorDims: prior.dims,
        weights: DEFAULT_BRIEF_FIT_WEIGHTS,
        nBriefs: briefs.length,
        selectionSummary,
        health,
        perDomain,
      },
      null,
      2,
    ),
  );
  console.log(`\nSaved Brief-Fit ranker benchmark -> ${path.relative(ROOT, outPath)}`);
}

main();
