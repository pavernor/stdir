#!/usr/bin/env tsx
/**
 * Ranker test for Tahap B's "sampled Best-of-N" — no GPU needed: it re-uses the T=0.7 probe samples.
 *
 * probe_temperature.ts showed that sampling at T=0.7 recovers 9 display fonts where greedy has 4, but
 * Gloock is still the most likely sample (36%). Best-of-N therefore only helps if a ranker can pick the
 * candidate that fits the brief. This script measures whether the CURRENT reward can:
 *
 *   - candidates: the K=4 sampled blueprints per held-out brief (`probe_t07_v31_dpo.jsonl`), next to the
 *     greedy blueprint (baseline) and the dataset's `reference_blueprint` (anchor, never ranked);
 *   - measurement: identical to `eval_v31_upgrade.ts` — render (legacy renderer, or `--grammar`), probe,
 *     craft-v1, 8-gate QA, SigLIP (full + hero), `computeAntiGoodhartReward()` with and without the
 *     batch-diversity context;
 *   - ground truth: the held-out `reference_blueprint` (never trained on) — exact font, font class, hero
 *     strategy, surface mode, resolved grammar, and `blueprintDistance()` to the reference;
 *   - read-out: per ranker, the share of briefs whose top pick matches the reference, against greedy, a
 *     random sample and the oracle ceiling; the within-brief Gloock bias of each score (brief held fixed,
 *     Gloock vs non-Gloock candidates); and how often a score orders two candidates of the same brief the
 *     same way as the reference fit (50% = no signal).
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/rank_probe.ts [--grammar] [--limit N] [--resume]
 *
 * `--limit N` is the mini end-to-end configuration required before a long run (AUTOMATION-RULES rule 3):
 * it writes *_mini files and never touches the full run's. `--resume` reuses the per-candidate checkpoint
 * of raw measurements (probe + QA) and only re-runs SigLIP, the rewards and the summary.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import {
  compileBlueprintToStdir,
  extractJsonObject,
  inspectCompile,
  validateBlueprint,
  type DesignBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { runBlueprintQa, type BlueprintQaReport } from '../../src/compiler/blueprint-qa.js';
import { resolveDesignGrammar } from '../../src/compiler/design-grammar.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';
import { computeAntiGoodhartReward, type DesignRewardBreakdown } from '../../src/eval/design-reward.js';
import { blueprintDistance, fontClass, type BlueprintDistance, type FontClass } from '../../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA = path.join(EXP, 'data_v31');
const RESULTS = path.join(EXP, 'results_v31');

const USE_GRAMMAR = process.argv.includes('--grammar');
const RESUME = process.argv.includes('--resume');
const COMPILER_TAG = USE_GRAMMAR ? 'grammar' : 'legacy';
const LIMIT_IDX = process.argv.indexOf('--limit');
const LIMIT = LIMIT_IDX >= 0 ? Math.max(1, Number(process.argv[LIMIT_IDX + 1] ?? 0)) : 0;
const RUN_SUFFIX = LIMIT ? '_mini' : '';
const CKPT = path.join(RESULTS, `_ckpt_rank_${COMPILER_TAG}${RUN_SUFFIX}.jsonl`);
const RENDER_DIR = path.join(EXP, 'rendered', USE_GRAMMAR ? 'rank_probe_grammar' : 'rank_probe');
const RENDER_DIR_RUN = LIMIT ? `${RENDER_DIR}_mini` : RENDER_DIR;
const OUT = path.join(RESULTS, `rank_probe_${COMPILER_TAG}${RUN_SUFFIX}.json`);

interface HeldoutRow {
  domain: string;
  reference_blueprint: DesignBlueprint;
}
interface GenRow {
  domain: string;
  raw_output: string;
}
interface SampleRow {
  domain: string;
  k: number;
  raw_output: string;
  error?: string;
}

/** Raw measurement of one candidate; checkpointed before SigLIP and the rewards (those are re-derived). */
interface Measured {
  domain: string;
  /** `ref` (the reference blueprint), `greedy`, or `k0`..`k3` (the T=0.7 sample index). */
  id: string;
  bp: DesignBlueprint;
  qa: BlueprintQaReport;
  craftV1Full: number;
  rendered: { renderer: string; grammar: string; displayFamily: string; typographySource: string };
}

