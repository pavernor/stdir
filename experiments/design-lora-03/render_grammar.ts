#!/usr/bin/env tsx
/**
 * Grammar-compiler renderer: re-compile an existing arm's `blueprint.json` files through the
 * Compositional Design Grammar compiler (or `--grammar legacy` for the pre-grammar renderer),
 * then run the same probe + 8-Gate QA as the ablation evaluator so the output directories are
 * drop-in compatible with `eval_diversity.ts` and `scripts/embed-design-diversity.py`.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/render_grammar.ts \
 *     --arm v31_dpo_brief=rendered/ablation_v31/v31_dpo_brief_7b \
 *     --arm ref_v31=rendered/ablation_v31/ref_v31 \
 *     --out rendered/grammar_v31 [--grammar auto|legacy|<grammar>] [--domains a.com,b.shop]
 *     [--no-fallbacks] [--no-qa]
 *
 * Per page it writes: index.html, blueprint.json (raw, untouched), stdir.json, compile-meta.json
 * (the grammar decision + every compiler override), screenshots/, trace.json, qa/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  compileBlueprintToStdir,
  inspectCompile,
  type CompileOptions,
  type DesignBlueprint,
} from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { formatQaSummary, runBlueprintQa } from '../../src/compiler/blueprint-qa.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');

interface Args {
  arms: Array<{ tag: string; dir: string }>;
  out: string;
  grammar: CompileOptions['grammar'];
  domains: Set<string> | null;
  fallbacks: boolean;
  qa: boolean;
  heroVariants: 'strategy' | 'content';
  /** Rebuild every `_summary.json` under --out from the per-page compile-meta/qa files; no rendering. */
  rebuildSummary: boolean;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const a: Args = { arms: [], out: 'rendered/grammar', grammar: 'auto', domains: null, fallbacks: true, qa: true, heroVariants: 'strategy', rebuildSummary: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (k === '--arm') {
      const [tag, dir] = argv[++i]!.split('=');
      if (!tag || !dir) throw new Error(`--arm expects tag=dir`);
      a.arms.push({ tag, dir: path.resolve(EXP, dir) });
    } else if (k === '--out') a.out = argv[++i]!;
    else if (k === '--grammar') a.grammar = argv[++i] as CompileOptions['grammar'];
    else if (k === '--domains') a.domains = new Set(argv[++i]!.split(',').map((s) => s.trim()).filter(Boolean));
    else if (k === '--no-fallbacks') a.fallbacks = false;
    else if (k === '--no-qa') a.qa = false;
    else if (k === '--hero-variants') a.heroVariants = argv[++i] as Args['heroVariants'];
    else if (k === '--rebuild-summary') a.rebuildSummary = true;
  }
  if (a.arms.length === 0 && !a.rebuildSummary) {
    console.error('usage: render_grammar.ts --arm tag=dir [--arm ...] [--out dir] [--grammar g] [--domains a,b] [--hero-variants strategy|content] [--no-fallbacks] [--no-qa] [--rebuild-summary]');
    process.exit(2);
  }
  return a;
}

type SummaryRow = Record<string, string | number | boolean>;

