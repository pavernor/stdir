#!/usr/bin/env tsx
/**
 * Inter-Page Design Diversity evaluator (two layers, one report).
 *
 *   Layer 1 — blueprint-space  (`src/eval/design-diversity.ts`): deterministic pairwise distance
 *              over interpretable design dimensions. Compiler-independent, so it is the MODEL's
 *              contribution alone. No GPU.
 *   Layer 2 — pixel-space      (DINOv2 + SigLIP hero/section embeddings from
 *              `scripts/embed-design-diversity.py`): what a visitor actually sees. End-to-end.
 *
 *   Attribution: the same blueprints rendered by two compilers differ only in Layer 2
 *   (`crossBatchDistance`); the gap that remains to the reference is the model's.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/eval_diversity.ts \
 *     --name baseline_legacy --embeddings results_v31/embeddings_legacy_compiler.json \
 *     --arm v31_dpo_brief=rendered/ablation_v31/v31_dpo_brief_7b \
 *     --arm ref_v31=rendered/ablation_v31/ref_v31
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import { resolveDesignGrammar, type DesignGrammar } from '../../src/compiler/design-grammar.js';
import {
  blueprintDiversityReport,
  categorySpread,
  crossBatchDistance,
  pixelDiversityReport,
  type BlueprintDiversityReport,
  type PixelDiversityReport,
} from '../../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');

interface EmbeddingsFile {
  generatedAt: string;
  backbones: Record<string, string>;
  maxSections: number;
  pages: Record<string, { domain: string; hero: { dino: number[]; siglip: number[] }; sections: { dino: number[]; siglip: number[] } }>;
}

interface ArmReport {
  tag: string;
  dir: string;
  nBlueprints: number;
  nEmbedded: number;
  blueprint: BlueprintDiversityReport;
  pixel: {
    heroDino: PixelDiversityReport;
    heroSiglip: PixelDiversityReport;
    sectionsDino: PixelDiversityReport;
    sectionsSiglip: PixelDiversityReport;
  };
  /** What the grammar compiler would pick for each page (inference only; not rendered here). */
  inferredGrammar: ReturnType<typeof categorySpread> & { perDomain: Record<string, { grammar: DesignGrammar; confidence: number; label: string }> };
}

function parseArgs(): { name: string; embeddings: string; arms: Array<{ tag: string; dir: string }>; out?: string } {
  const argv = process.argv.slice(2);
  let name = 'run';
  let embeddings = '';
  let out: string | undefined;
  const arms: Array<{ tag: string; dir: string }> = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--name') name = argv[++i]!;
    else if (a === '--embeddings') embeddings = argv[++i]!;
    else if (a === '--out') out = argv[++i]!;
    else if (a === '--arm') {
      const [tag, dir] = argv[++i]!.split('=');
      if (!tag || !dir) throw new Error(`--arm expects tag=dir, got ${argv[i]}`);
      arms.push({ tag, dir: path.resolve(EXP, dir) });
    }
  }
  if (!embeddings || arms.length === 0) {
    console.error('usage: eval_diversity.ts --name <n> --embeddings <json> --arm tag=dir [--arm ...] [--out file]');
    process.exit(2);
  }
  return { name, embeddings: path.resolve(EXP, embeddings), arms, out };
}

function loadBlueprints(dir: string): Array<{ domain: string; blueprint: DesignBlueprint }> {
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ domain: string; blueprint: DesignBlueprint }> = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name, 'blueprint.json');
    if (!fs.existsSync(p)) continue;
    try {
      out.push({ domain: name, blueprint: JSON.parse(fs.readFileSync(p, 'utf-8')) as DesignBlueprint });
    } catch {
      /* skip */
    }
  }
  return out;
}

function pick(embeddings: EmbeddingsFile, dir: string, sel: (p: EmbeddingsFile['pages'][string]) => number[]): Map<string, readonly number[]> {
  const m = new Map<string, readonly number[]>();
  for (const [abs, page] of Object.entries(embeddings.pages)) {
    if (path.dirname(abs) !== dir) continue;
    const v = sel(page);
    if (v && v.length > 0) m.set(page.domain, v);
  }
  return m;
}

const r3 = (v: number): string => v.toFixed(3);
const pct = (v: number): string => `${(v * 100).toFixed(0)}%`;

function line(label: string, cells: string[]): string {
  return `${label.padEnd(26)}${cells.map((c) => c.padStart(15)).join('')}`;
}