interface Row {
  domain: string;
  id: string;
  font: string;
  fontClass: FontClass;
  hero: string;
  mode: string;
  grammar: string;
  renderedFont: string;
  qaPassed: boolean;
  qaFailedChecks: string[];
  craftV1Full: number;
  siglipFull: number | null;
  siglipHero: number | null;
  agSingle: number | null;
  agDiv: number | null;
  agComponents: DesignRewardBreakdown['components'] | null;
  /** Distance to the brief's reference blueprint (0 = design twins). */
  dist: BlueprintDistance;
  fontExact: boolean;
  fontClassMatch: boolean;
  heroMatch: boolean;
  modeMatch: boolean;
  grammarMatch: boolean;
}

interface Brief {
  domain: string;
  /** The model's outputs for this brief: greedy + the valid samples. */
  pool: Row[];
  /** What Best-of-N may choose from. */
  sampled: Row[];
  greedy: Row | null;
}

function readJsonl<T>(filePath: string): T[] {
  return fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

/** The checkpoint is appended to after every page, so a reboot can leave a truncated last line behind. */
function readCheckpoint(file: string): { rows: Measured[]; complete: boolean } {
  if (!fs.existsSync(file)) return { rows: [], complete: true };
  const text = fs.readFileSync(file, 'utf-8');
  const rows: Measured[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as Measured);
    } catch {
      console.error(`[rank] ignoring a truncated line in ${path.basename(file)}`);
    }
  }
  return { rows, complete: text.endsWith('\n') };
}

function parse(raw: string): DesignBlueprint | null {
  try {
    const v = validateBlueprint(extractJsonObject(raw));
    return v.ok && v.blueprint ? v.blueprint : null;
  } catch {
    return null;
  }
}

function findCraftPython(): string {
  const candidates = [process.env.CRAFT_PYTHON, path.join(os.homedir(), '.cache', 'opencode-craft-venv', 'bin', 'python3')].filter(Boolean) as string[];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return 'python3';
}

function runVisualScorer(dirs: string[], recipe: string): Map<string, number> {
  if (dirs.length === 0) return new Map();
  const out = execFileSync(
    findCraftPython(),
    [path.join(ROOT, 'scripts', 'score-craft-visual.py'), '--json', '--recipe', recipe, ...dirs],
    { env: { ...process.env, HF_HUB_OFFLINE: '1' }, maxBuffer: 80 * 1024 * 1024, encoding: 'utf-8' },
  );
  const map = new Map<string, number>();
  for (const row of JSON.parse(out) as Array<{ target: string; score: number }>) {
    // The scorer reports the trace file it read; index the score by that path AND by the page directory.
    const abs = path.resolve(row.target);
    map.set(abs, row.score);
    if (abs.endsWith('trace.json')) map.set(path.dirname(abs), row.score);
  }
  return map;
}

const renderDirOf = (domain: string, id: string): string => path.resolve(RENDER_DIR_RUN, id, domain.replace(/[^a-z0-9.-]/gi, '_'));

/** The same measurement as `eval_v31_upgrade.ts`, so the scores are comparable with the published tables. */
async function measure(page: Page, browser: Browser, domain: string, id: string, bp: DesignBlueprint): Promise<Measured> {
  const outDir = renderDirOf(domain, id);
  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, 'index.html');
  fs.writeFileSync(path.join(outDir, 'blueprint.json'), JSON.stringify(bp, null, 2));
  fs.writeFileSync(path.join(outDir, 'stdir.json'), JSON.stringify(compileBlueprintToStdir(bp), null, 2));
  const compiled = inspectCompile(bp, { grammar: USE_GRAMMAR ? 'auto' : 'legacy', domain });
  fs.writeFileSync(htmlPath, compiled.html, 'utf-8');
  const rendered = {
    renderer: compiled.renderer,
    grammar: compiled.renderer === 'grammar' ? compiled.design.grammar : 'legacy',
    displayFamily: compiled.design.displayFamily,
    typographySource: compiled.design.typographySource,
  };
  fs.writeFileSync(path.join(outDir, 'compile-meta.json'), JSON.stringify({ domain, compiledWith: compiled.renderer, ...rendered }, null, 2));
  const trace = await probeCompiledHtmlPage(page, htmlPath, outDir, { url: `https://${domain}`, slug: domain });
  const craftV1Full = scoreCraftFromTrace(trace, { profile: 'full' }).score;
  const qa = await runBlueprintQa(browser, htmlPath, outDir);
  return { domain, id, bp, qa, craftV1Full, rendered };
}

