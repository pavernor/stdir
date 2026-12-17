#!/usr/bin/env tsx
/**
 * Rank candidate `design-intent/1.0` blueprints using Brief-Fit + optional Playwright QA gates,
 * pick K genuinely diverse winners (`selectDiverseTopK`), compile each variant (HTML + ST-DIR +
 * optional Vite/React 19/Tailwind v4 project), and emit a side-by-side `gallery.html` picker.
 *
 * Usage:
 *   npx tsx scripts/rank-variants.ts --candidates-dir tmp/pool --brief brief.txt \
 *     --variants 3 --out out/my-site [--react] [--render] [--grammar auto] [--domain acme.dev] [--json]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import {
  compileBlueprintToStdir,
  extractJsonObject,
  inspectCompile,
  validateBlueprint,
  type CompileOptions,
  type DesignBlueprint,
} from '../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../src/compiler/blueprint-probe.js';
import { runBlueprintQa, type BlueprintQaReport } from '../src/compiler/blueprint-qa.js';
import { applyAssetManifest, syncLocalAssets, writeReactProject, type AssetManifest } from '../src/compiler/react-compiler.js';
import {
  DEFAULT_BRIEF_FIT_WEIGHTS,
  deserializeBriefDesignPrior,
  fitBriefDesignPrior,
  rankCandidates,
  selectDiverseTopK,
  type BriefDesignPrior,
  type BriefFitExample,
  type RankCandidateInput,
  type RankedCandidate,
  type SerializedBriefDesignPrior,
} from '../src/eval/brief-fit.js';
import { scoreCraftFromTrace } from '../src/eval/craft-verifier.js';
import { blueprintDistance } from '../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PRIOR_TRAIN = path.join(ROOT, 'experiments', 'design-lora-03', 'data_v31', 'sft_train.jsonl');
/** Frozen prior exported from the 122-domain corpus, committed so a fresh clone ranks identically. */
const DEFAULT_PRIOR_JSON = path.join(ROOT, 'models', 'brief-fit-prior-v31.json');

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openInBrowser(targetPath: string): boolean {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) return false;
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [abs], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    }
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', abs], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    }
    if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
      const child = spawn('xdg-open', [abs], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function usage(): never {
  console.error(
    'Usage: npx tsx scripts/rank-variants.ts [--candidates-dir <dir> | --candidates a.json,b.json | <file.json>...] ' +
      '[--brief <file.txt> | --brief-text <text>] [--variants <K>] [--min-distance <0.15>] ' +
      '[--out <dir>] [--react] [--render] [--strict-qa] [--open] [--grammar auto|legacy|<name>] [--domain <host>] ' +
      '[--assets <manifest.json>] [--no-fallbacks] [--hero-variants strategy|content] [--prior-train <jsonl>] [--json]',
  );
  process.exit(2);
}

/**
 * Load the brief-conditional design prior.
 *
 * Resolution order: an explicit `--prior-train` JSONL (research path) → the committed frozen prior
 * `models/brief-fit-prior-v31.json` → an empty prior. The frozen JSON matters: on a fresh clone the
 * training JSONL is absent, and an empty prior silently zeroes every `designFit` z-score, which is
 * not the ranker the paper evaluated.
 */
export function loadDefaultPrior(trainPath: string = DEFAULT_PRIOR_TRAIN): {
  prior: BriefDesignPrior;
  trainCount: number;
  source: 'train-jsonl' | 'frozen-json' | 'empty';
} {
  if (trainPath && fs.existsSync(trainPath)) {
    const examples: BriefFitExample[] = [];
    const lines = fs.readFileSync(trainPath, 'utf-8').split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const row = JSON.parse(line) as { task?: string; domain?: string; messages?: Array<{ role: string; content: string }> };
        if (row.task !== 'brief_to_blueprint' || !row.messages || row.messages.length < 3) continue;
        const val = validateBlueprint(extractJsonObject(row.messages[2]!.content));
        if (!val.ok || !val.blueprint) continue;
        examples.push({
          domain: String(row.domain ?? ''),
          brief: String(row.messages[1]!.content ?? ''),
          blueprint: val.blueprint,
        });
      } catch {
        /* skip malformed training line */
      }
    }
    if (examples.length > 0) {
      return { prior: fitBriefDesignPrior(examples), trainCount: examples.length, source: 'train-jsonl' };
    }
  }
  if (fs.existsSync(DEFAULT_PRIOR_JSON)) {
    try {
      const frozen = JSON.parse(fs.readFileSync(DEFAULT_PRIOR_JSON, 'utf-8')) as SerializedBriefDesignPrior;
      const prior = deserializeBriefDesignPrior(frozen);
      return { prior, trainCount: prior.rows.length, source: 'frozen-json' };
    } catch (err) {
      console.error(`[rank-variants] ignoring unreadable ${path.relative(ROOT, DEFAULT_PRIOR_JSON)}: ${String(err)}`);
    }
  }
  return { prior: fitBriefDesignPrior([]), trainCount: 0, source: 'empty' };
}

