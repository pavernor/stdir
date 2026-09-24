import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { installDomPruner } from './dom-pruner.js';

console.log('[test] Starting pruner-instrumented.test.ts...');

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
  await page.setContent(`
    <!doctype html><html><body>
      <div id="root" style="position:relative;width:800px;height:900px">
        <!-- Wrapper animasi measured-mode: 0x0 karena anaknya out-of-flow. -->
        <div data-node="q0.0" style="position:absolute;left:0;top:0;width:0;height:0">
          <div data-node="q0.0.0" style="position:absolute;left:40px;top:60px;width:600px;height:300px;background:#333"></div>
        </div>
        <div data-node="q0.1" style="position:absolute;left:0;top:500px;width:600px;height:200px">
          <video data-node="q0.1.0" style="position:absolute;left:0;top:40px;width:600px;height:160px"></video>
        </div>
      </div>
    </body></html>
  `);
  await page.evaluate(() => {
    // esbuild keepNames emits __name(...) inside evaluated functions; setContent
    // does not re-run addInitScript, so provide the shim in the document itself.
    (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
  });
  await page.evaluate(installDomPruner);
  const pruned = await page.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 200, viewport: { width: 1440, height: 900 } },
  );
  const ids = pruned.map((item) => item.id);

  assert.ok(ids.includes('q0.0.0'), 'modeled child behind a collapsed 0x0 __wrap must be reached');
  assert.ok(ids.includes('q0.1'), 'modeled absolute container must be kept');
  assert.ok(ids.includes('q0.1.0'), 'modeled <video> behind an absolute wrapper must be captured');
  assert.ok(!ids.some((id) => id.startsWith('elem_')), 'instrumented pages must not fall back to positional ids');

  const video = pruned.find((item) => item.id === 'q0.1.0');
  assert.equal(video?.tagName, 'video', 'video node keeps its tag for media diagnostics');
  console.log('  ✓ Test 1: instrumentation contract kept (0x0 wrappers transparent; data-node ids preserved)');

  // ── Test 2 (P1): simpul eksplisit dipertahankan dengan aturan paritas sensor ──
  await page.setContent(`
    <!doctype html><html><body style="margin:0">
      <section data-node="q1" style="position:relative;width:1200px;height:400px;text-align:center">
        <h2 data-node="q1.0" style="margin:0">Centered heading</h2>
        <a data-node="q1.1" href="#"><span data-node="q1.1.0">Same text</span></a>
        <p data-node="q1.2" style="height:0;margin:0;overflow:hidden"></p>
        <div data-node="q1.3" style="position:absolute;left:3000px;top:40px;width:300px;height:200px;background:#444"></div>
        <div data-node="q1.4" style="display:none;width:100px;height:100px"></div>
        <div data-node="q1.5" style="width:0;height:0"></div>
        <div data-node="q1.6" style="visibility:hidden;width:50px;height:50px"></div>
        <div data-node="q1.7" style="display:none;width:40px;height:40px"></div>
        <div data-node="q1.7" style="width:40px;height:40px;background:#111"></div>
        <p data-node="q1.8" style="text-align:right">Right text</p>
        <div data-node="bad id!" style="width:10px;height:10px"></div>
      </section>
    </body></html>
  `);
  await page.evaluate(() => {
    (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
  });
  await page.evaluate(installDomPruner);
  // Budget sengaja lebih kecil dari jumlah simpul eksplisit.
  const explicitRun = await page.evaluate(
    (options) => {
      const items = window.__PROBE__!.prune(options);
      return { items, audit: window.__PROBE__!.pruneAudit };
    },
    { maxElements: 3, minWidth: 0.5, minHeight: 0.5, maxTextLength: 200, viewport: { width: 1440, height: 900 } },
  );
  const byId = new Map(explicitRun.items.map((item) => [item.id, item]));
  for (const id of ['q1', 'q1.0', 'q1.1', 'q1.1.0', 'q1.2', 'q1.3', 'q1.7', 'q1.8']) {
    assert.ok(byId.has(id), `explicit node ${id} must be traced regardless of budget/envelope/size/nesting`);
  }
  for (const id of ['q1.4', 'q1.5', 'q1.6']) {
    assert.ok(!byId.has(id), `${id} must be rejected by the sensor-parity rule`);
  }
  const audit = explicitRun.audit!;
  const reasonOf = (id: string) => audit.rejected.find((entry) => entry.id === id)?.reason;
  assert.equal(reasonOf('q1.4'), 'display-none');
  assert.equal(reasonOf('q1.5'), 'zero-box');
  assert.equal(reasonOf('q1.6'), 'visibility-hidden');
  assert.equal(reasonOf('bad id!'), 'invalid-id');
  assert.deepEqual(audit.duplicates, ['q1.7'], 'duplicate data-node ids are reported');
  assert.equal(explicitRun.items.filter((item) => item.id === 'q1.7').length, 1, 'a duplicate id is traced once');
  assert.equal(byId.get('q1.7')?.rect.width, 40, 'the renderable duplicate is the canonical one');
  assert.equal(audit.domCount, 13, 'every DOM element carrying data-node is counted (incl. duplicate + invalid)');
  assert.equal(audit.traced, 8);
  assert.equal(byId.get('q1.0')?.styles.textAlign, 'center', 'text-align is captured (inherited center)');
  assert.equal(byId.get('q1.8')?.styles.textAlign, 'right');
  assert.equal(byId.get('q1.1.0')?.parentRef, 'q1.1', 'nested same-text span keeps its explicit parent');
  console.log('  ✓ Test 2: explicit data-node retention (budget/envelope/zero-height/nesting), dedup, rejection reasons, text-align');
} finally {
  await browser.close();
}

console.log('[test] All pruner-instrumented tests passed successfully!\n');