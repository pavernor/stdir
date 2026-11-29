/**
 * Discovery e2e (offline, fixture lokal): kontrol carousel/tab ditemukan,
 * diprobe diferensial, dan direkam sebagai graf state-machine yang bisa
 * divalidasi — tanpa plan yang ditulis manusia.
 *
 * Fixture: fixtures/tab-widget.html — 3 tab + 1 tombol no-op. Kontrak:
 *   - 1 cluster, 4 kontrol terdeteksi (cursor:pointer),
 *   - 3 state (panel A/B/C aktif), edge = 3×2 perpindahan (6) setelah no-op
 *     dan klik-tab-aktif dibuang,
 *   - tombol no-op tidak pernah menjadi kontrol edge,
 *   - pruning mempertahankan seluruh interest (kontrol + panel + scope).
 *
 * Jalankan: tsx src/probe/discovery.test.ts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { changedProps, detectClusters, HEIGHT_STATE_MIN_PX, isDiscreteStateChange, isEphemeralDomId, prepareDiscovery, recordDiscovered, stampOpenBoxes } from './discovery.js';
import { nodeBindings } from './interactions.js';
import { validateSTDIR } from '../dsl/validate.js';
import type { STDIRSpec } from '../dsl/types.js';

console.log('[discovery] Starting discovery.test.ts...');

{
  assert.equal(isDiscreteStateChange(['color']), false, 'color flicker is not a state (APC auto-0)');
  assert.equal(isDiscreteStateChange(['backgroundColor', 'color']), false);
  assert.equal(isDiscreteStateChange(['opacity']), true);
  assert.equal(isDiscreteStateChange(['color', 'visibility']), true, 'a real reveal plus a color change still counts');
  assert.equal(isDiscreteStateChange(['attr']), true);
  assert.equal(isDiscreteStateChange(['height']), true, 'a height-only open is a state');
  assert.equal(isDiscreteStateChange([]), false);
  const box = (height: string) => ({ style: { height, opacity: '1' }, attributes: {} });
  assert.deepEqual(changedProps(box('0px'), box('48px')), ['height']);
  assert.equal(changedProps(box('48px'), box(`${48 + HEIGHT_STATE_MIN_PX}px`)).includes('height'), false, 'reflow at the floor is not an open');
  assert.equal(changedProps(box('0px'), box(`${HEIGHT_STATE_MIN_PX + 1}px`)).includes('height'), true);
  console.log('  ✓ color-only edges are not discrete states; height-only open is');

  // STAGE121: ephemeral / randomized DOM ID filter
  for (const ephemeral of [
    'swiper-wrapper-8246793ff910dbea10',
    ':r0:',
    ':R1a:',
    'radix-:r1:',
    'headlessui-tabs-panel-12',
    'react-aria123456-1',
    'mui-98123',
    '550e8400-e29b-41d4-a716-446655440000',
    'widget-a1b2c3d4',
    'slider-1732849102',
  ]) {
    assert.equal(isEphemeralDomId(ephemeral), true, `ephemeral ID must be rejected: ${ephemeral}`);
  }
  for (const semantic of ['panel-a', 'panel-b', 'main', 'faq', 'q1', 'a1', 'pricing-2025', 'hero-banner', 'decaffed', 'w-tabs-0-data-w-pane-0']) {
    assert.equal(isEphemeralDomId(semantic), false, `semantic ID must be kept: ${semantic}`);
  }
  console.log('  ✓ STAGE121: isEphemeralDomId rejects randomized framework IDs and preserves semantic IDs');
}

const url = pathToFileURL(path.resolve('fixtures/tab-widget.html')).href;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
  const reset = async () => {
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => { (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn); });
    await page.waitForTimeout(250);
  };
  await reset();

  // ── Pass 1: kandidat cluster terdeteksi dari DOM mentah. ──────────────────
  const clusters = await detectClusters(page);
  const widget = clusters.find(cluster => cluster.members.some(member => member.label.includes('Tab A')));
  assert.ok(widget, 'cluster tab harus terdeteksi (cursor:pointer)');
  assert.equal(widget.members.length, 4, '4 kontrol: 3 tab + no-op');
  assert.ok(widget.members.some(member => member.label === 'No-op'), 'tombol no-op ikut terdeteksi sebagai kandidat');

  // ── Pass 1b: probe diferensial → interest set (kontrol + elemen berubah). ─
  const plan = await prepareDiscovery(page, { settleMs: 400, maxClusters: 2, maxControls: 6, maxInterest: 32, reset });
  assert.equal(plan.clusters.length, 1, 'satu cluster valid');
  assert.equal(plan.skipped.length, 0, `tidak boleh ada skip: ${plan.skipped.join(' | ')}`);
  const interestLabels = plan.interest.join('\n');
  assert.ok(interestLabels.includes('panel-b'), 'panel yang berubah (panel-b) masuk interest');
  assert.ok(interestLabels.includes('panel-a'), 'panel awal (panel-a) masuk interest');

  // ── Pass 2: prune dengan jaminan interest → rekam graf. ───────────────────
  await page.evaluate(installDomPruner);
  await page.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 30, minWidth: 0.5, minHeight: 0.5, maxTextLength: 200, viewport: { width: 1280, height: 900 }, preserveSelectors: plan.interest },
  );
  const bindings = await nodeBindings(page);
  const byPath = new Map(bindings.map(binding => [binding.selector, binding]));
  for (const member of widget.members) {
    assert.ok(byPath.has(member.path), `kontrol dijamin lolos prune: ${member.path}`);
  }
  const recordings = await recordDiscovered(page, bindings, plan, { settleMs: 400, maxProbes: 24, reset });
  assert.equal(recordings.length, 1, 'satu graf terekam');
  const graph = recordings[0]!;
  assert.equal(Object.keys(graph.states).length, 3, '3 state (panel A/B/C aktif)');
  assert.equal(graph.transitions.length, 6, '6 edge berpindah (no-op & klik tab aktif dibuang)');
  const noopBinding = byPath.get(widget.members.find(member => member.label === 'No-op')!.path)!;
  assert.ok(!graph.transitions.some(edge => edge.controlId === noopBinding.id), 'no-op tidak boleh menjadi kontrol edge');
  const controlIds = new Set(graph.transitions.map(edge => edge.controlId));
  assert.equal(controlIds.size, 3, 'tepat 3 kontrol bertransisi (tab A/B/C)');
  // Satu panel visible per state, dan identitasnya berbeda antar state.
  const panelIds = bindings.filter(binding => /#panel-/.test(binding.selector)).map(binding => binding.id);
  assert.equal(panelIds.length, 3, 'tiga panel teridentifikasi dari path #panel-*');
  const visible = (state: string): string[] =>
    panelIds.filter(id => Number(graph.states[state]![id]?.style.opacity) > 0.9);
  const sets = Object.keys(graph.states).map(visible);
  for (const [index, list] of sets.entries()) assert.equal(list.length, 1, `state s${index}: tepat 1 panel terlihat (dapat ${list.length})`);
  assert.notEqual(sets[0]![0], sets[1]![0], 'panel terlihat berbeda antara s0 dan s1');

  // ── Kontrak spec: graf hasil discovery lolos validator runtime. ───────────
  const spec: STDIRSpec = {
    version: '2.0',
    theme: { colors: { ground: '#ffffff', ink: '#111111', accent: '#ff0000' }, typography: { displayFamily: 'X', bodyFamily: 'Y', typeScale: [12, 24, 48] }, scaleRange: 12 },
    root: {
      id: 'root', kind: 'container', role: 'section',
      children: [
        {
          id: graph.scopeId, kind: 'container', role: 'card',
          children: bindings.filter(binding => binding.id !== graph.scopeId && Object.keys(graph.states.s0!).includes(binding.id)).map(binding => ({ id: binding.id, kind: 'leaf' as const, role: 'text' as const, children: [] })),
        },
      ],
    },
    kinetics: [],
    interactions: [graph],
  };
  // Node id root harus lengkap: tambahkan scope sebagai child hanya bila belum ada.
  if (!spec.root.children.some(child => child.id === graph.scopeId)) throw new Error('scope tidak ada di tree');
  const result = validateSTDIR(spec);
  assert.ok(result.valid, `graf discovery harus valid: ${result.errors.join('; ')}`);
  console.log('  ✓ Discovery e2e: cluster, interest, prune-guarantee, graf 3-state/6-edge, validator');

  // Accordion that opens only by used height (no display/opacity swap).
  // Two controls: discovery clusters require ≥2 pointer targets. A lone
  // button stays on the explicit plan path; the height channel serves both.
  const acc = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await acc.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
  const accordion = `<!doctype html><html><body style="margin:0">
    <section id="faq" style="width:640px;padding:24px">
      <button id="q1" style="cursor:pointer;display:block;width:200px;height:24px">Question one</button>
      <div id="a1" style="height:0;overflow:hidden;width:400px"><p style="margin:0;height:48px">Answer one is open.</p></div>
      <button id="q2" style="cursor:pointer;display:block;width:200px;height:24px">Question two</button>
      <div id="a2" style="height:0;overflow:hidden;width:400px"><p style="margin:0;height:48px">Answer two is open.</p></div>
    </section>
    <script>
      for (const id of ['q1', 'q2']) {
        document.getElementById(id).addEventListener('click', () => {
          const panel = document.getElementById(id === 'q1' ? 'a1' : 'a2');
          panel.style.height = panel.style.height === '48px' ? '0px' : '48px';
        });
      }
    </script>
  </body></html>`;
  const resetAcc = async () => {
    await acc.setContent(accordion);
    await acc.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await acc.waitForTimeout(100);
  };
  await resetAcc();
  const accPlan = await prepareDiscovery(acc, { settleMs: 300, maxClusters: 2, maxControls: 4, maxInterest: 16, reset: resetAcc });
  assert.equal(accPlan.skipped.length, 0, `accordion cluster skipped: ${accPlan.skipped.join(' | ')}`);
  assert.ok(accPlan.interest.some((path) => path === '#a1' || path.endsWith('#a1')), `open panel must be interest: ${accPlan.interest.join(', ')}`);
  assert.ok(accPlan.openBoxes.some((box) => box.selector === '#a1' && box.rect[3] >= 40), `open box not measured: ${JSON.stringify(accPlan.openBoxes)}`);
  await stampOpenBoxes(acc, accPlan.openBoxes);
  await acc.evaluate(installDomPruner);
  await acc.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 20, minWidth: 0.5, minHeight: 0.5, maxTextLength: 200, viewport: { width: 1280, height: 900 }, preserveSelectors: accPlan.interest },
  );
  const accBindings = await nodeBindings(acc);
  const panelBinding = accBindings.find((binding) => binding.selector === '#a1');
  assert.ok(panelBinding, 'closed panel must survive prune via interest');
  const accGraphs = await recordDiscovered(acc, accBindings, accPlan, { settleMs: 300, maxProbes: 12, reset: resetAcc });
  assert.equal(accGraphs.length, 1, 'accordion graph recorded');
  const heights = Object.values(accGraphs[0]!.states).map((state) => Number.parseFloat(state[panelBinding.id]?.style.height ?? ''));
  assert.ok(heights.some((height) => height <= 1), `closed height missing: ${heights.join(',')}`);
  assert.ok(heights.some((height) => height >= 40), `open height missing: ${heights.join(',')}`);
  await acc.close();
  console.log('  ✓ height-only accordion records the open box, not only the closed text');

  // ── STAGE121: Randomized Swiper/framework IDs across reload + display cascade dedup ──
  // Simulates Swiper.js (`swiper-wrapper-<randomHex>`) regenerating its DOM id
  // on every page load AND a slide container toggling `display` with 18 inner
  // child spans (must be deduped structurally instead of rejected as diff too broad).
  const swPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await swPage.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
  let reloadCounter = 0;
  const makeSwiperHtml = (hex: string) => `<!doctype html><html><body style="margin:0">
    <section style="width:720px;padding:24px">
      <div class="stat-slider_button-group" style="display:flex;gap:12px;width:300px;height:40px">
        <button class="prev" style="cursor:pointer;width:100px;height:36px">Prev</button>
        <button class="next" style="cursor:pointer;width:100px;height:36px">Next</button>
      </div>
      <div id="swiper-wrapper-${hex}" style="margin-top:16px;width:480px;height:120px">
        <div class="slide-a" style="display:block;width:480px;height:120px;background:#eef">${Array.from({ length: 18 }, (_, i) => `<span style="display:inline-block;width:20px;height:20px">A${i}</span>`).join('')}</div>
        <div class="slide-b" style="display:none;width:480px;height:120px;background:#efe">${Array.from({ length: 18 }, (_, i) => `<span style="display:inline-block;width:20px;height:20px">B${i}</span>`).join('')}</div>
      </div>
    </section>
    <script>
      (() => {
        let idx = 0;
        const slides = [document.querySelector('.slide-a'), document.querySelector('.slide-b')];
        const sync = () => { slides.forEach((el, i) => { el.style.display = i === idx ? 'block' : 'none'; }); };
        document.querySelector('.next').addEventListener('click', () => { idx = 1; sync(); });
        document.querySelector('.prev').addEventListener('click', () => { idx = 0; sync(); });
      })();
    </script>
  </body></html>`;
  const resetSwiper = async () => {
    reloadCounter += 1;
    const hex = `${(0x8246793f + reloadCounter * 9973).toString(16)}f910dbea`;
    await swPage.setContent(makeSwiperHtml(hex));
    await swPage.evaluate(() => {
      (window as unknown as { __name?: unknown }).__name = (window as unknown as { __name?: unknown }).__name ?? ((fn: unknown) => fn);
    });
    await swPage.waitForTimeout(80);
  };
  await resetSwiper();
  const swPlan = await prepareDiscovery(swPage, { settleMs: 250, maxClusters: 2, maxControls: 8, maxInterest: 24, reset: resetSwiper });
  assert.equal(swPlan.clusters.length, 1, `randomized-ID slider must not be skipped: ${swPlan.skipped.join(' | ')}`);
  assert.ok(swPlan.interest.every((sel) => !sel.includes('swiper-wrapper-')), `selectors must never anchor on ephemeral swiper-wrapper-* ID: ${swPlan.interest.join(', ')}`);
  await swPage.evaluate(installDomPruner);
  await swPage.evaluate(
    (options) => window.__PROBE__!.prune(options),
    { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 200, viewport: { width: 1280, height: 900 }, preserveSelectors: swPlan.interest },
  );
  const swBindings = await nodeBindings(swPage);
  const swGraphs = await recordDiscovered(swPage, swBindings, swPlan, { settleMs: 250, maxProbes: 12, reset: resetSwiper });
  assert.equal(swGraphs.length, 1, `randomized-ID slider must record 1 graph across reload: ${swPlan.skipped.join(' | ')}`);
  assert.equal(Object.keys(swGraphs[0]!.states).length, 2, '2 discrete slide states');
  assert.equal(swGraphs[0]!.transitions.length, 2, '2 bidirectional edges (s0->s1 and s1->s0)');
  await swPage.close();
  console.log('  ✓ STAGE121: randomized swiper-wrapper-* ID survives Pass 1 → reload → Pass 2 + structural display cascade dedup');

  // ── STAGE101: bounded wall-clock (maxDurationMs) memotong bersih + jujur ──
  const tightPlan = await prepareDiscovery(page, { settleMs: 400, maxClusters: 2, maxControls: 6, maxInterest: 32, maxDurationMs: 1, reset });
  assert.ok(
    tightPlan.skipped.some((s) => s.includes('time budget reached')),
    `deadline pass-1 harus tercatat di skipped: ${tightPlan.skipped.join(' | ')}`,
  );
  const tightPlanCopy: typeof plan = { clusters: plan.clusters, interest: plan.interest, skipped: [], graphs: 0, openBoxes: [] };
  const tightRecordings = await recordDiscovered(page, bindings, tightPlanCopy, { settleMs: 400, maxProbes: 24, maxDurationMs: 1, reset });
  assert.ok(Array.isArray(tightRecordings), 'recordDiscovered dengan deadline kecil tidak boleh crash');
  assert.ok(
    tightPlanCopy.skipped.some((s) => s.includes('time budget reached')),
    `deadline pass-2 harus tercatat di plan.skipped: ${tightPlanCopy.skipped.join(' | ')}`,
  );
  console.log('  ✓ STAGE101: maxDurationMs memotong pass-1 & pass-2 bersih, tercatat di skipped, tanpa crash');

  // ── STAGE101: consecutive click-fail (>=3) early-exit di prepareDiscovery ──
  // Halaman dengan overlay pemblokir: semua klik ter-intercept (timeout 5s).
  const pageB = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await pageB.addInitScript({
    content: `document.addEventListener('DOMContentLoaded', () => {
      const d = document.createElement('div');
      d.id = '__blocker';
      d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.01)';
      document.body.appendChild(d);
    });`,
  });
  await pageB.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((fn) => fn);' });
  const resetB = async () => {
    await pageB.goto(url, { waitUntil: 'load' });
    await pageB.waitForTimeout(100);
  };
  await resetB();
  const blockedPlan = await prepareDiscovery(pageB, { settleMs: 300, maxClusters: 2, maxControls: 6, maxInterest: 32, reset: resetB });
  assert.ok(
    blockedPlan.skipped.some((s) => s.includes('aborted after 3 consecutive click timeouts/intercepts')),
    `early-exit klik gagal harus tercatat: ${blockedPlan.skipped.join(' | ')}`,
  );
  console.log('  ✓ STAGE101: prepareDiscovery abort setelah 3 klik timeout/intercept beruntun, reset tetap bersih jalan');

  // ── STAGE101: consecutive navfail (>=4) early-exit di recordDiscovered ─────
  // Pakai plan valid dari tab-widget, lalu blokir semua klik saat recording.
  const planCopy: typeof plan = { clusters: plan.clusters, interest: plan.interest, skipped: [], graphs: 0, openBoxes: [] };
  await page.addInitScript({
    content: `document.addEventListener('DOMContentLoaded', () => {
      const d = document.createElement('div');
      d.id = '__blocker';
      d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.01)';
      document.body.appendChild(d);
    });`,
  });
  const blockedRecordings = await recordDiscovered(page, bindings, planCopy, { settleMs: 300, maxProbes: 24, reset });
  assert.equal(blockedRecordings.length, 0, 'semua klik terblokir → tidak ada graf terekam');
  assert.ok(
    planCopy.skipped.some((s) => s.includes('aborted after 4 consecutive navfails')),
    `early-exit navfail harus tercatat: ${planCopy.skipped.join(' | ')}`,
  );
  console.log('  ✓ STAGE101: recordDiscovered berhenti bersih setelah 4 navfail beruntun, recordings lama tetap utuh');
  await pageB.close();
} finally {
  await browser.close();
}

console.log('[discovery] All discovery regression guards passed.\n');