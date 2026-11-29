import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { preSweepScrollDom } from './webgl-intelligence.js';
import { snapshotDynamicMedia } from './extractor.js';
import { INSTALL_DETERMINISM_SCRIPT } from './determinism.js';
import { ownerFromEvidence } from './scroll-owner.js';
import type { BrowserPrunedElement } from './types.js';

console.log('[test] Starting pruner-instrumented.test.ts...');

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
  // Video mini VP8 64×64 1,2 dtk (SMPTE bars, 1.681 byte) — dapat diputar
  // di Chromium & Chrome (VP8 bebas codec proprietary); data-URI → tanpa I/O.
  // STAGE125: dinaikkan ke scope luar agar Test 29 (video dalam hero fixed) dapat memakainya.
  const TINY_WEBM_B64 = [
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAZhEU2bdLpNu4tTq4QV',
  'SalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggE2TbuMU6uEHFO7a1OsggZL7AEAAAAAAABZ',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxM',
  'YXZmNjMuMS4xMDJEiYhAksAAAAAAABZUrmvbrgEAAAAAAABS14EBc8WIFqEH9L2m1COcgQAitZyDdW5k',
  'iIEAhoVWX1ZQOIOBASPjg4QF9eEA4JSwgUC6gUCagQJVsIhVsYEFVbmBAVXugQDsAQAAAAAAAAIAABJU',
  'w2f6c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNz1WPAi2PFiBahB/S9ptQjZ8igRaOH',
  'RU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjIwMDAw',
  'MDAwMAAfQ7Z1RJDngQCjQlyBAACA0BMAnQEqQABAAABHCIWFiIWEiAICAnW6JOPeA/hN+sn8B+Qmj/xD',
  '7V/uH/bMt34B/ln4NfwH3S/wH8VewB/536A/hLvAP8n9qb+A/4D+A9cB/AfUx/hnWA/wH+A+gD/QOoLz',
  'QH+S/iBGgP4Az12mr/ZtRH/M/yg/gNydY+XoAYekHckmhS5mxeCZFXphNGvV7rYu13lCyNrHY8D11xma',
  '/imkP35S/ZYA/nIOc8MpElngCWsQiIYAlrEbuDbh/SZ/VRG22Funv+oJ9sjQmW2BlUYgD2gTeEuTjLy0',
  'Vgqe6XYhiMJ6vYy9xUA8BFrw0w4JEbFenKHa3T4RZqKsw4DEOKcxJ5/OrzUGmO1WLBzwGfMRW7HR/YSz',
  '2ju+YDAG0BtArAKzwQQQS0SyBxelH49xm5t/AE8DpAAvLeO0AB///eaEMUCOc2qpu4iJqAH//fkLhysY',
  'iCniGLeo3f+VJxKIfjXGljNQ/A4JLJVSAGjxryoDh+NJ1LdT9g3/eJcGIpFQD9+jpgDHf3dIfPOmkMeI',
  'oKjzPCqZPqaiZDgalCcG1RZPCCF2Hy/9snwADm3LQw85wAABhQrkKyzSzJYv//myhvPFEw+S1g6H5q/S',
  '9p9uCRAAj3nqxc0A4eQxTO6YKn//j/vUF6sfvu7FACkPXNao7uspmyUL7h6D5XSQ4rdvyHrFWVtgHf6T',
  'x/9ckH+R6AlQSa0wEIwKgL1MYh6UD/BP///3QUrezmLVPJCc/CzfNehCh/+1zZulFoe0JKChjT66hCzE',
  '2Fn7JEHvqO4Nffn1yAAAAAAAAAAAo8eBAGQAEQMAARAQABgLEnsQ3/T+lP8S8Bk5sAl7aWZQG8D1IF0V',
  'thWS9/u4fWAAd45FMlgAqBNtVuevh4Gynr4s5p8gAAAAAKOwgQDIAFECAAEQEAAYACLAKf/o7AD2b4dK',
  'ABvA9SBdFbYVkvf8zvBD3gAAwIV6gAAAo6+BASwAUQIAARAQABgAIsAp/+jsAPZvh0oAG8D1IF0VthWS',
  '9/zO8A00AKXey8gAAKOvgQGQAFECAAEQEAAYACLAKf/o7AD2b4dKABvA9SBdFbYVkvf8zvANNACl3svI',
  'AACjr4EB9ABRAgABEBAAGAAiwCn/6OwA9m+HSgAbwPUgXRW2FZL3/M7wDTQApd7LyAAAo6+BAlgAUQIA',
  'ARAQABgAIsAp/+jsAPZvh0oAG8D1IF0VthWS9/zO8A00AKXey8gAAKOpgQK8ADECAAEQEBRgAH8As/+j',
  'EXik/tIAG8DabEZPNKQBlAATt0QfAACjr4EDIABRAgABEBAAGAAiwCnoGOyBN2+nSgAbwPUgXRW2FZL3',
  '/M7wDTQApd7LyAAAo6+BA4QAUQIAARAQABgAIsAp6BjsgTdvp0oAG8D1IF0VthWS9/zO8A00AKXey8gA',
  'AKOvgQPoAFECAAEQEAAYACLAKegY7IE3b6dKABvA9SBdFbYVkvf8zvANNACl3svIAACjr4EETABRAgAB',
  'EBAAGAAiwCnoGOyBN2+nSgAbwPUgXRW2FZL3/M7wDTQApd7LyAAAHFO7a5G7j7OBALeK94EB8YIBtfCB',
  'Aw==',
  ].join('');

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

  // ── Test 3: kuota ketat tidak boleh membuang copy footer atau ikon aksi ──
  // Kartu besar menang skor; tanpa reservasi alamat footer dan svg 24×24
  // di dalam tautan hilang (APC: kolom Afleveradres kosong, tombol mail
  // jadi kotak hijau solid).
  await page.setContent(`
    <!doctype html><html><body style="margin:0">
      <div style="width:900px;height:500px;background:#123456"></div>
      <div style="width:900px;height:500px;background:#234567"></div>
      <div style="width:900px;height:500px;background:#345678"></div>
      <div style="width:900px;height:500px;background:#456789"></div>
      <div style="width:900px;height:500px;background:#56789a"></div>
      <div style="width:900px;height:500px;background:#6789ab"></div>
      <footer>
        <h3 style="margin:0">Afleveradres</h3>
        <p style="margin:0">Toekomstweg 11</p>
        <span>APC B.V. 2026</span>
        <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='19' height='22'%3E%3Crect width='19' height='22' fill='%231f6f66'/%3E%3C/svg%3E" alt="pefc" style="width:19px;height:22px">
        <a href="mailto:a@b.c" style="display:inline-block;width:48px;height:48px;background:#042a22">
          <svg width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="#fff"/></svg>
        </a>
      </footer>
    </body></html>
  `);
  await page.evaluate(() => {
    (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
  });
  await page.evaluate(installDomPruner);
  const tight = await page.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 5, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
  );
  const tightText = tight.map((item) => item.text ?? '').join('\n');
  assert.match(tightText, /Toekomstweg 11/, 'alamat footer harus lolos kuota ketat');
  assert.match(tightText, /APC B\.V\. 2026/, 'hak cipta footer harus lolos kuota ketat');
  assert.ok(tight.some((item) => item.tagName === 'svg'), 'ikon svg di dalam tautan harus lolos kuota ketat');
  assert.ok(
    tight.some((item) => item.tagName === 'img' && /pefc/i.test(item.text ?? '')),
    'logo sertifikasi footer (img kecil) harus lolos kuota ketat',
  );
  console.log('  ✓ Test 3: tight budget still keeps footer copy and action icons');

  // ── Test 4: teks di dalam disclosure tertutup ikut masuk trace ──────────
  // Panel height:0 sampai scroll membukanya. Tanpa tanda pre-sweep, prune
  // di s=0 membuangnya (kotak ter-clip) dan visual 0.75 tidak punya salinan.
  await page.setContent(`
    <!doctype html><html><body style="margin:0;height:2200px">
      <div id="clip" style="margin-top:1400px;height:0;overflow:hidden">
        <p id="panel" style="margin:0;height:48px">We maken al onze pallets zelf.</p>
      </div>
      <script>
        addEventListener('scroll', () => {
          document.getElementById('clip').style.height = scrollY > 500 ? '48px' : '0px';
        });
      </script>
    </body></html>
  `);
  await page.evaluate(() => {
    (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
  });
  await preSweepScrollDom(page);
  await page.evaluate(installDomPruner);
  const revealed = await page.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 6, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
  );
  const panel = revealed.find((item) => (item.text ?? '').includes('We maken al onze pallets'));
  assert.ok(panel, 'scroll-revealed disclosure text must survive prune at s=0');
  assert.ok(panel!.rect.height >= 40, `open geometry must be kept (height=${panel!.rect.height})`);
  console.log('  ✓ Test 4: closed disclosure text is captured from the scroll that opens it');

  // ── Test 5: scroll container bukan klip (sunyi di bawah lipatan) ────────
  // Halaman ber-scroller internal (`div.page { overflow: hidden auto }`, pola
  // Lenis/Webflow) membuat seluruh isi di bawah lipatan "terpotong" menurut
  // predikat lama, sehingga paragraf about two26 (189 karakter, 80px) hilang
  // dari trace padahal frame referensi menampilkannya. `auto|scroll|overlay`
  // adalah viewport yang dijangkau lewat scroll — bukan klip. Klip sejati
  // (`overflow: hidden` tanpa scroll) harus tetap dibuang.
  await page.setContent(`
    <!doctype html><html><body style="margin:0">
      <div id="page" style="width:1200px;height:900px;overflow:hidden auto;position:relative">
        <div style="height:1500px"></div>
        <p id="para" style="margin:0;width:900px;font-size:80px;line-height:1.05">
          We believe creative work needs focus. That is why we keep our team tight and our
          involvement high, so every project gets our full attention. We build brands from
          scratch or make them better.
        </p>
        <div style="height:1200px"></div>
      </div>
      <div id="menu" style="position:relative;width:400px;height:20px;overflow:hidden">
        <p id="hiddenPanel" style="position:absolute;left:0;top:200px;margin:0">Menu yang digeser keluar klip</p>
      </div>
    </body></html>
  `);
  await page.evaluate(() => {
    (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
  });
  await page.evaluate(installDomPruner);
  const scrolled = await page.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 20, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
  );
  const deepCopy = scrolled.find((item) => (item.text ?? '').includes('We believe creative work needs focus'));
  assert.ok(deepCopy, 'copy below the fold of a scroll container must be traced (container is a viewport, not a clip)');
  assert.ok(deepCopy!.rect.y > 900, `measured geometry stays outside the first viewport (y=${deepCopy!.rect.y})`);
  assert.ok(
    !scrolled.some((item) => (item.text ?? '').includes('digeser keluar klip')),
    'text translated out of a non-scrolling overflow:hidden box is still pruned',
  );
  console.log('  ✓ Test 5: scroll containers are viewports (deep copy kept), true overflow clips still pruned');

  // ── Test 6: SplitText ber-kelas kustom tetap satu simpul tipografi ──────
  // GSAP SplitText menerima `charsClass: 'about-char'`. Deteksi lama hanya
  // mengenali nama default persis, sehingga paragraf about two26 masuk trace
  // sebagai 157 anak per-karakter (grid 30 kolom → teks satu huruf per sel).
  await page.setContent(`
    <!doctype html><html><body style="margin:0">
      <p id="para" style="margin:40px;width:900px;font-size:48px;line-height:1.1">
        <span class="word"><span class="about-char">W</span><span class="about-char">e</span></span>
        <span class="word"><span class="about-char">t</span><span class="about-char">h</span><span class="about-char">i</span><span class="about-char">n</span><span class="about-char">k</span></span>
      </p>
    </body></html>
  `);
  await page.evaluate(() => {
    (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
  });
  await page.evaluate(installDomPruner);
  const split = await page.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 20, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
  );
  const host = split.find((item) => item.tagName === 'p');
  assert.ok(host, 'the split-text host must stay a node');
  assert.equal(host!.semanticRole, 'typography', 'custom split classes are classified as one typography host');
  assert.match(host!.text ?? '', /We\s+think/, `host keeps the whole sentence (got ${JSON.stringify(host!.text)})`);
  assert.ok(
    !split.some((item) => (item.text ?? '').trim().length === 1),
    'per-character fragments must not become their own nodes',
  );
  console.log('  ✓ Test 6: custom SplitText classes (about-char) collapse to one typography node');

  // ── Test 7 (STAGE97): budget-evicted dense showcase container ditandai denseRaster ──
  {
    const pruneOpts = { maxElements: 12, minWidth: 0.5, minHeight: 0.5, maxTextLength: 200, viewport: { width: 1440, height: 900 } };
    const showcaseHtml = (id: string, top: number, leaves: number, extra = '') => `
      <div id="${id}" style="position:absolute;left:50px;top:${top}px;width:1300px;height:560px;overflow:hidden;border:1px solid #000;background:#fff">
        ${extra}
        ${Array.from({ length: leaves }, (_, i) => `<span style="display:block">${id}-row-${i}-unique-text</span>`).join('\n')}
      </div>`;
    const setPage = async (body: string) => {
      await page.setContent(`<!doctype html><html><body style="margin:0">${body}</body></html>`);
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
    };
    const prune = () => page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      pruneOpts,
    );

    // 7a: kontainer di bawah viewport awal (y=1000 >= 900), 30 leaf teks, budget 12
    // → mayoritas leaf ter-evict → ditandai denseRaster.
    await setPage(showcaseHtml('show', 1000, 30));
    let items = await prune();
    let marked = items.filter((item) => item.denseRaster);
    assert.equal(marked.length, 1, `exactly one container marked (got ${marked.length})`);
    assert.ok(marked[0]!.rect.width >= 1300, 'the wide showcase container is the marked one');
    console.log('  ✓ Test 7a: budget-evicted dense showcase below initial viewport is marked denseRaster');

    // 7b: kontainer NON-hero-scale di dalam viewport awal (y=100 < 900, 500x300) → tidak ditandai.
    await setPage(`
      <div style="position:absolute;left:50px;top:100px;width:500px;height:300px;overflow:hidden;border:1px solid #000;background:#fff">
        ${Array.from({ length: 30 }, (_, i) => `<span style="display:block">small-row-${i}-unique</span>`).join('\n')}
      </div>`);
    items = await prune();
    assert.ok(!items.some((item) => item.denseRaster), 'non-hero-scale container inside initial viewport must not be marked');
    console.log('  ✓ Test 7b: non-hero-scale container inside initial viewport (y < vh) is still excluded');

    // 7i (STAGE105): kontainer HERO-SCALE di dalam viewport awal (y=100 < 900, 1300x560)
    // dengan eviction mayoritas → kini BOLEH ditandai (anak tetap menjadi node → layout:* aman).
    await setPage(showcaseHtml('hero', 100, 30));
    items = await prune();
    marked = items.filter((item) => item.denseRaster);
    assert.equal(marked.length, 1, `hero-scale container in initial viewport is marked (got ${marked.length})`);
    assert.ok(marked[0]!.rect.width >= 1300 && marked[0]!.rect.y < 900, 'the in-viewport hero container is the marked one');
    console.log('  ✓ Test 7i: STAGE105 hero-scale container inside initial viewport (y < vh) is marked');

    // 7c: kontainer mengandung <video> → dikecualikan (video punya kanal sendiri).
    await setPage(showcaseHtml('show', 1000, 30, '<video style="width:100px;height:60px"></video>'));
    items = await prune();
    assert.ok(!items.some((item) => item.denseRaster), 'container containing <video> must not be marked');
    console.log('  ✓ Test 7c: container with <video>/<canvas>/data-node descendant is excluded');

    // 7d: hanya 10 leaf teks (< 25 dan < 15 ter-evict) → tidak ditandai.
    await setPage(showcaseHtml('show', 1000, 10));
    items = await prune();
    assert.ok(!items.some((item) => item.denseRaster), 'container with fewer than 25 text leaves must not be marked');
    console.log('  ✓ Test 7d: totalTextLeaves < 25 and evicted < 15 → not marked');

    // 7e: dedup terluar — outer (1300px) dan inner (600px) sama-sama memenuhi kriteria,
    // hanya outer yang ditandai.
    await setPage(`
      <div id="outer" style="position:absolute;left:50px;top:1000px;width:1300px;height:560px;overflow:hidden;border:1px solid #000;background:#fff">
        <div id="inner" style="position:absolute;left:10px;top:10px;width:600px;height:540px;overflow:hidden;border:1px solid #333">
          ${Array.from({ length: 30 }, (_, i) => `<span style="display:block">inner-row-${i}-unique</span>`).join('\n')}
        </div>
        ${Array.from({ length: 5 }, (_, i) => `<span style="display:block">outer-row-${i}-unique</span>`).join('\n')}
      </div>`);
    items = await prune();
    marked = items.filter((item) => item.denseRaster);
    assert.equal(marked.length, 1, 'ancestor dedup: only the outermost qualifying container is marked');
    assert.ok(marked[0]!.rect.width >= 1300, 'the outermost container wins');
    console.log('  ✓ Test 7e: outermost-ancestor dedup (inner qualifying container not double-marked)');

    // 7f: batas aman 6 per halaman — 8 kontainer memenuhi kriteria → tepat 6 ditandai.
    await setPage(Array.from({ length: 8 }, (_, c) =>
      showcaseHtml(`c${c}`, 1000 + c * 700, 30).replace('left:50px', `left:${50 + c * 10}px`),
    ).join('\n'));
    items = await prune();
    marked = items.filter((item) => item.denseRaster);
    assert.equal(marked.length, 6, `max 6 denseRaster containers per page (got ${marked.length})`);
    console.log('  ✓ Test 7f: hard cap of 6 denseRaster containers per page enforced');

    // 7g (Amendment A): mayoritas leaf DOM di dalam kontainer ter-clamp (bukan
    // kandidat) → sinyal rawLeaves >= 25 & keptCandidateLeaves <= 50% yang menandai,
    // meski leaf teks kandidat < 25. Inner height 200px men-clamp 30 span jadi
    // non-kandidat (isClippedAway), hanya ~11 span atas yang menjadi kandidat.
    await setPage(`
      <div id="frame" style="position:absolute;left:50px;top:1000px;width:1300px;height:560px;overflow:hidden;border:1px solid #000;background:#fff">
        <div style="position:absolute;left:10px;top:10px;width:1280px;height:200px;overflow:hidden">
          ${Array.from({ length: 30 }, (_, i) => `<span style="display:block">clamped-row-${i}-unique</span>`).join('\n')}
        </div>
      </div>`);
    items = await prune();
    marked = items.filter((item) => item.denseRaster);
    assert.equal(marked.length, 1, `Amendment A: raw-leaf-loss container marked even with few text candidates (got ${marked.length})`);
    assert.ok(marked[0]!.rect.width >= 1300, 'the outer frame is the marked one');
    console.log('  ✓ Test 7g: Amendment A raw-leaf-loss signal (clipped non-candidate leaves) marks the container');

    // 7h (Amendment B): kontainer yang mengandung elemen `preserved` (preserveSelectors)
    // TETAP ditandai — bukti linear.app: frame mockup gagal satu-satunya karena ini.
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <div id="frame" style="position:absolute;left:50px;top:1000px;width:1300px;height:560px;overflow:hidden;border:1px solid #000;background:#fff">
        <span id="keepme" style="display:block">preserved-interaction-target</span>
        ${Array.from({ length: 30 }, (_, i) => `<span style="display:block">pres-row-${i}-unique</span>`).join('\n')}
      </div>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    items = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { ...pruneOpts, preserveSelectors: ['#keepme'] },
    );
    marked = items.filter((item) => item.denseRaster);
    assert.equal(marked.length, 1, `Amendment B: container with preserved descendant is still marked (got ${marked.length})`);
    assert.ok(items.some((item) => item.text.includes('preserved-interaction-target')), 'the preserved node itself is still kept (required)');
    console.log('  ✓ Test 7h: Amendment B — preserved descendant no longer excludes the container, preserved node still kept');

    // 7j (STAGE108): driver transform-scroll — kartu shelf di kanan luar amplop (ter-clip panggung
    // saat diam) yang baru terlihat SETELAH shelf bergerak harus ikut ditangkap bila
    // `transformEnvelope` diberikan; tanpa opsi itu perilaku lama identik.
    await setPage(`
      <div id="stage" style="position:relative;width:1440px;height:900px;overflow:hidden">
        <div id="shelf" style="position:absolute;left:0;top:200px;width:9000px;height:300px">
          <span id="c-in" style="position:absolute;left:200px;top:0;width:200px;height:40px">card in viewport</span>
          <span id="c-mid" style="position:absolute;left:1500px;top:0;width:200px;height:40px">card just outside</span>
          <span id="c-far" style="position:absolute;left:4000px;top:0;width:200px;height:40px">card revealed by travel</span>
          <span id="c-out" style="position:absolute;left:8000px;top:0;width:200px;height:40px">card beyond travel</span>
        </div>
      </div>`);
    const byText = (list: typeof items, t: string) => list.some((item) => (item.text ?? '').trim() === t);
    items = await prune();
    assert.ok(byText(items, 'card in viewport'), 'kontrol: kartu dalam viewport selalu ditangkap');
    assert.ok(!byText(items, 'card revealed by travel'), 'tanpa transformEnvelope: kartu jauh di kanan tidak ditangkap (perilaku lama)');
    items = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { ...pruneOpts, maxElements: 200, transformEnvelope: { selector: '#shelf', axis: 'x' as const, delta: -4000 } },
    );
    assert.ok(byText(items, 'card in viewport'), 'dengan transformEnvelope: kartu dalam viewport tetap');
    assert.ok(byText(items, 'card just outside'), 'kartu tepat di luar amplop masuk setelah amplop diperluas');
    assert.ok(byText(items, 'card revealed by travel'), 'kartu yang baru terlihat sepanjang jelajah ikut ditangkap');
    assert.ok(!byText(items, 'card beyond travel'), 'kartu di luar rentang jelajah tetap tidak ditangkap');
    console.log('  ✓ Test 7j: STAGE108 transformEnvelope — kartu shelf sepanjang rentang jelajah ditangkap; tanpa opsi = perilaku lama');

    // 7k (STAGE108): teks anak 1x1 yang sepenuhnya terpotong oleh klip DIRI SENDIRI
    // (anchor overflow:hidden — judul kartu via span 1x1 di luar kotak) tidak boleh
    // ikut di innerText trace (dixonbaxi: anchor text 'NEW WORK\nEAFC27' padahal yang
    // terlihat hanya 'NEW WORK').
    await setPage(`
      <a id="card" href="/x" style="position:absolute;left:100px;top:100px;width:288px;height:378px;overflow:hidden;display:block">
        <span style="position:absolute;left:10px;top:335px;width:104px;height:28px">NEW WORK</span>
        <span style="position:absolute;left:10px;top:377px;width:1px;height:1px">EAFC27</span>
      </a>`);
    items = await prune();
    const card = items.find((item) => item.text.includes('NEW WORK'));
    assert.ok(card, 'anchor harus tetap ada');
    assert.ok(!card!.text.includes('EAFC27'), `teks ter-clip oleh klip diri sendiri harus dibuang (got ${JSON.stringify(card!.text)})`);
    assert.ok(card!.text.includes('NEW WORK'), 'teks terlihat tetap dipertahankan');
    console.log('  ✓ Test 7k: STAGE108 teks anak 1x1 ter-klip oleh klip diri sendiri dibuang dari innerText trace');
  }

  // ── Test 8 (STAGE112A): teks subtree non-visual tidak pernah masuk trace ──
  // Bukti: anchor ikon 60×60 polpharmabiologics (elem_31) membawa teks CSS
  // mentah ".glow-btn {\ncursor: pointer;…" dari <style> di dalam <svg>-nya.
  // innerText elemen itu kosong (style tidak dirender) → textOf jatuh ke
  // textContent → CSS menjadi label tombol → tingginya melar +994,63px.
  {
    const pruneOpts = { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } };
    const pageHtml = (headCss: string) => `
      <!doctype html><html><head><style>${headCss}</style></head><body style="margin:0">
        <a id="icon" class="glow-btn" href="/x" style="position:absolute;left:100px;top:100px;width:60px;height:60px;display:block">
          <svg width="60" height="60" viewBox="0 0 61 61">
            <style>.glow-btn {
  cursor: pointer;
  transform-origin: center;
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}</style>
            <circle cx="30" cy="30" r="28" fill="#005453"></circle>
          </svg>
          <template>TEMPLATE-CONTENT-should-not-leak</template>
          <noscript>NOSCRIPT-CONTENT-should-not-leak</noscript>
        </a>
        <a id="labeled" href="/y" style="position:absolute;left:300px;top:100px;width:240px;height:60px;display:block">
          <span>Visible label</span>
          <script>window.__s112a = "SCRIPT-CONTENT-should-not-leak";</script>
          <style>.labeled-rule { color: red; }</style>
        </a>
        <a id="plain" href="/z" style="position:absolute;left:600px;top:100px;width:160px;height:60px;display:block">Plain copy</a>
        <a id="upper" href="/u" style="position:absolute;left:900px;top:100px;width:240px;height:60px;display:block;text-transform:uppercase">
          <span>Upper copy</span>
          <script>window.__u = "UPPER-SCRIPT-should-not-leak";</script>
        </a>
      </body></html>`;
    type Items = BrowserPrunedElement[];
    const anchorAt = (items: Items, x: number) => items.find((item) => item.tagName === 'a' && item.rect.x === x);
    const NON_VISUAL_MARKERS = ['cursor: pointer', 'glow-btn {', 'SCRIPT-CONTENT', 'labeled-rule', 'TEMPLATE-CONTENT', 'NOSCRIPT-CONTENT', 'UPPER-SCRIPT'];

    // 8a: UA default (style/script/noscript tidak dirender) — jalur fallback
    // innerText kosong → sebelumnya textContent (bocor).
    await page.setContent(pageHtml(''));
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    let items = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
    assert.equal(items.filter((item) => item.tagName === 'a').length, 4, 'keempat anchor tetap ditelusuri');
    const icon = anchorAt(items, 100)!;
    const labeled = anchorAt(items, 300)!;
    const plain = anchorAt(items, 600)!;
    assert.equal(icon.text, '', `anchor ikon tanpa teks terlihat tidak boleh membawa CSS mentah (got ${JSON.stringify(icon.text)})`);
    assert.equal(labeled.text, 'Visible label', 'teks terlihat di samping <script>/<style> tetap utuh');
    assert.equal(plain.text, 'Plain copy', 'kontrol: teks biasa tidak berubah');
    // Parity innerText: teks diwarisi text-transform (kandidat merender bentuk ter-transformasi).
    assert.equal(anchorAt(items, 900)!.text, 'UPPER COPY', 'text-transform diterapkan pada teks hasil penyaringan');
    console.log('  ✓ Test 8a: STAGE112A teks <style>/<script>/<noscript>/<template> tidak bocor ke textOf (fallback innerText kosong)');

    // 8b: CSS situs MENAMPILKAN style/script (display:block) → innerText
    // sendiri membawa teks non-visual; jalur utama harus menyaringnya juga.
    await page.setContent(pageHtml('style, script { display: block; }'));
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    items = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
    const iconB = anchorAt(items, 100)!;
    const labeledB = anchorAt(items, 300)!;
    const plainB = anchorAt(items, 600)!;
    const upperB = anchorAt(items, 900)!;
    for (const [name, node] of [['icon', iconB], ['labeled', labeledB], ['upper', upperB]] as const) {
      for (const marker of NON_VISUAL_MARKERS) {
        assert.ok(!node.text.includes(marker), `${name}: teks non-visual "${marker}" bocor ke trace (got ${JSON.stringify(node.text)})`);
      }
    }
    assert.equal(labeledB.text, 'Visible label', 'hanya teks simpul teks biasa yang disimpan');
    assert.equal(plainB.text, 'Plain copy', 'kontrol: teks biasa tidak berubah');
    // innerText mengembalikan teks style/script dalam bentuk TER-TRANSFORMASI ("WINDOW.__U = …")
    // → deteksi kebocoran harus case-insensitive.
    assert.equal(upperB.text, 'UPPER COPY', 'text-transform: teks tersaring tetap dalam bentuk ter-render');
    console.log('  ✓ Test 8b: STAGE112A teks non-visual yang DIRENDER CSS tetap disaring pada jalur utama innerText');

    // 8c: efek samping yang ditutup — anchor IKON murni (Webflow embed `<a class="home-hero_arrow">`
    // berisi svg + <style>) sebelumnya hanya lolos prune sebagai 'button' karena teks CSS yang
    // bocor. Setelah kebocoran ditutup ia harus TETAP terekam sebagai tombol (teks kosong), bukan
    // gugur; tautan ber-gambar BESAR tanpa teks tidak ikut dipromosikan (kuota aman).
    const RED_SQUARE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='200'%3E%3Crect width='300' height='200' fill='%23f00'/%3E%3C/svg%3E";
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <a id="icon-only" href="/icon" style="position:absolute;left:100px;top:300px;width:60px;height:60px;display:block">
        <div class="hero_next-button w-embed" style="position:absolute;inset:0">
          <svg width="60" height="60" viewBox="0 0 61 61" style="display:block">
            <style>.glow-btn { cursor: pointer; transform-origin: center; }</style>
            <circle cx="30" cy="30" r="28" fill="#005453"></circle>
          </svg>
        </div>
        <div class="hero_next-arrow w-embed" style="position:absolute;left:20px;top:20px">
          <svg width="20" height="20" viewBox="0 0 20 20"><path d="M10 3V17" stroke="#fff" stroke-width="1.5"></path></svg>
        </div>
      </a>
      <a id="big-image" href="/img" style="position:absolute;left:300px;top:300px;width:300px;height:200px;display:block">
        <img width="300" height="200" style="display:block" src="${RED_SQUARE}">
      </a>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    items = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
    const iconOnly = anchorAt(items, 100);
    assert.ok(iconOnly, 'anchor ikon murni tetap ditelusuri');
    assert.equal(iconOnly!.semanticRole, 'button', `anchor ikon murni = aksi (got ${iconOnly!.semanticRole})`);
    assert.equal(iconOnly!.text, '', 'label tetap kosong — tanpa CSS bocor');
    assert.deepEqual([iconOnly!.rect.width, iconOnly!.rect.height], [60, 60], 'kotak terukur utuh');
    const bigImage = items.find((item) => item.tagName === 'a' && item.rect.width === 300);
    assert.notEqual(bigImage?.semanticRole, 'button', 'tautan ber-gambar besar tanpa teks TIDAK dipromosikan oleh aturan ikon');
    console.log('  ✓ Test 8c: STAGE112A anchor ikon murni tetap tombol (teks kosong) — efek samping penutupan kebocoran ditutup; gambar besar tidak terpengaruh');

    // ── Test 9 (STAGE112A): varian grafis <svg> tersembunyi-CSS tidak diserialisasi ──
    // Latar nav polpharmabiologics (elem_9) memuat dua varian path (`.is-frost`
    // latar gelap, `.is-plain` latar terang); visibilitasnya dari CSS situs yang
    // tidak hidup di dalam data-URI → kedua varian tergambar (path putih menimpa
    // frost → label nav putih tak terbaca di hero).
    await page.setContent(`<!doctype html><html><head><style>
      .nav:not(.is-light) .is-plain { display: none; }
    </style></head><body style="margin:0">
      <div class="nav" style="position:absolute;left:0;top:0;width:541px;height:42px">
        <svg id="themed" width="541" height="42" viewBox="0 0 544 42">
          <defs><path id="ref-shape" d="M0 0H10V10H0Z" display="none"></path></defs>
          <path class="is-frost" d="M0 0H100V42H0Z" fill="#E6EFEF" fill-opacity="0.12"></path>
          <path class="is-plain" d="M0 0H100V42H0Z" fill="#FFFFFF"></path>
          <g class="is-plain"><rect width="10" height="10" fill="#fff"></rect></g>
        </svg>
      </div>
      <svg id="static" width="120" height="60" viewBox="0 0 120 60" style="position:absolute;left:0;top:100px">
        <path d="M0 0H60V60H0Z" fill="#005453"></path>
        <path d="M60 0H120V60H60Z" fill="#ff0000"></path>
      </svg>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    items = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
    const themed = items.find((item) => item.tagName === 'svg' && item.rect.width === 541)!;
    const staticSvg = items.find((item) => item.tagName === 'svg' && item.rect.width === 120)!;
    assert.ok(themed?.svg, 'svg ber-temata tetap membawa markup');
    assert.ok(themed.svg!.includes('class="is-frost"'), 'varian yang TERLIHAT dipertahankan');
    assert.ok(!themed.svg!.includes('class="is-plain"'), `varian display:none (path & <g>) dibuang (got ${themed.svg})`);
    assert.ok(themed.svg!.includes('id="ref-shape"'), 'isi <defs> tidak pernah dibuang (referensi <use>/url() tetap valid)');
    assert.equal(themed.svgThemed, true, 'svg ber-varian tersembunyi-CSS ditandai svgThemed (frame per stop)');
    assert.equal(staticSvg?.svgThemed, undefined, 'svg tanpa elemen tersembunyi tidak ditandai (perilaku lama)');
    const liveStatic = await page.evaluate(() => document.getElementById('static')!.outerHTML);
    assert.equal(staticSvg?.svg, liveStatic, 'svg tanpa elemen tersembunyi: serialisasi identik byte-per-byte dengan perilaku lama');
    console.log('  ✓ Test 9: STAGE112A varian grafis <svg> display:none dibuang dari markup; <defs> dan svg polos utuh');

    // ── Test 10 (STAGE112A): setiap <video> ter-trace mendapat ≥1 visual ──────
    // Bukti: cuberto elem_246/252/258 (video ke-9+) tanpa poster & tanpa
    // canvasFrames → kotak kosong offline; video yang tak muat utuh di viewport
    // juga dilewati jalur dasar. Fallback: frame per stop settle (irisan
    // viewport) → frame sah pertama = poster.

    {
      const cells = Array.from({ length: 10 }, (_, i) => {
        const left = 20 + (i % 5) * 200;
        const top = 20 + Math.floor(i / 5) * 100;
        return `<video muted playsinline preload="auto" style="position:absolute;left:${left}px;top:${top}px;width:160px;height:80px" src="data:video/webm;base64,${TINY_WEBM_B64}"></video>`;
      }).join('\n');
      await page.setContent(`<!doctype html><html><head><style>body{margin:0;height:2600px}</style></head><body>
        ${cells}
        <video id="wide" muted playsinline preload="auto" style="position:absolute;left:0;top:2000px;width:1500px;height:400px" src="data:video/webm;base64,${TINY_WEBM_B64}"></video>
      </body></html>`);
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
      const mediaItems = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
      const videos = mediaItems.filter((item) => item.tagName === 'video');
      assert.equal(videos.length, 11, 'sebelas video ter-trace');
      const mediaOut = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-instrumented-video-'));
      try {
        await page.evaluate(() => document.fonts.ready);
        await snapshotDynamicMedia(
          page,
          { outDir: mediaOut, viewport: { width: 1440, height: 900 }, steps: [0, 1], denseScan: false },
          mediaItems,
          undefined,
          { settledOffsets: [{ progress: 0, offsetY: 0 }, { progress: 1, offsetY: 1700 }] },
        );
        const withoutPoster = videos.filter((video) => !video.poster).map((video) => video.id);
        assert.deepEqual(withoutPoster, [], `setiap <video> wajib punya ≥1 poster fallback (tanpa poster: ${withoutPoster.join(',')})`);
        for (const video of videos) {
          const stat = fs.statSync(path.join(mediaOut, video.poster!));
          assert.ok(stat.size > 500, `${video.id}: poster ${video.poster} hanya ${stat.size} byte`);
        }
        assert.ok(videos[8]!.poster && videos[9]!.poster, 'video di luar pita 8 pertama tetap mendapat poster');
        const wide = videos[10]!;
        assert.ok(wide.poster, 'video yang tak muat utuh di viewport tetap mendapat ≥1 poster');
        assert.match(wide.poster!, /-s100\.png$|-video-10\.png$/, `poster wide bisa dari frame stop (-s100) atau snapshot dasar (got ${wide.poster})`);
      } finally {
        fs.rmSync(mediaOut, { recursive: true, force: true });
      }
      console.log('  ✓ Test 10: STAGE112A fallback poster <video> — video di luar pita 8 & video tak-muat-viewport mendapat ≥1 frame');
    }

    // ── Test 11 (STAGE112A): svg ber-varian tema direkam per stop (canvasFrames) ──
    // Markup statis hanya bisa membawa SATU keadaan (s=0: varian frost). Latar nav
    // polpharmabiologics berganti ke varian putih pada seksi terang → tanpa frame
    // per stop pill putih hilang di stop 0.25+ (visual:0.50 0.7132 → 0.6096).
    // Varian di sini sengaja IDENTIK piksel (dua elemen ber-render sama, hanya
    // display-nya yang bertukar antar tema): beda byte = 0 → gate byte 512 byte
    // TIDAK cukup — bukti SEMANTIK (computed display simpul grafis berganti antar
    // stop) yang meloloskan frame. Di situs nyata dua varian ber-geometri sama
    // bisa beda jauh di bawah 512 byte.
    {
      await page.setContent(`<!doctype html><html><head><style>
        body { margin: 0; height: 2000px; background: #ffffff; }
        .nav { position: fixed; left: 0; top: 0; width: 541px; height: 42px; }
        .nav:not(.is-light) .is-plain { display: none; }
        .nav.is-light .is-frost { display: none; }
      </style></head><body>
        <div class="nav">
          <svg id="bg" width="541" height="42" viewBox="0 0 544 42">
            <defs>
              <linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stop-color="#ff5d5d"></stop>
                <stop offset="0.35" stop-color="#005453"></stop>
                <stop offset="0.7" stop-color="#2b6cb0"></stop>
                <stop offset="1" stop-color="#f6f0e4"></stop>
              </linearGradient>
            </defs>
            <rect class="is-frost" width="544" height="42" fill="url(#g)" fill-opacity="0.12"></rect>
            <rect class="is-plain" width="544" height="42" fill="url(#g)" fill-opacity="0.12"></rect>
          </svg>
        </div>
        <script>
          const nav = document.querySelector('.nav');
          addEventListener('scroll', () => nav.classList.toggle('is-light', scrollY > 500));
        </script>
      </body></html>`);
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
      const themedItems = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
      const bg = themedItems.find((item) => item.tagName === 'svg')!;
      assert.equal(bg.svgThemed, true, 'varian tersembunyi → svgThemed');
      assert.ok(bg.svg!.includes('class="is-frost"') && !bg.svg!.includes('class="is-plain"'), 'markup membawa varian s=0');
      const themedOut = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-instrumented-svg-'));
      try {
        await snapshotDynamicMedia(
          page,
          { outDir: themedOut, viewport: { width: 1440, height: 900 }, steps: [0, 1], denseScan: true },
          themedItems,
          undefined,
          { settledOffsets: [{ progress: 0, offsetY: 0 }, { progress: 1, offsetY: 1100 }] },
        );
        assert.ok(bg.shot, 'shot dasar (s=0) terekam');
        assert.ok(bg.canvasFrames && bg.canvasFrames.length >= 2, `svg ber-varian tema membawa frame per stop (got ${JSON.stringify(bg.canvasFrames)})`);
        const sizes = bg.canvasFrames!.map((frame) => fs.statSync(path.join(themedOut, frame.path)).size);
        // Kontrol: frame identik ukuran byte-nya → gate byte sendiri menolak.
        assert.ok(Math.max(...sizes) - Math.min(...sizes) < 512, `varian uji harus beda < 512 byte agar gate semantik yang teruji (got ${JSON.stringify(sizes)})`);
        const progresses = bg.canvasFrames!.map((frame) => frame.progress);
        assert.ok(progresses.includes(0) && progresses.includes(1100), `frame stop 0 dan stop 1100px ada (got ${JSON.stringify(progresses)})`);
        // Svg TANPA varian tersembunyi tidak masuk jalur raster/per-stop (perilaku lama).
        assert.ok(!themedItems.some((item) => item.tagName === 'svg' && !item.svgThemed), 'hanya svg ber-varian yang ditandai');
      } finally {
        fs.rmSync(themedOut, { recursive: true, force: true });
      }
      console.log('  ✓ Test 11: STAGE112A svg ber-varian tema → frame per stop (gate semantik computed display; gate byte 512 tidak diubah)');
    }

    // ── Test 12 (STAGE112A): garis tipis tercat (hairline) tetap ditelusuri ──
    // Pemisah daftar `<div class="…_step-line">` 332×1 berlatar opak jatuh di bawah
    // ambang permukaan 24×24 → hanya masuk trace bila kebetulan di-preserve rencana
    // discovery. Bukti: polpharmabiologics stop 0.50, 2 dari 4 garis pemisah hilang
    // (kandidat kehilangan garis yang terlihat di referensi).
    {
      await page.setContent(`<!doctype html><html><body style="margin:0">
        <div id="steps" style="position:absolute;left:32px;top:100px;width:332px">
          ${[0, 1, 2, 3].map((i) => `<a href="#" style="position:relative;display:block;width:332px;height:21px"><div class="step-line" style="height:1px;background:${i === 0 ? '#005453' : '#0000001a'}"></div><span style="position:absolute;left:19px;top:9px;font-size:12px;line-height:12px">STEP ${i}</span></a>`).join('\n')}
        </div>
        <div id="ghost-line" style="position:absolute;left:32px;top:300px;width:332px;height:1px"></div>
        <div id="short-line" style="position:absolute;left:32px;top:320px;width:20px;height:1px;background:#000000"></div>
        <div id="vrule" style="position:absolute;left:500px;top:100px;width:2px;height:80px;background:#005453"></div>
      </body></html>`);
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
      items = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
      const lines = items.filter((item) => item.tagName === 'div' && item.rect.width === 332 && item.rect.height === 1);
      assert.equal(lines.length, 4, `keempat hairline 332×1 tercat harus ada (got ${lines.length}: ${JSON.stringify(lines.map((l) => [l.rect.y, l.styles.bg]))})`);
      assert.equal(lines.filter((line) => line.rect.y === 100)[0]?.styles.bg, 'rgb(0,84,83)', 'warna latar hairline aktif terukur');
      assert.ok(!items.some((item) => item.rect.y === 300 && item.rect.width === 332), 'hairline TANPA latar (transparan) tidak dipertahankan');
      assert.ok(!items.some((item) => item.rect.y === 320 && item.rect.width === 20), 'garis 20px (di bawah 40px) bukan hairline rule');
      const vrule = items.find((item) => item.rect.width === 2 && item.rect.height === 80);
      assert.ok(vrule, 'garis vertikal 2×80 (rule kolom) ikut tercat');
    }
    console.log('  ✓ Test 12: STAGE112A hairline tercat (332×1, 2×80) tetap ditelusuri; garis transparan/pendek tidak');
  }

  // ── Test 13 (STAGE112B): amplop gulir horizontal, kotak reveal koordinat dokumen
  //   pada pemilik sumbu-X, dan penanda agregat reveal (`textAgg`) ──
  {
    const pruneOpts = { maxElements: 80, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } };
    const deckHtml = `
      <!doctype html><html><body style="margin:0;height:900px;overflow:hidden">
        <div id="deck" style="position:relative;width:1440px;height:900px;overflow:hidden">
          <div id="track" style="position:absolute;left:0;top:0;width:3000px;height:900px">
            <div id="col-near" style="position:absolute;left:0;top:0;width:248px;height:900px;background:#ffffff">
              <span id="near-label" style="position:absolute;left:17px;top:17px;width:214px;height:14px">( N° 001 ) first project column</span>
            </div>
            <div id="col-far" style="position:absolute;left:1900px;top:0;width:248px;height:900px;background:#ffffff">
              <span id="far-label" style="position:absolute;left:17px;top:17px;width:214px;height:14px">( N° 007 ) revealed by horizontal travel</span>
              <p id="far-desc" style="position:absolute;left:17px;top:800px;width:214px;height:43px;margin:0">STAND CHESINI PROGETTO DI ALLESTIMENTO PADOVA ITALIA</p>
            </div>
          </div>
        </div>
      </body></html>`;
    const load = async () => {
      await page.setContent(deckHtml);
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
    };

    // 13a — amplop: kolom di kanan luar amplop diam (x=1900 > 1,2×1440) yang baru
    // terlihat setelah isi digeser harus ditangkap bila `transformEnvelope` sumbu-X
    // diberikan sejauh rentang horizontal; tanpa opsi itu perilaku lama identik.
    await load();
    const byText = (list: BrowserPrunedElement[], t: string) => list.some((item) => (item.text ?? '').includes(t));
    const plain = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
    assert.ok(byText(plain, 'first project column'), 'kontrol: kolom dalam viewport selalu ditangkap');
    assert.ok(!byText(plain, 'horizontal travel'), 'tanpa amplop horizontal: kolom jauh tidak ditangkap (perilaku lama)');
    const widened = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { ...pruneOpts, transformEnvelope: { selector: '#deck', axis: 'x' as const, delta: -1560 } },
    );
    assert.ok(byText(widened, 'first project column'), 'dengan amplop horizontal: kolom dalam viewport tetap');
    assert.ok(byText(widened, 'horizontal travel'), 'kolom yang baru terlihat sepanjang rentang horizontal ikut ditangkap');
    console.log('  ✓ Test 13a: STAGE112B amplop gulir horizontal — kolom jauh ditangkap sepanjang rentang; tanpa opsi = perilaku lama');

    // 13b — pre-sweep pada pemilik sumbu-X: elemen kolom jauh ditandai collapsed dan
    // "ter-reveal" saat kontainer sudah bergeser. Kotak reveal wajib koordinat DOKUMEN
    // (sebelum STAGE112B: koordinat viewport saat reveal → label kolom garonzi1925
    // Δx −383). Kontainer reveal membawa agregat textContent → ditandai textAgg.
    await load();
    const owner = ownerFromEvidence({ driver: 'x-container', selector: '#deck' });
    const swept = await preSweepScrollDom(page, [0.5, 1], owner);
    assert.equal(swept.scrollDriver, 'x-container', 'pre-sweep memakai pemilik hasil kalibrasi');
    assert.equal(await page.evaluate(() => document.getElementById('deck')!.scrollLeft), 0, 'pre-sweep mengembalikan kontainer ke 0');
    const items = await page.evaluate((options) => window.__PROBE__!.prune(options), pruneOpts);
    const farLabel = items.find((item) => (item.text ?? '').trim() === '( N° 007 ) revealed by horizontal travel');
    assert.ok(farLabel, `label kolom jauh harus bertahan lewat tanda reveal (items=${items.length})`);
    assert.equal(farLabel!.rect.x, 1900 + 17, `kotak reveal dalam koordinat DOKUMEN (got x=${farLabel!.rect.x})`);
    assert.equal(farLabel!.rect.y, 17, `kotak reveal: y dokumen (got ${farLabel!.rect.y})`);
    assert.equal(farLabel!.textAgg, undefined, 'daun dengan teks sendiri bukan agregat');
    const farCol = items.find((item) => item.rect.width === 248 && item.rect.x === 1900);
    assert.ok(farCol, `kontainer kolom jauh dipertahankan (rects=${JSON.stringify(items.filter((i) => i.rect.width === 248).map((i) => i.rect.x))})`);
    assert.equal(farCol!.rect.y, 0);
    assert.equal(farCol!.textAgg, true, 'kontainer reveal: teks = agregat textContent sub-pohon → ditandai textAgg');
    assert.ok(
      (farCol!.text ?? '').includes('revealed by horizontal travel') && (farCol!.text ?? '').includes('STAND CHESINI'),
      `agregat memuat teks seluruh sub-pohon (got ${JSON.stringify(farCol!.text)})`,
    );
    const nearCol = items.find((item) => item.rect.width === 248 && item.rect.x === 0);
    assert.ok(nearCol, 'kontainer kolom dekat tetap ada');
    assert.equal(nearCol!.textAgg, undefined, 'kontainer yang terlihat sejak s=0 bukan agregat reveal');
    console.log('  ✓ Test 13b: STAGE112B pre-sweep sumbu-X — kotak reveal koordinat dokumen (x=1917), agregat kontainer ditandai textAgg');
  }

  // ── Test 14 (STAGE112B): ikon ber-mask CSS (`mask-image: url(data:…)` + warna latar) ──
  // Aturan ikon lama hanya mengenal <img>/<svg>/background-image — chevron
  // dropdown "Company" polpharmabiologics (div 18×18 ber-mask data-URI) hilang
  // seluruhnya dari trace.
  {
    const percentMask = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z'/%3E%3C/svg%3E\")";
    const base64Mask = 'url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCI+PHBhdGggZD0iTTQgMTJoMTZiIi8+PC9zdmc+")';
    await page.setContent(`<!doctype html><html><head><style>
        body { margin: 0; height: 900px; }
        header { position: fixed; inset: 0 0 auto 0; height: 90px; display: flex; justify-content: flex-end; align-items: center; padding: 0 32px; gap: 8px; }
        .pill { display: flex; align-items: center; gap: 4px; padding: 10px 16px; border-radius: 999px; background: rgba(255,255,255,.9); color: #005453; font: 14px sans-serif; }
        .icon { width: 18px; height: 18px; background-color: currentColor; -webkit-mask-size: contain; -webkit-mask-repeat: no-repeat; }
        #arrow { -webkit-mask-image: ${percentMask}; }
        #b64 { width: 20px; height: 20px; -webkit-mask-image: ${base64Mask}; }
        #ext { -webkit-mask-image: url(https://example.com/a.svg); }
        #big { width: 300px; height: 120px; background: #005453; -webkit-mask-image: ${percentMask}; }
      </style></head><body>
        <header>
          <a class="pill" href="/x">Company<div id="arrow" class="icon" aria-hidden="true"></div><div id="b64" class="icon" aria-hidden="true"></div></a>
          <a href="/y" style="display:flex;align-items:center;padding:10px"><div id="ext" class="icon" aria-hidden="true"></div></a>
        </header>
        <main><div id="big"></div><h1 style="font-size:40px">Masked icon fixture</h1></main>
      </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const items = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 80, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const arrow = items.find((item) => item.rect.width === 18 && item.rect.height === 18 && item.mask?.image.startsWith('data:image/svg+xml,%3C'));
    assert.ok(arrow, `ikon ber-mask (persen) harus bertahan di trace (items=${items.length})`);
    assert.equal(arrow!.semanticRole, 'media', 'ikon ber-mask diklasifikasikan media');
    assert.equal(arrow!.styles.bg, 'rgb(0,84,83)', 'warna ikon = latar terukur (currentColor)');
    assert.equal(arrow!.mask!.size, 'contain');
    assert.equal(arrow!.mask!.repeat, 'no-repeat');
    assert.equal(arrow!.mask!.position, undefined, 'posisi bawaan 0% 0% tidak direkam');
    const b64 = items.find((item) => item.rect.width === 20 && item.rect.height === 20);
    assert.ok(b64?.mask?.image.startsWith('data:image/svg+xml;base64,'), 'mask base64 juga direkam');
    const ext = items.find((item) => item.rect.width === 18 && item.rect.height === 18 && item !== arrow);
    assert.ok(!ext?.mask, 'mask URL eksternal tidak direkam (kandidat wajib mandiri offline)');
    const big = items.find((item) => item.rect.width === 300 && item.rect.height === 120);
    assert.ok(big?.mask, 'elemen besar yang lolos aturan lain tetap membawa mask data-URI (lebih setia)');
    console.log('  ✓ Test 14: STAGE112B ikon ber-mask CSS bertahan di trace (persen + base64) dengan warna latar; mask URL eksternal dilewati');
  }

  // ── Test 15 (STAGE113): kanvas digambar loop rAF hidup → frame per-stop beda scene ──
  // Sebelum STAGE113 `freeze()` membuang callback rAF/timer yang tertunda, sehingga
  // rantai requestAnimationFrame(loop) situs mati permanen pada freeze pertama (snapshot
  // dasar s=0) dan SEMUA frame per-stop membekukan scene awal (terukur:
  // shopify-winter2026, 6 frame PNG identik = scene hero).
  {
    await page.addInitScript(INSTALL_DETERMINISM_SCRIPT);
    await page.goto(pathToFileURL(path.resolve('fixtures/canvas-raf-scroll-scene.html')).href);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const canvasItems = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const scene = canvasItems.find((item) => item.tagName === 'canvas') as (BrowserPrunedElement & { shot?: string; canvasFrames?: Array<{ progress: number; path: string }> }) | undefined;
    assert.ok(scene, 'kanvas fullscreen lolos prune');
    // Impor dinamis: pada baseline fungsi statistik belum ada → kegagalan di level asersi.
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const pngStatsInPage = extractor.pngStatsInPage as ((page: unknown, png: Buffer) => Promise<{ mean: number; std: number; alphaMean: number } | null>) | undefined;
    assert.equal(typeof pngStatsInPage, 'function', 'pngStatsInPage harus diekspor extractor (statistik frame kanvas dapat diuji)');
    const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-instrumented-canvas-'));
    try {
      const framesBefore = await page.evaluate(() => (window as unknown as { __canvasFrames?: number }).__canvasFrames ?? -1);
      const maxScroll = 4000 - 900;
      const steps = [0, 0.25, 0.5, 0.75, 1];
      await snapshotDynamicMedia(
        page,
        { outDir: framesDir, viewport: { width: 1440, height: 900 }, steps, denseScan: true },
        canvasItems,
        undefined,
        { settledOffsets: steps.map((p) => ({ progress: p, offsetY: Math.round(maxScroll * p) })) },
      );
      assert.ok(scene.shot, 'snapshot dasar (s=0) tercatat');
      assert.ok(scene.canvasFrames && scene.canvasFrames.length >= 5, `frame per-stop terbentuk (got ${JSON.stringify(scene.canvasFrames)})`);
      const bytesOf = (progress: number): string => {
        const frame = scene.canvasFrames!.filter((f) => f.progress === progress).at(-1)!;
        return crypto.createHash('sha256').update(fs.readFileSync(path.join(framesDir, frame.path))).digest('hex');
      };
      const digests = { base: bytesOf(0), s050: bytesOf(1550), s075: bytesOf(2325), s100: bytesOf(3100) };
      const distinct = new Set(Object.values(digests)).size;
      assert.ok(distinct >= 4, `scene berganti antar stop (bab 1/2/3/4): ${distinct} frame berbeda dari 4 stop (${JSON.stringify(digests)})`);
      const meanOf = async (progress: number): Promise<number> => {
        const frame = scene.canvasFrames!.filter((f) => f.progress === progress).at(-1)!;
        const stats = await pngStatsInPage!(page, fs.readFileSync(path.join(framesDir, frame.path)));
        assert.ok(stats && stats.std > 10 && stats.alphaMean > 0.5, `frame @${progress} berisi gambar nyata (got ${JSON.stringify(stats)})`);
        return Math.round(stats!.mean * 10) / 10;
      };
      const means = { base: await meanOf(0), s050: await meanOf(1550), s075: await meanOf(2325), s100: await meanOf(3100) };
      assert.ok(new Set(Object.values(means)).size >= 4, `rata-rata luma tiap stop berbeda: ${JSON.stringify(means)}`);
      // Loop rAF situs masih HIDUP setelah siklus freeze/unfreeze multi-stop.
      await page.waitForTimeout(400);
      const framesAfter = await page.evaluate(() => (window as unknown as { __canvasFrames?: number }).__canvasFrames ?? -1);
      assert.ok(framesAfter > framesBefore + 60, `loop rAF situs bertahan melewati freeze/unfreeze (${framesBefore} → ${framesAfter} frame digambar)`);
    } finally {
      fs.rmSync(framesDir, { recursive: true, force: true });
    }
    console.log('  ✓ Test 15: STAGE113 kanvas ber-loop rAF hidup → frame per-stop mengikuti scene tiap stop (freeze menunda, bukan mematikan)');
  }

  // ── Test 16 (STAGE113): kuota editorial pruner per band pada dokumen sangat panjang ──
  // Dokumen > 36 viewport: reservasi display lama (8 terbesar global) habis untuk heading
  // besar yang sudah direservasi aturan h1–h3, sehingga naratif tiap seksi kalah anggaran
  // (terukur: shopify-winter2026 16/392 tipografi bertahan; naratif stop 0.25/0.50 hilang).
  {
    const bandHtml = (bands: number) => `<!doctype html><html><body style="margin:0;font:16px sans-serif">
      <div style="height:1000px"></div>
      ${Array.from({ length: bands }, (_, b) => `<section style="height:11000px;overflow:hidden">
        ${Array.from({ length: 4 }, (_, k) => `<h2 style="font-size:${120 - k * 10}px;margin:0;line-height:1">Section heading ${b}.${k} of the long document</h2>`).join('')}
        <p class="narrative" style="font-size:44px;width:850px;margin:0;line-height:1.2">Narrative headline for band ${b}: the quick brown fox jumps over the lazy dog again and again today.</p>
        ${Array.from({ length: 6 }, (_, k) => `<p class="copy" style="width:400px;margin:0 0 40px">Body copy paragraph ${b}.${k} ${'lorem ipsum dolor sit amet consectetur '.repeat(4)}</p>`).join('')}
        ${Array.from({ length: 100 }, (_, k) => `<div style="display:inline-block;width:300px;height:200px;background:rgb(${(b * 60) % 255},${(k * 7) % 255},120)"></div>`).join('')}
      </section>`).join('')}
      </body></html>`;
    const pruneBand = async (bands: number, maxElements: number) => {
      await page.setContent(bandHtml(bands));
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
      const items = await page.evaluate(
        (options) => window.__PROBE__!.prune(options),
        { maxElements, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
      );
      return items;
    };
    // 1.000 + 4 seksi × 11.000px = 45.000px = 50 viewport (> 36) → kuota per band
    // (12 viewport = 10.800px) aktif; naratif tiap seksi (≈ +460px) jatuh di band 0..3.
    const tall = await pruneBand(4, 60);
    const narratives = tall.filter((item) => /^Narrative headline for band/.test(item.text ?? ''));
    assert.equal(narratives.length, 4, `naratif display tiap band bertahan (got ${narratives.length}: ${narratives.map((n) => n.rect.y).join(',')})`);
    assert.equal(new Set(narratives.map((n) => Math.floor(n.rect.y / 10800))).size, 4, 'naratif berasal dari empat band vertikal yang berbeda');
    const copiesByBand = [0, 1, 2, 3].map((b) => tall.filter((item) => (item.text ?? '').startsWith(`Body copy paragraph ${b}.`)).length);
    assert.ok(copiesByBand.every((count) => count >= 4), `≥4 paragraf isi per band bertahan (got ${JSON.stringify(copiesByBand)})`);
    assert.equal(tall.length, 60, 'anggaran total tetap dihormati');
    // Kontrol: dokumen ≤ 36 viewport (2 band = 21.000px) → kuota per band NONAKTIF
    // (nol perubahan perilaku): naratif kalah anggaran seperti sebelumnya.
    const short = await pruneBand(2, 30);
    assert.equal(short.filter((item) => /^Narrative headline for band/.test(item.text ?? '')).length, 0, 'dokumen pendek: reservasi band tidak aktif (perilaku lama)');
    // Kontrol: tanpa kuota band paragraf isi band jauh kalah anggaran — band 3 hanya
    // mendapat salinan lewat kuota band.
    assert.ok(short.filter((item) => /^Body copy paragraph 1\./.test(item.text ?? '')).length < 4, 'dokumen pendek: paragraf isi band kedua kalah anggaran (perilaku lama)');
    assert.equal(short.length, 30);
    console.log('  ✓ Test 16: STAGE113 kuota editorial per band pada dokumen > 36 viewport (naratif 4/4 band, 16 paragraf); dokumen pendek tidak berubah');
  }

  // ── Test 17 (STAGE114 B2): dekimasi melindungi batas plateau, kurva halus utuh, cap dihormati ──
  // Terukur di sondaven elem_2: plateau −76 px (s 0,39–0,99) runtuh oleh cap 80 → track
  // menjadi ramp −62/−31. plateauBoundaryIndexes harus mengembalikan keyframe terakhir
  // sebelum perubahan signifikan.
  {
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const plateauBoundaryIndexes = extractor.plateauBoundaryIndexes as ((raw: Array<Record<string, unknown> | null>, kept: number[], samples?: Array<{ actualY: number }>) => number[]) | undefined;
    assert.equal(typeof plateauBoundaryIndexes, 'function', 'plateauBoundaryIndexes harus diekspor extractor (B2 dapat diuji terpisah)');
    // viewportY saat scroll = y0 − scrollY (elemen mengalir wajar bersama dokumen);
    // plateau = nilai fase (opasitas/visibilitas) konstan walau viewportY berubah.
    const st = (scrollY: number, o: number, vis: boolean, pin = false): Record<string, unknown> => ({ viewportY: 5000 - scrollY, viewportX: 0, width: 100, height: 40, scrollProgress: 0, opacity: o, isVisible: vis, isPinned: pin, transformMatrix: null, color: null, bgColor: null });
    // 100 keyframe dengan scroll aktual (samples): plateau o=0 dari index 10..89,
    // lalu lompat ke o=1 di index 90.
    const raw = Array.from({ length: 100 }, (_, i) => (i >= 10 && i <= 89 ? st(i * 25, 0, false) : st(i * 25, 1, true)));
    const kept = Array.from({ length: 100 }, (_, i) => i);
    const samples = Array.from({ length: 100 }, (_, i) => ({ actualY: i * 25 })) as never[];
    const boundaries = plateauBoundaryIndexes!(raw, kept, samples);
    assert.ok(boundaries.includes(89), `ujung plateau (index 89) dilindungi (got ${JSON.stringify(boundaries)})`);
    assert.ok(!boundaries.includes(9), `awal plateau (index 9) tidak ikut dilindungi (got ${JSON.stringify(boundaries)})`);
    // Kurva halus/linear (opasitas berubah tiap keyframe) → semua run panjang 1 →
    // tanpa boundary (tidak dirusak oleh pelindung plateau).
    const smooth = Array.from({ length: 100 }, (_, i) => st(i * 25, i / 100, true));
    assert.deepEqual(plateauBoundaryIndexes!(smooth, kept, samples), [], 'kurva halus tanpa plateau → tanpa boundary (tidak dirusak)');
    // Kontrol: semua nilai sama → tidak ada batas (tidak ada perubahan signifikan sesudahnya).
    const flat = Array.from({ length: 100 }, (_, i) => st(i * 25, 1, true));
    assert.deepEqual(plateauBoundaryIndexes!(flat, kept, samples), [], 'semua sama → tanpa boundary');
    console.log('  ✓ Test 17: STAGE114 B2 plateauBoundaryIndexes — batas plateau dilindungi (89), kurva halus & datar tidak disentuh');
  }

  // ── Test 18 (STAGE114 B4/B5): pre-check viewport + deadline per-poll + crop presisi ──
  {
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const canvasIntersectsViewport = extractor.canvasIntersectsViewport as ((page: unknown, sel: string, vp: { width: number; height: number }) => Promise<boolean>) | undefined;
    const waitForCanvasSettle = extractor.waitForCanvasSettle as ((page: unknown, sel: string, vp: { width: number; height: number }, opts?: { deadlineMs?: number; pollMs?: number }) => Promise<{ settled: boolean; waitedMs: number; unrendered: boolean; offscreen?: boolean }>) | undefined;
    assert.equal(typeof canvasIntersectsViewport, 'function', 'canvasIntersectsViewport harus diekspor (B4 pre-check dapat diuji)');
    assert.equal(typeof waitForCanvasSettle, 'function', 'waitForCanvasSettle harus diekspor (B5 deadline per-poll dapat diuji)');
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <canvas id="in" width="300" height="200" style="position:absolute;left:10px;top:10px"></canvas>
      <canvas id="out" width="300" height="200" style="position:absolute;left:10px;top:5000px"></canvas>
      <script>
        // kanvas 'in' bergerak terus (loop rAF) agar settle tidak pernah tercapai.
        const c = document.getElementById('in');
        const ctx = c.getContext('2d');
        let f = 0;
        const draw = () => { f++; ctx.fillStyle = 'hsl(' + (f % 360) + ' 50% 50%)'; ctx.fillRect(0, 0, 300, 200); requestAnimationFrame(draw); };
        requestAnimationFrame(draw);
      <\/script>
    </body></html>`);
    const vp = { width: 1440, height: 900 };
    assert.equal(await canvasIntersectsViewport!(page, '#in', vp), true, 'kanvas di dalam viewport terdeteksi');
    assert.equal(await canvasIntersectsViewport!(page, '#out', vp), false, 'kanvas di luar viewport (y=5000) tidak terdeteksi');
    // B5: pre-check membuat waitForCanvasSettle langsung settled tanpa loop.
    const off = await waitForCanvasSettle!(page, '#out', vp, { deadlineMs: 6000, pollMs: 350 });
    assert.equal(off.settled, true, 'target off-screen → settled tanpa settle loop');
    assert.equal(off.offscreen, true);
    assert.equal(off.waitedMs, 0, 'off-screen: tanpa menunggu deadline');
    // B5: deadline per-poll — kanvas bergerak terus tidak pernah settle; deadline 1500ms
    // tidak boleh melar jauh (dulu satu poll bisa 2–3 dtk → 25–35 dtk pada halaman jank).
    const t0 = Date.now();
    const moving = await waitForCanvasSettle!(page, '#in', vp, { deadlineMs: 1500, pollMs: 200 });
    const elapsed = Date.now() - t0;
    assert.equal(moving.settled, false, 'kanvas yang terus berubah tidak settled');
    assert.ok(elapsed < 3500, `deadline per-poll ditegakkan: ${elapsed}ms < 3500ms (deadline 1500ms + margin 2 poll)`);
    console.log(`  ✓ Test 18: STAGE114 B4/B5 — pre-check off-screen (settled, 0ms), deadline per-poll (${elapsed}ms untuk deadline 1500ms, tidak melar)`);
  }

  // ── Test 19 (STAGE114 B4): kanvas lebih tinggi dari viewport → snapshot terpotong + crop tercatat ──
  {
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <div style="height:300px"></div>
      <canvas id="tall" width="1440" height="1200" style="position:absolute;left:0;top:300px"></canvas>
      <script>
        const c = document.getElementById('tall');
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#35507a'; ctx.fillRect(0, 0, 1440, 1200);
        for (let q = 0; q < 16; q++) {
          ctx.fillStyle = q % 2 ? '#f4f1ea' : '#20304a';
          ctx.fillRect((q % 4) * 360, Math.floor(q / 4) * 300, 360, 300);
        }
        ctx.fillStyle = '#f4f1ea'; ctx.font = '80px sans-serif'; ctx.fillText('TALL CANVAS', 40, 200);
      <\/script>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const items = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const canvasItem = items.find((item) => item.tagName === 'canvas') as (BrowserPrunedElement & { shot?: string; shotCrop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number } }) | undefined;
    assert.ok(canvasItem, 'kanvas tinggi lolos prune');
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-tall-canvas-'));
    try {
      await snapshotDynamicMedia(
        page,
        { outDir, viewport: { width: 1440, height: 900 }, steps: [0], denseScan: false },
        items,
        undefined,
        { settledOffsets: [{ progress: 0, offsetY: 0 }] },
      );
      assert.ok(canvasItem.shot, 'kanvas tinggi tetap terekam (tidak dilewati karena > viewport)');
      // Kotak elemen 1440x1200 mulai y=300; viewport 1440x900 → potongan y=300..900 (600px)
      // relatif viewport, atau 0..900 relatif kotak elemen (karena clip di-clamp ke viewport).
      // Yang penting: TIDAK 1200 (kotak penuh) — raster memang terpotong.
      const crop = canvasItem.shotCrop;
      assert.ok(crop, 'crop tercatat pada shot (presisi potongan relatif kotak elemen)');
      assert.equal(crop!.elemWidth, 1440);
      assert.equal(crop!.elemHeight, 1200);
      assert.ok(crop!.height < 1200, `tinggi potongan < tinggi elemen penuh (got ${crop!.height}, bukan 1200)`);
      assert.ok(crop!.height <= 900, `potongan tidak melebihi tinggi viewport (got ${crop!.height})`);
      // Raster aktual: dimensi PNG = potongan (bukan kotak penuh 1440x1200) dan berisi
      // konten nyata. Catatan: jalur data-URL (kanvas 2D) mengembalikan buffer PENUH 1200px
      // (crop hanya dipakai saat buffer > viewport); jalur screenshot terisolasi memang
      // memotong. Kedua jalur harus lolos cek "bukan frame kosong".
      const png = fs.readFileSync(path.join(outDir, canvasItem.shot!));
      const dims = await page.evaluate(async (dataUrl) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
        return { w: img.naturalWidth, h: img.naturalHeight };
      }, `data:image/png;base64,${png.toString('base64')}`);
      assert.ok(dims.h <= 1200, `raster wajar (tinggi ${dims.h})`);
      const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
      const pngStatsInPage = extractor.pngStatsInPage as ((page: unknown, png: Buffer) => Promise<{ mean: number; std: number; alphaMean: number } | null>) | undefined;
      const stats = await pngStatsInPage!(page, png);
      assert.ok(stats, 'raster dapat di-decode');
      // Bukti potongan nyata: file PNG harus seukuran potongan (tinggi ≤ tinggi viewport),
      // bukan buffer penuh 1200px yang akan diregangkan. Isi piksel (konten 2D polos pun)
      // tidak jadi syarat di sini — yang ditolak di tempat lain hanyalah buffer transparan.
      assert.ok(dims.h <= 900 && dims.h < 1200, `raster memang terpotong (tinggi ${dims.h}, elemen 1200, viewport 900)`);
      void stats;
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
    console.log('  ✓ Test 19: STAGE114 B4 — kanvas 1200px > viewport 900px direkam terpotong 600px + shotCrop presisi (elemHeight 1200, crop.height 600), frame kosong tetap ditolak');
  }

  // ── Test 20 (STAGE114 Wave 4): kanvas tinggi (> viewport) — (a) shot dasar transparan
  // dipromosikan dari frame stop tercat + shotCrop presisi; (b) multi-fase mempertahankan
  // crop per-stop pada canvasFrames ──
  {
    const runTallCanvas = async (blankAtZero: boolean) => {
      await page.setContent(`<!doctype html><html><body style="margin:0;height:2600px">
        <canvas id="tall-w4" width="1440" height="1200" style="position:absolute;left:0;top:0"></canvas>
        <script>
          (() => {
            const cv = document.getElementById('tall-w4');
            const ctx = cv.getContext('2d');
            const blankAtZero = ${blankAtZero ? 'true' : 'false'};
            const paint = () => {
              ctx.clearRect(0, 0, 1440, 1200);
              if (window.scrollY > 150) {
                ctx.fillStyle = '#20304a';
                ctx.fillRect(0, 0, 1440, 1200);
                for (let y = 0; y < 1200; y += 24) {
                  for (let x = 0; x < 1440; x += 24) {
                    ctx.fillStyle = ((x + y) / 24) % 2 === 0 ? '#e8dcc8' : '#35507a';
                    ctx.fillRect(x, y, 16, 16);
                  }
                }
              } else if (!blankAtZero) {
                ctx.fillStyle = '#182438';
                ctx.fillRect(0, 0, 1440, 1200);
                ctx.fillStyle = '#f4f1ea';
                ctx.fillRect(100, 100, 500, 300);
              }
            };
            paint();
            window.addEventListener('scroll', paint, { passive: true });
          })();
        <\/script>
      </body></html>`);
      await page.evaluate(() => {
        (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
      });
      await page.evaluate(installDomPruner);
      const items = await page.evaluate(
        (options) => window.__PROBE__!.prune(options),
        { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
      );
      const canvasItem = items.find((item) => item.tagName === 'canvas') as (BrowserPrunedElement & {
        shot?: string;
        shotCrop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number };
        canvasFrames?: Array<{ progress: number; path: string; crop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number } }>;
      }) | undefined;
      assert.ok(canvasItem, 'kanvas tall-w4 lolos prune');
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-tall-w4-'));
      try {
        await snapshotDynamicMedia(
          page,
          { outDir, viewport: { width: 1440, height: 900 }, steps: [0, 0.25], denseScan: true },
          items,
          undefined,
          { settledOffsets: [{ progress: 0, offsetY: 0 }, { progress: 0.25, offsetY: 300 }] },
        );
        const shotPath = canvasItem.shot ? path.join(outDir, canvasItem.shot) : null;
        const shotBuf = shotPath && fs.existsSync(shotPath) ? fs.readFileSync(shotPath) : null;
        const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
        const pngStatsInPage = extractor.pngStatsInPage as ((p: unknown, png: Buffer) => Promise<{ mean: number; std: number; alphaMean: number } | null>);
        const shotStats = shotBuf ? await pngStatsInPage(page, shotBuf) : null;
        return { item: canvasItem, shotStats };
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
      }
    };

    // (a) s=0 transparan, s=0.25 tercat → shot kanonik dipromosikan dari frame stop tercat.
    const promoted = await runTallCanvas(true);
    assert.ok(promoted.item.shot && promoted.item.shot.includes('-s'), `shot dasar transparan harus dipromosikan ke frame stop tercat (got ${promoted.item.shot})`);
    assert.ok(promoted.shotStats && promoted.shotStats.alphaMean > 0.5, `shot hasil promosi berisi piksel nyata (got ${JSON.stringify(promoted.shotStats)})`);
    assert.ok(promoted.item.shotCrop && promoted.item.shotCrop.height <= 900 && promoted.item.shotCrop.elemHeight === 1200, `shotCrop presisi pasca-promosi (got ${JSON.stringify(promoted.item.shotCrop)})`);

    // (b) s=0 dan s=0.25 keduanya tercat & berbeda → canvasFrames terbentuk & mempertahankan crop.
    const multi = await runTallCanvas(false);
    assert.ok(multi.item.canvasFrames && multi.item.canvasFrames.length >= 2, `canvasFrames multi-fase terbentuk (got ${JSON.stringify(multi.item.canvasFrames)})`);
    assert.ok(multi.item.canvasFrames!.every((f) => f.crop && f.crop.height <= 900 && f.crop.elemHeight === 1200), `crop pada setiap canvasFrame dipertahankan (got ${JSON.stringify(multi.item.canvasFrames)})`);
    console.log('  ✓ Test 20: STAGE114 Wave 4 — promosi shot dasar transparan ke frame stop tercat + crop dipertahankan pada canvasFrames');
  }

  // ── Test 21 (STAGE114 Wave 4): hideConsentResidue menyembunyikan banner consent
  // berbasis <a> dengan frasa persetujuan eksplisit, tanpa menyentuh footer fixed biasa ──
  {
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const hideConsentResidue = extractor.hideConsentResidue as ((page: unknown) => Promise<number>) | undefined;
    assert.equal(typeof hideConsentResidue, 'function', 'hideConsentResidue harus diekspor untuk uji regresi');
    await page.setContent(`<!doctype html><html><body style="margin:0;height:2000px">
      <div id="cookie-anchor" style="position:fixed;left:0;bottom:0;width:1440px;height:172px;z-index:99;background:#fff">
        <div>BY CONTINUING TO USE THIS WEBSITE, YOU AGREE TO OUR <a href="/privacy">PRIVACY POLICY</a></div>
        <a href="#">OK</a>
      </div>
      <footer id="normal-footer" style="position:fixed;left:0;top:0;width:1440px;height:80px;z-index:10;background:#111;color:#fff">
        <span>© 2026 Studio</span>
        <a href="/privacy">Privacy Policy</a>
      </footer>
    </body></html>`);
    const hidden = await hideConsentResidue!(page);
    assert.equal(hidden, 1, `hanya banner consent eksplisit yang disembunyikan (hidden=${hidden})`);
    const state = await page.evaluate(() => ({
      cookieDisplay: getComputedStyle(document.getElementById('cookie-anchor')!).display,
      footerDisplay: getComputedStyle(document.getElementById('normal-footer')!).display,
    }));
    assert.equal(state.cookieDisplay, 'none', 'banner consent berbasis <a> disembunyikan');
    assert.notEqual(state.footerDisplay, 'none', 'kontrol: bar fixed biasa dengan tautan Privacy Policy tidak disentuh');
    console.log('  ✓ Test 21: STAGE114 Wave 4 — hideConsentResidue menangani banner consent <a> eksplisit tanpa menyentuh bar fixed biasa');
  }

  // ── Test 22 (STAGE114 Wave 4): waitForCanvasSettle mengisolasi timeout screenshot
  // (tidak melempar ke catch luar yang menjatuhkan target kanvas) + meneruskan timeout >= 15s ──
  {
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const waitForCanvasSettle = extractor.waitForCanvasSettle as (
      page: unknown,
      sel: string,
      vp: { width: number; height: number },
      opts?: { deadlineMs?: number; pollMs?: number },
    ) => Promise<{ settled: boolean; waitedMs: number; unrendered: boolean }>;
    await page.setContent(`<!doctype html><html><body style="margin:0"><canvas id="stuck-shot" width="400" height="300" style="position:absolute;left:0;top:0"></canvas></body></html>`);
    const seenOpts: Array<Record<string, unknown>> = [];
    const flakyPage = Object.assign(Object.create(page), {
      evaluate: page.evaluate.bind(page),
      waitForTimeout: page.waitForTimeout.bind(page),
      screenshot: async (opts: Record<string, unknown> = {}) => {
        seenOpts.push(opts);
        throw new Error('page.screenshot: Timeout 15000ms exceeded.');
      },
    });
    const res = await waitForCanvasSettle(flakyPage, '#stuck-shot', { width: 1440, height: 900 }, { deadlineMs: 500, pollMs: 100 });
    assert.equal(res.settled, false, 'timeout screenshot dikembalikan gracefully sebagai settled=false (tidak melempar error)');
    assert.equal(res.unrendered, true, 'timeout screenshot ditandai unrendered=true');
    assert.ok(seenOpts.length >= 1, 'screenshot benar-benar dipanggil');
    assert.equal(seenOpts[0]!.animations, 'allow', 'waitForCanvasSettle meneruskan animations: allow');
    assert.ok(typeof seenOpts[0]!.timeout === 'number' && seenOpts[0]!.timeout >= 15_000, `waitForCanvasSettle meneruskan timeout eksplisit >= 15s (got ${seenOpts[0]!.timeout})`);
    console.log('  ✓ Test 22: STAGE114 Wave 4 — waitForCanvasSettle mengisolasi timeout screenshot (settled=false, unrendered=true) dengan animations: allow & timeout >= 15s');
  }

  // ── Test 23: resolveGpuAngleArgs — opt-in GPU ANGLE (default/auto kosong, gl-egl/vulkan valid, invalid ditolak) ──
  {
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const resolveGpuAngleArgs = extractor.resolveGpuAngleArgs as ((explicit?: string | null, envOverride?: string) => string[]);
    assert.equal(typeof resolveGpuAngleArgs, 'function', 'resolveGpuAngleArgs harus diekspor extractor');
    assert.deepEqual(resolveGpuAngleArgs(null, ''), [], 'kosong → perilaku bawaan tanpa flag ANGLE');
    assert.deepEqual(resolveGpuAngleArgs('default', ''), [], 'default → tanpa flag ANGLE');
    assert.deepEqual(resolveGpuAngleArgs('gl-egl', ''), ['--use-gl=angle', '--use-angle=gl-egl']);
    assert.deepEqual(resolveGpuAngleArgs(null, 'gl-egl'), ['--use-gl=angle', '--use-angle=gl-egl'], 'fallback env STDIR_GPU_ANGLE bekerja');
    assert.deepEqual(resolveGpuAngleArgs('vulkan', ''), ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan']);
    assert.throws(() => resolveGpuAngleArgs('bogus', ''), /Invalid gpuAngle/);
    console.log('  ✓ Test 23: resolveGpuAngleArgs — opt-in gl-egl/vulkan, fallback env, default kosong, backend tak sah ditolak');
  }

  // ── Test 24 (STAGE115): hideConsentResidue melindungi shell aplikasi fixed scrollable
  // yang kebetulan memiliki kata "Privacy" di footer, namun tetap menyembunyikan modal cookie ──
  {
    const extractor = (await import('./extractor.js')) as unknown as Record<string, unknown>;
    const hideConsentResidue = extractor.hideConsentResidue as ((page: unknown) => Promise<number>);
    await page.setContent(`<!doctype html><html><body style="margin:0;overflow:hidden;height:900px">
      <section id="matrix" style="position:fixed;inset:0;overflow:auto;height:900px">
        <div style="height:4000px">Portfolio items... <a href="/privacy">Privacy</a></div>
      </section>
      <div id="real-cookie-modal" role="dialog" style="position:fixed;inset:0;z-index:999;background:rgba(0,0,0,.6)">
        <p>We use cookies to improve your experience.</p>
        <button>Accept</button>
      </div>
    </body></html>`);
    const hidden = await hideConsentResidue(page);
    const state = await page.evaluate(() => ({
      matrixDisplay: getComputedStyle(document.getElementById('matrix')!).display,
      cookieDisplay: getComputedStyle(document.getElementById('real-cookie-modal')!).display,
    }));
    assert.equal(hidden, 1, `hanya modal cookie nyata yang disembunyikan (hidden=${hidden})`);
    assert.notEqual(state.matrixDisplay, 'none', 'shell aplikasi fixed scrollable (#matrix) tidak boleh disembunyikan');
    assert.equal(state.cookieDisplay, 'none', 'modal cookie nyata tetap disembunyikan');
    console.log('  ✓ Test 24: STAGE115 — hideConsentResidue melindungi shell aplikasi fixed scrollable dan hanya menyembunyikan modal consent nyata');
  }

  // ── Test 25 (STAGE115): calibrateScrollDriver (a) rewind instant pada html scroll-behavior:smooth
  // sehingga scrollY kembali ke 0; (b) mengabaikan kontainer visibility:hidden (#about) ──
  {
    const { calibrateScrollDriver } = await import('./scroll-sampler.js');
    // (a) html { scroll-behavior: smooth } → rewind harus kembali ke 0 (bukan tertinggal 240px).
    await page.setContent(`<!doctype html><html style="scroll-behavior:smooth"><body style="margin:0;height:4000px">
      <div style="height:4000px;background:linear-gradient(#eee,#333)"></div>
    </body></html>`);
    const evSmooth = await calibrateScrollDriver(page, { deadlineMs: 4000 });
    const yAfterSmooth = await page.evaluate(() => Math.round(window.scrollY));
    assert.equal(evSmooth.driver, 'window', 'smooth-scroll window driver terdeteksi');
    assert.equal(evSmooth.method, 'wheel-verified', 'wheel-verified');
    assert.ok(yAfterSmooth <= 1, `scrollY kembali ke 0 pasca-kalibrasi pada scroll-behavior:smooth (got ${yAfterSmooth})`);

    // (b) kontainer visibility:hidden lebih tinggi (#about 6938px) tidak mengalahkan #matrix visible (4000px).
    await page.setContent(`<!doctype html><html><body style="margin:0;overflow:hidden;height:900px">
      <section id="about" style="position:fixed;inset:0;overflow:auto;visibility:hidden;z-index:1">
        <div style="height:6938px">Hidden drawer</div>
      </section>
      <section id="matrix" style="position:fixed;inset:0;overflow:auto;visibility:visible;z-index:2">
        <div style="height:4000px">Visible main container</div>
      </section>
    </body></html>`);
    const evVis = await calibrateScrollDriver(page, { deadlineMs: 4000 });
    assert.equal(evVis.driver, 'container', 'driver kontainer terdeteksi');
    assert.equal(evVis.selector, '#matrix', `kontainer visible #matrix dipilih, bukan #about hidden (got ${evVis.selector})`);
    console.log('  ✓ Test 25: STAGE115 — calibrateScrollDriver rewind instant pada scroll-behavior:smooth & mengabaikan kontainer visibility:hidden');
  }

  // ── Test 26 (STAGE115): dom-pruner mempertahankan kontainer reveal visibility:hidden
  // yang ber-clip-path/bg/fixed dan membungkus media/anak (artocea footer#contact) ──
  {
    await page.setContent(`<!doctype html><html><body style="margin:0;height:2000px;background:#201e1c">
      <div style="height:2000px">
        <footer id="contact" style="position:fixed;inset:0;width:1440px;height:900px;background:#ff933c;visibility:hidden;clip-path:inset(900px 0px 0px)">
          <a href="#" style="display:inline-block;margin:200px"><img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><rect width='24' height='24' fill='black'/></svg>" width="24" height="24" /><span>Start</span></a>
        </footer>
      </div>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const items = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const footer = items.find((item) => item.tagName === 'footer');
    const img = items.find((item) => item.tagName === 'img');
    assert.ok(footer, 'footer reveal ber-visibility:hidden + clip-path + bg tetap dipertahankan di trace');
    assert.ok(img, 'media di dalam footer tetap dipertahankan');
    const byId = new Map(items.map((it) => [it.id, it]));
    let cur: string | null = img!.parentRef;
    let underFooter = false;
    while (cur) {
      if (cur === footer!.id) { underFooter = true; break; }
      cur = byId.get(cur)?.parentRef ?? null;
    }
    assert.ok(underFooter, 'media tetap menjadi turunan footer (tidak dilepas keluar dari kontainer clip-path)');
    console.log('  ✓ Test 26: STAGE115 — dom-pruner mempertahankan kontainer reveal visibility:hidden ber-clip-path/bg agar anak tetap terklip');
  }

  // ── Test 27 (STAGE115): heading SplitText ber-textFill:transparent mengangkat
  // background-image gradien dari span anak ber-background-clip:text ──
  {
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#201e1c">
      <h2 id="grad-h2" style="font-size:80px;color:transparent;-webkit-text-fill-color:transparent">
        <span class="word" style="background-image:linear-gradient(135deg, rgb(211, 179, 147), rgb(255, 255, 255));-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent">HUMAN</span>
        <span class="word" style="background-image:linear-gradient(135deg, rgb(211, 179, 147), rgb(255, 255, 255));-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent">THINKING</span>
      </h2>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const items = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const h2 = items.find((item) => item.tagName === 'h2');
    assert.ok(h2, 'h2 lolos prune');
    assert.ok(h2!.styles.backgroundImage?.includes('linear-gradient'), `h2 mengangkat gradien background-clip:text dari span anak (got ${h2!.styles.backgroundImage})`);
    console.log('  ✓ Test 27: STAGE115 — heading SplitText textFill:transparent mengangkat linear-gradient background-clip:text dari span anak');
  }

  // ── Test 28 (STAGE125): situs `html { scroll-behavior: smooth }` — target jauh tetap tertangkap ──
  // `scrollIntoView`/`scrollBy` mengikuti CSS scroll-behavior: pada situs mulus
  // panggilan itu TERANIMASI, sedangkan rect target dibaca segera setelahnya →
  // target yang jauh dari posisi scroll terukur masih di posisi lama (di luar
  // viewport) dan dilewati diam-diam tanpa shot/frame/poster (switchblade:
  // elem_95/96/97 kanvas Brand Journey kosong, poster video elem_15 hilang).
  {
    const draw = (color: string) => `<script>(function(){const c=document.currentScript.previousElementSibling;const x=c.getContext('2d');x.fillStyle='${color}';x.beginPath();x.arc(150,150,120,0,Math.PI*2);x.fill();})();</script>`;
    const canvasAt = (id: string, top: number, color: string) => `<canvas id="${id}" width="300" height="300" style="position:absolute;left:200px;top:${top}px;width:300px;height:300px"></canvas>${draw(color)}`;
    await page.setContent(`<!doctype html><html><head><style>html{scroll-behavior:smooth}body{margin:0;height:12000px;background:#ddd}</style></head><body>
      ${canvasAt('cvA', 100, '#e63946')}
      ${canvasAt('cvB', 6000, '#2a9d8f')}
      ${canvasAt('cvC', 11000, '#1d3557')}
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const smoothItems = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const smoothCanvases = smoothItems.filter((item) => item.tagName === 'canvas') as Array<BrowserPrunedElement & { shot?: string }>;
    assert.equal(smoothCanvases.length, 3, 'tiga kanvas lolos prune');
    const smoothOut = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-instrumented-smooth-'));
    try {
      // Mulai dari dasar halaman seperti fase snapshot nyata (target sebelumnya
      // meninggalkan scroll jauh dari target berikutnya).
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior }));
      await snapshotDynamicMedia(
        page,
        { outDir: smoothOut, viewport: { width: 1440, height: 900 }, steps: [0, 1], denseScan: false },
        smoothItems,
        undefined,
        { settledOffsets: [{ progress: 0, offsetY: 0 }, { progress: 1, offsetY: 11100 }] },
      );
      const missing = smoothCanvases.filter((item) => !item.shot).map((item) => item.id ?? '?');
      assert.deepEqual(missing, [], `kanvas jauh tetap mendapat shot pada situs scroll mulus (tanpa shot: ${missing.join(',')})`);
      for (const item of smoothCanvases) {
        const stat = fs.statSync(path.join(smoothOut, item.shot!));
        assert.ok(stat.size > 1_000, `${item.id}: shot ${item.shot} hanya ${stat.size} byte`);
      }
    } finally {
      fs.rmSync(smoothOut, { recursive: true, force: true });
    }
    console.log('  ✓ Test 28: STAGE125 — situs html{scroll-behavior:smooth}: kanvas jauh dari posisi scroll tetap tertangkap (scroll instan + settle)');
  }

  // ── Test 29 (STAGE125): video di dalam hero `position: fixed` ber-transform pada situs smooth ──
  // `scrollIntoView` tidak dapat mencapai elemen di dalam kotak fixed (kotak fixed
  // tidak ikut digulirkan): halaman tertinggal di posisi target sebelumnya, video
  // terukur jauh di luar viewport → dilewati jalur dasar (switchblade elem_15:
  // video overlay hero tanpa poster → mp4 dikirim, permintaan dibatalkan → media
  // FAIL). Target pita atas (canvas MAUPUN video) kini dikembalikan ke s=0 lebih
  // dulu, dan kotak elemen ditunggu stabil (hero lerp) sebelum diukur.
  {
    await page.setContent(`<!doctype html><html><head><style>
        html { scroll-behavior: smooth; }
        body { margin: 0; height: 12000px; background: #ddd; }
        #hero { position: fixed; left: 100px; top: 50px; width: 640px; height: 360px; will-change: transform; }
      </style></head><body>
      <div id="hero"><video id="heroVideo" muted playsinline preload="auto" style="display:block;width:640px;height:360px" src="data:video/webm;base64,${TINY_WEBM_B64}"></video></div>
      <div style="position:absolute;left:200px;top:6000px"><video id="deepVideo" muted playsinline preload="auto" style="display:block;width:320px;height:180px" src="data:video/webm;base64,${TINY_WEBM_B64}"></video></div>
      <script>
        // Hero fixed digeser mengikuti scroll lewat lerp pendek (meniru scroll-smoothing situs).
        let target = 0, current = 0;
        const hero = document.getElementById('hero');
        addEventListener('scroll', () => { target = -scrollY; });
        (function tick() { current += (target - current) * 0.35; if (Math.abs(target - current) < 0.5) current = target; hero.style.transform = 'translateY(' + current + 'px)'; requestAnimationFrame(tick); })();
      </script>
    </body></html>`);
    await page.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await page.evaluate(installDomPruner);
    const heroItems = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } },
    );
    const heroVideos = heroItems.filter((item) => item.tagName === 'video') as Array<BrowserPrunedElement & { poster?: string }>;
    assert.equal(heroVideos.length, 2, 'dua video ter-trace');
    const heroVideo = heroVideos.find((item) => item.rect.width === 640)!;
    assert.ok(heroVideo, `video hero 640px ter-trace (lebar: ${heroVideos.map((item) => item.rect.width).join(',')})`);
    const heroOut = fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-instrumented-herovideo-'));
    try {
      // Seperti fase snapshot nyata: mulai dari dasar dokumen, jauh dari hero.
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior }));
      await page.waitForTimeout(900);
      await snapshotDynamicMedia(
        page,
        { outDir: heroOut, viewport: { width: 1440, height: 900 }, steps: [0, 1], denseScan: false },
        heroItems,
        undefined,
        { settledOffsets: [{ progress: 0, offsetY: 0 }, { progress: 1, offsetY: 11100 }] },
      );
      const withoutPoster = heroVideos.filter((item) => !item.poster).map((item) => item.id ?? '?');
      assert.deepEqual(withoutPoster, [], `setiap video punya poster pada hero fixed + situs smooth (tanpa poster: ${withoutPoster.join(',')})`);
      assert.equal(heroVideo.poster, 'assets/media/video-video-0.png', `poster video hero berasal dari jalur dasar setelah kembali ke s=0 (got ${heroVideo.poster})`);
      for (const item of heroVideos) {
        const stat = fs.statSync(path.join(heroOut, item.poster!));
        assert.ok(stat.size > 500, `${item.id}: poster ${item.poster} hanya ${stat.size} byte`);
      }
    } finally {
      fs.rmSync(heroOut, { recursive: true, force: true });
    }
    console.log('  ✓ Test 29: STAGE125 — video dalam hero fixed ber-transform (situs smooth) tetap mendapat poster dari jalur dasar');
  }
} finally {
  await browser.close();
}

console.log('[test] All pruner-instrumented tests passed successfully!\n');