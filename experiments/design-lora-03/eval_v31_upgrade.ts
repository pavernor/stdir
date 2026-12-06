#!/usr/bin/env tsx
/**
 * Complete `v3.1` Dual-Task Evaluator:
 *   1) `brief_to_blueprint` (21 unseen held-out domains — exact apples-to-apples vs v1/v2/v3/ref)
 *   2) `upgrade_generic`    (21 unseen held-out generic inputs -> `v3.1` upgraded blueprints,
 *                            paired directly against the collapsed generic baselines!)
 *
 * Uses the multi-archetype compiler, instant-scroll probe (0px error + real captured fonts),
 * 8-Gate Desktop+Mobile QA (real_fonts_loaded on BOTH display & body), Craft v1 + v2 SigLIP,
 * `computeAntiGoodhartReward()`, and exact Holm–Bonferroni paired sign tests!
 *
 * `--grammar` re-runs the identical blueprints through the Compositional Design Grammar compiler
 * (see `src/compiler/design-grammar.ts`) into `rendered/ablation_v31_grammar/` and
 * `results_v31/ablation_v31_grammar_eval.json`. Default (no flag) = the legacy Swiss renderer,
 * byte-identical to the published baseline — never overwrite the baseline run.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToStdir,
  extractJsonObject,
  inspectCompile,
  isMetaCopyLeak,
  validateBlueprint,
  type DesignBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { runBlueprintQa, type BlueprintQaReport } from '../../src/compiler/blueprint-qa.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';
import { computeAntiGoodhartReward, V3_ALLOWLIST_FONTS } from '../../src/eval/design-reward.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP3_DIR = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA_DIR = path.join(EXP3_DIR, 'data_v31');
const RESULTS_DIR = path.join(EXP3_DIR, 'results_v31');
const USE_GRAMMAR = process.argv.includes('--grammar');
const COMPILER_TAG = USE_GRAMMAR ? 'grammar' : 'legacy';
/**
 * A full run is ~10 minutes of probe + QA + SigLIP on a machine that reboots. Each arm's raw
 * measurements are checkpointed after it is measured; `--resume` reuses them (scoring +
 * summary then take ~3 min). `--limit N` is the mini end-to-end configuration required before
 * releasing a long run (see experiments/AUTOMATION-RULES.md rule 3): it writes *_mini.json.
 */
const RESUME = process.argv.includes('--resume');
const LIMIT_IDX = process.argv.indexOf('--limit');
const LIMIT = LIMIT_IDX >= 0 ? Math.max(1, Number(process.argv[process.argv.indexOf('--limit') + 1] ?? 0)) : 0;
const RUN_SUFFIX = LIMIT ? '_mini' : '';
const checkpointPath = (tag: string): string => path.join(RESULTS_DIR, `_ckpt_${COMPILER_TAG}${RUN_SUFFIX}_${tag}.json`);
const RENDER_DIR = path.join(EXP3_DIR, 'rendered', USE_GRAMMAR ? 'ablation_v31_grammar' : 'ablation_v31');
const RENDER_DIR_RUN = LIMIT ? `${RENDER_DIR}_mini` : RENDER_DIR;

interface HeldoutUpgradeRow {
  domain: string;
  title: string;
  generic_blueprint: DesignBlueprint;
  reference_blueprint: DesignBlueprint;
}

interface GenRow {
  domain: string;
  raw_output: string;
}

