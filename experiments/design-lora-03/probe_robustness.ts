#!/usr/bin/env tsx
/**
 * Robustness checks for the decisive number of `probe_temperature.ts` (read-only, no GPU).
 *
 * The probe's headline statistic is the between-brief diversity of each brief's MODAL sampled display
 * font. With K≈4 samples per brief that number has two problems, both measured here with deterministic
 * simulations (same tie-break as the probe):
 *   1. its sampling uncertainty — a bootstrap over briefs;
 *   2. what it would be if the model IGNORED the brief and every brief drew from one pooled font
 *      distribution — once from the model's own pooled samples (no brief-conditioning at all) and once
 *      from the SFT-target distribution (what "the model still knows the target" would look like).
 * It also prints the per-font shares (target / sampled / greedy), a lenient read of the schema-invalid
 * samples (their display font is still readable), and the Best-of-N coverage (is there a non-Gloock
 * candidate at all?).
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/probe_robustness.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractJsonObject, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const readJsonl = (p: string): string[] => fs.readFileSync(p, 'utf-8').split('\n').filter(Boolean);

interface Sample {
  domain: string;
  k: number;
  raw_output: string;
  error?: string;
}

function parse(raw: string): DesignBlueprint | null {
  try {
    const v = validateBlueprint(extractJsonObject(raw));
    return v.ok && v.blueprint ? v.blueprint : null;
  } catch {
    return null;
  }
}
const font = (bp: DesignBlueprint): string => bp.theme.typography.displayFamily;

function counts(values: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return m;
}
function eff(values: readonly string[]): number {
  const n = Math.max(1, values.length);
  let h = 0;
  for (const c of counts(values).values()) {
    const p = c / n;
    if (p > 0) h -= p * Math.log(p);
  }
  return Math.exp(h);
}
/** Same tie-break as probe_temperature.ts: most frequent, ties -> first occurrence. */
function modal(values: readonly string[]): string {
  return [...counts(values).entries()].sort((a, b) => b[1] - a[1] || values.indexOf(a[0]) - values.indexOf(b[0]))[0]?.[0] ?? '';
}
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
const q = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!;
const f2 = (x: number): string => x.toFixed(2);
const pct = (num: number, den: number): string => `${((100 * num) / Math.max(1, den)).toFixed(0)}%`;

