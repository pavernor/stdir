import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { collectTextOverflow } from './text-overflow.js';

console.log('[test] Starting text-overflow.test.ts...');

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.setContent(`<!doctype html><style>
    body { margin: 0; }
    .wrapper { position: relative; width: 40px; height: 30px; overflow: visible; }
    .absolute-child { position: absolute; left: 120px; top: 80px; white-space: nowrap; }
    .fits { display: inline-block; width: 180px; height: 24px; white-space: nowrap; }
    .clipped { display: inline-block; width: 35px; height: 24px; overflow: hidden; white-space: nowrap; }
  </style>
  <div data-node="wrapper" class="wrapper"><span data-node="descendant" class="absolute-child">Child content beyond parent</span></div>
  <span data-node="fits" class="fits">A short line</span>
  <span data-node="clipped" class="clipped">A deliberately long clipped line</span>`);

  const report = await collectTextOverflow(page, '[data-node]');
  assert.deepEqual(report, { textNodes: 3, overflowing: 1 });
  console.log('  ✓ only direct text owners are measured; descendant overflow on an empty ancestor is ignored');
} finally {
  await browser.close();
}

console.log('[test] All text-overflow tests passed successfully!\n');
