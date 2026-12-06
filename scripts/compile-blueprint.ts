#!/usr/bin/env tsx
/**
 * Compile a `design-intent/1.0` DesignBlueprint JSON into:
 *   - `index.html` (standalone visual webpage with scroll choreography)
 *   - `stdir.json` (ST-DIR v2 spatiotemporal specification)
 *   - `blueprint.json` (validated blueprint copy)
 *   - Optional `--render`: renders in headless Playwright at 1440×900, saves screenshots &
 *     `trace.json`, and scores craft quality with `craft-verifier-v1`.
 *
 * Usage:
 *   npm run design:compile -- path/to/blueprint.json --out out/my-site --render
 *   npm run design:compile -- bp.json --domain supabase.com --grammar auto|legacy|<grammar>
 *   npm run design:compile -- bp.json --react            # grammar-aware Vite + React + Tailwind project
 *
 * `--grammar` (default auto) selects the Compositional Design Grammar: `auto` infers it from the
 * blueprint's copy, `legacy` forces the original Swiss renderer, a grammar name forces one.
 * `--domain` is only an inference hint (e.g. `.shop`). The decision and every compiler override
 * are printed and written to `compile-meta.json`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToStdir,
  extractJsonObject,
  inspectCompile,
  validateBlueprint,
  type CompileOptions,
} from '../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../src/compiler/blueprint-probe.js';
import { formatQaSummary, runBlueprintQa } from '../src/compiler/blueprint-qa.js';
import { applyAssetManifest, syncLocalAssets, writeReactProject, type AssetManifest } from '../src/compiler/react-compiler.js';
import { formatCraftReport, scoreCraftFromTrace } from '../src/eval/craft-verifier.js';

function usage(): never {
  console.error(
    'Usage: npm run design:compile -- <blueprint.json> [--out <dir>] [--render] [--react] [--assets <manifest.json>] [--grammar auto|legacy|<name>] [--domain <host>] [--no-fallbacks] [--hero-variants strategy|content] [--json]',
  );
  process.exit(2);
}

async function renderAndScore(htmlPath: string, outDir: string, title: string) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const trace = await probeCompiledHtmlPage(page, htmlPath, outDir, {
      url: `file://${path.resolve(htmlPath)}`,
      slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'blueprint',
    });
    await page.close();
    const craft = scoreCraftFromTrace(trace, { profile: 'full' });
    const qa = await runBlueprintQa(browser, htmlPath, outDir);
    return { craft, qa };
  } finally {
    await browser.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  let inputPath = '';
  let outDir = '';
  let assetsPath = '';
  let doRender = false;
  let doReact = false;
  let asJson = false;
  const compileOpts: CompileOptions = { grammar: 'auto' };

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--out' && args[i + 1]) {
      outDir = args[++i]!;
    } else if (a === '--assets' && args[i + 1]) {
      assetsPath = args[++i]!;
    } else if (a === '--render') {
      doRender = true;
    } else if (a === '--react') {
      doReact = true;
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
      inputPath = a;
    }
  }
  if (!inputPath) usage();

  const rawText = fs.readFileSync(inputPath, 'utf-8');
  const parsed = extractJsonObject(rawText);
  const val = validateBlueprint(parsed);
  if (!val.ok || !val.blueprint) {
    console.error('Blueprint validation failed:\n  - ' + val.errors.join('\n  - '));
    process.exit(1);
  }

  let bp = val.blueprint;
  let assetBaseDir = path.dirname(path.resolve(inputPath));
  if (assetsPath) {
    const absAssets = path.resolve(assetsPath);
    assetBaseDir = path.dirname(absAssets);
    const manifest = JSON.parse(fs.readFileSync(absAssets, 'utf-8')) as AssetManifest;
    bp = applyAssetManifest(bp, manifest);
  }
  const resolvedOut = path.resolve(
    outDir || path.join(path.dirname(inputPath), `${path.basename(inputPath, path.extname(inputPath))}_compiled`),
  );
  fs.mkdirSync(resolvedOut, { recursive: true });
  syncLocalAssets(bp, assetBaseDir, resolvedOut, null);

  const htmlPath = path.join(resolvedOut, 'index.html');
  const stdirPath = path.join(resolvedOut, 'stdir.json');
  const bpPath = path.join(resolvedOut, 'blueprint.json');

  fs.writeFileSync(bpPath, JSON.stringify(bp, null, 2), 'utf-8');
  const compiled = inspectCompile(bp, compileOpts);
  fs.writeFileSync(htmlPath, compiled.html, 'utf-8');
  fs.writeFileSync(stdirPath, JSON.stringify(compileBlueprintToStdir(bp), null, 2), 'utf-8');
  const d = compiled.design;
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
  fs.writeFileSync(path.join(resolvedOut, 'compile-meta.json'), JSON.stringify(compileMeta, null, 2), 'utf-8');

  let reactDir: string | null = null;
  if (doReact) {
    reactDir = path.join(resolvedOut, 'react');
    // Same options as the HTML above: the React app and the preview are the same page.
    writeReactProject(bp, reactDir, compileOpts);
    syncLocalAssets(bp, resolvedOut, null, reactDir);
  }

  let craftResult = null;
  let qaResult = null;
  if (doRender) {
    const rendered = await renderAndScore(
      htmlPath,
      resolvedOut,
      bp.brandName || bp.composition.sections[0]?.headline || bp.archetype,
    );
    craftResult = rendered.craft;
    qaResult = rendered.qa;
  }

  if (asJson) {
    console.log(JSON.stringify({ outDir: resolvedOut, htmlPath, stdirPath, reactDir, compile: compileMeta, craft: craftResult, qa: qaResult }, null, 2));
  } else {
    console.log(`Compiled design-intent/1.0 blueprint -> ${resolvedOut}`);
    const overrides = [d.ctaSource === 'grammar_default' ? `cta="${d.ctaLabel}"` : '', d.accentSource === 'grammar_default' ? `accent=${d.accent}` : '', d.typographySource === 'grammar_constraint' ? `display=${d.displayFamily}` : ''].filter(Boolean);
    console.log(
      `  Grammar: ${d.grammar}${d.grammarSource === 'inferred' ? ` (inferred, confidence ${d.confidence}, score ${d.grammarScore})` : d.grammarSource === 'override' ? ' (forced)' : ''} · header ${d.headerStyle} · ${d.colorPersonality}`,
    );
    if (overrides.length) console.log(`  Compiler overrides: ${overrides.join(' · ')}`);
    console.log(`  HTML:   ${htmlPath}`);
    console.log(`  ST-DIR: ${stdirPath}`);
    if (reactDir) console.log(`  React:  ${reactDir}`);
    if (val.warnings.length > 0) {
      for (const w of val.warnings) console.log(`  ⚠ ${w}`);
    }
    if (craftResult) {
      console.log('');
      console.log(formatCraftReport(craftResult));
    }
    if (qaResult) {
      console.log('');
      console.log(formatQaSummary(qaResult));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