function main(): void {
  const { name, embeddings, arms, out } = parseArgs();
  // `--embeddings` accepts several comma-separated files (e.g. one per render batch); pages merge by dir.
  const files = embeddings.split(',').map((f) => path.resolve(EXP, f));
  const first = JSON.parse(fs.readFileSync(files[0]!, 'utf-8')) as EmbeddingsFile;
  const emb: EmbeddingsFile = { ...first, pages: {} };
  for (const f of files) {
    const e = JSON.parse(fs.readFileSync(f, 'utf-8')) as EmbeddingsFile;
    Object.assign(emb.pages, e.pages);
  }
  const reports: ArmReport[] = [];

  for (const arm of arms) {
    const pages = loadBlueprints(arm.dir);
    const heroDino = pick(emb, arm.dir, (p) => p.hero.dino);
    const heroSiglip = pick(emb, arm.dir, (p) => p.hero.siglip);
    const secDino = pick(emb, arm.dir, (p) => p.sections.dino);
    const secSiglip = pick(emb, arm.dir, (p) => p.sections.siglip);
    const perDomain: ArmReport['inferredGrammar']['perDomain'] = {};
    for (const p of pages) {
      const g = resolveDesignGrammar(p.blueprint, { domain: p.domain });
      perDomain[p.domain] = { grammar: g.grammar, confidence: g.confidence, label: g.industryLabel };
    }
    reports.push({
      tag: arm.tag,
      dir: arm.dir,
      nBlueprints: pages.length,
      nEmbedded: heroDino.size,
      blueprint: blueprintDiversityReport(pages),
      pixel: {
        heroDino: pixelDiversityReport(heroDino),
        heroSiglip: pixelDiversityReport(heroSiglip),
        sectionsDino: pixelDiversityReport(secDino),
        sectionsSiglip: pixelDiversityReport(secSiglip),
      },
      inferredGrammar: {
        ...categorySpread(pages.map((p) => perDomain[p.domain]!.grammar)),
        perDomain,
      },
    });
  }

  // Compiler attribution: for arms present under two compilers (same tag, different run) this is
  // computed by the caller via `crossBatchDistance`; here we expose the helper for every pair of
  // arms that share domains, keyed "<A>-><B>" when the user passes `--compare A,B`.
  const compares: Record<string, ReturnType<typeof crossBatchDistance>> = {};
  for (let i = 0; i < reports.length; i++) {
    for (let j = i + 1; j < reports.length; j++) {
      const A = pick(emb, reports[i]!.dir, (p) => p.hero.dino);
      const B = pick(emb, reports[j]!.dir, (p) => p.hero.dino);
      if (A.size && B.size) compares[`${reports[i]!.tag}->${reports[j]!.tag}`] = crossBatchDistance(A, B);
    }
  }

  const result = {
    evaluatedAt: new Date().toISOString(),
    name,
    embeddings: { files: files.map((f) => path.relative(ROOT, f)), generatedAt: emb.generatedAt, backbones: emb.backbones },
    twinThresholds: { blueprint: 0.1, pixelDino: 0.06 },
    arms: reports,
    heroDinoCrossBatch: compares,
  };
  const outPath = out ?? path.join(EXP, 'results_v31', `diversity_${name}.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2));

  const tags = reports.map((r) => r.tag);
  console.log(`\nInter-Page Design Diversity — ${name}  (N = ${reports[0]?.nBlueprints ?? 0} domains per arm)`);
  console.log(line('ARM', tags));
  console.log(line('— blueprint-space —', tags.map(() => '')));
  console.log(line('mean pairwise dist', reports.map((r) => r3(r.blueprint.meanPairwiseDistance))));
  console.log(line('min pairwise dist', reports.map((r) => r3(r.blueprint.minPairwiseDistance))));
  console.log(line('twin pairs (<0.10)', reports.map((r) => `${r.blueprint.twinPairCount}/${r.blueprint.pairs}`)));
  console.log(line('eff. display fonts', reports.map((r) => r.blueprint.dimensions.displayFont.effectiveCount.toFixed(2))));
  console.log(line('top font share', reports.map((r) => pct(r.blueprint.dimensions.displayFont.topShare))));
  console.log(line('eff. hero strategies', reports.map((r) => r.blueprint.dimensions.heroStrategy.effectiveCount.toFixed(2))));
  console.log(line('unique grounds', reports.map((r) => String(r.blueprint.dimensions.groundHex.unique))));
  console.log(line('chromatic accent', reports.map((r) => pct(r.blueprint.chromaticAccentShare))));
  console.log(line('eff. layout skeleton', reports.map((r) => r.blueprint.dimensions.layoutSequence.effectiveCount.toFixed(2))));
  console.log(line('eff. grammar (inferred)', reports.map((r) => r.inferredGrammar.effectiveCount.toFixed(2))));
  console.log(line('— pixel-space (hero) —', tags.map(() => '')));
  console.log(line('DINOv2 mean dist', reports.map((r) => r3(r.pixel.heroDino.meanPairwiseDistance))));
  console.log(line('DINOv2 p10 dist', reports.map((r) => r3(r.pixel.heroDino.p10))));
  console.log(line('DINOv2 min dist', reports.map((r) => r3(r.pixel.heroDino.minPairwiseDistance))));
  console.log(line('DINOv2 twin (<0.06)', reports.map((r) => `${r.pixel.heroDino.twinPairCount}/${r.pixel.heroDino.pairs}`)));
  console.log(line('SigLIP mean dist', reports.map((r) => r3(r.pixel.heroSiglip.meanPairwiseDistance))));
  console.log(line('DINOv2 sections mean', reports.map((r) => r3(r.pixel.sectionsDino.meanPairwiseDistance))));
  console.log(line('— most twin-like pair —', tags.map(() => '')));
  for (const r of reports) {
    const t = r.pixel.heroDino.twinPairs[0];
    const b = r.blueprint.twinPairs[0];
    console.log(
      line(
        r.tag,
        t ? [`${t.a} ↔ ${t.b} (${r3(t.distance)})`] : b ? [`${b.a} ↔ ${b.b}`] : ['—'],
      ),
    );
    if (b) console.log(`${''.padEnd(26)}blueprint: ${b.a} ↔ ${b.b} (${r3(b.distance)})`);
  }
  console.log(`\nsaved -> ${path.relative(ROOT, outPath)}`);
}

main();