// ---- statistics -------------------------------------------------------------------------------
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (x: number): string => `${(100 * x).toFixed(0)}%`;
const fmt = (x: number | null | undefined): string => (x === null || x === undefined ? '—' : x.toFixed(3));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261204);
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;

/** Two-sided binomial sign test. */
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

/** 95% percentile interval of `stat` over bootstrap resamples of the briefs (deterministic PRNG). */
function bootstrap(briefs: readonly Brief[], stat: (bs: Brief[]) => number | null): [number, number] | null {
  const xs: number[] = [];
  for (let d = 0; d < 10000; d++) {
    const v = stat(Array.from({ length: briefs.length }, () => pick(briefs)));
    if (v !== null && Number.isFinite(v)) xs.push(v);
  }
  xs.sort((a, b) => a - b);
  return xs.length < 5000 ? null : [xs[Math.floor(xs.length * 0.025)]!, xs[Math.floor(xs.length * 0.975)]!];
}
const ci = (interval: [number, number] | null): string => (interval ? `[${(100 * interval[0]).toFixed(0)}–${(100 * interval[1]).toFixed(0)}]` : '[—]');

// ---- analysis ---------------------------------------------------------------------------------
type Criterion = (r: Row) => boolean;
const CRITERIA: Record<string, Criterion> = {
  'font (exact)': (r) => r.fontExact,
  'font class': (r) => r.fontClassMatch,
  'hero strategy': (r) => r.heroMatch,
  'surface mode': (r) => r.modeMatch,
  'resolved grammar': (r) => r.grammarMatch,
};
type Score = (r: Row) => number | null;
const SCORES: Record<string, Score> = {
  'anti-Goodhart': (r) => r.agSingle,
  'AG + batch': (r) => r.agDiv,
  'craft-v1': (r) => r.craftV1Full,
  'SigLIP full': (r) => r.siglipFull,
  'SigLIP hero': (r) => r.siglipHero,
};

/** The candidates with the highest score; ALL of them on a tie, so a tie counts as a random choice. */
function top(cands: readonly Row[], score: Score): Row[] {
  let best = -Infinity;
  let out: Row[] = [];
  for (const r of cands) {
    const s = score(r);
    if (s === null) continue;
    if (s > best + 1e-12) {
      best = s;
      out = [r];
    } else if (Math.abs(s - best) <= 1e-12) out.push(r);
  }
  return out;
}
const hitRate = (cands: readonly Row[], crit: Criterion): number => mean(cands.map((r) => (crit(r) ? 1 : 0)));
/** Mean of `fn` over the briefs where it is defined. */
const overBriefs = (briefs: readonly Brief[], fn: (b: Brief) => number | null): number | null => {
  const xs = briefs.map(fn).filter((x): x is number => x !== null);
  return xs.length ? mean(xs) : null;
};
const isGloock = (r: Row): boolean => r.font.toLowerCase() === 'gloock';

