#!/usr/bin/env tsx
/**
 * Anti-Goodhart Closed-Loop Online DPO Reward Engine (`design-lora-03`).
 *
 * Scores every PC-B rollout candidate (`online_rollouts_v3.jsonl`) through:
 *   1. Upgraded multi-archetype compiler (`blueprint-compiler.ts`)
 *   2. Instant-scroll Playwright probe (`blueprint-probe.ts`, 0px scroll error + real captured font count)
 *   3. 8-Gate Desktop+Mobile QA (`blueprint-qa.ts`, incl. real_fonts_loaded on BOTH display & body)
 *   4. Multi-stop full-page `craft-v2 siglip_full` + `craft-v1 full`
 *   5. `computeAntiGoodhartReward()` with batch-frequency diversity regularization (blocks monoculture,
 *      blocks empty showcase `items[]`, blocks runaway >8.2x scale, hard-caps any QA failure <= 0.25!).
 *
 * Constructs clean, diversity-preserving Online DPO pairs (`data/online_dpo_pairs_v3.jsonl`).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToHtml,
  extractJsonObject,
  validateBlueprint,
  type DesignBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { runBlueprintQa, type BlueprintQaReport } from '../../src/compiler/blueprint-qa.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';
import { computeAntiGoodhartReward, type DesignRewardBreakdown } from '../../src/eval/design-reward.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP_DIR = path.join(ROOT, 'experiments', 'design-lora-03');
const DATA_DIR = path.join(EXP_DIR, 'data');
const RESULTS_DIR = path.join(EXP_DIR, 'results');
const ROLLOUT_RENDER_DIR = path.join(EXP_DIR, 'rendered', 'rollouts');

interface RolloutRow {
  domain: string;
  sample_idx: number;
  raw_output: string;
}

interface SftRow {
  task: string;
  domain: string;
  messages: Array<{ role: string; content: string }>;
}

interface CandidateRecord {
  domain: string;
  sampleIdx: number;
  rawOutput: string;
  schemaValid: boolean;
  bp?: DesignBlueprint;
  qa?: BlueprintQaReport;
  craftV1Full: number;
  craftV2SiglipFull: number;
  reward: number;
  breakdown?: DesignRewardBreakdown;
  renderDir?: string;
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

function scoreVisualBatch(dirs: string[], recipe: string): Map<string, number> {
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

async function main() {
  const rolloutsPath = path.join(RESULTS_DIR, 'online_rollouts_v3.jsonl');
  if (!fs.existsSync(rolloutsPath)) throw new Error(`Missing ${rolloutsPath}`);

  const rollouts: RolloutRow[] = fs
    .readFileSync(rolloutsPath, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as RolloutRow);

  const sftRows: SftRow[] = fs
    .readFileSync(path.join(DATA_DIR, 'sft_train.jsonl'), 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as SftRow);
  const briefByDomain = new Map<string, { system: string; user: string; refJson: string }>();
  for (const r of sftRows) {
    if (r.task === 'brief_to_blueprint') {
      briefByDomain.set(r.domain, {
        system: r.messages[0]!.content,
        user: r.messages[1]!.content,
        refJson: r.messages[2]!.content,
      });
    }
  }

  fs.mkdirSync(ROLLOUT_RENDER_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await deskCtx.newPage();

  const cands: CandidateRecord[] = [];
  const validDirs: string[] = [];

  console.log(`Rendering & scoring ${rollouts.length} v3 rollout candidates (instant scroll + 8-Gate QA)...`);
  for (let idx = 0; idx < rollouts.length; idx++) {
    const r = rollouts[idx]!;
    let parsed: unknown = null;
    try {
      parsed = extractJsonObject(r.raw_output);
    } catch {
      cands.push({
        domain: r.domain,
        sampleIdx: r.sample_idx,
        rawOutput: r.raw_output,
        schemaValid: false,
        craftV1Full: 0,
        craftV2SiglipFull: 0,
        reward: -1.0,
      });
      continue;
    }

    const val = validateBlueprint(parsed);
    if (!val.ok || !val.blueprint) {
      cands.push({
        domain: r.domain,
        sampleIdx: r.sample_idx,
        rawOutput: r.raw_output,
        schemaValid: false,
        craftV1Full: 0,
        craftV2SiglipFull: 0,
        reward: -0.5,
      });
      continue;
    }

    const bp = val.blueprint;
    const outDir = path.resolve(ROLLOUT_RENDER_DIR, `${r.domain.replace(/[^a-z0-9.-]/gi, '_')}_s${r.sample_idx}`);
    fs.mkdirSync(outDir, { recursive: true });
    const htmlPath = path.join(outDir, 'index.html');
    // Pinned to the legacy renderer: this script measures a published baseline and must keep
      // rendering what it measured (the compiler default is now the grammar-aware `auto`).
      fs.writeFileSync(htmlPath, compileBlueprintToHtml(bp, { grammar: 'legacy' }), 'utf-8');

    const trace = await probeCompiledHtmlPage(page, htmlPath, outDir, {
      url: `https://${r.domain}`,
      slug: r.domain,
    });
    const v1 = scoreCraftFromTrace(trace, { profile: 'full' }).score;
    const qa = await runBlueprintQa(browser, htmlPath, outDir);

    validDirs.push(outDir);
    cands.push({
      domain: r.domain,
      sampleIdx: r.sample_idx,
      rawOutput: JSON.stringify(bp),
      schemaValid: true,
      bp,
      qa,
      craftV1Full: v1,
      craftV2SiglipFull: 0,
      reward: 0,
      renderDir: outDir,
    });

    if ((idx + 1) % 24 === 0 || idx + 1 === rollouts.length) {
      console.log(`  rendered ${idx + 1}/${rollouts.length} candidates...`);
    }
  }

  await deskCtx.close();
  await browser.close();

  console.log(`Running multi-stop full-page SigLIP (siglip_full) on ${validDirs.length} valid renders...`);
  const sigFullMap = scoreVisualBatch(validDirs, 'siglip_full');

  // Compute pool-wide frequencies for anti-collapse diversity regularization!
  const validCands = cands.filter((c) => c.schemaValid && c.bp && c.qa);
  const fontCounts = new Map<string, number>();
  const heroCounts = new Map<string, number>();
  const surfCounts = new Map<string, number>();
  for (const c of validCands) {
    const f = (c.bp!.theme.typography.displayFamily || '').toLowerCase().trim();
    const h = (c.bp!.composition.heroStrategy || '').toLowerCase().trim();
    const s = (c.bp!.theme.surfaceMode || 'light').toLowerCase().trim();
    fontCounts.set(f, (fontCounts.get(f) ?? 0) + 1);
    heroCounts.set(h, (heroCounts.get(h) ?? 0) + 1);
    surfCounts.set(s, (surfCounts.get(s) ?? 0) + 1);
  }
  const nValid = Math.max(1, validCands.length);

  for (const c of validCands) {
    c.craftV2SiglipFull = sigFullMap.get(c.renderDir!) ?? 0.5;
    const f = (c.bp!.theme.typography.displayFamily || '').toLowerCase().trim();
    const h = (c.bp!.composition.heroStrategy || '').toLowerCase().trim();
    const s = (c.bp!.theme.surfaceMode || 'light').toLowerCase().trim();
    const bd = computeAntiGoodhartReward({
      blueprint: c.bp!,
      qa: c.qa!,
      craftV1Full: c.craftV1Full,
      craftV2SiglipFull: c.craftV2SiglipFull,
      batchContext: {
        displayFontFreq: (fontCounts.get(f) ?? 0) / nValid,
        heroStrategyFreq: (heroCounts.get(h) ?? 0) / nValid,
        surfaceModeFreq: (surfCounts.get(s) ?? 0) / nValid,
      },
    });
    c.breakdown = bd;
    c.reward = bd.total;
  }

  // Group by domain and build Anti-Goodhart preference pairs!
  const byDom = new Map<string, CandidateRecord[]>();
  for (const c of cands) {
    const arr = byDom.get(c.domain) ?? [];
    arr.push(c);
    byDom.set(c.domain, arr);
  }

  const pairs: Array<Record<string, unknown>> = [];
  const chosenFonts = new Map<string, number>();
  const chosenHeroes = new Map<string, number>();
  let selfPairs = 0;
  let refAnchorPairs = 0;

  for (const [dom, group] of byDom.entries()) {
    const meta = briefByDomain.get(dom);
    if (!meta) continue;
    const sorted = [...group].sort((a, b) => b.reward - a.reward);
    const best = sorted[0]!;
    const worst = sorted[sorted.length - 1]!;

    // Strict anti-Goodhart admission gate for self-pairs:
    // chosen MUST pass 8/8 QA, have populated showcase items[] (if showcase exists),
    // have bounded scaleRatio <= 8.5x, AND beat worst by >= 0.05!
    const bestClean =
      best.schemaValid &&
      best.breakdown &&
      best.breakdown.qaHardPassed &&
      best.breakdown.diagnostics.bothFontsAllowlisted &&
      best.breakdown.diagnostics.scaleRatio <= 8.5 &&
      (!best.breakdown.diagnostics.hasShowcaseSection || best.breakdown.diagnostics.showcaseItemsCount >= 2);

    if (bestClean && best.reward - worst.reward >= 0.05 && worst.rawOutput.trim().length > 20) {
      const df = best.bp!.theme.typography.displayFamily;
      const hs = best.bp!.composition.heroStrategy;
      chosenFonts.set(df, (chosenFonts.get(df) ?? 0) + 1);
      chosenHeroes.set(hs, (chosenHeroes.get(hs) ?? 0) + 1);
      pairs.push({
        domain: dom,
        source: 'online_v3_self_pair',
        chosen_reward: best.reward,
        rejected_reward: worst.reward,
        reward_gap: Math.round((best.reward - worst.reward) * 1000) / 1000,
        prompt: [
          { role: 'system', content: meta.system },
          { role: 'user', content: meta.user },
        ],
        chosen: [{ role: 'assistant', content: best.rawOutput }],
        rejected: [{ role: 'assistant', content: worst.rawOutput }],
      });
      selfPairs++;
    } else if (worst.rawOutput.trim().length > 20 && (!worst.breakdown?.qaHardPassed || worst.reward < 0.78)) {
      const refObj = JSON.parse(meta.refJson) as DesignBlueprint;
      chosenFonts.set(refObj.theme.typography.displayFamily, (chosenFonts.get(refObj.theme.typography.displayFamily) ?? 0) + 1);
      chosenHeroes.set(refObj.composition.heroStrategy, (chosenHeroes.get(refObj.composition.heroStrategy) ?? 0) + 1);
      pairs.push({
        domain: dom,
        source: 'online_v3_ref_anchor',
        chosen_reward: 0.95,
        rejected_reward: worst.reward,
        reward_gap: Math.round((0.95 - worst.reward) * 1000) / 1000,
        prompt: [
          { role: 'system', content: meta.system },
          { role: 'user', content: meta.user },
        ],
        chosen: [{ role: 'assistant', content: meta.refJson }],
        rejected: [{ role: 'assistant', content: worst.rawOutput }],
      });
      refAnchorPairs++;
    }
  }

  const outPairsPath = path.join(DATA_DIR, 'online_dpo_pairs_v3.jsonl');
  fs.writeFileSync(outPairsPath, pairs.map((p) => JSON.stringify(p)).join('\n') + '\n', 'utf-8');

  const summary = {
    total_rollouts: cands.length,
    valid_schema: validCands.length,
    qa8of8_passed: validCands.filter((c) => c.qa!.passed).length,
    with_items_pct:
      Math.round(
        (validCands.filter((c) => (c.breakdown?.diagnostics.showcaseItemsCount ?? 0) >= 2).length / nValid) * 1000,
      ) / 10,
    mean_anti_goodhart_reward:
      Math.round((validCands.reduce((a, c) => a + c.reward, 0) / nValid) * 1000) / 1000,
    pairs_constructed: pairs.length,
    self_pairs: selfPairs,
    ref_anchor_pairs: refAnchorPairs,
    chosen_display_fonts: Object.fromEntries(chosenFonts),
    chosen_hero_strategies: Object.fromEntries(chosenHeroes),
    out_path: outPairsPath,
  };
  fs.writeFileSync(path.join(RESULTS_DIR, 'online_rollout_summary_v3.json'), JSON.stringify(summary, null, 2));
  console.log('\n=== V3 ANTI-GOODHART ONLINE ROLLOUT SCORING COMPLETE ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