/** Rebuild the run's `_summary.json` from what is on disk (a `--domains` run must never truncate it). */
function rebuildSummary(outRoot: string): SummaryRow[] {
  const rows: SummaryRow[] = [];
  for (const arm of fs.existsSync(outRoot) ? fs.readdirSync(outRoot).sort() : []) {
    const armDir = path.join(outRoot, arm);
    if (!fs.existsSync(armDir) || !fs.statSync(armDir).isDirectory()) continue;
    let armRows = 0;
    for (const domain of fs.readdirSync(armDir).sort()) {
      const metaPath = path.join(armDir, domain, 'compile-meta.json');
      const qaPath = path.join(armDir, domain, 'qa', 'qa-report.json');
      if (!fs.existsSync(metaPath) || !fs.existsSync(qaPath)) continue;
      const m = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, string>;
      const q = JSON.parse(fs.readFileSync(qaPath, 'utf-8')) as { passed: boolean; failedChecks: string[] };
      const overrides = [m.ctaSource === 'grammar_default' ? 'cta' : '', m.accentSource === 'grammar_default' ? 'accent' : '', m.typographySource === 'grammar_constraint' ? 'font' : ''].filter(Boolean).join('+') || '-';
      rows.push({ arm, domain, grammar: String(m.grammar), inferredGrammar: String(m.inferredGrammar ?? ''), header: String(m.headerStyle), color: String(m.colorPersonality), cta: String(m.ctaLabel), overrides, qa: q.passed ? 'PASS' : `FAIL:${q.failedChecks.join(',')}`, conf: Number(m.grammarConfidence) });
      armRows++;
    }
    console.log(`  ${arm}: ${armRows} pages`);
  }
  fs.writeFileSync(path.join(outRoot, '_summary.json'), JSON.stringify(rows, null, 2));
  return rows;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const outRoot = path.resolve(EXP, args.out);
  if (args.rebuildSummary) {
    const rows = rebuildSummary(outRoot);
    console.log(`[${path.relative(ROOT, outRoot)}] _summary.json rebuilt from disk: ${rows.length} pages, qaPass=${rows.filter((r) => r.qa === 'PASS').length}`);
    return;
  }
  const browser = args.qa ? await chromium.launch({ headless: true }) : null;
  const probeCtx = await browser?.newContext({ viewport: { width: 1440, height: 900 } });
  const probePage = await probeCtx?.newPage();

  const summary: Array<Record<string, string | number | boolean>> = [];
  for (const arm of args.arms) {
    console.log(`\n=== [${arm.tag}] ${path.relative(ROOT, arm.dir)} -> ${path.relative(ROOT, path.join(outRoot, arm.tag))} ===`);
    for (const domain of fs.readdirSync(arm.dir).sort()) {
      if (args.domains && !args.domains.has(domain)) continue;
      const bpPath = path.join(arm.dir, domain, 'blueprint.json');
      if (!fs.existsSync(bpPath)) continue;
      const bp = JSON.parse(fs.readFileSync(bpPath, 'utf-8')) as DesignBlueprint;
      const opts: CompileOptions = { grammar: args.grammar, domain, contextualFallbacks: args.fallbacks, heroVariants: args.heroVariants };
      const r = inspectCompile(bp, opts);
      const d = r.design;
      const outDir = path.join(outRoot, arm.tag, domain);
      fs.mkdirSync(outDir, { recursive: true });
      const htmlPath = path.join(outDir, 'index.html');
      fs.writeFileSync(htmlPath, r.html, 'utf-8');
      fs.writeFileSync(path.join(outDir, 'blueprint.json'), JSON.stringify(bp, null, 2), 'utf-8');
      fs.writeFileSync(path.join(outDir, 'stdir.json'), JSON.stringify(compileBlueprintToStdir(bp), null, 2), 'utf-8');
      fs.writeFileSync(
        path.join(outDir, 'compile-meta.json'),
        JSON.stringify(
          {
            domain,
            compiledWith: r.renderer,
            heroVariants: args.heroVariants,
            grammar: r.renderer === 'grammar' ? d.grammar : 'legacy',
            inferredGrammar: d.grammar,
            grammarSource: d.grammarSource,
            grammarScore: d.grammarScore,
            grammarConfidence: d.confidence,
            runnerUp: d.runnerUp,
            signals: d.signals,
            industry: d.industry,
            industryLabel: d.industryLabel,
            headerStyle: d.headerStyle,
            headerSource: d.headerSource,
            colorPersonality: d.colorPersonality,
            ctaLabel: d.ctaLabel,
            ctaSource: d.ctaSource,
            secondaryCta: d.secondaryCta,
            blueprintAccent: bp.theme.colors.accent,
            accent: d.accent,
            accentSource: d.accentSource,
            blueprintDisplayFamily: bp.theme.typography.displayFamily,
            displayFamily: d.displayFamily,
            typographySource: d.typographySource,
          },
          null,
          2,
        ),
        'utf-8',
      );
      let qaLine = 'qa: skipped';
      let qaPassed = false;
      let failed = '';
      if (browser) {
        await probeCompiledHtmlPage(probePage!, htmlPath, outDir, { url: `https://${domain}`, slug: domain });
        const qa = await runBlueprintQa(browser, htmlPath, outDir);
        qaPassed = qa.passed;
        failed = qa.failedChecks.join(',');
        qaLine = qa.passed ? 'QA 8/8' : `QA FAIL ${qa.failedChecks.join(',')}`;
      }
      const overrides = [d.ctaSource === 'grammar_default' ? 'cta' : '', d.accentSource === 'grammar_default' ? 'accent' : '', d.typographySource === 'grammar_constraint' ? 'font' : '']
        .filter(Boolean)
        .join('+') || '-';
      // Report what RENDERED (a generic spec stays legacy even when a grammar is inferred).
      const rendered = r.renderer === 'grammar' ? d.grammar : 'legacy';
      summary.push({ arm: arm.tag, domain, grammar: rendered, inferredGrammar: d.grammar, header: d.headerStyle, color: d.colorPersonality, cta: d.ctaLabel, overrides, qa: qaPassed ? 'PASS' : `FAIL:${failed}`, conf: d.confidence });
      console.log(
        `  ${domain.padEnd(24)} ${rendered.padEnd(18)} ${d.headerStyle.padEnd(18)} ${d.colorPersonality.padEnd(17)} cta="${d.ctaLabel}" overrides=${overrides.padEnd(12)} conf=${String(d.confidence).padEnd(5)} ${qaLine}`,
      );
    }
  }
  await probeCtx?.close();
  await browser?.close();

  // Upsert: a `--domains` run replaces only the rows it rendered.
  const summaryPath = path.join(outRoot, '_summary.json');
  const keyOf = (r: SummaryRow): string => `${r.arm}\u0000${r.domain}`;
  const previous = fs.existsSync(summaryPath) ? (JSON.parse(fs.readFileSync(summaryPath, 'utf-8')) as SummaryRow[]) : [];
  const fresh = new Set(summary.map(keyOf));
  const merged = [...previous.filter((r) => !fresh.has(keyOf(r))), ...summary];
  fs.writeFileSync(summaryPath, JSON.stringify(merged, null, 2));
  const grammars = new Map<string, number>();
  for (const s of merged) grammars.set(String(s.grammar), (grammars.get(String(s.grammar)) ?? 0) + 1);
  const qaPass = merged.filter((s) => s.qa === 'PASS').length;
  console.log(`\n[${path.relative(ROOT, outRoot)}] heroVariants=${args.heroVariants} pages=${merged.length} (this run: ${summary.length}) grammars=${JSON.stringify(Object.fromEntries(grammars))} qaPass=${qaPass}/${summary.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
