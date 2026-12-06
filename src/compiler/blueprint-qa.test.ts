/**
 * The real_fonts_loaded gate under network faults (deterministic, via the `onContext` hook):
 * a transient webfont failure is retried and recovered; a face that never arrives still fails.
 * Uses the grammar fixture pages, so no research artifact is touched.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { compileBlueprintToHtml } from './blueprint-compiler.js';
import { runBlueprintQa } from './blueprint-qa.js';
import { SUPA } from './grammar-fixtures.js';

const TMP = process.env.OC_TEST_TMP ?? path.join('/tmp/opencode', `blueprint-qa-test-${process.pid}`);

async function withFontsPolicy(
  browser: import('playwright').Browser,
  htmlPath: string,
  label: string,
  // Number of requests per font file to abort before letting them through (Infinity = never).
  abortFirst: number,
): Promise<ReturnType<typeof runBlueprintQa>> {
  const hits = new Map<string, number>();
  return runBlueprintQa(browser, htmlPath, path.join(TMP, label), {
    onContext: async (ctx: BrowserContext) => {
      await ctx.route('**/fonts.gstatic.com/**', (route) => {
        const key = new URL(route.request().url()).pathname;
        const n = (hits.get(key) ?? 0) + 1;
        hits.set(key, n);
        if (n <= abortFirst) return route.abort();
        return route.continue();
      });
    },
  });
}

async function main(): Promise<void> {
  fs.mkdirSync(TMP, { recursive: true });
  const htmlPath = path.join(TMP, 'supabase.html');
  fs.writeFileSync(htmlPath, compileBlueprintToHtml(SUPA, { domain: 'supabase.com' }), 'utf-8');
  const browser = await chromium.launch({ headless: true });
  try {
    const normal = await runBlueprintQa(browser, htmlPath, path.join(TMP, 'normal'));
    assert.equal(normal.passed, true, `clean network must pass: ${normal.failedChecks.join(',')}`);
    assert.equal(normal.desktop.fontAttempts, 1, 'first try on a clean network');

    const once = await withFontsPolicy(browser, htmlPath, 'abort-once', 1);
    assert.equal(once.passed, true, `one aborted font request must be retried: ${once.failedChecks.join(',')}`);
    assert.ok((once.desktop.fontAttempts ?? 0) >= 2, 'the retry actually ran');

    const twice = await withFontsPolicy(browser, htmlPath, 'abort-twice', 2);
    assert.equal(twice.passed, true, `two aborted font requests must still be retried: ${twice.failedChecks.join(',')}`);

    const never = await withFontsPolicy(browser, htmlPath, 'blocked', Number.POSITIVE_INFINITY);
    assert.equal(never.passed, false, 'a face that never arrives must still FAIL the gate');
    assert.deepEqual(never.failedChecks, ['real_fonts_loaded']);
  } finally {
    await browser.close();
    if (!process.env.OC_TEST_TMP) fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log('blueprint-qa.test.ts: ALL 4 FAULT-INJECTION CASES PASSED (font gate retries transient failures, never passes a missing face)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
