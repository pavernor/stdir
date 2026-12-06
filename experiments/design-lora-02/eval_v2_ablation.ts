#!/usr/bin/env tsx
/**
 * Comprehensive Apples-to-Apples Ablation Evaluator for `design-lora-02` (7B) vs `design-lora-01` (3B).
 *
 * Evaluates all stages on the EXACT same 21 unseen held-out domains:
 *   - `v1_dpo_3b`      (previous 3B QLoRA SFT+DPO from design-lora-01, compiled with v2 responsive compiler)
 *   - `base_7b`        (Qwen2.5-7B-Instruct zero-shot)
 *   - `sft_7b`         (Qwen2.5-7B-Instruct QLoRA SFT on design-intent/2.0)
 *   - `dpo_offline_7b` (Qwen2.5-7B-Instruct + Offline DPO incl. Anti-Goodhart negatives)
 *   - `dpo_online_7b`  (Qwen2.5-7B-Instruct + Closed-Loop Online DPO using SigLIP + 7-Gate QA reward)
 *   - `ref_v2`         (curated v2 reference ceiling)
 *
 * Measures BOTH Craft Verifiers (v1 structural + v2 SigLIP/DINOv2) under instant scroll probing,
 * 8-Gate Desktop+Mobile QA (incl. scroll_stops_accurate + real_fonts_loaded on BOTH display & body),
 * Allowlist Real Font % (display, body, and both), Showcase `items[]` %, Meta-Copy Leak %,
 * Display Scale Ratio, and Holm–Bonferroni adjusted paired sign-test p-values!
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToHtml,
  compileBlueprintToStdir,
  extractJsonObject,
  isMetaCopyLeak,
  validateBlueprint,
  type DesignBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { runBlueprintQa } from '../../src/compiler/blueprint-qa.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP2_DIR = path.join(ROOT, 'experiments', 'design-lora-02');
const DATA_DIR = path.join(EXP2_DIR, 'data');
const RESULTS_DIR = path.join(EXP2_DIR, 'results');
const RENDER_DIR = path.join(EXP2_DIR, 'rendered', 'ablation');

const ALLOWLIST_FONTS = new Set([
  'gloock', 'crimson pro', 'young serif', 'noto serif display', 'big shoulders',
  'work sans', 'space grotesk', 'syne', 'geist mono', 'dm mono', 'jetbrains mono',
]);

interface HeldoutRow {
  domain: string;
  url: string;
  title: string;
  reference_blueprint: DesignBlueprint;
}

interface GenRow {
  domain: string;
  raw_output: string;
}

interface ItemEval {
  tag: string;
  domain: string;
  jsonValid: boolean;
  schemaValid: boolean;
  qaPassed: boolean;
  qaFailedChecks: string[];
  qaMaxScrollErrorPx: number | null;
  qaDisplayFontLoaded: boolean;
  qaBodyFontLoaded: boolean;
  allowlistDisplayFont: boolean;
  allowlistBodyFont: boolean;
  allowlistBothFonts: boolean;
  hasShowcaseItems: boolean;
  artDirClean: boolean;
  heroHeightOk: boolean;
  scaleRatio: number;
  displayFamily: string;
  bodyFamily: string;
  craftV1Full: number | null;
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

function findCraftPython(): string {
  const candidates = [
    process.env.CRAFT_PYTHON,
    path.join(os.homedir(), '.cache', 'opencode-craft-venv', 'bin', 'python3'),
    '/tmp/opencode/verifier-venv/bin/python3',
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

interface PairedStat {
  delta: number;
  se: number;
  wins: number;
  ties: number;
  losses: number;
  signP: number;
  pHolmPrimary8?: number;
  pHolmAll16?: number;
}

function pairedStats(a: number[], b: number[]): PairedStat {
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

/** Step-down Holm–Bonferroni adjusted p-values for a family of hypothesis tests. */
function applyHolmCorrection(entries: PairedStat[], field: 'pHolmPrimary8' | 'pHolmAll16'): void {
  const m = entries.length;
  const order = entries.map((e, idx) => ({ idx, p: e.signP })).sort((a, b) => a.p - b.p);
  let runningMax = 0;
  for (let rank = 0; rank < m; rank++) {
    const adj = Math.min(1.0, (m - rank) * order[rank]!.p);
    runningMax = Math.max(runningMax, adj);
    entries[order[rank]!.idx]![field] = Number(runningMax.toPrecision(4));
  }
}

