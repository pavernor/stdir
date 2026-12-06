#!/usr/bin/env tsx
/**
 * Closed-Loop Online DPO Reward Engine (`design-lora-02`).
 *
 * Takes PC-B's sampled candidate rollouts (`online_rollouts.jsonl`, K=4 candidates per brief),
 * compiles every candidate deterministically through `compileBlueprintToHtml`, renders it in
 * headless Playwright Chromium at BOTH 1440×900 desktop AND 390×844 mobile, and scores it with:
 *   1. `craft-verifier-v1` (structural + kinetics)
 *   2. `craft-verifier-v2-multimodal` (frozen SigLIP visual hero + multi-stop)
 *   3. `blueprint-qa` (7-Gate Desktop+Mobile Usability & Content Hygiene QA)
 *   4. Design-intent intrinsic checks (allowlisted real typeface, scaleRatio >= 4x, showcase items[])
 *
 * Pairs the highest-reward passing candidate (`chosen`) against the lowest-reward candidate
 * (`rejected`) for every brief where reward gap >= 0.08 -> writes `data/online_dpo_pairs.jsonl`!
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToHtml,
  extractJsonObject,
  isMetaCopyLeak,
  validateBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { runBlueprintQa } from '../../src/compiler/blueprint-qa.js';
import { scoreCraftFromTrace } from '../../src/eval/craft-verifier.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP_DIR = path.join(ROOT, 'experiments', 'design-lora-02');
const DATA_DIR = path.join(EXP_DIR, 'data');
const RESULTS_DIR = path.join(EXP_DIR, 'results');
const ROLLOUT_RENDER_DIR = path.join(EXP_DIR, 'rendered', 'rollouts');

const ALLOWLIST_FONTS = new Set([
  'gloock', 'crimson pro', 'young serif', 'noto serif display', 'big shoulders',
  'work sans', 'space grotesk', 'syne', 'geist mono', 'dm mono', 'jetbrains mono',
]);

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

interface ScoredCandidate {
  domain: string;
  sampleIdx: number;
  rawOutput: string;
  schemaValid: boolean;
  craftV1Full: number;
  craftV2SiglipHero: number;
  qaPassFrac: number;
  qaAllPassed: boolean;
  allowlistFont: boolean;
  hasItems: boolean;
  scaleRatio: number;
  reward: number;
  renderDir?: string;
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
  const rolloutsPath = path.join(RESULTS_DIR, 'online_rollouts.jsonl');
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

  const scored: ScoredCandidate[] = [];
  const validDirs: string[] = [];

  console.log(`Scoring ${rollouts.length} online rollout candidates via Playwright + Craft v1 + 7-Gate QA...`);
  for (let idx = 0; idx < rollouts.length; idx++) {
    const r = rollouts[idx]!;
    let parsed: unknown = null;
    try {
      parsed = extractJsonObject(r.raw_output);
    } catch {
      scored.push({
        domain: r.domain,
        sampleIdx: r.sample_idx,
        rawOutput: r.raw_output,
        schemaValid: false,
        craftV1Full: 0,
        craftV2SiglipHero: 0,
        qaPassFrac: 0,
        qaAllPassed: false,
        allowlistFont: false,
        hasItems: false,
        scaleRatio: 0,
        reward: -1.0,
      });
      continue;
    }

    const val = validateBlueprint(parsed);
    if (!val.ok || !val.blueprint) {
      scored.push({
        domain: r.domain,
        sampleIdx: r.sample_idx,
        rawOutput: r.raw_output,
        schemaValid: false,
        craftV1Full: 0,
        craftV2SiglipHero: 0,
        qaPassFrac: 0,
        qaAllPassed: false,
        allowlistFont: false,
        hasItems: false,
        scaleRatio: 0,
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

    const dispLow = (bp.theme.typography.displayFamily || '').toLowerCase().trim();
    const allowlistFont = ALLOWLIST_FONTS.has(dispLow);
    const scales = (bp.theme.typography.scalePx || []).map(Number).filter((x) => x > 0);
    const scaleRatio = scales.length >= 2 ? Math.max(...scales) / Math.min(...scales) : 1;
    const hasItems = bp.composition.sections.some((s) => Array.isArray(s.items) && s.items.length >= 2);
    const metaInArtDir = isMetaCopyLeak(bp.artDirection);
    const heroOk = (bp.composition.sections[0]?.heightScreens ?? 1.0) <= 1.0;

    const qaPassFrac = (qa.checks.length - qa.failedChecks.length) / Math.max(1, qa.checks.length);
    const bonus =
      (allowlistFont ? 0.12 : -0.15) +
      (scaleRatio >= 4.0 ? 0.08 : -0.1) +
      (hasItems ? 0.08 : 0.0) +
      (metaInArtDir ? -0.18 : 0.04) +
      (heroOk ? 0.04 : -0.12);

    validDirs.push(outDir);
    scored.push({
      domain: r.domain,
      sampleIdx: r.sample_idx,
      rawOutput: JSON.stringify(bp),
      schemaValid: true,
      craftV1Full: v1,
      craftV2SiglipHero: 0, // filled in batched SigLIP pass below
      qaPassFrac,
      qaAllPassed: qa.passed,
      allowlistFont,
      hasItems,
      scaleRatio,
      reward: bonus, // partial; final combined after SigLIP pass
      renderDir: outDir,
    });

    if ((idx + 1) % 24 === 0 || idx + 1 === rollouts.length) {
      console.log(`  rendered ${idx + 1}/${rollouts.length} candidates...`);
    }
  }

  await deskCtx.close();
  await browser.close();

  // Batched SigLIP multimodal visual reward pass
  console.log(`Running batched frozen SigLIP visual reward on ${validDirs.length} valid renders...`);
  const sigMap = scoreVisualBatch(validDirs, 'siglip_static_hero');

  for (const c of scored) {
    if (!c.schemaValid || !c.renderDir) continue;
    const sig = sigMap.get(c.renderDir) ?? 0.5;
    c.craftV2SiglipHero = sig;
    // Composite closed-loop reward: SigLIP visual (0.45) + Craft v1 (0.20) + 7-Gate QA (0.35) + design-intent bonus
    const qaPenalty = c.qaAllPassed ? 0.0 : -0.35;
    c.reward = Math.round((0.45 * sig + 0.2 * c.craftV1Full + 0.35 * c.qaPassFrac + qaPenalty + c.reward) * 10000) / 10000;
  }

  // Group by domain and construct clean Online DPO preference pairs!
  const byDom = new Map<string, ScoredCandidate[]>();
  for (const c of scored) {
    const arr = byDom.get(c.domain) ?? [];
    arr.push(c);
    byDom.set(c.domain, arr);
  }

  const pairs: Array<Record<string, unknown>> = [];
  let selfPairs = 0;
  let refFallbackPairs = 0;

  for (const [dom, cands] of byDom.entries()) {
    const meta = briefByDomain.get(dom);
    if (!meta) continue;
    const sorted = [...cands].sort((a, b) => b.reward - a.reward);
    const best = sorted[0]!;
    const worst = sorted[sorted.length - 1]!;

    // Only train on valid non-degenerate chosen candidates; if all K candidates failed or were weak, anchor chosen to ground-truth curated blueprint vs worst rollout!
    if (best.schemaValid && best.qaAllPassed && best.reward - worst.reward >= 0.06 && worst.rawOutput.trim().length > 20) {
      pairs.push({
        domain: dom,
        source: 'online_self_pair',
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
    } else if (worst.rawOutput.trim().length > 20 && (!worst.qaAllPassed || worst.reward < 0.72)) {
      pairs.push({
        domain: dom,
        source: 'online_ref_anchor',
        chosen_reward: 1.0,
        rejected_reward: worst.reward,
        reward_gap: Math.round((1.0 - worst.reward) * 1000) / 1000,
        prompt: [
          { role: 'system', content: meta.system },
          { role: 'user', content: meta.user },
        ],
        chosen: [{ role: 'assistant', content: meta.refJson }],
        rejected: [{ role: 'assistant', content: worst.rawOutput }],
      });
      refFallbackPairs++;
    }
  }

  const outPairsPath = path.join(DATA_DIR, 'online_dpo_pairs.jsonl');
  fs.writeFileSync(outPairsPath, pairs.map((p) => JSON.stringify(p)).join('\n') + '\n', 'utf-8');

  const valid = scored.filter((c) => c.schemaValid);
  const summary = {
    total_rollouts: scored.length,
    valid_schema: valid.length,
    qa_all_passed: valid.filter((c) => c.qaAllPassed).length,
    allowlist_font_pct: Math.round((valid.filter((c) => c.allowlistFont).length / Math.max(1, valid.length)) * 1000) / 10,
    with_items_pct: Math.round((valid.filter((c) => c.hasItems).length / Math.max(1, valid.length)) * 1000) / 10,
    mean_siglip_hero: Math.round((valid.reduce((a, c) => a + c.craftV2SiglipHero, 0) / Math.max(1, valid.length)) * 1000) / 1000,
    pairs_constructed: pairs.length,
    self_pairs: selfPairs,
    ref_anchor_pairs: refFallbackPairs,
    out_path: outPairsPath,
  };
  fs.writeFileSync(path.join(RESULTS_DIR, 'online_rollout_summary.json'), JSON.stringify(summary, null, 2));
  console.log('\n=== ONLINE ROLLOUT SCORING COMPLETE ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
