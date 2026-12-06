#!/usr/bin/env tsx
/**
 * Craft-v1 attribution: which pages and which verifier features move when the SAME blueprints
 * are rendered by the grammar compiler instead of the legacy renderer.
 *
 * Prints (a) mean craft-v1 per rendered grammar (legacy-routed pages must be Δ 0.000), and
 * (b) the feature contributions with the largest mean change (grammar − legacy), so a drop can
 * be read as "media above the fold" vs "bell-curve weight variety" instead of guessed.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/craft_attribution.ts \
 *     --pair v31_dpo_brief=rendered/ablation_v31/v31_dpo_brief_7b=rendered/ablation_v31_grammar/v31_dpo_brief_7b \
 *     --pair ref_v31=rendered/ablation_v31/ref_v31=rendered/ablation_v31_grammar/ref_v31
 */
import fs from 'node:fs';
import path from 'node:path';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);

interface Row {
  byGrammar: Record<string, [number, number][]>;
  per: Record<string, { contrib: number[]; l: number[]; g: number[] }>;
  n: number;
  sl: number;
  sg: number;
}

function measure(legacyDir: string, grammarDir: string): Row {
  const row: Row = { byGrammar: {}, per: {}, n: 0, sl: 0, sg: 0 };
  for (const d of fs.readdirSync(legacyDir).sort()) {
    const tl = path.join(legacyDir, d, 'trace.json');
    const tg = path.join(grammarDir, d, 'trace.json');
    if (!fs.existsSync(tl) || !fs.existsSync(tg)) continue;
    const a = scoreCraftFromTrace(JSON.parse(fs.readFileSync(tl, 'utf-8')), { profile: 'full' });
    const b = scoreCraftFromTrace(JSON.parse(fs.readFileSync(tg, 'utf-8')), { profile: 'full' });
    const metaPath = path.join(grammarDir, d, 'compile-meta.json');
    const meta = fs.existsSync(metaPath) ? (JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { grammar?: string; compiledWith?: string; renderer?: string }) : {};
    const g = meta.compiledWith === 'grammar' || meta.renderer === 'grammar' ? String(meta.grammar) : 'legacy';
    (row.byGrammar[g] ??= []).push([a.score, b.score]);
    row.n++;
    row.sl += a.score;
    row.sg += b.score;
    for (const c of a.contributions) {
      const f = c.feature;
      (row.per[f] ??= { contrib: [], l: [], g: [] });
      row.per[f]!.contrib.push((b.contributions.find((x) => x.feature === f)?.contribution ?? 0) - c.contribution);
      row.per[f]!.l.push(Number(a.features[f] ?? 0));
      row.per[f]!.g.push(Number(b.features[f] ?? 0));
    }
  }
  return row;
}

function main(): void {
  const pairs: Array<[string, string, string]> = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pair' && argv[i + 1]) {
      const [label, l, g] = argv[++i]!.split('=');
      if (!label || !l || !g) throw new Error('--pair expects label=legacyDir=grammarDir');
      pairs.push([label, path.resolve(EXP, l), path.resolve(EXP, g)]);
    }
  }
  if (pairs.length === 0) {
    pairs.push(
      ['v31_dpo_brief', path.join(EXP, 'rendered/ablation_v31/v31_dpo_brief_7b'), path.join(EXP, 'rendered/ablation_v31_grammar/v31_dpo_brief_7b')],
      ['ref_v31', path.join(EXP, 'rendered/ablation_v31/ref_v31'), path.join(EXP, 'rendered/ablation_v31_grammar/ref_v31')],
    );
  }
  const out: Record<string, unknown> = {};
  for (const [label, L, G] of pairs) {
    const r = measure(L, G);
    const perGrammar = Object.fromEntries(
      Object.entries(r.byGrammar).map(([g, xs]) => [g, { n: xs.length, legacy: Number(mean(xs.map((x) => x[0])).toFixed(3)), grammar: Number(mean(xs.map((x) => x[1])).toFixed(3)), delta: Number(mean(xs.map((x) => x[1] - x[0])).toFixed(3)) }]),
    );
    const features = Object.entries(r.per)
      .map(([f, v]) => ({ feature: f, dContribution: Number(mean(v.contrib).toFixed(3)), legacyRaw: Number(mean(v.l).toFixed(3)), grammarRaw: Number(mean(v.g).toFixed(3)) }))
      .sort((x, y) => x.dContribution - y.dContribution);
    out[label] = { n: r.n, legacy: Number((r.sl / r.n).toFixed(3)), grammar: Number((r.sg / r.n).toFixed(3)), perGrammar, featuresDown: features.slice(0, 6), featuresUp: features.slice(-3) };
    console.log(`\n=== ${label}: n=${r.n} craft-v1 legacy=${out[label].legacy} grammar=${out[label].grammar}`);
    for (const [g, v] of Object.entries(perGrammar as Record<string, { n: number; legacy: number; grammar: number; delta: number }>)) {
      console.log(`   ${g.padEnd(18)} n=${String(v.n).padStart(2)} legacy=${v.legacy.toFixed(3)} grammar=${v.grammar.toFixed(3)} Δ=${v.delta >= 0 ? '+' : ''}${v.delta.toFixed(3)}`);
    }
    console.log('   features pulling DOWN most (Δcontribution = grammar − legacy):');
    for (const f of features.slice(0, 6)) console.log(`     ${f.feature.padEnd(24)} Δ=${f.dContribution.toFixed(3).padStart(7)}   legacy=${f.legacyRaw.toFixed(3).padStart(7)} grammar=${f.grammarRaw.toFixed(3).padStart(7)}`);
    console.log('   features pulling UP most:');
    for (const f of features.slice(-3)) console.log(`     ${f.feature.padEnd(24)} Δ=${f.dContribution.toFixed(3).padStart(7)}   legacy=${f.legacyRaw.toFixed(3).padStart(7)} grammar=${f.grammarRaw.toFixed(3).padStart(7)}`);
  }
  const outPath = path.join(EXP, 'results_v31', 'craft_attribution.json');
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), arms: out }, null, 2));
  console.log(`\nsaved -> ${path.relative(ROOT, outPath)}`);
}

main();
