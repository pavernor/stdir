/**
 * Stage-1 regression: GPU comparator must match CPU at the same raster, and
 * identical frames must score ~1 at native resolution.
 *
 * Jalankan: tsx src/eval/visual-diff-gpu.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { comparePngPairInBrowser, comparePngPairOnPage, maskDataUrlPairOnPage } from './visual-diff.js';

console.log('[test] Starting visual-diff-gpu.test.ts...');

const browser = await chromium.launch({ headless: true });
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visual-diff-gpu-'));
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(`<!doctype html><html><body style="margin:0;width:1440px;height:900px;
    background:linear-gradient(135deg,#0f172a,#134e4a);color:#e2e8f0;font:700 96px sans-serif">
    <div style="padding:80px 64px">CREATIVE DEV</div>
    <div style="position:absolute;left:120px;top:280px;width:220px;height:140px;background:#5eead4"></div>
    <div style="position:absolute;left:400px;top:320px;width:180px;height:110px;background:#f59e0b"></div>
  </body></html>`);
  const hero = path.join(dir, 'hero.png');
  await page.screenshot({ path: hero });

  await page.setContent(`<!doctype html><html><body style="margin:0;width:1440px;height:900px;background:#0f172a"></body></html>`);
  const blank = path.join(dir, 'blank.png');
  await page.screenshot({ path: blank });
  await page.close();

  // 1. GPU vs CPU at legacy 360×225 — scores must stay within 0.02.
  {
    const cpu = await comparePngPairInBrowser(browser, hero, blank, 0, {
      backend: 'cpu',
      width: 360,
      height: 225,
    });
    const gpu = await comparePngPairInBrowser(browser, hero, blank, 0, {
      backend: 'gpu',
      width: 360,
      height: 225,
    });
    const delta = Math.abs(cpu.combinedScore - gpu.combinedScore);
    assert.ok(
      delta <= 0.02,
      `GPU/CPU combinedScore delta ${delta} > 0.02 (cpu=${cpu.combinedScore}, gpu=${gpu.combinedScore})`,
    );
    assert.equal(cpu.polarityInverted, gpu.polarityInverted, 'polarity flag must match');
    console.log(`  ✓ GPU≈CPU @360×225 (Δcombined=${delta.toFixed(4)})`);
  }

  // 2. Identical frames at native res → near-perfect on GPU.
  {
    const same = await comparePngPairInBrowser(browser, hero, hero, 0, { backend: 'gpu' });
    assert.ok(same.combinedScore >= 0.99, `identical frames scored ${same.combinedScore}`);
    assert.equal(same.polarityInverted, false);
    console.log(`  ✓ identical native GPU score=${same.combinedScore}`);
  }

  // 3. Reused page (settle hot path) returns the same score twice.
  {
    const metricsPage = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      const a = await comparePngPairOnPage(metricsPage, hero, blank, 0, {
        backend: 'gpu',
        width: 360,
        height: 225,
      });
      const b = await comparePngPairOnPage(metricsPage, hero, blank, 0, {
        backend: 'gpu',
        width: 360,
        height: 225,
      });
      assert.equal(a.combinedScore, b.combinedScore, 'reused metrics page must be deterministic');
      console.log('  ✓ reused metrics page is deterministic');
    } finally {
      await metricsPage.close();
    }
  }

  // 9. maskDataUrlPairOnPage: piksel di dalam rect mask dikecualikan dari
  // perbandingan (stabilitas s=0 dua26 mengecualikan bbox <video> ambient).
  {
    const metricsPage = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      const [heroDataUrl, blankDataUrl] = await Promise.all([
        fs.readFile(hero).then((buffer) => `data:image/png;base64,${buffer.toString('base64')}`),
        fs.readFile(blank).then((buffer) => `data:image/png;base64,${buffer.toString('base64')}`),
      ]);
      const unmasked = await comparePngPairOnPage(metricsPage, heroDataUrl, blankDataUrl);
      const [maskedA, maskedB] = await maskDataUrlPairOnPage(metricsPage, heroDataUrl, blankDataUrl, [[0, 0, 1440, 900]]);
      const masked = await comparePngPairOnPage(metricsPage, maskedA, maskedB);
      assert.ok(unmasked.combinedScore < 0.9, `unmasked hero-vs-blank scored ${unmasked.combinedScore}`);
      assert.ok(
        masked.combinedScore >= 0.999,
        `fully-masked pair must score ~1 (dapat ${masked.combinedScore})`,
      );
      console.log(`  ✓ masked pair scores ~1 (unmasked=${unmasked.combinedScore.toFixed(3)}, masked=${masked.combinedScore.toFixed(4)})`);
    } finally {
      await metricsPage.close();
    }
  }
} finally {
  await browser.close();
  await fs.remove(dir);
}

console.log('[test] All visual-diff-gpu regressions passed.');