function main(): void {
  // ---- data -----------------------------------------------------------------------------------
  const samples = readJsonl(path.join(EXP, 'results_v31', 'probe_t07_v31_dpo.jsonl')).map((l) => JSON.parse(l) as Sample);
  const valid = samples
    .filter((s) => !s.error)
    .map((s) => ({ domain: s.domain, k: s.k, bp: parse(s.raw_output) }))
    .filter((x): x is { domain: string; k: number; bp: DesignBlueprint } => x.bp !== null);
  const invalid = samples.filter((s) => !s.error && parse(s.raw_output) === null);
  const greedy = readJsonl(path.join(EXP, 'results_v31', 'eval_v3_dpo_offline_7b.jsonl'))
    .map((l) => JSON.parse(l) as { domain: string; raw_output: string })
    .map((r) => ({ domain: r.domain, bp: parse(r.raw_output) }))
    .filter((x): x is { domain: string; bp: DesignBlueprint } => x.bp !== null);
  const target = readJsonl(path.join(EXP, 'data_v31', 'sft_train.jsonl'))
    .map((l) => JSON.parse(l) as { task: string; messages: Array<{ role: string; content: string }> })
    .filter((r) => r.task === 'brief_to_blueprint')
    .map((r) => parse(r.messages.find((m) => m.role === 'assistant')!.content))
    .filter((b): b is DesignBlueprint => b !== null);

  const byDomain = new Map<string, string[]>();
  for (const x of valid) byDomain.set(x.domain, [...(byDomain.get(x.domain) ?? []), font(x.bp)]);
  const briefs = [...byDomain.entries()].map(([domain, fonts]) => ({ domain, fonts }));
  const modals = briefs.map((b) => modal(b.fonts));
  const pooledSampled = valid.map((x) => font(x.bp));
  const pooledTarget = target.map(font);
  const pooledGreedy = greedy.map((x) => font(x.bp));

  // ---- 1. observed statistic + bootstrap over briefs -------------------------------------------
  const B = 10000;
  const boot: number[] = [];
  for (let d = 0; d < B; d++) boot.push(eff(Array.from({ length: briefs.length }, () => pick(modals))));
  console.log(`briefs=${briefs.length}  valid samples=${valid.length}  modal-font eff observed=${f2(eff(modals))}  bootstrap-over-briefs 95% CI=[${f2(q(boot, 0.025))}, ${f2(q(boot, 0.975))}]`);

  // ---- 2. same statistic under two brief-independent nulls (same K per brief as observed) --------
  const simulateNull = (pool: readonly string[]): number[] => {
    const out: number[] = [];
    for (let d = 0; d < B; d++) out.push(eff(briefs.map((b) => modal(Array.from({ length: b.fonts.length }, () => pick(pool))))));
    return out;
  };
  for (const [label, pool] of [
    ['model pooled sampled dist', pooledSampled],
    ['SFT-target dist          ', pooledTarget],
  ] as const) {
    const sim = simulateNull(pool);
    const ge = sim.filter((v) => v >= eff(modals)).length / B;
    console.log(
      `null: every brief draws from the ${label} -> modal eff mean=${f2(sim.reduce((s, v) => s + v, 0) / B)} 95%=[${f2(q(sim, 0.025))}, ${f2(q(sim, 0.975))}]  P(null >= observed)=${ge.toFixed(3)}`,
    );
  }

  // ---- 3. greedy and target on their own N ----------------------------------------------------
  const gBoot: number[] = [];
  for (let d = 0; d < B; d++) gBoot.push(eff(Array.from({ length: pooledGreedy.length }, () => pick(pooledGreedy))));
  const tAt = Array.from({ length: 2000 }, () => eff(Array.from({ length: briefs.length }, () => pick(pooledTarget))));
  console.log(
    `greedy eff=${f2(eff(pooledGreedy))} (n=${pooledGreedy.length}, bootstrap 95% CI=[${f2(q(gBoot, 0.025))}, ${f2(q(gBoot, 0.975))}]); target eff@${briefs.length}=${f2(tAt.reduce((s, v) => s + v, 0) / tAt.length)} (n=${pooledTarget.length})`,
  );

  // ---- 4. per-font shares ---------------------------------------------------------------------
  const ct = counts(pooledTarget);
  const cs = counts(pooledSampled);
  const cg = counts(pooledGreedy);
  console.log('\nfont                 target   sampled(K=4,T=0.7)   greedy');
  const line = (f: string): string =>
    `${f.padEnd(20)} ${pct(ct.get(f) ?? 0, pooledTarget.length).padStart(6)}   ${`${pct(cs.get(f) ?? 0, pooledSampled.length)} (${cs.get(f) ?? 0}/${pooledSampled.length})`.padEnd(19)}   ${pct(cg.get(f) ?? 0, pooledGreedy.length).padStart(6)}`;
  const targetFonts = [...ct.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f);
  for (const f of targetFonts) console.log(line(f));
  for (const f of [...cs.keys()].filter((x) => !ct.has(x))) console.log(line(f));

  // ---- 5. sensitivity: lenient read of the schema-invalid samples --------------------------------
  const lenient = invalid.map((s) => ({ domain: s.domain, k: s.k, font: /"displayFamily":\s*"([^"]+)"/.exec(s.raw_output)?.[1] ?? null }));
  const byDomainL = new Map<string, string[]>();
  for (const x of valid) byDomainL.set(x.domain, [...(byDomainL.get(x.domain) ?? []), font(x.bp)]);
  for (const x of lenient) if (x.font) byDomainL.set(x.domain, [...(byDomainL.get(x.domain) ?? []), x.font]);
  const variety = (m: Map<string, string[]>): number => [...m.values()].filter((f) => new Set(f).size > 1).length;
  const modalL = [...byDomainL.entries()].map(([, f]) => modal(f));
  const lenientFonts = lenient.map((x) => x.font).filter((x): x is string => !!x);
  console.log(`\nschema-invalid=${invalid.length}/${samples.length}: ${lenient.map((x) => `${x.domain} k=${x.k} -> ${x.font ?? 'unreadable'}`).join('; ')}`);
  console.log(
    `strict: briefs with >=2 fonts=${variety(byDomain)}/${byDomain.size}, modal eff=${f2(eff(modals))}, Gloock share=${pct(cs.get('Gloock') ?? 0, pooledSampled.length)} | lenient: >=2 fonts=${variety(byDomainL)}/${byDomainL.size}, modal eff=${f2(eff(modalL))}, Gloock share=${pct(counts([...pooledSampled, ...lenientFonts]).get('Gloock') ?? 0, pooledSampled.length + lenientFonts.length)}`,
  );

  // ---- 6. Best-of-N coverage: does a non-greedy-font candidate exist among the K samples? -----
  const greedyFont = new Map(greedy.map((x) => [x.domain, font(x.bp)]));
  let withGreedy = 0;
  let hasAlt = 0;
  const allGloock: string[] = [];
  let hasNonGloock = 0;
  for (const b of briefs) {
    if (b.fonts.every((f) => f === 'Gloock')) allGloock.push(b.domain);
    else hasNonGloock++;
    const g = greedyFont.get(b.domain);
    if (g === undefined) continue;
    withGreedy++;
    if (b.fonts.some((f) => f !== g)) hasAlt++;
  }
  console.log(
    `\nbriefs with a non-Gloock sample: ${hasNonGloock}/${briefs.length} (all-Gloock: ${allGloock.join(', ') || 'none'}); briefs with a sample whose font != their greedy font: ${hasAlt}/${withGreedy}`,
  );
}

main();
