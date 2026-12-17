#!/usr/bin/env tsx
/**
 * Greedy-collapse vs distribution-collapse probe (Tahap B decision tool; needs the PC-B endpoint).
 *
 * Question it answers: `v31_sft`/`v31_dpo` emit Gloock on 19/21 (SFT) and 15/20 (DPO) held-out
 * briefs under greedy T=0, although the SFT targets use Gloock on only 11% of rows. Either
 *   (a) the model still KNOWS the target distribution and only its argmax is collapsed
 *       → sampling (Best-of-N at T≈0.7 + a ranker) fixes it without retraining, or
 *   (b) the learned distribution itself collapsed
 *       → only a v4 dataset + retrain (or DPO with stronger anti-collapse pairs) fixes it.
 *
 * It samples K blueprints per held-out brief at a given temperature, then reports the effective
 * number of display fonts / hero strategies / surface modes (exp Shannon entropy) and the share
 * of the top value, for greedy (from the existing eval JSONL) vs sampled vs the SFT targets.
 *
 * Fair-comparison rules (the effective category count GROWS with N, so raw rows with different N
 * must not be compared directly):
 *   - every row is also reported at a matched N (mean effective count over bootstrap subsamples);
 *   - the decisive number is BETWEEN-brief diversity of each brief's MODAL sampled font (N = the
 *     number of briefs), next to the greedy font per brief;
 *   - plus within-brief variety ("≥2 fonts across the K samples") and the sampled mass on the
 *     greedy choice.
 *
 * Sampling is round-robin by k (all briefs once, then again), so the JSONL is useful at any point:
 * after ~21 generations every brief has K=1, after ~2 rounds K=2, and so on. Transient endpoint
 * failures are retried with backoff (an unattended worker must not stop for a temporary condition).
 *
 * Usage (the endpoint is the user's GPU; nothing runs until you call this):
 *   npx tsx experiments/design-lora-03/probe_temperature.ts --url http://<gpu-host>:8787 \
 *     --k 4 --t 0.7 --out results_v31/probe_t07_v31_dpo.jsonl
 *   npx tsx experiments/design-lora-03/probe_temperature.ts --report results_v31/probe_t07_v31_dpo.jsonl
 *   (add --resume to the sampling command to keep the samples already in --out and generate only the
 *   missing (brief, k) pairs, e.g. after the machine rebooted mid-run)
 *
 * `--report` only re-summarises an existing JSONL (no GPU). `--greedy results_v31/eval_v3_dpo_offline_7b.jsonl`
 * adds the greedy baseline column from the published eval.
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractJsonObject, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import { resolveDesignGrammar } from '../../src/compiler/design-grammar.js';
import { isChromaticAccent } from '../../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA = path.join(EXP, 'data_v31');

interface HeldoutRow {
  domain: string;
  system: string;
  brief: string;
}
interface Sample {
  domain: string;
  k: number;
  temperature: number;
  raw_output: string;
  tokens: number;
  elapsed_sec: number;
}

interface GreedyRow {
  domain: string;
  raw_output: string;
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
}

function effective(values: string[]): { eff: number; top: string; topShare: number; unique: number } {
  const n = Math.max(1, values.length);
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / n;
    if (p > 0) h -= p * Math.log(p);
  }
  const [top, c] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  return { eff: Math.round(Math.exp(h) * 100) / 100, top, topShare: Math.round((c / n) * 100) / 100, unique: counts.size };
}

/** One line per row with the matched-N effective display-font count appended. */
function describe(bps: DesignBlueprint[], label: string, matchedN?: number): void {
  const font = effective(bps.map((b) => b.theme.typography.displayFamily));
  const hero = effective(bps.map((b) => b.composition.heroStrategy));
  const mode = effective(bps.map((b) => b.theme.surfaceMode));
  const grammar = effective(bps.map((b) => resolveDesignGrammar(b).grammar));
  const chroma = bps.filter((b) => isChromaticAccent(b.theme.colors.accent)).length;
  const cta = effective(bps.map((b) => b.composition.sections[0]?.ctaLabel ?? ''));
  const perDomainFonts = new Set(bps.map((b) => b.theme.typography.displayFamily)).size;
  console.log(
    `${label.padEnd(26)} n=${String(bps.length).padStart(3)}  fonts eff=${String(font.eff).padEnd(5)}${matchedN ? ` (eff@${matchedN}=${effectiveAt(bps.map((b) => b.theme.typography.displayFamily), matchedN)})` : ''} top=${font.top}(${font.topShare}) uniq=${font.unique}  heroes eff=${hero.eff} (${hero.top} ${hero.topShare})  modes eff=${mode.eff}  grammars eff=${grammar.eff}  chromatic=${chroma}/${bps.length}  CTA top="${cta.top}"(${cta.topShare})`,
  );
  void perDomainFonts;
}