function analyze(rows: Row[]): Record<string, unknown> {
  const byDomain = new Map<string, Row[]>();
  for (const r of rows) byDomain.set(r.domain, [...(byDomain.get(r.domain) ?? []), r]);
  const refRow = new Map<string, Row>();
  for (const r of rows) if (r.id === 'ref') refRow.set(r.domain, r);
  const briefs: Brief[] = [...byDomain.entries()]
    .map(([domain, rs]) => {
      const model = rs.filter((r) => r.id !== 'ref');
      return { domain, pool: model, sampled: model.filter((r) => r.id !== 'greedy'), greedy: model.find((r) => r.id === 'greedy') ?? null };
    })
    .filter((b) => b.sampled.length > 0 && refRow.has(b.domain))
    .sort((a, b) => a.domain.localeCompare(b.domain));
  const sampledAll = briefs.flatMap((b) => b.sampled);
  const greedyAll = briefs.map((b) => b.greedy).filter((g): g is Row => g !== null);
  const refAll = briefs.map((b) => refRow.get(b.domain)!);
  const rankers: Record<string, Score> = {
    ...SCORES,
    'grammar-fit + AG': (r) => (r.agSingle === null ? null : r.agSingle + (r.grammarMatch ? 1000 : 0)),
  };

  console.log(
    `\nrank_probe [${COMPILER_TAG}] on ${os.hostname()} (${process.platform})  briefs=${briefs.length}  candidates: sampled=${sampledAll.length}, greedy=${greedyAll.length}, reference=${refAll.length}  QA pass: sampled ${sampledAll.filter((r) => r.qaPassed).length}, greedy ${greedyAll.filter((r) => r.qaPassed).length}, reference ${refAll.filter((r) => r.qaPassed).length}  SigLIP scored: ${sampledAll.filter((r) => r.siglipFull !== null).length}/${sampledAll.length} sampled`,
  );

  // ---- 1. Does the top pick match the reference? ----------------------------------------------
  // Each cell is the share of briefs whose pick satisfies the criterion; a tie between candidates
  // counts as a random choice, so every cell is an expected share.
  const selection: Record<string, Record<string, { rate: number | null; ci: [number, number] | null; n: number }>> = {};
  console.log(`\nTop pick matches the reference — share of briefs, [bootstrap 95% CI over briefs]`);
  const col = (x: string): string => x.padEnd(19);
  console.log(`${'criterion'.padEnd(18)}${col('greedy')}${col('random')}${col('oracle (any of K)')}${Object.keys(rankers).map(col).join('')}`);
  for (const [cname, crit] of Object.entries(CRITERIA)) {
    const cells: Record<string, (b: Brief) => number | null> = {
      greedy: (b) => (b.greedy ? (crit(b.greedy) ? 1 : 0) : null),
      random: (b) => hitRate(b.sampled, crit),
      'oracle (any of K)': (b) => (b.sampled.some(crit) ? 1 : 0),
    };
    for (const [rname, score] of Object.entries(rankers)) cells[rname] = (b) => (top(b.sampled, score).length ? hitRate(top(b.sampled, score), crit) : null);
    selection[cname] = {};
    let line = `${cname.padEnd(18)}`;
    for (const [name, fn] of Object.entries(cells)) {
      const rate = overBriefs(briefs, fn);
      const interval = bootstrap(briefs, (bs) => overBriefs(bs, fn));
      selection[cname]![name] = { rate, ci: interval, n: briefs.filter((b) => fn(b) !== null).length };
      line += col(`${rate === null ? '—' : pct(rate)} ${ci(interval)}`);
    }
    console.log(line);
  }
  console.log(`  n = briefs with a greedy blueprint (greedy) or with ≥1 valid sample (the rest): ${briefs.filter((b) => b.greedy).length}/${briefs.length}`);

  // ---- 2. Is a score biased toward Gloock when the brief is held fixed? ------------------------
  console.log(`\nWithin-brief Gloock bias — mean(score of the Gloock candidates − score of the other candidates), in briefs that have both`);
  const gloockBias: Record<string, { delta: number; pos: number; neg: number; p: number; n: number }> = {};
  console.log(`${'score'.padEnd(18)}${'n'.padStart(4)}${'mean Δ'.padStart(10)}${'briefs +/−'.padStart(14)}${'sign p'.padStart(9)}`);
  for (const [rname, score] of Object.entries(SCORES)) {
    const deltas: number[] = [];
    for (const b of briefs) {
      const g = b.pool.filter(isGloock).map(score).filter((x): x is number => x !== null);
      const o = b.pool.filter((r) => !isGloock(r)).map(score).filter((x): x is number => x !== null);
      if (g.length && o.length) deltas.push(mean(g) - mean(o));
    }
    const pos = deltas.filter((d) => d > 1e-9).length;
    const neg = deltas.filter((d) => d < -1e-9).length;
    gloockBias[rname] = { delta: mean(deltas), pos, neg, p: signP(pos, neg), n: deltas.length };
    console.log(`${rname.padEnd(18)}${String(deltas.length).padStart(4)}${mean(deltas).toFixed(3).padStart(10)}${`${pos}/${neg}`.padStart(14)}${signP(pos, neg).toFixed(3).padStart(9)}`);
  }

  // ---- 3. Does the score order candidates the way the reference fit does? ---------------------
  console.log(`\nConcordance with the reference fit — pairs of candidates in the same brief that the score orders like blueprintDistance(candidate, reference) [95% CI]  (50% = no signal)`);
  const concordance: Record<string, { rate: number; ci: [number, number] | null; pairs: number }> = {};
  for (const [rname, score] of Object.entries(SCORES)) {
    const countPairs = (bs: readonly Brief[]): { c: number; n: number } => {
      let c = 0;
      let n = 0;
      for (const b of bs) {
        for (let i = 0; i < b.pool.length; i++) {
          for (let j = i + 1; j < b.pool.length; j++) {
            const si = score(b.pool[i]!);
            const sj = score(b.pool[j]!);
            if (si === null || sj === null || si === sj) continue;
            const dd = b.pool[i]!.dist.total - b.pool[j]!.dist.total;
            if (Math.abs(dd) < 1e-12) continue;
            n++;
            // The better candidate has the higher score AND the smaller distance to the reference.
            if ((si - sj) * dd < 0) c++;
          }
        }
      }
      return { c, n };
    };
    const total = countPairs(briefs);
    const interval = bootstrap(briefs, (bs) => {
      const { c, n } = countPairs(bs);
      return n ? c / n : null;
    });
    concordance[rname] = { rate: total.n ? total.c / total.n : 0, ci: interval, pairs: total.n };
    console.log(`${rname.padEnd(18)}${pct(total.n ? total.c / total.n : 0).padStart(5)} ${ci(interval).padEnd(18)}${`pairs=${total.n}`.padStart(13)}`);
  }

  // ---- 4. What does each ranker actually pick? -------------------------------------------------
  const pickFonts: Record<string, Record<string, number>> = {};
  for (const [rname, score] of Object.entries(rankers)) {
    const m: Record<string, number> = {};
    for (const b of briefs) {
      const picks = top(b.sampled, score);
      for (const r of picks) m[r.font] = (m[r.font] ?? 0) + 1 / picks.length;
    }
    pickFonts[rname] = m;
  }
  const refGloock = refAll.filter(isGloock).length;
  const greedyGloock = greedyAll.filter(isGloock).length;
  console.log(
    `\nGloock among the picks (briefs, ties split): reference ${refGloock}/${briefs.length}, greedy ${greedyGloock}/${greedyAll.length}, ${Object.entries(pickFonts)
      .map(([r, m]) => `${r} ${(m['Gloock'] ?? 0).toFixed(1)}`)
      .join('; ')}`,
  );

  // ---- 5. Per brief -----------------------------------------------------------------------------
  console.log(`\n  ${'brief'.padEnd(22)}${'reference'.padEnd(20)}${'greedy'.padEnd(18)}${'anti-Goodhart pick'.padEnd(34)}oracle: reference font among the K samples`);
  const perBrief: Record<string, { reference: string; greedy: string | null; picks: Record<string, string[]>; refFontInK: string[]; distToReference: Record<string, number> }> = {};
  for (const b of briefs) {
    const ref = refRow.get(b.domain)!;
    const picks: Record<string, string[]> = {};
    for (const [rname, score] of Object.entries(rankers)) picks[rname] = top(b.sampled, score).map((r) => `${r.font} (${r.id})`);
    const refFontInK = b.sampled.filter((r) => r.fontExact).map((r) => r.id);
    perBrief[b.domain] = {
      reference: ref.font,
      greedy: b.greedy?.font ?? null,
      picks,
      refFontInK,
      distToReference: Object.fromEntries(b.pool.map((r) => [r.id, Number(r.dist.total.toFixed(3))])),
    };
    console.log(
      `  ${b.domain.padEnd(22)}${ref.font.padEnd(20)}${(b.greedy?.font ?? '—').padEnd(18)}${(picks['anti-Goodhart'] ?? []).join(' | ').padEnd(34)}${refFontInK.length ? `yes (${refFontInK.join(',')})` : 'no'}`,
    );
  }

  // ---- anchor: the reference should score well under a sane reward ---------------------------------
  const groupOf = (id: string): Row[] => (id === 'sampled' ? sampledAll : rows.filter((r) => r.id === (id === 'reference' ? 'ref' : id)));
  const anchor: Record<string, Record<string, number | null>> = {};
  for (const id of ['reference', 'greedy', 'sampled']) {
    const of = (fn: (r: Row) => number | null): number | null => {
      const xs = groupOf(id).map(fn).filter((x): x is number => x !== null);
      return xs.length ? mean(xs) : null;
    };
    anchor[id] = { 'distance to reference': of((r) => r.dist.total) };
    for (const [rname, score] of Object.entries(SCORES)) anchor[id]![rname] = of(score);
  }
  console.log(
    `\nAnchor (mean per group): ${['reference', 'greedy', 'sampled']
      .map((id) => `${id}: anti-Goodhart ${fmt(anchor[id]!['anti-Goodhart'])}, craft-v1 ${fmt(anchor[id]!['craft-v1'])}, SigLIP ${fmt(anchor[id]!['SigLIP full'])}, distance to reference ${fmt(anchor[id]!['distance to reference'])}`)
      .join('  |  ')}`,
  );

  return { briefs: briefs.length, selection, gloockBias, concordance, pickFonts, perBrief, anchor };
}

