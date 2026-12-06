#!/usr/bin/env tsx
/**
 * Complete Apples-to-Apples Ablation Evaluator: `design-lora-03` (v3 Anti-Goodhart) vs v2 vs v1 (3B).
 *
 * Evaluates all arms on the EXACT same 21 unseen held-out domains through:
 *   - Upgraded multi-archetype compiler (`blueprint-compiler.ts`)
 *   - Instant-scroll Playwright probe (`blueprint-probe.ts`, 0px scroll error + real captured fonts)
 *   - 8-Gate Desktop+Mobile QA (`blueprint-qa.ts`, incl. real_fonts_loaded on BOTH display & body)
 *   - `craft-verifier-v1` (full) + `craft-verifier-v2-multimodal` (siglip_full, siglip_hero, visual_only)
 *   - `computeAntiGoodhartReward()` (content completeness, bounded scale 4-8.2x, hard QA cap, diversity!)
 *   - Exact two-sided paired sign tests with step-down Holm–Bonferroni multiple-testing correction.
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
import { runBlueprintQa, type BlueprintQaReport } from '../../src/compiler/blueprint-qa.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';
import { computeAntiGoodhartReward, V3_ALLOWLIST_FONTS } from '../../src/eval/design-reward.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP3_DIR = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA_DIR = path.join(EXP3_DIR, 'data');
const RESULTS_DIR = path.join(EXP3_DIR, 'results');
const RENDER_DIR = path.join(EXP3_DIR, 'rendered', 'ablation');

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
  showcaseItemsCount: number;
  artDirClean: boolean;
  heroHeightOk: boolean;
  scaleRatio: number;
  scaleDisciplined: boolean;
  displayFamily: string;
  bodyFamily: string;
  heroStrategy: string;
  surfaceMode: string;
  craftV1Full: number | null;
  craftV2SiglipFull: number | null;
  craftV2SiglipHero: number | null;
  craftV2VisualOnly: number | null;
  antiGoodhartReward: number | null;
  antiGoodhartDiversityReward: number | null;
  renderDir?: string;
  _bp?: DesignBlueprint;
  _qa?: BlueprintQaReport;
}

interface PairedStat {
  delta: number;
  se: number;
  wins: number;
  ties: number;
  losses: number;
  signP: number;
  pHolmPrimary?: number;
  pHolmAll?: number;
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

function applyHolm(entries: PairedStat[], field: 'pHolmPrimary' | 'pHolmAll'): void {
  const m = entries.length;
  const order = entries.map((e, idx) => ({ idx, p: e.signP })).sort((a, b) => a.p - b.p);
  let runMax = 0;
  for (let rank = 0; rank < m; rank++) {
    const adj = Math.min(1.0, (m - rank) * order[rank]!.p);
    runMax = Math.max(runMax, adj);
    entries[order[rank]!.idx]![field] = Number(runMax.toPrecision(4));
  }
}

async function main() {
  const heldout = readJsonl<HeldoutRow>(path.join(DATA_DIR, 'heldout_test.jsonl'));
  const sources: Array<{ tag: string; file?: string; isRef?: boolean }> = [
    { tag: 'v1_dpo_3b', file: path.join(ROOT, 'experiments', 'design-lora-01', 'results', 'eval_dpo.jsonl') },
    { tag: 'base_7b', file: path.join(ROOT, 'experiments', 'design-lora-02', 'results', 'eval_base_7b.jsonl') },
    { tag: 'v2_dpo_offline_7b', file: path.join(ROOT, 'experiments', 'design-lora-02', 'results', 'eval_dpo_offline_7b.jsonl') },
    { tag: 'v2_dpo_online_7b', file: path.join(ROOT, 'experiments', 'design-lora-02', 'results', 'eval_dpo_online_7b.jsonl') },
    { tag: 'v3_sft_7b', file: path.join(RESULTS_DIR, 'eval_v3_sft_7b.jsonl') },
    { tag: 'v3_dpo_offline_7b', file: path.join(RESULTS_DIR, 'eval_v3_dpo_offline_7b.jsonl') },
    { tag: 'v3_dpo_online_7b', file: path.join(RESULTS_DIR, 'eval_v3_dpo_online_7b.jsonl') },
    { tag: 'ref_v3', isRef: true },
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
          showcaseItemsCount: 0,
          artDirClean: false,
          heroHeightOk: false,
          scaleRatio: 0,
          scaleDisciplined: false,
          displayFamily: '',
          bodyFamily: '',
          heroStrategy: '',
          surfaceMode: '',
          craftV1Full: null,
          craftV2SiglipFull: null,
          craftV2SiglipHero: null,
          craftV2VisualOnly: null,
          antiGoodhartReward: null,
          antiGoodhartDiversityReward: null,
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
      const allowDisp = V3_ALLOWLIST_FONTS.has(dispFam.toLowerCase());
      const allowBody = V3_ALLOWLIST_FONTS.has(bodyFam.toLowerCase());
      const itemsCount = bp.composition.sections.reduce((acc, s) => acc + (Array.isArray(s.items) ? s.items.length : 0), 0);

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
        showcaseItemsCount: itemsCount,
        artDirClean: !isMetaCopyLeak(bp.artDirection),
        heroHeightOk: Number(bp.composition.sections[0]?.heightScreens ?? 1.0) <= 1.0,
        scaleRatio: Math.round(scaleRatio * 100) / 100,
        scaleDisciplined: scaleRatio >= 4.0 && scaleRatio <= 8.5,
        displayFamily: dispFam,
        bodyFamily: bodyFam,
        heroStrategy: String(bp.composition.heroStrategy || '').trim(),
        surfaceMode: String(bp.theme.surfaceMode || 'light').trim(),
        craftV1Full: v1Full,
        craftV2SiglipFull: null,
        craftV2SiglipHero: null,
        craftV2VisualOnly: null,
        antiGoodhartReward: null,
        antiGoodhartDiversityReward: null,
        renderDir: outDir,
        _bp: bp,
        _qa: qa,
      });
    }
    allEvals[src.tag] = items;
  }

  await deskCtx.close();
  await browser.close();

  console.log(`\n=== Scoring ${validDirs.length} rendered pages with Craft Verifier v2 Multimodal ===`);
  const mapSigFull = runVisualScorer(validDirs, 'siglip_full');
  const mapSigHero = runVisualScorer(validDirs, 'siglip_static_hero');
  const mapVisOnly = runVisualScorer(validDirs, 'visual_only_ensemble');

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
      it.craftV2VisualOnly = mapVisOnly.get(it.renderDir!) ?? null;

      const agSingle = computeAntiGoodhartReward({
        blueprint: it._bp!,
        qa: it._qa!,
        craftV1Full: it.craftV1Full ?? 0,
        craftV2SiglipFull: it.craftV2SiglipFull ?? 0,
      });
      const agDiv = computeAntiGoodhartReward({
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
      it.antiGoodhartReward = agSingle.total;
      it.antiGoodhartDiversityReward = agDiv.total;
      delete it._bp;
      delete it._qa;
    }
  }

  const summarize = (items: ItemEval[]) => {
    const valid = items.filter((x) => x.schemaValid);
    const pct = (c: number, d: number) => Math.round((c / Math.max(1, d)) * 1000) / 10;
    const uncond = (fn: (x: ItemEval) => number | null) => Math.round(mean(items.map((x) => fn(x) ?? 0)) * 1000) / 1000;
    const cond = (fn: (x: ItemEval) => number | null) =>
      Math.round(mean(valid.map((x) => fn(x)!).filter((v) => v != null)) * 1000) / 1000;
    const gateFails: Record<string, number> = {};
    for (const it of valid) for (const c of it.qaFailedChecks) gateFails[c] = (gateFails[c] ?? 0) + 1;

    return {
      n: items.length,
      jsonValidPct: pct(items.filter((x) => x.jsonValid).length, items.length),
      schemaValidPct: pct(valid.length, items.length),
      qa8of8PassUncondPct: pct(items.filter((x) => x.qaPassed).length, items.length),
      qa8of8PassCondPct: pct(valid.filter((x) => x.qaPassed).length, valid.length),
      qaGateFailuresValid: gateFails,
      maxScrollErrorPx: valid.reduce((mx, x) => Math.max(mx, x.qaMaxScrollErrorPx ?? 0), 0),
      realFontsLoadedCondPct: pct(valid.filter((x) => x.qaDisplayFontLoaded && x.qaBodyFontLoaded).length, valid.length),
      allowlistBothCondPct: pct(valid.filter((x) => x.allowlistBothFonts).length, valid.length),
      showcaseItemsCondPct: pct(valid.filter((x) => x.hasShowcaseItems).length, valid.length),
      scaleDisciplinedCondPct: pct(valid.filter((x) => x.scaleDisciplined).length, valid.length),
      meanScaleRatioCond: Math.round(mean(valid.map((x) => x.scaleRatio)) * 100) / 100,
      uniqueDisplayFonts: new Set(valid.map((x) => x.displayFamily)).size,
      uniqueHeroStrategies: new Set(valid.map((x) => x.heroStrategy)).size,
      uniqueSurfaceModes: new Set(valid.map((x) => x.surfaceMode)).size,
      unconditional: {
        antiGoodhartDiversityReward: uncond((x) => x.antiGoodhartDiversityReward),
        antiGoodhartReward: uncond((x) => x.antiGoodhartReward),
        craftV1Full: uncond((x) => x.craftV1Full),
        craftV2SiglipFull: uncond((x) => x.craftV2SiglipFull),
        craftV2SiglipHero: uncond((x) => x.craftV2SiglipHero),
        craftV2VisualOnly: uncond((x) => x.craftV2VisualOnly),
      },
      conditionalValid: {
        antiGoodhartDiversityReward: cond((x) => x.antiGoodhartDiversityReward),
        antiGoodhartReward: cond((x) => x.antiGoodhartReward),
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
      antiGoodhartDiv_uncond: pairedStats(A.map((x) => x.antiGoodhartDiversityReward ?? 0), B.map((x) => x.antiGoodhartDiversityReward ?? 0)),
      antiGoodhartSingle_uncond: pairedStats(A.map((x) => x.antiGoodhartReward ?? 0), B.map((x) => x.antiGoodhartReward ?? 0)),
      craftV1Full_uncond: pairedStats(A.map((x) => x.craftV1Full ?? 0), B.map((x) => x.craftV1Full ?? 0)),
      craftV2SiglipFull_uncond: pairedStats(A.map((x) => x.craftV2SiglipFull ?? 0), B.map((x) => x.craftV2SiglipFull ?? 0)),
    };
  };

  const paired = {
    v3OfflineDpo_minus_v3Sft: pairCmp('v3_sft_7b', 'v3_dpo_offline_7b'),
    v3OnlineDpo_minus_v3OfflineDpo: pairCmp('v3_dpo_offline_7b', 'v3_dpo_online_7b'),
    v3OnlineDpo_minus_v2OnlineDpo: pairCmp('v2_dpo_online_7b', 'v3_dpo_online_7b'),
    v3OnlineDpo_minus_v1_3b: pairCmp('v1_dpo_3b', 'v3_dpo_online_7b'),
    v3OfflineDpo_minus_v2OfflineDpo: pairCmp('v2_dpo_offline_7b', 'v3_dpo_offline_7b'),
  };

  const activePairs = Object.values(paired).filter((p): p is NonNullable<typeof p> => p !== null);
  const primaryList: PairedStat[] = [];
  const allList: PairedStat[] = [];
  for (const p of activePairs) {
    primaryList.push(p.antiGoodhartDiv_uncond, p.craftV2SiglipFull_uncond);
    allList.push(p.antiGoodhartDiv_uncond, p.antiGoodhartSingle_uncond, p.craftV1Full_uncond, p.craftV2SiglipFull_uncond);
  }
  if (primaryList.length > 0) applyHolm(primaryList, 'pHolmPrimary');
  if (allList.length > 0) applyHolm(allList, 'pHolmAll');

  const report = {
    evaluatedAt: new Date().toISOString(),
    protocolNote:
      'v3 Anti-Goodhart evaluation: multi-archetype compiler, instant scroll (0px), real capturedAssets.fonts, 8-Gate QA (disp+body real_fonts_loaded), AntiGoodhartReward + Holm-Bonferroni.',
    summary,
    paired,
    perDomain: allEvals,
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = path.join(RESULTS_DIR, 'ablation_v3_eval.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved v3 ablation report -> ${outPath}`);
  console.log(JSON.stringify({ summary, paired }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