function modal(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || values.indexOf(a[0]) - values.indexOf(b[0]))[0]?.[0] ?? '';
}

function parse(raw: string): DesignBlueprint | null {
  try {
    const v = validateBlueprint(extractJsonObject(raw));
    return v.ok && v.blueprint ? v.blueprint : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function health(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(15_000) });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function generate(url: string, system: string, prompt: string, temperature: number): Promise<{ raw_output: string; tokens: number; elapsed_sec: number }> {
  const res = await fetch(`${url.replace(/\/$/, '')}/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system, prompt, temperature, max_new_tokens: 1600 }),
    signal: AbortSignal.timeout(600_000),
  });
  if (!res.ok) throw new Error(`endpoint ${res.status}: ${await res.text()}`);
  return (await res.json()) as { raw_output: string; tokens: number; elapsed_sec: number };
}

/** Retry a transient endpoint failure (network, 5xx, invalid JSON) with backoff; give up after `maxTries`. */
async function generateWithRetry(url: string, system: string, prompt: string, temperature: number, maxTries = 12): Promise<{ raw_output: string; tokens: number; elapsed_sec: number }> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      return await generate(url, system, prompt, temperature);
    } catch (err) {
      lastErr = err;
      const wait = Math.min(600, 30 * attempt);
      console.error(`[probe] attempt ${attempt}/${maxTries} failed (${String(err).slice(0, 120)}); waiting ${wait}s`, { encoding: 'utf-8' });
      await sleep(wait * 1000);
    }
  }
  throw lastErr;
}

/** Deterministic PRNG so the bootstrap at matched N is reproducible. */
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

/** Mean effective category count over random subsamples of size n (the count itself grows with N). */
function effectiveAt(values: readonly string[], n: number, draws = 2000): number {
  if (values.length <= n) return effective([...values]).eff;
  const rnd = mulberry32(2026);
  let sum = 0;
  for (let d = 0; d < draws; d++) {
    const pool = [...values];
    const picked: string[] = [];
    for (let i = 0; i < n; i++) picked.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]!);
    sum += effective(picked).eff;
  }
  return Math.round((sum / draws) * 100) / 100;
}

async function main(): Promise<void> {
  const reportOnly = arg('--report');
  const out = path.resolve(EXP, reportOnly ?? arg('--out', 'results_v31/probe_temperature.jsonl'));
  const k = Number(arg('--k', '4'));
  const t = Number(arg('--t', '0.7'));
  const url = arg('--url', process.env.STDIR_GPU_URL ?? 'http://127.0.0.1:8787')!;
  const greedyFile = arg('--greedy');
  const resume = process.argv.includes('--resume');

  if (!reportOnly) {
    const rows = fs
      .readFileSync(path.join(DATA, 'heldout_test.jsonl'), 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as HeldoutRow);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    // Wait for the endpoint instead of failing (it may still be loading the adapter).
    for (let i = 0; i < 60 && !(await health(url)); i++) {
      console.error(`[probe] endpoint ${url} not ready; waiting 30s`, { encoding: 'utf-8' });
      await sleep(30_000);
    }
    console.error(`[probe] endpoint ${(await health(url)) ?? 'unreachable'}`, { encoding: 'utf-8' });
    // `--resume` keeps the samples already in the output file and generates only the (brief, k) pairs
    // that are missing, so an interrupted run is finished instead of restarted from scratch.
    let existing = '';
    if (resume && fs.existsSync(out)) existing = fs.readFileSync(out, 'utf-8');
    const done = new Set<string>();
    for (const line of existing.split('\n')) {
      if (!line.trim()) continue;
      try {
        const s = JSON.parse(line) as Sample & { error?: string };
        if (!s.error) done.add(`${s.domain}\u0000${s.k}`);
      } catch {
        console.error('[probe] resume: ignoring a truncated line', { encoding: 'utf-8' });
      }
    }
    if (resume) console.error(`[probe] resume: ${done.size} samples already in ${path.relative(ROOT, out)}`, { encoding: 'utf-8' });
    const total = rows.length * k - done.size;
    const sink = fs.createWriteStream(out, { flags: resume ? 'a' : 'w' });
    if (existing && !existing.endsWith('\n')) sink.write('\n'); // a run killed mid-line
    let n = 0;
    const t0 = Date.now();
    // Round-robin by k: every brief once (K=1 for all), then the second round, and so on.
    for (let i = 0; i < k; i++) {
      for (const row of rows) {
        if (done.has(`${row.domain}\u0000${i}`)) continue;
        try {
          const r = await generateWithRetry(url, row.system, row.brief, t);
          sink.write(`${JSON.stringify({ domain: row.domain, k: i, temperature: t, ...r } satisfies Sample)}\n`);
        } catch (err) {
          sink.write(`${JSON.stringify({ domain: row.domain, k: i, temperature: t, error: String(err) })}\n`);
        }
        n++;
        const elapsed = (Date.now() - t0) / 1000;
        const eta = Math.round((elapsed / n) * (total - n));
        console.error(`[probe] ${n}/${total} samples (${row.domain} k=${i}), elapsed ${Math.round(elapsed)}s, ETA ${Math.floor(eta / 60)}m${eta % 60}s`, { encoding: 'utf-8' });
      }
    }
    await new Promise<void>((resolve, reject) => sink.end((err?: Error | null) => (err ? reject(err) : resolve())));
    console.log(`wrote ${n} samples -> ${path.relative(ROOT, out)}`);
  }

  // ---- report -----------------------------------------------------------------------------
  const samples = fs
    .readFileSync(out, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Sample & { error?: string });
  const valid = samples.filter((s) => !s.error).map((s) => ({ s, bp: parse(s.raw_output) })).filter((x): x is { s: Sample; bp: DesignBlueprint } => x.bp !== null);
  console.log(`\nsamples=${samples.length} valid=${valid.length} schema-invalid=${samples.filter((s) => !s.error).length - valid.length} errors=${samples.filter((s) => s.error).length}`);
  const greedyRows = greedyFile
    ? fs
        .readFileSync(path.resolve(EXP, greedyFile), 'utf-8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as GreedyRow)
        .map((r) => ({ domain: r.domain, bp: parse(r.raw_output) }))
        .filter((x): x is { domain: string; bp: DesignBlueprint } => x.bp !== null)
    : [];
  const greedyFonts = new Map(greedyRows.map((x) => [x.domain, x.bp.theme.typography.displayFamily]));
  // Per-brief groups
  const byDomain = new Map<string, DesignBlueprint[]>();
  for (const x of valid) byDomain.set(x.s.domain, [...(byDomain.get(x.s.domain) ?? []), x.bp]);
  const perBrief = [...byDomain.entries()].map(([domain, bps]) => ({ domain, bps, modalFont: modal(bps.map((b) => b.theme.typography.displayFamily)) }));
  const modalFonts = perBrief.map((x) => x.modalFont);
  const briefN = perBrief.length;
  // The decisive comparison: all three at the same N (= number of briefs).
  describe(valid.map((x) => x.bp), `sampled K=${k} T=${t} (all)`, greedyRows.length || briefN);
  describe(perBrief.map((x) => ({ ...x.bps[0]!, theme: { ...x.bps[0]!.theme, typography: { ...x.bps[0]!.theme.typography, displayFamily: x.modalFont } } })), `sampled modal font/brief`, briefN);
  if (greedyRows.length) describe(greedyRows.map((x) => x.bp), `greedy T=0 (${path.basename(greedyFile)})`, briefN);
  const modalEff = effective(modalFonts);
  const greedyOnSameBriefs = perBrief.map((x) => greedyFonts.get(x.domain)).filter((f): f is string => f !== undefined);
  console.log(
    `between-brief diversity of the display font — sampled modal: eff=${modalEff.eff}, top=${modalEff.top} (${modalEff.topShare}), unique=${modalEff.unique}` +
      // Greedy restricted to the SAME briefs as the samples, so both sides have the same N.
      (greedyOnSameBriefs.length
        ? `; greedy (same briefs, n=${greedyOnSameBriefs.length}): eff=${effective(greedyOnSameBriefs.map((f) => f ?? '—')).eff}, top=${effective(greedyOnSameBriefs.map((f) => f ?? '—')).top} (${effective(greedyOnSameBriefs.map((f) => f ?? '—')).topShare}), unique=${effective(greedyOnSameBriefs.map((f) => f ?? '—')).unique}`
        : ''),
  );
  // Within-brief variety
  let varied = 0;
  for (const x of perBrief) if (new Set(x.bps.map((b) => b.theme.typography.displayFamily)).size > 1) varied++;
  const ks = perBrief.map((x) => x.bps.length);
  console.log(
    `within-brief: briefs with ≥2 distinct display fonts across the K samples: ${varied}/${briefN} (K observed per brief: ${ks.length ? `min ${Math.min(...ks)}, max ${Math.max(...ks)}` : 'no samples'});` +
      (greedyRows.length
        ? ` mean sampled mass on the greedy font: ${(
            perBrief.filter((x) => greedyFonts.has(x.domain)).reduce((s, x) => s + x.bps.filter((b) => b.theme.typography.displayFamily === greedyFonts.get(x.domain)).length / x.bps.length, 0) /
            Math.max(1, perBrief.filter((x) => greedyFonts.has(x.domain)).length)
          ).toFixed(2)}; greedy font == sampled modal font in ${perBrief.filter((x) => greedyFonts.has(x.domain) && greedyFonts.get(x.domain) === x.modalFont).length}/${
            perBrief.filter((x) => greedyFonts.has(x.domain)).length
          } briefs`
        : ''),
  );
  // Per-brief table (font counts), the evidence behind the two lines above
  for (const x of perBrief.sort((a, b) => a.domain.localeCompare(b.domain))) {
    const counts = new Map<string, number>();
    for (const b of x.bps) counts.set(b.theme.typography.displayFamily, (counts.get(b.theme.typography.displayFamily) ?? 0) + 1);
    console.log(`  ${x.domain.padEnd(22)} greedy=${(greedyFonts.get(x.domain) ?? '—').padEnd(18)} sampled: ${[...counts.entries()].map(([f, c]) => `${f}×${c}`).join(', ')}`);
  }
  // What the model was TAUGHT (SFT targets, brief task): the reference distribution to compare against.
  const sft = fs
    .readFileSync(path.join(DATA, 'sft_train.jsonl'), 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { task: string; messages: Array<{ role: string; content: string }> })
    .filter((r) => r.task === 'brief_to_blueprint')
    .map((r) => parse(r.messages.find((m) => m.role === 'assistant')!.content))
    .filter((b): b is DesignBlueprint => b !== null);
  describe(sft, 'SFT targets (brief task)', briefN);
  console.log(
    '\nReading: if the SAMPLED row approaches the SFT-target row (fonts eff ≈ target, briefs with ≥2 fonts > 0) the model still knows the distribution and only the argmax collapsed → Best-of-N sampling is enough (a). If the sampled row stays near the greedy row → the distribution collapsed → v4 dataset + retrain (b).',
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
