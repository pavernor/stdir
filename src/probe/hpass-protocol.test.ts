import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import { createConfig, runProbe } from './extractor.js';

console.log('[test] Starting hpass-protocol.test.ts...');

const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hpass-protocol-'));
try {
  const cards = Array.from({ length: 6 }, (_, index) =>
    `<div data-node="q0.1.${index}" style="flex:0 0 300px;height:200px;margin-right:20px;background:#${(index * 2 + 3).toString(16).repeat(6)}">Card ${index}</div>`,
  ).join('');
  const html = `<!doctype html><html><head><style>body{margin:0;font-family:sans-serif}</style></head><body>
    <h1 data-node="q0.0" style="text-align:center;margin:0;height:120px">Shelf</h1>
    <div data-node="q0.1" style="display:flex;overflow-x:auto;width:100%;height:220px">${cards}</div>
    <div data-node="q0.2" style="height:2000px">tail</div>
  </body></html>`;
  const pagePath = path.join(workDir, 'index.html');
  await fs.writeFile(pagePath, html);

  const result = await runProbe(createConfig({
    url: `file://${pagePath}`,
    outDir: path.join(workDir, 'out'),
    viewport: { width: 1000, height: 700 },
    showScrollbars: true,
    hpass: true,
    hStepPx: 50,
    captureScreenshots: false,
    denseStepPx: 400,
    denseSettleMs: 20,
    warmupMs: 50,
    mediaTimeoutMs: 500,
    maxElements: 40,
  }));

  // ── Test 1 (P0): lingkungan teramati, gutter scrollbar direproduksi ──────
  const env = result.metadata.environment!;
  assert.deepEqual(env.viewport, [1000, 700]);
  assert.ok(env.layoutWidth !== undefined && env.layoutWidth < 1000, `visible scrollbar narrows the layout width (got ${env.layoutWidth})`);
  assert.equal(env.fonts?.waited, true);
  assert.equal(env.media?.waited, true);
  assert.equal(env.colorScheme, 'light');
  console.log(`  ✓ Test 1: measurement environment recorded (viewport 1000x700, layout ${env.layoutWidth}px, fonts/media protocol waited)`);

  // ── Test 2 (P1): text-align eksplisit + audit data-node ─────────────────
  const heading = result.elements.find((element) => element.id === 'q0.0')!;
  assert.equal(heading.ta, 'center');
  assert.ok(result.elements.every((element) => typeof element.ta === 'string'), 'every traced node carries text-align');
  assert.equal(result.metadata.observability?.textAlign, 'explicit');
  assert.equal(result.metadata.observability?.dataNodes?.traced, 9, 'all 9 data-node elements traced (incl. off-envelope cards)');
  console.log('  ✓ Test 2: text-align captured for every node; data-node audit complete (9/9 traced)');

  // ── Test 3 (P3): H-pass menggeser scroller dan merekam respons x ─────────
  const hpass = result.metadata.observability?.hpass;
  assert.equal(hpass?.executed, true);
  assert.equal(hpass?.scrollers.length, 1);
  const scroller = hpass!.scrollers[0]!;
  assert.equal(scroller.id, 'q0.1', 'the scroller is identified by its data-node id');
  assert.ok(scroller.maxScrollLeft > 800, `scroller range stimulated (max scrollLeft ${scroller.maxScrollLeft})`);
  assert.ok(scroller.contains.includes('q0.1.5'), 'scroller containment lists its cards');
  const shelf = result.elements.find((element) => element.id === 'q0.1')!;
  assert.ok(shelf.hscroll && shelf.hscroll.sw > shelf.hscroll.cw, 'scroller node carries hscroll metrics');
  const card = result.elements.find((element) => element.id === 'q0.1.3')!;
  const series = card.hx?.['0'] ?? [];
  assert.ok(series.length > 5, 'card x responds to scrollLeft');
  const [first, last] = [series[0]!, series[series.length - 1]!];
  const slope = (last[1] - first[1]) / (last[0] - first[0]);
  assert.ok(Math.abs(slope + 1) < 0.02, `content moves 1:1 against scrollLeft (slope ${slope.toFixed(3)})`);
  assert.ok(!result.elements.find((element) => element.id === 'q0.0')!.hx, 'content outside the scroller does not move');
  assert.ok(series.every(([left]) => left <= scroller.maxScrollLeft), 'recorded scrollLeft is the actual (clamped) value');
  console.log(`  ✓ Test 3: H-pass stimulated scroller q0.1 (range ${scroller.maxScrollLeft}px, ${scroller.frames} frames), card slope ${slope.toFixed(3)}`);

  // ── Test 4 (P4): page gutter policy must not leak into horizontal shelf ──
  // Classic, hidden/overlay, and explicit stable-gutter pages all keep the
  // shelf's own client width equal to its measured box when overflow-y is
  // suppressed. The document layout width may legitimately differ.
  const gutterModes = [
    { name: 'classic', hidden: false, gutter: '' },
    { name: 'overlay/hidden', hidden: true, gutter: '' },
    { name: 'custom stable gutter', hidden: true, gutter: 'scrollbar-gutter: stable;' },
  ];
  for (const mode of gutterModes) {
    const browser = await chromium.launch({
      headless: true,
      args: ['--disable-dev-shm-usage'],
      ...(mode.hidden ? {} : { ignoreDefaultArgs: ['--hide-scrollbars'] }),
    });
    try {
      const probePage = await browser.newPage({ viewport: { width: 1000, height: 700 } });
      await probePage.setContent(`<!doctype html><style>
        html { ${mode.gutter} }
        body { margin: 0; height: 2000px; }
        .shelf { width: 1000px; height: 220px; overflow-x: auto; overflow-y: hidden; }
        .content { width: 2000px; height: 100px; }
      </style><div class="shelf"><div class="content"></div></div>`);
      const metrics = await probePage.evaluate(() => {
        const shelf = document.querySelector<HTMLElement>('.shelf')!;
        return {
          layoutWidth: document.documentElement.clientWidth,
          shelfClientWidth: shelf.clientWidth,
          shelfScrollWidth: shelf.scrollWidth,
        };
      });
      assert.equal(metrics.shelfClientWidth, 1000, `${mode.name}: horizontal shelf must retain measured client width`);
      assert.equal(metrics.shelfScrollWidth, 2000, `${mode.name}: horizontal content extent must remain measurable`);
      if (mode.name === 'classic') {
        assert.ok(metrics.layoutWidth < 1000, `${mode.name}: document gutter policy should be observable`);
      } else if (mode.name === 'overlay/hidden') {
        assert.equal(metrics.layoutWidth, 1000, `${mode.name}: hidden scrollbar policy should preserve layout width`);
      } else {
        // Chromium may implement stable gutters as a reserved classic gutter
        // or as an overlay-compatible no-op; either is valid. What must stay
        // invariant is that the measured shelf itself does not lose width.
        assert.ok(metrics.layoutWidth > 0 && metrics.layoutWidth <= 1000, `${mode.name}: layout width must remain measurable`);
      }
    } finally {
      await browser.close();
    }
  }
  console.log('  ✓ Test 4: classic, overlay/hidden, and stable custom gutter policies keep shelf clientWidth independent');
} finally {
  await fs.remove(workDir);
}

console.log('[test] All hpass-protocol tests passed successfully!\n');
