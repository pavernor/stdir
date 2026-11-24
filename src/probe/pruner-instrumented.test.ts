import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { preSweepScrollDom } from './webgl-intelligence.js';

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
} finally {
  await browser.close();
}

console.log('[test] All pruner-instrumented tests passed successfully!\n');