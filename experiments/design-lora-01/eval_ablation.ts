#!/usr/bin/env tsx
/**
 * Closed-Loop Visual + Structural Ablation Evaluator for Design-Intent QLoRA (`design-lora-01`).
 *
 * Evaluates Base vs SFT LoRA vs SFT+DPO LoRA (+ Reference Curated ceiling) on all 21 unseen
 * held-out domains by:
 *   1. Validating JSON & `design-intent/1.0` schema compliance.
 *   2. Deterministically compiling valid blueprints to HTML (`compileBlueprintToHtml`) + ST-DIR v2.
 *   3. Rendering every page in headless Playwright Chromium at 1440×900 across 5 scroll stops,
 *      capturing `screenshots/step_0.0.png`, `step_0.5.png`, `step_0.75.png`, `step_1.0.png`,
 *      and extracting a real DOM+style+scroll-kinetics `trace.json`.
 *   4. Scoring every page with `craft-verifier-v1` (structural `full` & `static`) AND
 *      `craft-verifier-v2-multimodal` (frozen SigLIP visual + multimodal fusion).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToHtml,
  compileBlueprintToStdir,
  extractJsonObject,
  validateBlueprint,
  type DesignBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP_DIR = path.join(ROOT, 'experiments', 'design-lora-01');
const DATA_DIR = path.join(EXP_DIR, 'data');
const RESULTS_DIR = path.join(EXP_DIR, 'results');
const RENDER_DIR = path.join(EXP_DIR, 'rendered');

const GENERIC_FONTS = new Set([
  '', 'sans-serif', 'serif', 'monospace', 'system-ui', '-apple-system',
  'blinkmacsystemfont', 'segoe ui', 'roboto', 'helvetica', 'helvetica neue',
  'arial', 'noto sans', 'liberation sans', 'dejavu sans', 'times',
  'times new roman', 'georgia', 'courier', 'courier new', 'ui-sans-serif',
  'ui-serif', 'ui-monospace', 'open sans', 'source sans pro', 'source sans 3',
  'lato', 'montserrat', 'poppins', 'nunito', 'ubuntu', 'cantarell',
  'fira sans', 'droid sans', 'inter',
]);

interface HeldoutRow {
  domain: string;
  url: string;
  title: string;
  system: string;
  brief: string;
  reference_blueprint: DesignBlueprint;
}

interface GenRow {
  tag: string;
  domain: string;
  raw_output: string;
}

interface ItemEval {
  tag: string;
  domain: string;
  jsonValid: boolean;
  schemaValid: boolean;
  errors: string[];
  bpMetrics?: {
    scaleRatio: number;
    nScaleLevels: number;
    customFont: boolean;
    displayFamily: string;
    antiUniformGrid: boolean;
    hasMotion: boolean;
    nSections: number;
    heroStrategy: string;
    surfaceMode: string;
  };
  craftV1Full: number | null;
  craftV1Static: number | null;
  craftV2SiglipFull: number | null;
  craftV2SiglipHero: number | null;
  craftV2VisualOnly: number | null;
  renderDir?: string;
}

function readJsonl<T>(filePath: string): T[] {
  return fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function isCustomFont(fam: string): boolean {
  const first = (fam || '').split(',')[0]!.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  return Boolean(first) && !GENERIC_FONTS.has(first);
}

function runVisualScorer(dirs: string[], recipe: string): Map<string, number> {
  if (dirs.length === 0) return new Map();
  const py = fs.existsSync('/tmp/opencode/verifier-venv/bin/python3')
    ? '/tmp/opencode/verifier-venv/bin/python3'
    : 'python3';
  const out = execFileSync(
    py,
    [path.join(ROOT, 'scripts', 'score-craft-visual.py'), '--json', '--recipe', recipe, ...dirs],
    {
      env: { ...process.env, HF_HUB_OFFLINE: '1' },
      maxBuffer: 50 * 1024 * 1024,
      encoding: 'utf-8',
    },
  );
  const parsed = JSON.parse(out) as Array<{ target: string; score: number }>;
  const map = new Map<string, number>();
  for (const row of parsed) {
    const abs = path.resolve(row.target);
    map.set(abs, row.score);
    if (abs.endsWith('trace.json')) {
      map.set(path.dirname(abs), row.score);
    }
  }
  return map;
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function sd(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

function pairedStats(a: number[], b: number[]): { delta: number; se: number; wins: number; ties: number; losses: number; signP: number } {
  const diffs = a.map((x, i) => b[i]! - x);
  const delta = mean(diffs);
  const se = diffs.length > 1 ? sd(diffs) / Math.sqrt(diffs.length) : 0;
  let wins = 0;
  let ties = 0;
  let losses = 0;
  for (const d of diffs) {
    if (d > 1e-6) wins++;
    else if (d < -1e-6) losses++;
    else ties++;
  }
  // Exact 2-sided binomial sign test p-value on non-ties
  const n = wins + losses;
  let signP = 1.0;
  if (n > 0) {
    const k = Math.min(wins, losses);
    let cdf = 0;
    const comb = (nn: number, rr: number): number => {
      let c = 1;
      for (let i = 1; i <= rr; i++) c = (c * (nn - rr + i)) / i;
      return c;
    };
    for (let i = 0; i <= k; i++) cdf += comb(n, i) * 0.5 ** n;
    signP = Math.min(1.0, 2 * cdf);
  }
  return { delta, se, wins, ties, losses, signP };
}

async function main() {
  const heldout = readJsonl<HeldoutRow>(path.join(DATA_DIR, 'heldout_test.jsonl'));
  const tags: Array<{ tag: string; rows: Map<string, DesignBlueprint | string> }> = [];

  for (const tag of ['base', 'sft', 'dpo']) {
    const p = path.join(RESULTS_DIR, `eval_${tag}.jsonl`);
    if (!fs.existsSync(p)) throw new Error(`Missing ${p}`);
    const map = new Map<string, string>();
    for (const r of readJsonl<GenRow>(p)) map.set(r.domain, r.raw_output);
    tags.push({ tag, rows: map });
  }
  // Also evaluate Reference Curated blueprints compiled through the exact same neutral compiler as ceiling!
  const refMap = new Map<string, DesignBlueprint>();
  for (const h of heldout) refMap.set(h.domain, h.reference_blueprint);
  tags.push({ tag: 'ref', rows: refMap });

  fs.mkdirSync(RENDER_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const allEvals: Record<string, ItemEval[]> = { base: [], sft: [], dpo: [], ref: [] };
  const validDirs: string[] = [];

  for (const { tag, rows } of tags) {
    console.log(`\n=== Compiling & Rendering [${tag}] (${heldout.length} unseen domains) ===`);
    for (const h of heldout) {
      const raw = rows.get(h.domain);
      let parsed: unknown = null;
      let jsonValid = false;
      let errors: string[] = [];

      if (tag === 'ref') {
        parsed = raw;
        jsonValid = true;
      } else if (typeof raw === 'string') {
        try {
          parsed = extractJsonObject(raw);
          jsonValid = true;
        } catch (err) {
          errors = [err instanceof Error ? err.message : String(err)];
        }
      }

      const val = jsonValid ? validateBlueprint(parsed) : { ok: false, errors };
      if (!val.ok || !val.blueprint) {
        allEvals[tag]!.push({
          tag,
          domain: h.domain,
          jsonValid,
          schemaValid: false,
          errors: val.errors,
          craftV1Full: null,
          craftV1Static: null,
          craftV2SiglipFull: null,
          craftV2SiglipHero: null,
          craftV2VisualOnly: null,
        });
        continue;
      }

      const bp = val.blueprint;
      const outDir = path.resolve(RENDER_DIR, tag, h.domain.replace(/[^a-z0-9.-]/gi, '_'));
      fs.mkdirSync(outDir, { recursive: true });
      const htmlPath = path.join(outDir, 'index.html');
      fs.writeFileSync(path.join(outDir, 'blueprint.json'), JSON.stringify(bp, null, 2));
      fs.writeFileSync(path.join(outDir, 'stdir.json'), JSON.stringify(compileBlueprintToStdir(bp), null, 2));
      // Pinned to the legacy renderer: this script measures a published baseline and must keep
      // rendering what it measured (the compiler default is now the grammar-aware `auto`).
      fs.writeFileSync(htmlPath, compileBlueprintToHtml(bp, { grammar: 'legacy' }), 'utf-8');

      const trace = await probeCompiledHtmlPage(page, htmlPath, outDir, {
        url: `https://${h.domain}`,
        slug: h.domain,
      });
      const v1Full = scoreCraftFromTrace(trace, { profile: 'full' });
      const v1Static = scoreCraftFromTrace(trace, { profile: 'static' });

      const scales = (bp.theme.typography.scalePx ?? []).map(Number).filter((x) => x > 0);
      const scaleRatio = scales.length >= 2 ? Math.max(...scales) / Math.min(...scales) : Number(bp.theme.typography.scaleRatio ?? 1);
      const hasMotion = bp.composition.sections.some((s) => s.motion && s.motion !== 'static');

      validDirs.push(outDir);
      allEvals[tag]!.push({
        tag,
        domain: h.domain,
        jsonValid: true,
        schemaValid: true,
        errors: [],
        bpMetrics: {
          scaleRatio: Math.round(scaleRatio * 100) / 100,
          nScaleLevels: scales.length,
          customFont: isCustomFont(bp.theme.typography.displayFamily),
          displayFamily: bp.theme.typography.displayFamily,
          antiUniformGrid: Boolean(bp.composition.antiUniformGrid) && bp.composition.sections.every((s) => !s.equalRowGrid),
          hasMotion,
          nSections: bp.composition.sections.length,
          heroStrategy: bp.composition.heroStrategy,
          surfaceMode: bp.theme.surfaceMode,
        },
        craftV1Full: v1Full.score,
        craftV1Static: v1Static.score,
        craftV2SiglipFull: null,
        craftV2SiglipHero: null,
        craftV2VisualOnly: null,
        renderDir: outDir,
      });
    }
  }

  await browser.close();

  // Score ALL rendered pages with frozen SigLIP + Multimodal Craft Verifier v2 in 3 fast batched passes
  console.log(`\n=== Scoring ${validDirs.length} rendered pages with Craft Verifier v2 Multimodal (SigLIP + DINOv2) ===`);
  const mapSigFull = runVisualScorer(validDirs, 'siglip_full');
  const mapSigHero = runVisualScorer(validDirs, 'siglip_static_hero');
  const mapVisOnly = runVisualScorer(validDirs, 'visual_only_ensemble');

  for (const tag of ['base', 'sft', 'dpo', 'ref']) {
    for (const item of allEvals[tag]!) {
      if (!item.renderDir) continue;
      item.craftV2SiglipFull = mapSigFull.get(item.renderDir) ?? null;
      item.craftV2SiglipHero = mapSigHero.get(item.renderDir) ?? null;
      item.craftV2VisualOnly = mapVisOnly.get(item.renderDir) ?? null;
    }
  }

  // Aggregate summary & paired comparisons
  const summarize = (items: ItemEval[]) => {
    const valid = items.filter((x) => x.schemaValid);
    const valOrZero = (fn: (x: ItemEval) => number | null) => items.map((x) => fn(x) ?? 0);
    const condOnly = (fn: (x: ItemEval) => number | null) => valid.map((x) => fn(x)!).filter((v) => v != null);
    return {
      n: items.length,
      jsonValidPct: Math.round((items.filter((x) => x.jsonValid).length / items.length) * 1000) / 10,
      schemaValidPct: Math.round((valid.length / items.length) * 1000) / 10,
      validCount: valid.length,
      unconditional: {
        craftV1Full: Math.round(mean(valOrZero((x) => x.craftV1Full)) * 1000) / 1000,
        craftV1Static: Math.round(mean(valOrZero((x) => x.craftV1Static)) * 1000) / 1000,
        craftV2SiglipFull: Math.round(mean(valOrZero((x) => x.craftV2SiglipFull)) * 1000) / 1000,
        craftV2SiglipHero: Math.round(mean(valOrZero((x) => x.craftV2SiglipHero)) * 1000) / 1000,
        craftV2VisualOnly: Math.round(mean(valOrZero((x) => x.craftV2VisualOnly)) * 1000) / 1000,
      },
      conditionalValid: {
        craftV1Full: Math.round(mean(condOnly((x) => x.craftV1Full)) * 1000) / 1000,
        craftV1Static: Math.round(mean(condOnly((x) => x.craftV1Static)) * 1000) / 1000,
        craftV2SiglipFull: Math.round(mean(condOnly((x) => x.craftV2SiglipFull)) * 1000) / 1000,
        craftV2SiglipHero: Math.round(mean(condOnly((x) => x.craftV2SiglipHero)) * 1000) / 1000,
        craftV2VisualOnly: Math.round(mean(condOnly((x) => x.craftV2VisualOnly)) * 1000) / 1000,
        meanScaleRatio: Math.round(mean(valid.map((x) => x.bpMetrics!.scaleRatio)) * 100) / 100,
        customFontPct: Math.round((valid.filter((x) => x.bpMetrics!.customFont).length / Math.max(1, valid.length)) * 1000) / 10,
        antiUniformPct: Math.round((valid.filter((x) => x.bpMetrics!.antiUniformGrid).length / Math.max(1, valid.length)) * 1000) / 10,
        kineticsPct: Math.round((valid.filter((x) => x.bpMetrics!.hasMotion).length / Math.max(1, valid.length)) * 1000) / 10,
      },
    };
  };

  const summary = {
    base: summarize(allEvals.base!),
    sft: summarize(allEvals.sft!),
    dpo: summarize(allEvals.dpo!),
    ref: summarize(allEvals.ref!),
  };

  const pairedCompare = (tA: string, tB: string) => {
    const aItems = allEvals[tA]!;
    const bItems = allEvals[tB]!;
    const metrics: Array<[string, (x: ItemEval) => number | null]> = [
      ['craftV1Full', (x) => x.craftV1Full],
      ['craftV2SiglipFull', (x) => x.craftV2SiglipFull],
      ['craftV2SiglipHero', (x) => x.craftV2SiglipHero],
      ['craftV2VisualOnly', (x) => x.craftV2VisualOnly],
    ];
    const res: Record<string, unknown> = {};
    for (const [mName, getter] of metrics) {
      res[`${mName}_uncond`] = pairedStats(
        aItems.map((x) => getter(x) ?? 0),
        bItems.map((x) => getter(x) ?? 0),
      );
      const bothValid = aItems
        .map((x, i) => [getter(x), getter(bItems[i]!)] as const)
        .filter(([va, vb]) => va != null && vb != null);
      res[`${mName}_bothValid`] = {
        n: bothValid.length,
        ...pairedStats(
          bothValid.map(([va]) => va!),
          bothValid.map(([, vb]) => vb!),
        ),
      };
    }
    return res;
  };

  const report = {
    evaluatedAt: new Date().toISOString(),
    heldoutDomains: heldout.length,
    summary,
    paired: {
      sft_minus_base: pairedCompare('base', 'sft'),
      dpo_minus_sft: pairedCompare('sft', 'dpo'),
      dpo_minus_base: pairedCompare('base', 'dpo'),
    },
    perDomain: heldout.map((h, i) => ({
      domain: h.domain,
      base: allEvals.base![i],
      sft: allEvals.sft![i],
      dpo: allEvals.dpo![i],
      ref: allEvals.ref![i],
    })),
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = path.join(RESULTS_DIR, 'ablation_eval.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved full evaluation report to ${outPath}`);
  console.log(JSON.stringify({ summary, paired: report.paired }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