async function main(): Promise<void> {
  const heldoutAll = readJsonl<HeldoutRow>(path.join(DATA, 'heldout_upgrade_test.jsonl'));
  const heldout = LIMIT ? heldoutAll.slice(0, LIMIT) : heldoutAll;
  const greedy = new Map(readJsonl<GenRow>(path.join(RESULTS, 'eval_v3_dpo_offline_7b.jsonl')).map((r) => [r.domain, r.raw_output] as const));
  const sampled = new Map<string, SampleRow[]>();
  for (const r of readJsonl<SampleRow>(path.join(RESULTS, 'probe_t07_v31_dpo.jsonl'))) {
    if (r.error) continue;
    sampled.set(r.domain, [...(sampled.get(r.domain) ?? []), r]);
  }
  for (const v of sampled.values()) v.sort((a, b) => a.k - b.k);

  // What gets measured: the reference, the greedy blueprint and every valid sample of each brief.
  const jobs: Array<{ domain: string; id: string; bp: DesignBlueprint }> = [];
  let unparsable = 0;
  for (const h of heldout) {
    jobs.push({ domain: h.domain, id: 'ref', bp: h.reference_blueprint });
    const g = greedy.get(h.domain);
    const gbp = g === undefined ? null : parse(g);
    if (gbp) jobs.push({ domain: h.domain, id: 'greedy', bp: gbp });
    else unparsable++;
    for (const s of sampled.get(h.domain) ?? []) {
      const bp = parse(s.raw_output);
      if (bp) jobs.push({ domain: h.domain, id: `k${s.k}`, bp });
      else unparsable++;
    }
  }

  const key = (domain: string, id: string): string => `${domain}\u0000${id}`;
  const ckpt = RESUME ? readCheckpoint(CKPT) : { rows: [] as Measured[], complete: true };
  const measured = new Map(ckpt.rows.map((m) => [key(m.domain, m.id), m] as const));
  const todo = jobs.filter((j) => !measured.has(key(j.domain, j.id)));
  console.error(
    `[rank] ${COMPILER_TAG}${RUN_SUFFIX}: ${heldout.length} briefs, ${jobs.length} candidates (${unparsable} model outputs failed to parse), ${measured.size} resumed, ${todo.length} to measure`,
  );
  if (todo.length > 0) {
    fs.mkdirSync(RESULTS, { recursive: true });
    fs.mkdirSync(RENDER_DIR_RUN, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const sink = fs.createWriteStream(CKPT, { flags: RESUME && ckpt.rows.length ? 'a' : 'w' });
    if (RESUME && ckpt.rows.length && !ckpt.complete) sink.write('\n');
    const t0 = Date.now();
    for (const [i, j] of todo.entries()) {
      const m = await measure(page, browser, j.domain, j.id, j.bp);
      measured.set(key(j.domain, j.id), m);
      sink.write(`${JSON.stringify(m)}\n`);
      const elapsed = (Date.now() - t0) / 1000;
      console.error(
        `[rank] ${i + 1}/${todo.length} ${j.domain} ${j.id} qa=${m.qa.passed ? 'PASS' : `FAIL(${m.qa.failedChecks.join(',')})`} — ${Math.round(elapsed)}s, ${(elapsed / (i + 1)).toFixed(1)}s/page`,
      );
    }
    await new Promise<void>((resolve, reject) => sink.end((err?: Error | null) => (err ? reject(err) : resolve())));
    await ctx.close();
    await browser.close();
  }

  // SigLIP over every measured page (re-run on --resume: it is cheap next to the probe and QA).
  const all = [...measured.values()];
  const renderable = all.filter((m) => fs.existsSync(path.join(renderDirOf(m.domain, m.id), 'trace.json')));
  console.error(`[rank] SigLIP on ${renderable.length}/${all.length} rendered pages`);
  const dirs = renderable.map((m) => renderDirOf(m.domain, m.id));
  const sigFull = runVisualScorer(dirs, 'siglip_full');
  const sigHero = runVisualScorer(dirs, 'siglip_static_hero');

  // The batch context is the rollout pool a Best-of-N ranker would see: greedy + the samples (no reference).
  const model = all.filter((m) => m.id !== 'ref');
  const nV = Math.max(1, model.length);
  const freqOf =
    (key: (bp: DesignBlueprint) => string): ((bp: DesignBlueprint) => number) =>
    (bp) => model.filter((m) => key(m.bp) === key(bp)).length / nV;
  const displayFont = (bp: DesignBlueprint): string => String(bp.theme.typography.displayFamily ?? '').trim().toLowerCase();
  const heroStrategy = (bp: DesignBlueprint): string => String(bp.composition.heroStrategy ?? '').trim().toLowerCase();
  const surfaceMode = (bp: DesignBlueprint): string => String(bp.theme.surfaceMode ?? 'light').trim().toLowerCase();

  const refBp = new Map(heldout.map((h) => [h.domain, h.reference_blueprint] as const));
  const rows: Row[] = all.map((m) => {
    const ref = refBp.get(m.domain)!;
    const refFont = String(ref.theme.typography.displayFamily ?? '').trim();
    const font = String(m.bp.theme.typography.displayFamily ?? '').trim();
    const hero = String(m.bp.composition.heroStrategy ?? '').trim();
    const mode = String(m.bp.theme.surfaceMode ?? 'light').trim();
    const grammar = resolveDesignGrammar(m.bp, { domain: m.domain }).grammar;
    const dir = renderDirOf(m.domain, m.id);
    const siglipFull = sigFull.get(dir) ?? null;
    const siglipHero = sigHero.get(dir) ?? null;
    const input = { blueprint: m.bp, qa: m.qa, craftV1Full: m.craftV1Full, craftV2SiglipFull: siglipFull ?? 0 };
    // Without a SigLIP score there is no reward to report: a silent 0 would read as a bad page.
    const agS = siglipFull === null ? null : computeAntiGoodhartReward(input);
    const agD =
      siglipFull === null
        ? null
        : computeAntiGoodhartReward({
            ...input,
            batchContext: { displayFontFreq: freqOf(displayFont)(m.bp), heroStrategyFreq: freqOf(heroStrategy)(m.bp), surfaceModeFreq: freqOf(surfaceMode)(m.bp) },
          });
    return {
      domain: m.domain,
      id: m.id,
      font,
      fontClass: fontClass(font),
      hero,
      mode,
      grammar,
      renderedFont: m.rendered.displayFamily,
      qaPassed: m.qa.passed,
      qaFailedChecks: m.qa.failedChecks,
      craftV1Full: m.craftV1Full,
      siglipFull,
      siglipHero,
      agSingle: agS?.total ?? null,
      agDiv: agD?.total ?? null,
      agComponents: agS?.components ?? null,
      dist: blueprintDistance(m.bp, ref),
      fontExact: font.toLowerCase() === refFont.toLowerCase(),
      fontClassMatch: fontClass(font) === fontClass(refFont),
      heroMatch: hero === String(ref.composition.heroStrategy ?? '').trim(),
      modeMatch: mode === String(ref.theme.surfaceMode ?? 'light').trim(),
      grammarMatch: grammar === resolveDesignGrammar(ref, { domain: m.domain }).grammar,
    };
  });

  const summary = analyze(rows);
  // Where it ran: scores depend on the browser build and on CPU/GPU numerics, so results from different
  // machines must never be pooled without a parity check (see vault 01-memory/mesin-dan-aturan-eksekusi.md).
  const provenance = { host: os.hostname(), platform: `${process.platform} ${os.release()}`, node: process.version };
  fs.writeFileSync(OUT, JSON.stringify({ evaluatedAt: new Date().toISOString(), ...provenance, compiler: COMPILER_TAG, limit: LIMIT, summary, rows }, null, 2));
  console.log(`\nSaved -> ${path.relative(ROOT, OUT)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