async function main() {
  const heldout = readJsonl<HeldoutRow>(path.join(DATA_DIR, 'heldout_test.jsonl'));
  const sources: Array<{ tag: string; file?: string; isRef?: boolean }> = [
    { tag: 'v1_dpo_3b', file: path.join(ROOT, 'experiments', 'design-lora-01', 'results', 'eval_dpo.jsonl') },
    { tag: 'base_7b', file: path.join(RESULTS_DIR, 'eval_base_7b.jsonl') },
    { tag: 'sft_7b', file: path.join(RESULTS_DIR, 'eval_sft_7b.jsonl') },
    { tag: 'dpo_offline_7b', file: path.join(RESULTS_DIR, 'eval_dpo_offline_7b.jsonl') },
    { tag: 'dpo_online_7b', file: path.join(RESULTS_DIR, 'eval_dpo_online_7b.jsonl') },
    { tag: 'ref_v2', isRef: true },
  ];

  const activeSources = sources.filter((s) => s.isRef || (s.file && fs.existsSync(s.file)));
  fs.mkdirSync(RENDER_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await deskCtx.newPage();

  const allEvals: Record<string, ItemEval[]> = {};
  const validDirs: string[] = [];

  for (const src of activeSources) {
    console.log(`\n=== Evaluating [${src.tag}] (${heldout.length} unseen domains) ===`);
    const rowsMap = new Map<string, string | DesignBlueprint>();
    if (src.isRef) {
      for (const h of heldout) rowsMap.set(h.domain, h.reference_blueprint);
    } else {
      for (const r of readJsonl<GenRow>(src.file!)) rowsMap.set(r.domain, r.raw_output);
    }

    const items: ItemEval[] = [];
    for (const h of heldout) {
      const raw = rowsMap.get(h.domain);
      let parsed: unknown = null;
      let jsonValid = false;
      if (src.isRef) {
        parsed = raw;
        jsonValid = true;
      } else if (typeof raw === 'string') {
        try {
          parsed = extractJsonObject(raw);
          jsonValid = true;
        } catch {
          jsonValid = false;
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
          allowlistDisplayFont: false,
          allowlistBodyFont: false,
          allowlistBothFonts: false,
          hasShowcaseItems: false,
          artDirClean: false,
          heroHeightOk: false,
          scaleRatio: 0,
          displayFamily: '',
          bodyFamily: '',
          craftV1Full: null,
          craftV2SiglipFull: null,
          craftV2SiglipHero: null,
          craftV2VisualOnly: null,
        });
        continue;
      }

      const bp = val.blueprint;
      const outDir = path.resolve(RENDER_DIR, src.tag, h.domain.replace(/[^a-z0-9.-]/gi, '_'));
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
      const v1Full = scoreCraftFromTrace(trace, { profile: 'full' }).score;
      const qa = await runBlueprintQa(browser, htmlPath, outDir);

      const scales = (bp.theme.typography.scalePx ?? []).map(Number).filter((x) => x > 0);
      const scaleRatio = scales.length >= 2 ? Math.max(...scales) / Math.min(...scales) : Number(bp.theme.typography.scaleRatio ?? 1);
      const dispFam = (bp.theme.typography.displayFamily || '').trim();
      const bodyFam = (bp.theme.typography.bodyFamily || dispFam).trim();
      const allowDisp = ALLOWLIST_FONTS.has(dispFam.toLowerCase());
      const allowBody = ALLOWLIST_FONTS.has(bodyFam.toLowerCase());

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
        allowlistDisplayFont: allowDisp,
        allowlistBodyFont: allowBody,
        allowlistBothFonts: allowDisp && allowBody,
        hasShowcaseItems: bp.composition.sections.some((s) => Array.isArray(s.items) && s.items.length >= 2),
        artDirClean: !isMetaCopyLeak(bp.artDirection),
        heroHeightOk: Number(bp.composition.sections[0]?.heightScreens ?? 1.0) <= 1.0,
        scaleRatio: Math.round(scaleRatio * 100) / 100,
        displayFamily: dispFam,
        bodyFamily: bodyFam,
        craftV1Full: v1Full,
        craftV2SiglipFull: null,
        craftV2SiglipHero: null,
        craftV2VisualOnly: null,
        renderDir: outDir,
      });
    }
    allEvals[src.tag] = items;
  }

  await deskCtx.close();
  await browser.close();

  console.log(`\n=== Scoring ${validDirs.length} rendered pages with Craft Verifier v2 Multimodal (SigLIP + DINOv2) ===`);
  const mapSigFull = runVisualScorer(validDirs, 'siglip_full');
  const mapSigHero = runVisualScorer(validDirs, 'siglip_static_hero');
  const mapVisOnly = runVisualScorer(validDirs, 'visual_only_ensemble');

  for (const tag of Object.keys(allEvals)) {
    for (const it of allEvals[tag]!) {
      if (!it.renderDir) continue;
      it.craftV2SiglipFull = mapSigFull.get(it.renderDir) ?? null;
      it.craftV2SiglipHero = mapSigHero.get(it.renderDir) ?? null;
      it.craftV2VisualOnly = mapVisOnly.get(it.renderDir) ?? null;
    }
  }

  const summarize = (items: ItemEval[]) => {
    const valid = items.filter((x) => x.schemaValid);
    const pct = (c: number, d: number) => Math.round((c / Math.max(1, d)) * 1000) / 10;
    const uncond = (fn: (x: ItemEval) => number | null) => Math.round(mean(items.map((x) => fn(x) ?? 0)) * 1000) / 1000;
    const cond = (fn: (x: ItemEval) => number | null) =>
      Math.round(mean(valid.map((x) => fn(x)!).filter((v) => v != null)) * 1000) / 1000;
    const gateFailureCounts: Record<string, number> = {};
    for (const it of valid) {
      for (const chk of it.qaFailedChecks) {
        gateFailureCounts[chk] = (gateFailureCounts[chk] ?? 0) + 1;
      }
    }
    const maxScrollErr = valid.reduce((mx, x) => Math.max(mx, x.qaMaxScrollErrorPx ?? 0), 0);
    return {
      n: items.length,
      jsonValidPct: pct(items.filter((x) => x.jsonValid).length, items.length),
      schemaValidPct: pct(valid.length, items.length),
      qa8of8PassUncondPct: pct(items.filter((x) => x.qaPassed).length, items.length),
      qa8of8PassCondPct: pct(valid.filter((x) => x.qaPassed).length, valid.length),
      qaGateFailuresValid: gateFailureCounts,
      maxScrollErrorPx: maxScrollErr,
      realFontsLoadedCondPct: pct(valid.filter((x) => x.qaDisplayFontLoaded && x.qaBodyFontLoaded).length, valid.length),
      allowlistDisplayCondPct: pct(valid.filter((x) => x.allowlistDisplayFont).length, valid.length),
      allowlistBodyCondPct: pct(valid.filter((x) => x.allowlistBodyFont).length, valid.length),
      allowlistBothCondPct: pct(valid.filter((x) => x.allowlistBothFonts).length, valid.length),
      showcaseItemsCondPct: pct(valid.filter((x) => x.hasShowcaseItems).length, valid.length),
      artDirCleanCondPct: pct(valid.filter((x) => x.artDirClean).length, valid.length),
      heroHeightOkCondPct: pct(valid.filter((x) => x.heroHeightOk).length, valid.length),
      meanScaleRatioCond: Math.round(mean(valid.map((x) => x.scaleRatio)) * 100) / 100,
      uniqueDisplayFonts: new Set(valid.map((x) => x.displayFamily)).size,
      uniqueBodyFonts: new Set(valid.map((x) => x.bodyFamily)).size,
      unconditional: {
        craftV1Full: uncond((x) => x.craftV1Full),
        craftV2SiglipFull: uncond((x) => x.craftV2SiglipFull),
        craftV2SiglipHero: uncond((x) => x.craftV2SiglipHero),
        craftV2VisualOnly: uncond((x) => x.craftV2VisualOnly),
      },
      conditionalValid: {
        craftV1Full: cond((x) => x.craftV1Full),
        craftV2SiglipFull: cond((x) => x.craftV2SiglipFull),
        craftV2SiglipHero: cond((x) => x.craftV2SiglipHero),
        craftV2VisualOnly: cond((x) => x.craftV2VisualOnly),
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
      craftV1Full_uncond: pairedStats(A.map((x) => x.craftV1Full ?? 0), B.map((x) => x.craftV1Full ?? 0)),
      craftV2SiglipFull_uncond: pairedStats(A.map((x) => x.craftV2SiglipFull ?? 0), B.map((x) => x.craftV2SiglipFull ?? 0)),
      craftV2SiglipHero_uncond: pairedStats(A.map((x) => x.craftV2SiglipHero ?? 0), B.map((x) => x.craftV2SiglipHero ?? 0)),
      craftV2VisualOnly_uncond: pairedStats(A.map((x) => x.craftV2VisualOnly ?? 0), B.map((x) => x.craftV2VisualOnly ?? 0)),
    };
  };

  const paired = {
    sft7b_minus_base7b: pairCmp('base_7b', 'sft_7b'),
    offlineDpo7b_minus_sft7b: pairCmp('sft_7b', 'dpo_offline_7b'),
    onlineDpo7b_minus_offlineDpo7b: pairCmp('dpo_offline_7b', 'dpo_online_7b'),
    onlineDpo7b_minus_v1_3b: pairCmp('v1_dpo_3b', 'dpo_online_7b'),
  };

  // Apply Holm–Bonferroni multiple-testing correction across primary 8 tests (4 stage pairs × 2 primary metrics)
  // AND across all 16 tests (4 stage pairs × 4 metrics).
  const activePairs = Object.values(paired).filter((p): p is NonNullable<typeof p> => p !== null);
  const primary8: PairedStat[] = [];
  const all16: PairedStat[] = [];
  for (const p of activePairs) {
    primary8.push(p.craftV1Full_uncond, p.craftV2SiglipHero_uncond);
    all16.push(
      p.craftV1Full_uncond,
      p.craftV2SiglipFull_uncond,
      p.craftV2SiglipHero_uncond,
      p.craftV2VisualOnly_uncond,
    );
  }
  applyHolmCorrection(primary8, 'pHolmPrimary8');
  applyHolmCorrection(all16, 'pHolmAll16');

  const report = {
    evaluatedAt: new Date().toISOString(),
    protocolNote:
      'Instant scroll probe (behavior: instant + double rAF + document.fonts.ready), 8-gate QA incl. scroll_stops_accurate and real_fonts_loaded (display+body), authentic Google Fonts for all 11 allowlisted typefaces, and Holm-Bonferroni multiple-testing correction.',
    summary,
    paired,
    perDomain: allEvals,
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = path.join(RESULTS_DIR, 'ablation_v2_eval.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved v2 ablation report -> ${outPath}`);
  console.log(JSON.stringify({ summary, paired }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