interface EvalItem {
  tag: string;
  domain: string;
  jsonValid: boolean;
  schemaValid: boolean;
  qaPassed: boolean;
  qaFailedChecks: string[];
  qaMaxScrollErrorPx: number | null;
  qaDisplayFontLoaded: boolean;
  qaBodyFontLoaded: boolean;
  allowlistBothFonts: boolean;
  hasShowcaseItems: boolean;
  scaleRatio: number;
  scaleDisciplined: boolean;
  brandNotHeroHeadline: boolean;
  displayFamily: string;
  bodyFamily: string;
  heroStrategy: string;
  surfaceMode: string;
  craftV1Full: number | null;
  craftV2SiglipFull: number | null;
  craftV2SiglipHero: number | null;
  antiGoodhartReward: number | null;
  antiGoodhartDiversityReward: number | null;
  renderDir?: string;
  grammar?: string;
  heroVariants?: string;
  inferredGrammar?: string;
  headerStyle?: string;
  renderer?: 'legacy' | 'grammar';
  compilerOverrides?: string[];
  _bp?: DesignBlueprint;
  _qa?: BlueprintQaReport;
}



/** Histogram of a categorical field over the valid pages. */
export function countBy<T>(items: readonly T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of items) {
    const k = key(x);
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** exp(Shannon entropy): the "effective number of categories" actually present (1.0 = monoculture). */
export function effectiveCount<T>(items: readonly T[], key: (x: T) => string): number {
  const n = Math.max(1, items.length);
  const counts = Object.values(countBy(items, key));
  let h = 0;
  for (const c of counts) {
    const p = c / n;
    if (p > 0) h -= p * Math.log(p);
  }
  return Number(Math.exp(h).toFixed(3));
}

function readJsonl<T>(filePath: string): T[] {
  return fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function findCraftPython(): string {
  const candidates = [
    process.env.CRAFT_PYTHON,
    path.join(os.homedir(), '.cache', 'opencode-craft-venv', 'bin', 'python3'),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'python3';
}

function runVisualScorer(dirs: string[], recipe: string): Map<string, number> {
  if (dirs.length === 0) return new Map();
  const py = findCraftPython();
  const out = execFileSync(
    py,
    [path.join(ROOT, 'scripts', 'score-craft-visual.py'), '--json', '--recipe', recipe, ...dirs],
    {
      env: { ...process.env, HF_HUB_OFFLINE: '1' },
      maxBuffer: 80 * 1024 * 1024,
      encoding: 'utf-8',
    },
  );
  const parsed = JSON.parse(out) as Array<{ target: string; score: number }>;
  const map = new Map<string, number>();
  for (const row of parsed) {
    const abs = path.resolve(row.target);
    map.set(abs, row.score);
    if (abs.endsWith('trace.json')) map.set(path.dirname(abs), row.score);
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

function pairedStats(a: number[], b: number[]) {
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
  return {
    delta: Math.round(delta * 10000) / 10000,
    se: Math.round(se * 10000) / 10000,
    wins,
    ties,
    losses,
    signP: Number(signP.toPrecision(4)),
  };
}

async function main() {
  const heldoutAll = readJsonl<HeldoutUpgradeRow>(path.join(DATA_DIR, 'heldout_upgrade_test.jsonl'));
  const heldoutUpg = LIMIT ? heldoutAll.slice(0, LIMIT) : heldoutAll;
  const sources: Array<{ tag: string; kind: 'generic' | 'ref' | 'gen'; file?: string }> = [
    { tag: 'generic_input', kind: 'generic' },
    { tag: 'v31_sft_brief_7b', kind: 'gen', file: path.join(RESULTS_DIR, 'eval_v3_sft_7b.jsonl') },
    { tag: 'v31_dpo_brief_7b', kind: 'gen', file: path.join(RESULTS_DIR, 'eval_v3_dpo_offline_7b.jsonl') },
    { tag: 'v31_dpo_upgrade_7b', kind: 'gen', file: path.join(RESULTS_DIR, 'eval_v3_dpo_offline_upgrade_7b.jsonl') },
    { tag: 'ref_v31', kind: 'ref' },
  ];

  const active = sources.filter((s) => s.kind !== 'gen' || (s.file && fs.existsSync(s.file)));
  fs.mkdirSync(RENDER_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await deskCtx.newPage();

  const allEvals: Record<string, EvalItem[]> = {};
  const validDirs: string[] = [];

  for (const src of active) {
    console.log(`\n=== Evaluating [${src.tag}] (${heldoutUpg.length} unseen domains) ===`);
    const genMap = new Map<string, string>();
    if (src.kind === 'gen' && src.file) {
      for (const r of readJsonl<GenRow>(src.file)) genMap.set(r.domain, r.raw_output);
    }

    const items: EvalItem[] = [];
    const ckpt = checkpointPath(src.tag);
    if (RESUME && fs.existsSync(ckpt)) {
      // Only the raw measurements are reused; nothing here depends on the compiler any more.
      items.push(...(JSON.parse(fs.readFileSync(ckpt, 'utf-8')) as EvalItem[]).map((it) => ({ ...it, renderDir: it.renderDir ? path.join(RENDER_DIR_RUN, src.tag, path.basename(it.renderDir)) : it.renderDir })));
      for (const it of items) if (it.renderDir && fs.existsSync(it.renderDir)) validDirs.push(it.renderDir);
      console.log(`  resumed ${items.length} items from ${path.relative(ROOT, ckpt)}`);
      allEvals[src.tag] = items;
      continue;
    }
    for (const h of heldoutUpg) {
      let parsed: unknown = null;
      let jsonValid = false;
      if (src.kind === 'generic') {
        parsed = h.generic_blueprint;
        jsonValid = true;
      } else if (src.kind === 'ref') {
        parsed = h.reference_blueprint;
        jsonValid = true;
      } else {
        const raw = genMap.get(h.domain);
        if (typeof raw === 'string') {
          try {
            parsed = extractJsonObject(raw);
            jsonValid = true;
          } catch {
            jsonValid = false;
          }
        }
      }

      const val = jsonValid ? validateBlueprint(parsed) : { ok: false, errors: ['invalid json'], warnings: [] };
      if (!val.ok || !val.blueprint) {
        items.push({
          tag: src.tag,
          domain: h.domain,
          jsonValid,
          schemaValid: false,
          qaPassed: false,
          qaFailedChecks: ['schema_invalid'],
          qaMaxScrollErrorPx: null,
          qaDisplayFontLoaded: false,
          qaBodyFontLoaded: false,
          allowlistBothFonts: false,
          hasShowcaseItems: false,
          scaleRatio: 0,
          scaleDisciplined: false,
          brandNotHeroHeadline: false,
          displayFamily: '',
          bodyFamily: '',
          heroStrategy: '',
          surfaceMode: '',
          craftV1Full: null,
          craftV2SiglipFull: null,
          craftV2SiglipHero: null,
          antiGoodhartReward: null,
          antiGoodhartDiversityReward: null,
        });
        continue;
      }

      const bp = val.blueprint;
      const outDir = path.resolve(RENDER_DIR_RUN, src.tag, h.domain.replace(/[^a-z0-9.-]/gi, '_'));
      fs.mkdirSync(outDir, { recursive: true });
      const htmlPath = path.join(outDir, 'index.html');
      fs.writeFileSync(path.join(outDir, 'blueprint.json'), JSON.stringify(bp, null, 2));
      fs.writeFileSync(path.join(outDir, 'stdir.json'), JSON.stringify(compileBlueprintToStdir(bp), null, 2));
      const compiled = inspectCompile(bp, { grammar: USE_GRAMMAR ? 'auto' : 'legacy', domain: h.domain });
      fs.writeFileSync(htmlPath, compiled.html, 'utf-8');
      fs.writeFileSync(
        path.join(outDir, 'compile-meta.json'),
        JSON.stringify(
          {
            compiler: COMPILER_TAG,
            heroVariants: 'strategy',
            renderer: compiled.renderer,
            grammar: compiled.design.grammar,
            grammarSource: compiled.design.grammarSource,
            grammarConfidence: compiled.design.confidence,
            grammarScore: compiled.design.grammarScore,
            runnerUp: compiled.design.runnerUp,
            signals: compiled.design.signals.slice(0, 6),
            headerStyle: compiled.design.headerStyle,
            colorPersonality: compiled.design.colorPersonality,
            industryLabel: compiled.design.industryLabel,
            ctaLabel: compiled.design.ctaLabel,
            ctaSource: compiled.design.ctaSource,
            accent: compiled.design.accent,
            accentSource: compiled.design.accentSource,
            displayFamily: compiled.design.displayFamily,
            typographySource: compiled.design.typographySource,
          },
          null,
          2,
        ),
        'utf-8',
      );

      const trace = await probeCompiledHtmlPage(page, htmlPath, outDir, {
        url: `https://${h.domain}`,
        slug: h.domain,
      });
      const v1Full = scoreCraftFromTrace(trace, { profile: 'full' }).score;
      const qa = await runBlueprintQa(browser, htmlPath, outDir);

      const scales = (bp.theme.typography.scalePx ?? []).map(Number).filter((x) => x > 0);
      const scaleRatio = scales.length >= 2 ? Math.max(...scales) / Math.min(...scales) : Number(bp.theme.typography.scaleRatio ?? 1);
      const dispFam = (bp.theme.typography.displayFamily || '').trim();
      const bodyFam = (bp.theme.typography.bodyFamily || dispFam).trim();
      const brandStr = String(bp.brandName ?? '').trim();
      const heroHl = String(bp.composition.sections[0]?.headline ?? '').trim();

      validDirs.push(outDir);
      items.push({
        tag: src.tag,
        domain: h.domain,
        jsonValid: true,
        schemaValid: true,
        qaPassed: qa.passed,
        qaFailedChecks: qa.failedChecks,
        qaMaxScrollErrorPx: qa.desktop.maxScrollErrorPx,
        qaDisplayFontLoaded: qa.desktop.displayFontLoaded,
        qaBodyFontLoaded: qa.desktop.bodyFontLoaded,
        allowlistBothFonts: V3_ALLOWLIST_FONTS.has(dispFam.toLowerCase()) && V3_ALLOWLIST_FONTS.has(bodyFam.toLowerCase()),
        hasShowcaseItems: bp.composition.sections.some((s) => Array.isArray(s.items) && s.items.length >= 2),
        scaleRatio: Math.round(scaleRatio * 100) / 100,
        scaleDisciplined: scaleRatio >= 4.0 && scaleRatio <= 8.5,
        brandNotHeroHeadline: brandStr.length >= 2 && !isMetaCopyLeak(brandStr) && brandStr.toLowerCase() !== heroHl.toLowerCase(),
        displayFamily: dispFam,
        bodyFamily: bodyFam,
        heroStrategy: String(bp.composition.heroStrategy || '').trim(),
        surfaceMode: String(bp.theme.surfaceMode || 'light').trim(),
        craftV1Full: v1Full,
        craftV2SiglipFull: null,
        craftV2SiglipHero: null,
        antiGoodhartReward: null,
        antiGoodhartDiversityReward: null,
        renderDir: outDir,
        // Report what RENDERED: a generic/collapsed spec stays on the legacy renderer even when
        // a grammar could be inferred for it.
        grammar: compiled.renderer === 'grammar' ? compiled.design.grammar : 'legacy',
        heroVariants: 'strategy',
        inferredGrammar: compiled.design.grammar,
        headerStyle: compiled.renderer === 'grammar' ? compiled.design.headerStyle : 'minimal_bar',
        renderer: compiled.renderer,
        compilerOverrides: [
          compiled.design.ctaSource === 'grammar_default' ? 'cta' : '',
          compiled.design.accentSource === 'grammar_default' ? 'accent' : '',
          compiled.design.typographySource === 'grammar_constraint' ? 'font' : '',
        ].filter(Boolean),
        _bp: bp,
        _qa: qa,
      });
    }
    allEvals[src.tag] = items;
    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    fs.writeFileSync(ckpt, JSON.stringify(items));
    console.log(`  checkpointed ${items.length} items -> ${path.relative(ROOT, ckpt)}`);
  }

  await deskCtx.close();
  await browser.close();

  console.log(`\n=== Scoring ${validDirs.length} rendered pages with Craft Verifier v2 Multimodal ===`);
  const mapSigFull = runVisualScorer(validDirs, 'siglip_full');
  const mapSigHero = runVisualScorer(validDirs, 'siglip_static_hero');

  for (const tag of Object.keys(allEvals)) {
    const items = allEvals[tag]!;
    const valid = items.filter((x) => x.schemaValid && x._bp && x._qa);
    const nV = Math.max(1, valid.length);
    const fCnt = new Map<string, number>();
    const hCnt = new Map<string, number>();
    const sCnt = new Map<string, number>();
    for (const it of valid) {
      fCnt.set(it.displayFamily.toLowerCase(), (fCnt.get(it.displayFamily.toLowerCase()) ?? 0) + 1);
      hCnt.set(it.heroStrategy.toLowerCase(), (hCnt.get(it.heroStrategy.toLowerCase()) ?? 0) + 1);
      sCnt.set(it.surfaceMode.toLowerCase(), (sCnt.get(it.surfaceMode.toLowerCase()) ?? 0) + 1);
    }
    for (const it of valid) {
      it.craftV2SiglipFull = mapSigFull.get(it.renderDir!) ?? null;
      it.craftV2SiglipHero = mapSigHero.get(it.renderDir!) ?? null;
      const agS = computeAntiGoodhartReward({
        blueprint: it._bp!,
        qa: it._qa!,
        craftV1Full: it.craftV1Full ?? 0,
        craftV2SiglipFull: it.craftV2SiglipFull ?? 0,
      });
      const agD = computeAntiGoodhartReward({
        blueprint: it._bp!,
        qa: it._qa!,
        craftV1Full: it.craftV1Full ?? 0,
        craftV2SiglipFull: it.craftV2SiglipFull ?? 0,
        batchContext: {
          displayFontFreq: (fCnt.get(it.displayFamily.toLowerCase()) ?? 0) / nV,
          heroStrategyFreq: (hCnt.get(it.heroStrategy.toLowerCase()) ?? 0) / nV,
          surfaceModeFreq: (sCnt.get(it.surfaceMode.toLowerCase()) ?? 0) / nV,
        },
      });
      it.antiGoodhartReward = agS.total;
      it.antiGoodhartDiversityReward = agD.total;
      delete it._bp;
      delete it._qa;
    }
  }

  const summarize = (items: EvalItem[]) => {
    const valid = items.filter((x) => x.schemaValid);
    const pct = (c: number, d: number) => Math.round((c / Math.max(1, d)) * 1000) / 10;
    const uncond = (fn: (x: EvalItem) => number | null) => Math.round(mean(items.map((x) => fn(x) ?? 0)) * 1000) / 1000;
    const cond = (fn: (x: EvalItem) => number | null) =>
      Math.round(mean(valid.map((x) => fn(x)!).filter((v) => v != null)) * 1000) / 1000;
    const fails: Record<string, number> = {};
    for (const it of valid) for (const c of it.qaFailedChecks) fails[c] = (fails[c] ?? 0) + 1;
    return {
      n: items.length,
      schemaValidPct: pct(valid.length, items.length),
      qa8of8PassUncondPct: pct(items.filter((x) => x.qaPassed).length, items.length),
      qa8of8PassCondPct: pct(valid.filter((x) => x.qaPassed).length, valid.length),
      qaGateFailuresValid: fails,
      maxScrollErrorPx: valid.reduce((mx, x) => Math.max(mx, x.qaMaxScrollErrorPx ?? 0), 0),
      realFontsLoadedCondPct: pct(valid.filter((x) => x.qaDisplayFontLoaded && x.qaBodyFontLoaded).length, valid.length),
      allowlistBothCondPct: pct(valid.filter((x) => x.allowlistBothFonts).length, valid.length),
      showcaseItemsCondPct: pct(valid.filter((x) => x.hasShowcaseItems).length, valid.length),
      scaleDisciplinedCondPct: pct(valid.filter((x) => x.scaleDisciplined).length, valid.length),
      brandCleanCondPct: pct(valid.filter((x) => x.brandNotHeroHeadline).length, valid.length),
      meanScaleRatioCond: Math.round(mean(valid.map((x) => x.scaleRatio)) * 100) / 100,
      compiler: COMPILER_TAG,
      heroVariants: 'strategy',
      grammarCounts: countBy(valid, (x) => x.grammar ?? 'legacy'),
      effectiveGrammars: effectiveCount(valid, (x) => x.grammar ?? 'legacy'),
      // Inferred grammar regardless of what rendered (headroom: what the grammar compiler WOULD pick).
      inferredGrammarCounts: countBy(valid, (x) => x.inferredGrammar ?? '—'),
      headerStyleCounts: countBy(valid, (x) => x.headerStyle ?? 'minimal_bar'),
      rendererCounts: countBy(valid, (x) => x.renderer ?? 'legacy'),
      pagesWithCompilerOverride: valid.filter((x) => (x.compilerOverrides ?? []).length > 0).length,
      uniqueDisplayFonts: new Set(valid.map((x) => x.displayFamily)).size,
      uniqueHeroStrategies: new Set(valid.map((x) => x.heroStrategy)).size,
      uniqueSurfaceModes: new Set(valid.map((x) => x.surfaceMode)).size,
      unconditional: {
        antiGoodhartDiversityReward: uncond((x) => x.antiGoodhartDiversityReward),
        craftV1Full: uncond((x) => x.craftV1Full),
        craftV2SiglipFull: uncond((x) => x.craftV2SiglipFull),
        craftV2SiglipHero: uncond((x) => x.craftV2SiglipHero),
      },
      conditionalValid: {
        antiGoodhartDiversityReward: cond((x) => x.antiGoodhartDiversityReward),
        craftV1Full: cond((x) => x.craftV1Full),
        craftV2SiglipFull: cond((x) => x.craftV2SiglipFull),
        craftV2SiglipHero: cond((x) => x.craftV2SiglipHero),
      },
    };
  };

  const summary: Record<string, unknown> = {};
  for (const tag of Object.keys(allEvals)) summary[tag] = summarize(allEvals[tag]!);

  const pairCmp = (tA: string, tB: string) => {
    if (!allEvals[tA] || !allEvals[tB]) return null;
    const A = allEvals[tA]!;
    const B = allEvals[tB]!;
    return {
      antiGoodhartDiv_uncond: pairedStats(A.map((x) => x.antiGoodhartDiversityReward ?? 0), B.map((x) => x.antiGoodhartDiversityReward ?? 0)),
      craftV1Full_uncond: pairedStats(A.map((x) => x.craftV1Full ?? 0), B.map((x) => x.craftV1Full ?? 0)),
      craftV2SiglipFull_uncond: pairedStats(A.map((x) => x.craftV2SiglipFull ?? 0), B.map((x) => x.craftV2SiglipFull ?? 0)),
    };
  };

  const paired = {
    v31Upgrade_minus_genericInput: pairCmp('generic_input', 'v31_dpo_upgrade_7b'),
    v31Brief_minus_genericInput: pairCmp('generic_input', 'v31_dpo_brief_7b'),
    v31DpoBrief_minus_v31SftBrief: pairCmp('v31_sft_brief_7b', 'v31_dpo_brief_7b'),
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = path.join(RESULTS_DIR, (USE_GRAMMAR ? 'ablation_v31_grammar_eval' : 'ablation_v31_eval') + RUN_SUFFIX + '.json');
  fs.writeFileSync(outPath, JSON.stringify({ evaluatedAt: new Date().toISOString(), compiler: COMPILER_TAG, summary, paired, perDomain: allEvals }, null, 2));
  console.log(`\nSaved v3.1 dual-task ablation report [${COMPILER_TAG}] -> ${outPath}`);
  console.log(JSON.stringify({ summary, paired }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
