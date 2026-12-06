#!/usr/bin/env tsx
/**
 * Run the full QA gate set on a handful of held-out blueprints (one per grammar family plus a
 * forced magazine page and a legacy Swiss page) without touching the research corpus. Prints the
 * per-gate result and the contrast audit; exits 1 when any grammar page fails a gate.
 *
 *   npx tsx scripts/qa-gates-smoke.ts [--arm rendered/ablation_v31/v31_dpo_brief_7b]
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { compileBlueprintToHtml, type CompileOptions, type DesignBlueprint } from '../src/compiler/blueprint-compiler.js';
import { runBlueprintQa } from '../src/compiler/blueprint-qa.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');

async function main(): Promise<void> {
  const i = process.argv.indexOf('--arm');
  const arm = path.resolve(EXP, i >= 0 ? process.argv[i + 1]! : 'rendered/ablation_v31/v31_dpo_brief_7b');
  const out = '/tmp/opencode/qa-gates-smoke';
  const cases: Array<[string, CompileOptions]> = [
    ['supabase.com', { domain: 'supabase.com' }],
    ['vercel.com', { domain: 'vercel.com' }],
    ['wearecollins.com', { domain: 'wearecollins.com' }],
    ['mimosaagency.com', { domain: 'mimosaagency.com' }],
    ['nightkidz.shop', { domain: 'nightkidz.shop' }],
    ['superlist.com', { domain: 'superlist.com', grammar: 'editorial_magazine' }],
    ['esrbespoke.au', { domain: 'esrbespoke.au', grammar: 'commerce_lookbook' }],
    ['juanmoraromero.com', { domain: 'juanmoraromero.com' }],
  ];
  const browser = await chromium.launch({ headless: true });
  let failed = 0;
  for (const [domain, opts] of cases) {
    const bpPath = path.join(arm, domain, 'blueprint.json');
    if (!fs.existsSync(bpPath)) continue;
    const bp = JSON.parse(fs.readFileSync(bpPath, 'utf-8')) as DesignBlueprint;
    const dir = path.join(out, domain);
    fs.mkdirSync(dir, { recursive: true });
    const htmlPath = path.join(dir, 'index.html');
    fs.writeFileSync(htmlPath, compileBlueprintToHtml(bp, opts), 'utf-8');
    const qa = await runBlueprintQa(browser, htmlPath, dir);
    const kind = qa.contrast ? 'grammar' : 'legacy';
    const c = qa.contrast;
    console.log(
      `${domain.padEnd(22)} ${kind.padEnd(6)} ${qa.passed ? 'PASS' : 'FAIL'} ${qa.checks.length - qa.failedChecks.length}/${qa.checks.length}` +
        (c ? ` | contrast min ${c.minRatio ?? '—'}:1 over ${c.checked} (not checkable ${c.notCheckable})` : '') +
        (qa.failedChecks.length ? ` | failed: ${qa.failedChecks.join(',')}` : ''),
    );
    for (const o of c?.offenders.slice(0, 6) ?? []) console.log(`     ✗ ${o.selector} "${o.text}" ${o.ratio}:1 (needs ${o.required})`);
    for (const ch of qa.checks.filter((x) => !x.passed && x.id !== 'wcag_aa_contrast')) console.log(`     ✗ ${ch.id}: ${ch.detail}`);
    if (!qa.passed && kind === 'grammar') failed++;
    if (kind === 'legacy' && qa.checks.length !== 8) {
      console.log(`     ✗ legacy page must keep exactly 8 gates (got ${qa.checks.length})`);
      failed++;
    }
  }
  await browser.close();
  console.log(failed ? `\n[qa-gates-smoke] ${failed} grammar page(s) fail a gate` : '\n[qa-gates-smoke] every grammar page passes all 10 gates; legacy page keeps its 8');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