export interface VariantSummary {
  rank: number;
  variantDir: string;
  candidateId: string;
  score: number;
  qaPassed: boolean | null;
  qaGates: string | null;
  qaFailedChecks: string[];
  craftScore: number | null;
  grammar: string;
  displayFamily: string;
  bodyFamily: string;
  surfaceMode: string;
  heroStrategy: string;
  overrides: string[];
  distanceFromTop1: number;
  colors: DesignBlueprint['theme']['colors'];
  htmlPath: string;
  blueprintPath: string;
  reactDir: string | null;
}

export function renderVariantsGalleryHtml(opts: {
  briefSummary: string;
  poolSize: number;
  variants: VariantSummary[];
}): string {
  const cards = opts.variants
    .map((v) => {
      const swatches = [v.colors.ground, v.colors.surface, v.colors.ink, v.colors.muted, v.colors.accent]
        .filter(Boolean)
        .map(
          (hex) =>
            `<span class="swatch" title="${escHtml(hex)}" style="background:${escHtml(hex)}"></span>`,
        )
        .join('');
      const failedTail = v.qaFailedChecks.length ? `: ${v.qaFailedChecks.join(', ')}` : '';
      const qaBadge =
        v.qaPassed === null
          ? '<span class="pill pill-muted">QA: not rendered</span>'
          : v.qaPassed
            ? `<span class="pill pill-pass">QA PASS (${escHtml(v.qaGates)})</span>`
            : `<span class="pill pill-fail">QA FAIL (${escHtml(v.qaGates)}${escHtml(failedTail)})</span>`;
      const overridesBadge =
        v.overrides.length === 0
          ? '<span class="pill pill-pass">0 overrides</span>'
          : `<span class="pill pill-warn">${v.overrides.length} override (${escHtml(v.overrides.join(', '))})</span>`;
      const relHtml = `./${v.variantDir}/index.html`;
      const relBp = `./${v.variantDir}/blueprint.json`;
      const reactLink = v.reactDir
        ? `<span class="meta-chip">React: <code>${escHtml(v.variantDir)}/react</code></span>`
        : '';
      return `
      <article class="card">
        <header class="card-head">
          <div>
            <span class="rank">#${v.rank}${v.rank === 1 ? ' · Recommended' : ''}</span>
            <h2>${escHtml(v.grammar.replace(/_/g, ' '))}</h2>
            <p class="sub">${escHtml(v.displayFamily)} + ${escHtml(v.bodyFamily)} · ${escHtml(v.surfaceMode)} · ${escHtml(v.heroStrategy.replace(/_/g, ' '))}</p>
          </div>
          <div class="swatches">${swatches}</div>
        </header>
        <div class="badges">
          <span class="pill">Brief-Fit ${v.score >= 0 ? '+' : ''}${v.score.toFixed(2)}</span>
          ${overridesBadge}
          ${qaBadge}
          ${v.rank > 1 ? `<span class="pill pill-muted">Δ from #1: ${v.distanceFromTop1.toFixed(2)}</span>` : ''}
        </div>
        <div class="preview-wrap">
          <iframe src="${escHtml(relHtml)}" title="Variant ${v.rank} preview" loading="lazy"></iframe>
        </div>
        <footer class="card-foot">
          <div class="links">
            <a class="btn-primary" href="${escHtml(relHtml)}" target="_blank" rel="noopener">Open Full Preview ↗</a>
            <a class="btn-ghost" href="${escHtml(relBp)}" target="_blank" rel="noopener">Blueprint JSON</a>
          </div>
          ${reactLink}
        </footer>
      </article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Design Variants Gallery (${opts.variants.length} picks from ${opts.poolSize} candidates)</title>
  <style>
    :root { --bg: #0f1115; --card: #171a21; --line: rgba(255,255,255,0.1); --fg: #f3f4f6; --muted: #9ca3af; --accent: #38bdf8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
    .wrap { max-width: 1520px; margin: 0 auto; padding: 32px 24px 64px; }
    .top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; border-bottom: 1px solid var(--line); padding-bottom: 20px; margin-bottom: 28px; }
    .top h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: -0.02em; }
    .top p { margin: 0; color: var(--muted); max-width: 80ch; font-size: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 24px; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
    .card-head { padding: 18px 18px 10px; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
    .rank { display: inline-block; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--accent); font-weight: 600; margin-bottom: 4px; }
    .card-head h2 { margin: 0 0 4px; font-size: 18px; text-transform: capitalize; }
    .sub { margin: 0; font-size: 13px; color: var(--muted); }
    .swatches { display: flex; gap: 5px; flex-shrink: 0; padding-top: 4px; }
    .swatch { width: 18px; height: 18px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.22); }
    .badges { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 18px 14px; }
    .pill { font-size: 12px; padding: 3px 8px; border-radius: 999px; background: rgba(255,255,255,0.08); color: var(--fg); }
    .pill-pass { background: rgba(34,197,94,0.18); color: #86efac; }
    .pill-warn { background: rgba(250,204,21,0.16); color: #fde047; }
    .pill-fail { background: rgba(239,68,68,0.2); color: #fca5a5; }
    .pill-muted { background: rgba(255,255,255,0.05); color: var(--muted); }
    .preview-wrap { position: relative; width: 100%; height: 384px; overflow: hidden; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); background: var(--bg); }
    .preview-wrap iframe { width: 1440px; height: 1200px; border: 0; transform: scale(0.32); transform-origin: top left; pointer-events: none; display: block; }
    .card-foot { padding: 14px 18px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; }
    .links { display: flex; gap: 10px; align-items: center; }
    .btn-primary { background: var(--fg); color: #0f1115; text-decoration: none; font-size: 13px; font-weight: 600; padding: 7px 12px; border-radius: 6px; }
    .btn-ghost { color: var(--fg); text-decoration: none; font-size: 13px; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; }
    .meta-chip { font-size: 12px; color: var(--muted); }
    code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; color: var(--fg); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <div>
        <h1>Selected Design Variants (${opts.variants.length} of ${opts.poolSize})</h1>
        <p>${escHtml(opts.briefSummary)}</p>
      </div>
      <div class="meta-chip">Winner #1 is also copied to <code>./index.html</code></div>
    </div>
    <div class="grid">${cards}</div>
  </div>
</body>
</html>
`;
}

function writeCompiledSite(
  bp: DesignBlueprint,
  dir: string,
  compileOpts: CompileOptions,
  doReact: boolean,
  assetBaseDir?: string,
): { htmlPath: string; blueprintPath: string; reactDir: string | null; grammar: string; overrides: string[] } {
  fs.mkdirSync(dir, { recursive: true });
  if (assetBaseDir) syncLocalAssets(bp, assetBaseDir, dir, null);
  const bpPath = path.join(dir, 'blueprint.json');
  const htmlPath = path.join(dir, 'index.html');
  const stdirPath = path.join(dir, 'stdir.json');
  fs.writeFileSync(bpPath, JSON.stringify(bp, null, 2), 'utf-8');
  const compiled = inspectCompile(bp, compileOpts);
  fs.writeFileSync(htmlPath, compiled.html, 'utf-8');
  fs.writeFileSync(stdirPath, JSON.stringify(compileBlueprintToStdir(bp), null, 2), 'utf-8');

  const d = compiled.design;
  const overrides: string[] = [];
  if (d.typographySource === 'grammar_constraint') overrides.push('displayFamily');
  if (d.ctaSource === 'grammar_default') overrides.push('ctaLabel');
  if (d.accentSource === 'grammar_default') overrides.push('accent');

  const compileMeta = {
    compiler: compiled.renderer,
    grammar: compiled.renderer === 'grammar' ? d.grammar : 'legacy',
    inferredGrammar: d.grammar,
    grammarSource: d.grammarSource,
    grammarScore: d.grammarScore,
    grammarConfidence: d.confidence,
    runnerUp: d.runnerUp,
    signals: d.signals,
    industryLabel: d.industryLabel,
    headerStyle: d.headerStyle,
    colorPersonality: d.colorPersonality,
    ctaLabel: d.ctaLabel,
    ctaSource: d.ctaSource,
    accent: d.accent,
    accentSource: d.accentSource,
    displayFamily: d.displayFamily,
    typographySource: d.typographySource,
    heroVariants: compileOpts.heroVariants ?? 'strategy',
  };
  fs.writeFileSync(path.join(dir, 'compile-meta.json'), JSON.stringify(compileMeta, null, 2), 'utf-8');

  let reactDir: string | null = null;
  if (doReact) {
    reactDir = path.join(dir, 'react');
    fs.rmSync(reactDir, { recursive: true, force: true });
    writeReactProject(bp, reactDir, compileOpts);
    syncLocalAssets(bp, dir, null, reactDir);
  }
  return { htmlPath, blueprintPath: bpPath, reactDir, grammar: d.grammar, overrides };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const candidateFiles: string[] = [];
  let candidatesDir = '';
  let briefPath = '';
  let briefTextArg = '';
  let variantsK = 3;
  let minDistance = 0.15;
  let outDir = '';
  let assetsPath = '';
  let priorTrainPath = DEFAULT_PRIOR_TRAIN;
  let doRender = false;
  let doReact = false;
  let strictQa = false;
  let doOpen = false;
  let asJson = false;
  const compileOpts: CompileOptions = { grammar: 'auto' };

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--candidates-dir' && args[i + 1]) {
      candidatesDir = args[++i]!;
    } else if (a === '--candidates' && args[i + 1]) {
      for (const p of args[++i]!.split(',').map((s) => s.trim()).filter(Boolean)) candidateFiles.push(p);
    } else if (a === '--brief' && args[i + 1]) {
      briefPath = args[++i]!;
    } else if (a === '--brief-text' && args[i + 1]) {
      briefTextArg = args[++i]!;
    } else if (a === '--variants' && args[i + 1]) {
      variantsK = Math.max(1, parseInt(args[++i]!, 10) || 1);
    } else if (a === '--min-distance' && args[i + 1]) {
      minDistance = Math.max(0, parseFloat(args[++i]!) || 0.15);
    } else if (a === '--out' && args[i + 1]) {
      outDir = args[++i]!;
    } else if (a === '--assets' && args[i + 1]) {
      assetsPath = args[++i]!;
    } else if (a === '--prior-train' && args[i + 1]) {
      priorTrainPath = args[++i]!;
    } else if (a === '--render') {
      doRender = true;
    } else if (a === '--react') {
      doReact = true;
    } else if (a === '--strict-qa') {
      strictQa = true;
    } else if (a === '--open') {
      doOpen = true;
    } else if (a === '--json') {
      asJson = true;
    } else if (a === '--grammar' && args[i + 1]) {
      compileOpts.grammar = args[++i] as CompileOptions['grammar'];
    } else if (a === '--domain' && args[i + 1]) {
      compileOpts.domain = args[++i]!;
    } else if (a === '--no-fallbacks') {
      compileOpts.contextualFallbacks = false;
    } else if (a === '--hero-variants' && args[i + 1]) {
      compileOpts.heroVariants = args[++i] as 'strategy' | 'content';
    } else if (a === '-h' || a === '--help') {
      usage();
    } else if (!a.startsWith('-')) {
      candidateFiles.push(a);
    }
  }

  if (candidatesDir) {
    const absDir = path.resolve(candidatesDir);
    const entries = fs
      .readdirSync(absDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => path.join(absDir, f));
    candidateFiles.push(...entries);
  }
  if (candidateFiles.length === 0) usage();

  const briefText = briefPath ? fs.readFileSync(path.resolve(briefPath), 'utf-8') : briefTextArg;
  const absAssetsPath = assetsPath ? path.resolve(assetsPath) : '';
  const manifest = absAssetsPath ? (JSON.parse(fs.readFileSync(absAssetsPath, 'utf-8')) as AssetManifest) : null;
  const { prior, trainCount, source: priorSource } = loadDefaultPrior(priorTrainPath);

  const loaded: Array<{ id: string; file: string; assetDir: string; bp: DesignBlueprint }> = [];
  const invalidFiles: Array<{ file: string; errors: string[] }> = [];
  for (const rawFile of candidateFiles) {
    const abs = path.resolve(rawFile);
    try {
      const parsed = extractJsonObject(fs.readFileSync(abs, 'utf-8'));
      const val = validateBlueprint(parsed);
      if (!val.ok || !val.blueprint) {
        invalidFiles.push({ file: abs, errors: val.errors });
        continue;
      }
      const bp = manifest ? applyAssetManifest(val.blueprint, manifest) : val.blueprint;
      const assetDir = absAssetsPath ? path.dirname(absAssetsPath) : path.dirname(abs);
      loaded.push({ id: path.basename(abs, path.extname(abs)), file: abs, assetDir, bp });
    } catch (err) {
      invalidFiles.push({ file: abs, errors: [String(err)] });
    }
  }
  if (loaded.length === 0) {
    console.error('No valid candidate blueprints found:\n' + JSON.stringify(invalidFiles, null, 2));
    process.exit(1);
  }

  const resolvedOut = outDir ? path.resolve(outDir) : '';
  if (resolvedOut) fs.mkdirSync(resolvedOut, { recursive: true });

  // Optional real Playwright QA + craft scoring across candidates (shared single browser!)
  const qaById = new Map<string, BlueprintQaReport>();
  const craftById = new Map<string, number>();
  const probeRoot = resolvedOut ? path.join(resolvedOut, `_qa_pool_${process.pid}`) : path.join(ROOT, `.tmp-rank-qa-${process.pid}`);

  if (doRender) {
    fs.mkdirSync(probeRoot, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
      for (const item of loaded) {
        const candDir = path.join(probeRoot, item.id);
        fs.mkdirSync(candDir, { recursive: true });
        syncLocalAssets(item.bp, item.assetDir, candDir, null);
        const compiled = inspectCompile(item.bp, compileOpts);
        const htmlPath = path.join(candDir, 'index.html');
        fs.writeFileSync(htmlPath, compiled.html, 'utf-8');
        const qa = await runBlueprintQa(browser, htmlPath, candDir);
        qaById.set(item.id, qa);
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const trace = await probeCompiledHtmlPage(page, htmlPath, candDir, {
          url: `file://${path.resolve(htmlPath)}`,
          slug: item.id.slice(0, 32),
        });
        await page.close();
        const craft = scoreCraftFromTrace(trace, { profile: 'full' });
        if (typeof craft.score === 'number' && Number.isFinite(craft.score)) {
          craftById.set(item.id, craft.score);
        }
      }
    } finally {
      await browser.close();
    }
  }

  const inputs: RankCandidateInput[] = loaded.map((item) => {
    const qa = qaById.get(item.id);
    const craft = craftById.get(item.id);
    return {
      id: item.id,
      blueprint: item.bp,
      qaPassed: qa ? qa.passed : true,
      extras: craft !== undefined ? { craft } : undefined,
    };
  });

  const weights: Record<string, number> = {
    ...DEFAULT_BRIEF_FIT_WEIGHTS,
    ...(doRender ? { craft: 0.25 } : {}),
  };

  const qaPassedCount = doRender ? [...qaById.values()].filter((q) => q.passed).length : null;
  if (doRender && qaPassedCount === 0) {
    const failedCounts = new Map<string, number>();
    for (const q of qaById.values()) {
      for (const f of q.failedChecks) failedCounts.set(f, (failedCounts.get(f) ?? 0) + 1);
    }
    const topFails = [...failedCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} (${n}/${loaded.length})`)
      .join(', ');
    if (strictQa) {
      if (fs.existsSync(probeRoot)) fs.rmSync(probeRoot, { recursive: true, force: true });
      console.error(`[rank-variants] ERROR (--strict-qa): 0/${loaded.length} candidates passed all QA gates. Failing gates: ${topFails}`);
      process.exit(1);
    }
    console.error(
      `[rank-variants] WARNING: 0/${loaded.length} candidates passed all QA gates (failing: ${topFails}). ` +
        `Exporting highest-ranked fallback(s); pass --strict-qa to fail instead.`,
    );
  }

  const ranked: RankedCandidate[] = rankCandidates(briefText, inputs, prior, {
    domain: compileOpts.domain,
    weights,
  });
  const selected = selectDiverseTopK(ranked, Math.min(variantsK, ranked.length), minDistance);
  const top1Bp = selected[0]!.blueprint;

  const variantSummaries: VariantSummary[] = [];
  if (resolvedOut) {
    const assetDirById = new Map(loaded.map((l) => [l.id, l.assetDir]));
    for (let i = 0; i < selected.length; i++) {
      const sel = selected[i]!;
      const variantName = `variant-${i + 1}`;
      const varDir = path.join(resolvedOut, variantName);
      const written = writeCompiledSite(sel.blueprint, varDir, compileOpts, doReact, assetDirById.get(sel.id));
      const qa = qaById.get(sel.id);
      if (qa) {
        const srcQa = path.join(probeRoot, sel.id, 'qa');
        const dstQa = path.join(varDir, 'qa');
        if (fs.existsSync(srcQa)) {
          fs.rmSync(dstQa, { recursive: true, force: true });
          fs.cpSync(srcQa, dstQa, { recursive: true });
        }
      }
      variantSummaries.push({
        rank: i + 1,
        variantDir: variantName,
        candidateId: sel.id,
        score: Number(sel.score.toFixed(4)),
        qaPassed: qa ? qa.passed : null,
        qaGates: qa ? `${qa.checks.length - qa.failedChecks.length}/${qa.checks.length}` : null,
        qaFailedChecks: qa ? [...qa.failedChecks] : [],
        craftScore: craftById.has(sel.id) ? Number(craftById.get(sel.id)!.toFixed(4)) : null,
        grammar: written.grammar,
        displayFamily: sel.blueprint.theme.typography.displayFamily,
        bodyFamily: sel.blueprint.theme.typography.bodyFamily,
        surfaceMode: sel.blueprint.theme.surfaceMode,
        heroStrategy: sel.blueprint.composition.heroStrategy,
        overrides: sel.briefFit.grammar.overrides,
        distanceFromTop1: i === 0 ? 0 : Number(blueprintDistance(top1Bp, sel.blueprint).total.toFixed(4)),
        colors: sel.blueprint.theme.colors,
        htmlPath: written.htmlPath,
        blueprintPath: written.blueprintPath,
        reactDir: written.reactDir,
      });
    }

    // Mirror Winner #1 to the output root so callers can open <out>/index.html or <out>/react directly.
    writeCompiledSite(top1Bp, resolvedOut, compileOpts, doReact, assetDirById.get(selected[0]!.id));
    if (doRender) {
      const topQa = path.join(probeRoot, selected[0]!.id, 'qa');
      const dstQa = path.join(resolvedOut, 'qa');
      if (fs.existsSync(topQa)) {
        fs.rmSync(dstQa, { recursive: true, force: true });
        fs.cpSync(topQa, dstQa, { recursive: true });
      }
      fs.rmSync(probeRoot, { recursive: true, force: true });
    }

    const firstBriefLine =
      briefText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 2)
        .join(' · ')
        .slice(0, 180) || `${top1Bp.brandName || top1Bp.archetype}`;

    const galleryHtml = renderVariantsGalleryHtml({
      briefSummary: firstBriefLine,
      poolSize: loaded.length,
      variants: variantSummaries,
    });
    fs.writeFileSync(path.join(resolvedOut, 'gallery.html'), galleryHtml, 'utf-8');
  } else {
    selected.forEach((sel, i) => {
      const qa = qaById.get(sel.id);
      variantSummaries.push({
        rank: i + 1,
        variantDir: `variant-${i + 1}`,
        candidateId: sel.id,
        score: Number(sel.score.toFixed(4)),
        qaPassed: qa ? qa.passed : null,
        qaGates: qa ? `${qa.checks.length - qa.failedChecks.length}/${qa.checks.length}` : null,
        qaFailedChecks: qa ? [...qa.failedChecks] : [],
        craftScore: craftById.has(sel.id) ? Number(craftById.get(sel.id)!.toFixed(4)) : null,
        grammar: sel.briefFit.grammar.grammar,
        displayFamily: sel.blueprint.theme.typography.displayFamily,
        bodyFamily: sel.blueprint.theme.typography.bodyFamily,
        surfaceMode: sel.blueprint.theme.surfaceMode,
        heroStrategy: sel.blueprint.composition.heroStrategy,
        overrides: sel.briefFit.grammar.overrides,
        distanceFromTop1: i === 0 ? 0 : Number(blueprintDistance(top1Bp, sel.blueprint).total.toFixed(4)),
        colors: sel.blueprint.theme.colors,
        htmlPath: '',
        blueprintPath: '',
        reactDir: null,
      });
    });
    if (doRender) fs.rmSync(probeRoot, { recursive: true, force: true });
  }

  const manifestOut = {
    poolSize: loaded.length,
    invalidCount: invalidFiles.length,
    qaPassedCount,
    priorTrainRows: trainCount,
    priorSource,
    selectedCount: variantSummaries.length,
    galleryPath: resolvedOut ? path.join(resolvedOut, 'gallery.html') : null,
    winnerHtmlPath: resolvedOut ? path.join(resolvedOut, 'index.html') : null,
    winnerReactDir: resolvedOut && doReact ? path.join(resolvedOut, 'react') : null,
    variants: variantSummaries,
    rankedPool: ranked.map((r, idx) => ({
      poolRank: idx + 1,
      candidateId: r.id,
      qaPassed: r.qaPassed,
      qaFailedChecks: qaById.get(r.id)?.failedChecks ?? [],
      score: Number(r.score.toFixed(4)),
      grammar: r.briefFit.grammar.grammar,
      overrides: r.briefFit.grammar.overrides,
      displayFamily: r.blueprint.theme.typography.displayFamily,
      bodyFamily: r.blueprint.theme.typography.bodyFamily,
      surfaceMode: r.blueprint.theme.surfaceMode,
      heroStrategy: r.blueprint.composition.heroStrategy,
      components: r.components,
    })),
  };

  if (resolvedOut) {
    fs.writeFileSync(path.join(resolvedOut, 'variants.json'), JSON.stringify(manifestOut, null, 2), 'utf-8');
  }

  if (asJson) {
    console.log(JSON.stringify(manifestOut, null, 2));
  } else {
    console.log(
      `[rank-variants] Selected ${variantSummaries.length} diverse variant(s) from ${loaded.length} candidates (prior: ${trainCount} train rows, via ${priorSource})`,
    );
    for (const v of variantSummaries) {
      const failList = v.qaFailedChecks.length ? `: ${v.qaFailedChecks.join(',')}` : '';
      const qaStr = v.qaPassed === null ? '' : ` · QA ${v.qaPassed ? 'PASS' : 'FAIL'} (${v.qaGates}${failList})`;
      const ovStr = v.overrides.length ? ` · overrides=[${v.overrides.join(',')}]` : ' · 0 overrides';
      const distStr = v.rank > 1 ? ` · Δ#1=${v.distanceFromTop1.toFixed(2)}` : '';
      console.log(
        `  #${v.rank} [${v.candidateId}] ${v.grammar} · ${v.displayFamily}/${v.bodyFamily} · ${v.surfaceMode} · ${v.heroStrategy} · score=${v.score.toFixed(2)}${ovStr}${qaStr}${distStr}`,
      );
    }
    if (resolvedOut) {
      console.log(`  Gallery: ${path.join(resolvedOut, 'gallery.html')}`);
      console.log(`  Winner:  ${path.join(resolvedOut, 'index.html')}`);
      if (doReact) console.log(`  React:   ${path.join(resolvedOut, 'react')}`);
    }
  }
  if (doOpen && resolvedOut) {
    const target = path.join(resolvedOut, 'gallery.html');
    if (!openInBrowser(target)) {
      console.error(`[rank-variants] --open skipped (headless/no browser opener); open manually: ${target}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
