/**
 * Regression: vertical scroll OWNER selection + settle convergence.
 *
 * History (2026-11-11, madebyigor): a "tie → container + #smooth-wrapper
 * bias" rule made the probe write `wrapper.scrollTop` on a ScrollSmoother
 * page. That shifts pixels without notifying the page's scroll logic, so the
 * trace recorded blank frames no user ever sees — and every downstream
 * self-consistency check still passed. These guards pin the corrected
 * contract:
 *   1. static rule: tie → window, no id/class heuristics;
 *   2. behavioural rule: the owner is whatever TRUSTED wheel input moves;
 *   3. an intro scroll-lock is waited out, not sampled;
 *   4. settle = measured state stopped changing, not "offset reached".
 *
 * Jalankan: tsx src/probe/scroll-scroller.test.ts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright';
import {
  calibrateScrollDriver,
  captureSettledFrames,
  computeAdaptiveMaxDenseSamples,
  decideHorizontalOwner,
  decideWheelOwner,
  describeDocumentMismatch,
  describeHttpFailure,
  fingerprintScrollStates,
  installScrollSampler,
  pickBestScrollerCandidate,
  planAdaptiveDenseYs,
  planRefineYs,
  preferContainerScroller,
  sampleScrollStates,
  scoreAdaptiveSegment,
  selectPrioritizedFineYs,
  stepLabel,
} from './scroll-sampler.js';
import { captureScrollTime } from './early-time.js';
import { INSTALL_DETERMINISM_SCRIPT, freezePage, unfreezePage } from './determinism.js';
import { installDomPruner } from './dom-pruner.js';
import { isHorizontalOwner, jumpToScrollProgress, ownerFromEvidence, readScrollMax, readScrollOffset } from './scroll-owner.js';
import { preSweepScrollDom } from './webgl-intelligence.js';
import { comparePngPairInBrowser } from '../eval/visual-diff.js';
import type { ProbeBridge, ScrollDriverEvidence, ScrollState } from './types.js';

console.log('[test] Starting scroll-scroller.test.ts...');

// ── 0. Adaptive dense planning (pure) ──────────────────────────────────────
{
  const { coarseYs, fineStepPx, coarseStepPx } = planAdaptiveDenseYs(1000, 25);
  assert.equal(fineStepPx, 25);
  assert.equal(coarseStepPx, 100);
  assert.deepEqual(coarseYs, [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  assert.deepEqual(planRefineYs(0, 100, 25), [25, 50, 75]);
  assert.deepEqual(planRefineYs(0, 25, 25), [], 'span ≤ fine → no refine');
  assert.deepEqual(planAdaptiveDenseYs(0, 25).coarseYs, [0]);
  // STAGE113: grid coarse sadar-anggaran — dokumen yang lebih panjang dari anggaran
  // (53.229px ÷ 100px = 533 titik > 200) tetap terliput SELURUHNYA dalam anggaran;
  // dokumen yang sudah muat mendapat grid identik dengan perilaku lama.
  {
    const mega = planAdaptiveDenseYs(53229, 25, 4, 200);
    assert.ok(mega.coarseYs.length <= 200, `grid coarse ≤ anggaran (got ${mega.coarseYs.length})`);
    assert.equal(mega.coarseYs[mega.coarseYs.length - 1], 53229, 'grid menjangkau ujung dokumen');
    assert.equal(mega.coarseStepPx, 268, 'langkah coarse dinaikkan ke ceil(53229/199)');
    assert.ok(mega.coarseYs.every((y, i) => i === 0 || y > mega.coarseYs[i - 1]!), 'grid monoton');
    const fits = planAdaptiveDenseYs(4000, 25, 4, 200);
    assert.deepEqual(fits, planAdaptiveDenseYs(4000, 25), 'dokumen yang muat dalam anggaran: grid identik dengan perilaku lama');
    assert.equal(fits.coarseStepPx, 100);
  }

  const base: ScrollState = {
    scrollProgress: 0,
    viewportY: 10,
    viewportX: 0,
    width: 100,
    height: 40,
    opacity: 1,
    transformMatrix: 'matrix(1, 0, 0, 1, 0, 0)',
    isPinned: false,
    isVisible: true,
  };
  const a = fingerprintScrollStates({ elem_0: base });
  const b = fingerprintScrollStates({ elem_0: { ...base, opacity: 0.5 } });
  const c = fingerprintScrollStates({ elem_0: { ...base } });
  assert.notEqual(a, b, 'opacity change must alter fingerprint');
  assert.equal(a, c, 'identical states → identical fingerprint');

  // STAGE114 (B5): durationStats — statistik durasi sampel dense (min/p50/p95/max).
  {
    const { durationStats } = await import('./scroll-sampler.js');
    assert.equal(durationStats([]), undefined, 'deret kosong → undefined');
    const stats = durationStats([10, 20, 30, 40, 1000])!;
    assert.equal(stats.min, 10);
    assert.equal(stats.max, 1000);
    assert.equal(stats.p50, 30);
    assert.ok(stats.p95 >= 30 && stats.p95 <= 1000);
    console.log('  ✓ STAGE114 B5: durationStats (min/p50/p95/max) untuk telemetri dense scan');
  }

  // STAGE128F: skala anggaran adaptif + penskoran gradien ber-kompensasi alir + biseksi prioritas.
  {
    // 1. computeAdaptiveMaxDenseSamples
    assert.equal(computeAdaptiveMaxDenseSamples(0, 900), 200);
    assert.equal(computeAdaptiveMaxDenseSamples(4000, 900), 200, 'halaman pendek tetap 200');
    assert.equal(computeAdaptiveMaxDenseSamples(15764, 900), 280, 'halaman ~16k px skala ke 280');
    assert.equal(computeAdaptiveMaxDenseSamples(53229, 900), 360, 'halaman 53k px dibatasi 360');

    // 2. scoreAdaptiveSegment — alir normal + header fixed statis → quiet
    const makeState = (overrides: Partial<ScrollState> = {}): ScrollState => ({
      scrollProgress: 0,
      viewportY: 400,
      viewportX: 0,
      width: 200,
      height: 80,
      opacity: 1,
      transformMatrix: null,
      isPinned: false,
      isVisible: true,
      ...overrides,
    });
    const flowA = {
      nav: makeState({ viewportY: 0, isPinned: true }),
      card: makeState({ viewportY: 500 }),
      hiddenOffscreen: makeState({ viewportY: 4000, isVisible: false, transformMatrix: 'matrix(1, 0, 0, 1, 0, 0)' }),
      transparentModal: makeState({ viewportY: 100, opacity: 0, transformMatrix: 'matrix(1, 0, 0, 1, 0, 0)' }),
    };
    const flowB = {
      nav: makeState({ viewportY: 0, isPinned: true }),
      card: makeState({ viewportY: 400 }), // bergeser persis -100px untuk scrollDelta=+100px
      hiddenOffscreen: makeState({ viewportY: 3900, isVisible: false, transformMatrix: 'matrix(0.5, 0.86, -0.86, 0.5, 0, 0)' }),
      transparentModal: makeState({ viewportY: 100, opacity: 0, transformMatrix: 'matrix(0.5, 0.86, -0.86, 0.5, 0, 0)' }),
    };
    const quietSeg = scoreAdaptiveSegment(1000, 1100, flowA, flowB);
    assert.equal(quietSeg.quiet, true, 'alir normal + nav fixed statis + offscreen/opacity:0 → quiet');
    assert.equal(quietSeg.score, 0);

    // 3. Parallax berkecepatan konstan (-0.5x) vs kink latch (-0.5x → 0)
    const pPrev = { footer: makeState({ viewportY: 450 }) };
    const pCurr = { footer: makeState({ viewportY: 400 }) };
    const pNext = { footer: makeState({ viewportY: 350 }) };
    const pAfter = { footer: makeState({ viewportY: 300 }) };
    const linearParallax = scoreAdaptiveSegment(14100, 14200, pCurr, pNext, {
      prevY: 14000,
      prevStates: pPrev,
      nextY: 14300,
      nextStates: pAfter,
    });
    assert.equal(linearParallax.quiet, true, 'parallax kecepatan konstan lintas prev/curr/next → interpolasi linear sudah eksak');

    const pLatch = { footer: makeState({ viewportY: 348 }) }; // tiba-tiba berhenti (vel -0.5 → -0.02)
    const kinkSeg = scoreAdaptiveSegment(14100, 14200, pCurr, pLatch, {
      prevY: 14000,
      prevStates: pPrev,
      nextY: 14300,
      nextStates: { footer: makeState({ viewportY: 348 }) },
    });
    assert.equal(kinkSeg.quiet, false, 'titik belok/latch kecepatan wajib terdeteksi aktif');
    assert.equal(kinkSeg.dominantChannel, 'motion');
    assert.ok(kinkSeg.score >= 2, `skor kink cukup tinggi (got ${kinkSeg.score})`);

    // 4. Saluran transform, clip-path, pin, opacity mengalahkan segmen jitter ringan
    const rotSeg = scoreAdaptiveSegment(
      0,
      100,
      { hero: makeState({ transformMatrix: 'matrix(1, 0, 0, 1, 0, 0)' }) },
      { hero: makeState({ viewportY: 300, transformMatrix: 'matrix(0.766, 0.643, -0.643, 0.766, 0, 0)' }) },
    );
    const clipSeg = scoreAdaptiveSegment(
      9000,
      9100,
      { img: makeState({ clipPath: 'inset(100% 0% 0% 0%)' }) },
      { img: makeState({ viewportY: 300, clipPath: 'inset(20% 0% 0% 0%)' }) },
    );
    const pinSeg = scoreAdaptiveSegment(
      6000,
      6100,
      { card: makeState({ viewportY: 50, isPinned: false }) },
      { card: makeState({ viewportY: 0, isPinned: true }) },
    );
    const subtleOp = scoreAdaptiveSegment(
      2000,
      2100,
      { caption: makeState({ opacity: 0.9 }) },
      { caption: makeState({ viewportY: 300, opacity: 1.0 }) },
    );
    assert.equal(rotSeg.dominantChannel, 'transform');
    assert.equal(clipSeg.dominantChannel, 'clip');
    assert.equal(pinSeg.dominantChannel, 'pin');
    assert.equal(subtleOp.dominantChannel, 'opacity');
    assert.ok(rotSeg.score > subtleOp.score && clipSeg.score > subtleOp.score && pinSeg.score > subtleOp.score);

    // 5. selectPrioritizedFineYs: biseksi berlapis memprioritaskan segmen bawah/tengah bergradien tinggi
    const plan = selectPrioritizedFineYs(
      [
        { fromY: 0, toY: 100, score: 1.2 },       // segmen atas ringan
        { fromY: 100, toY: 200, score: 0, quiet: true },
        { fromY: 5000, toY: 5100, score: 18.0 },  // Services rotasi tinggi
        { fromY: 9000, toY: 9100, score: 12.0 },  // Clip-path reveal
        { fromY: 11000, toY: 11100, score: 8.0 }, // Stats pin
      ],
      25,
      5,
    );
    assert.equal(plan.fineYs.length, 5, 'anggaran 5 fine terpenuhi persis');
    assert.equal(plan.prioritizedSegments, 4, 'depth-0 memberi titik tengah ke semua 4 segmen aktif dulu');
    assert.deepEqual(
      plan.fineYs,
      [50, 5025, 5050, 9050, 11050],
      'depth-0: 5050,9050,11050,50; depth-1: 5025 (segmen skor tertinggi); dikembalikan terurut menaik',
    );
    console.log('  ✓ STAGE128F: computeAdaptiveMaxDenseSamples, scoreAdaptiveSegment, selectPrioritizedFineYs');
  }
  console.log('  ✓ adaptive dense planning + fingerprint');
}

// ── 1. Static fallback rule ────────────────────────────────────────────────
{

  assert.equal(
    preferContainerScroller(16867, { delta: 16867 }),
    false,
    'equal range → window (mirror wrapper is not the user scroller)',
  );
  assert.equal(preferContainerScroller(16867, { delta: 16880 }), true, 'strictly larger container wins');
  assert.equal(preferContainerScroller(5000, { delta: 4800 }), false, 'smaller container never steals the window');
  assert.equal(preferContainerScroller(400, { delta: 5000 }), true, 'STAGE74: larger container still wins');
  assert.equal(preferContainerScroller(5000, { delta: 150 }), false, 'sub-200px range is not a scroller');
  assert.equal(preferContainerScroller(5000, null), false);
  console.log('  ✓ static rule: tie → window, strict > for containers');
}

{
  const picked = pickBestScrollerCandidate([
    { delta: 800, id: 'sidebar' },
    { delta: 16867, id: 'first' },
    { delta: 16867, id: 'second' },
  ]);
  assert.equal(picked?.id, 'first', 'largest range; document order breaks ties (no name bias)');
  console.log('  ✓ candidate pick has no id/class bias');
}

// ── 2. Wheel-owner decision (pure) ─────────────────────────────────────────
{
  assert.equal(decideWheelOwner({ windowMoved: 240, containerMoved: 0, containerRange: 0, largestRange: 16891 }), 'window');
  assert.equal(
    decideWheelOwner({ windowMoved: 240, containerMoved: 240, containerRange: 16891, largestRange: 16891 }),
    'window',
    'window movement wins when both advance',
  );
  assert.equal(decideWheelOwner({ windowMoved: 0, containerMoved: 240, containerRange: 2700, largestRange: 2700 }), 'container');
  assert.equal(
    decideWheelOwner({ windowMoved: 0, containerMoved: 240, containerRange: 600, largestRange: 9000 }),
    'inconclusive',
    'small nested scroll area under the cursor is not the page scroller',
  );
  assert.equal(
    decideWheelOwner({ windowMoved: 0, containerMoved: 0, containerRange: 0, largestRange: 9000 }),
    'inconclusive',
    'locked intro (snapped back) is not evidence',
  );
  console.log('  ✓ decideWheelOwner');
}

// ── 2b. Reference identity guards (pure) ───────────────────────────────────
{
  assert.equal(describeHttpFailure(200), null);
  assert.equal(describeHttpFailure(304), null);
  assert.equal(describeHttpFailure(null), null, 'file:// has no status');
  assert.equal(describeHttpFailure(402), 'HTTP 402', 'Vercel DEPLOYMENT_DISABLED must not be recorded');
  assert.equal(describeHttpFailure(503), 'HTTP 503');
  assert.equal(describeDocumentMismatch({ title: 'Made by Igor', scrollRange: 16891 }, { title: 'Made by Igor', scrollRange: 16867 }), null);
  assert.match(describeDocumentMismatch({ title: 'Made by Igor' }, { title: '', scrollRange: 0 }) ?? '', /title differs/);
  assert.match(describeDocumentMismatch({ scrollRange: 16891 }, { title: 'x', scrollRange: 0 }) ?? '', /scroll range differs/);
  console.log('  ✓ HTTP-error and document-identity guards');
}

// ── 3. Behavioural e2e on local fixtures ───────────────────────────────────
const fixture = (name: string, query = ''): string => pathToFileURL(path.resolve('fixtures', name)).href + query;

async function open(browserPage: Page, url: string): Promise<void> {
  await browserPage.goto(url, { waitUntil: 'load' });
  await browserPage.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
}

/** Track every section/reveal node the way the pruner would (minimal stand-in). */
async function trackNodes(page: Page): Promise<void> {
  await page.evaluate(installScrollSampler);
  await page.evaluate(() => {
    const bridge = window.__PROBE__ as ProbeBridge;
    bridge.elements = Array.from(document.querySelectorAll<HTMLElement>('section, .reveal'));
    bridge.elementIds = bridge.elements.map((_, index) => `elem_${index}`);
  });
}

const browser = await chromium.launch({ headless: true });
try {
  // 3a. Transform-proxy smooth scroll + intro lock → WINDOW, after the lock.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await open(page, fixture('scroll-smooth-proxy.html', '?lock=1500'));
    const geometry = await page.evaluate(() => {
      const wrap = document.getElementById('wrap')!;
      return {
        windowMax: document.documentElement.scrollHeight - window.innerHeight,
        wrapDelta: wrap.scrollHeight - wrap.clientHeight,
      };
    });
    assert.equal(geometry.wrapDelta, geometry.windowMax, 'fixture precondition: wrapper mirrors the window range (the tie)');

    const evidence = await calibrateScrollDriver(page, { deadlineMs: 8000 });
    assert.equal(evidence.method, 'wheel-verified');
    assert.equal(evidence.driver, 'window', 'wheel moves the window, not the mirror wrapper');
    assert.equal(evidence.selector, null);
    assert.ok(evidence.lockedAttempts >= 1, `intro lock must be observed and waited out (attempts=${evidence.lockedAttempts})`);
    assert.ok(evidence.readyAfterMs >= 700, `ready only after the lock (readyAfterMs=${evidence.readyAfterMs})`);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'calibration rewinds to the top');

    await trackNodes(page);
    const prepared = await page.evaluate(() => window.__PROBE__!.prepareScroll());
    assert.deepEqual(prepared, { driver: 'window', selector: null, verified: true });

    const sampled = await sampleScrollStates(page, {
      steps: [0, 0.5, 1],
      settleMs: 0,
      denseScan: false,
      denseStepPx: 250,
      denseSettleMs: 0,
      minDenseSamples: 1,
      maxDenseSamples: 1,
      captureScreenshots: false,
      screenshotsDirAbs: '',
    });
    assert.equal(sampled.settle.samples, 3);
    assert.equal(sampled.settle.converged, 3, `all samples must converge (${JSON.stringify(sampled.settle)})`);
    assert.equal(sampled.settle.offTarget ?? 0, 0, 'window accepted every target offset');

    // The lagging transform must have ARRIVED: section 0 sits exactly one
    // scroll offset above the viewport at s=1 (a 50ms "settle" reads mid-flight).
    const last = sampled.dense.at(-1)!;
    assert.ok(
      Math.abs(last.states.elem_0!.viewportY + last.actualY) <= 1,
      `content converged to the scroll offset (y=${last.states.elem_0!.viewportY}, offset=${last.actualY})`,
    );
    const revealed = await page.evaluate(() => document.querySelectorAll('.reveal.on').length);
    assert.equal(revealed, 5, 'page scroll logic ran: every chapter revealed at the end');
    await page.close();
  }

  // 3b. The rejected driver, demonstrated: wrapper.scrollTop moves pixels but
  //     the page's scroll logic never runs (this is the blank-frame failure).
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await open(page, fixture('scroll-smooth-proxy.html', '?lock=0'));
    await page.evaluate(() => { document.getElementById('wrap')!.scrollTop = 3300; });
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => ({
      wrapTop: document.getElementById('wrap')!.scrollTop,
      windowY: window.scrollY,
      revealed: document.querySelectorAll('.reveal.on').length,
    }));
    assert.equal(state.wrapTop, 3300, 'the wrapper IS programmatically scrollable (why the static test was fooled)');
    assert.equal(state.windowY, 0);
    assert.equal(state.revealed, 1, 'but nothing beyond the hero is revealed — frames a user never sees');
    await page.close();
  }

  // 3c. App-shell: window has no range, a native container owns scroll.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await open(page, fixture('scroll-container.html'));
    const evidence = await calibrateScrollDriver(page, { deadlineMs: 6000 });
    assert.equal(evidence.method, 'wheel-verified');
    assert.equal(evidence.driver, 'container');
    assert.equal(evidence.selector, '#app');
    assert.equal(await page.evaluate(() => document.getElementById('app')!.scrollTop), 0, 'container rewound');

    await trackNodes(page);
    const prepared = await page.evaluate(() => window.__PROBE__!.prepareScroll());
    assert.deepEqual(prepared, { driver: 'container', selector: '#app', verified: true });
    const target = await page.evaluate(() => window.__PROBE__!.scrollToProgress(1));
    assert.equal(await page.evaluate(() => document.getElementById('app')!.scrollTop), target.y);
    await page.close();
  }

  // 3d. Nothing to scroll → explicit static fallback, never a silent "verified".
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<!doctype html><body style="margin:0"><h1>Single screen</h1></body>');
    const evidence = await calibrateScrollDriver(page, { deadlineMs: 3000 });
    assert.equal(evidence.method, 'static-fallback');
    assert.match(evidence.note ?? '', /no vertical scroll range/);
    await page.close();
  }

  // 3e. Scroll locked for the whole deadline → fallback WITH the reason.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await open(page, fixture('scroll-smooth-proxy.html', '?lock=600000'));
    const evidence = await calibrateScrollDriver(page, { deadlineMs: 2500 });
    assert.equal(evidence.method, 'static-fallback');
    assert.ok(evidence.lockedAttempts >= 2);
    assert.ok(evidence.note && evidence.note.length > 0, 'fallback carries its reason');
    await page.close();
  }
  // 3f. DELAYED snap-back: the offset reads as "moved" at the first read and
  //     is only reset afterwards. One read would crown a locked page ready.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await open(page, fixture('scroll-smooth-proxy.html', '?lock=2200&lockDelay=450'));
    const evidence = await calibrateScrollDriver(page, { deadlineMs: 9000 });
    assert.equal(evidence.method, 'wheel-verified');
    assert.equal(evidence.driver, 'window');
    assert.ok(evidence.lockedAttempts >= 1, `delayed snap-back must count as locked (attempts=${evidence.lockedAttempts})`);
    assert.ok(evidence.readyAfterMs >= 1400, `not ready while the lock is active (readyAfterMs=${evidence.readyAfterMs})`);
    await page.close();
  }
  // 3g. Reference frames: clean load per stop, settled, offset must stick.
  {
    const os = await import('node:os');
    const fse = (await import('fs-extra')).default;
    const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'settled-frames-'));
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
    const similarity = async (a: Buffer, b: Buffer) =>
      (await comparePngPairInBrowser(browser, dataUrl(a), dataUrl(b))).combinedScore;
    const driver: ScrollDriverEvidence = {
      driver: 'window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0,
      wheelMovedPx: { window: 240, container: 0 }, windowMax: 3700, readySinceNavigationMs: 900,
    };
    try {
      const { frames } = await captureSettledFrames(context, {
        url: fixture('scroll-smooth-proxy.html', '?lock=800'),
        steps: [1, 0],
        driver,
        screenshotsDirAbs: dir,
        timeoutMs: 15000,
        similarity,
      });
      assert.deepEqual(frames.map((f) => f.progress), [0, 1], 'stops processed top-first (ambient floor measured at s=0)');
      for (const frame of frames) {
        assert.equal(frame.source, 'settled-arm');
        assert.equal(frame.stable, true, JSON.stringify(frame));
      }
      assert.equal(frames[0]!.offsetY, 0);
      assert.ok(frames[1]!.offsetY > 3000, `jump stuck after the lock (offset=${frames[1]!.offsetY})`);
      // The s=1 frame is the SETTLED end state, not a mid-flight transform:
      // it must differ from the top frame and be reproducible on a second run.
      const top = await fse.readFile(path.join(dir, 'step_0.0.png'));
      const end = await fse.readFile(path.join(dir, 'step_1.0.png'));
      assert.ok((await similarity(top, end)) < 0.97, 'end frame is not the top frame');
      const { frames: again } = await captureSettledFrames(context, {
        url: fixture('scroll-smooth-proxy.html', '?lock=800'), steps: [1], driver, screenshotsDirAbs: dir, timeoutMs: 15000, similarity,
      });
      assert.equal(again[0]!.stable, true);
      const end2 = await fse.readFile(path.join(dir, 'step_1.0.png'));
      assert.ok((await similarity(end, end2)) >= 0.999, 'settled frame is reproducible across loads');

      // Lock outlasts the retry window → frame is reported NOT stable, with the reason.
      const { frames: locked } = await captureSettledFrames(context, {
        url: fixture('scroll-smooth-proxy.html', '?lock=600000'), steps: [0.5], driver: { ...driver, readySinceNavigationMs: 0 },
        screenshotsDirAbs: dir, timeoutMs: 15000, similarity, stickDeadlineMs: 1500, stabilityDeadlineMs: 5000,
      });
      assert.equal(locked[0]!.stable, false);
      assert.match(locked[0]!.note ?? '', /did not stick/);

      // An error response on reload (live case: HTTP 402 "deployment paused")
      // is a perfectly static page — it must NOT become a "settled" reference.
      const http = await import('node:http');
      const server = http.createServer((_req, res) => {
        res.writeHead(402, { 'content-type': 'text/plain' });
        res.end('This deployment is temporarily paused');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const port = (server.address() as { port: number }).port;
        const { frames: paused } = await captureSettledFrames(context, {
          url: `http://127.0.0.1:${port}/`, steps: [0, 0.5], driver, screenshotsDirAbs: dir, timeoutMs: 15000, similarity,
        });
        for (const frame of paused) {
          assert.equal(frame.stable, false);
          assert.equal(frame.source, 'sweep', 'frame arm contributed nothing');
          assert.match(frame.note ?? '', /HTTP 402/);
        }
      } finally {
        server.close();
      }

      // Same status 200 but a DIFFERENT document than the one probed.
      const { frames: other } = await captureSettledFrames(context, {
        url: fixture('scroll-container.html'), steps: [0], driver, expect: { title: 'Fixture — transform-proxy smooth scroll with intro lock' },
        screenshotsDirAbs: dir, timeoutMs: 15000, similarity,
      });
      assert.equal(other[0]!.stable, false);
      assert.match(other[0]!.note ?? '', /title differs/);
    } finally {
      await context.close();
      await fse.remove(dir);
    }

    // STAGE114A: worker-canvas — bila workerCanvasDetected, stop yang TIDAK stabil
    // diklasifikasikan `worker-canvas` (vacuous jujur), lengkap dengan deret
    // stabilitas (stabilitySeries) untuk audit; tanpa flag perilaku lama (unstable).
    // Fixture `?stuck=1` mensimulasikan kanvas yang tidak pernah diam (loop rAF konstan)
    // pada halaman yang DIANGGAP worker-canvas oleh probe.
    {
      const os = await import('node:os');
      const fse = (await import('fs-extra')).default;
      const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'settled-frames-wc-'));
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
      const similarity = async (a: Buffer, b: Buffer) =>
        (await comparePngPairInBrowser(browser, dataUrl(a), dataUrl(b))).combinedScore;
      const driver: ScrollDriverEvidence = {
        driver: 'window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0,
        wheelMovedPx: { window: 240, container: 0 }, windowMax: 3700, readySinceNavigationMs: 900,
      };
      try {
        const { frames } = await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html', '?stuck=1'), steps: [0, 1], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, similarity,
          stabilityDeadlineMs: 6000, workerCanvasDetected: true,
        });
        const zero = frames.find((f) => f.progress === 0)!;
        assert.equal(zero.settleClass, 'worker-canvas', 'stop tak stabil + workerCanvasDetected → worker-canvas (bukan unstable/stable)');
        assert.equal(zero.stable, false);
        assert.ok(Array.isArray(zero.stabilitySeries) && zero.stabilitySeries.length >= 2, 'stabilitySeries terpersistenkan untuk audit');
        assert.ok(zero.stabilitySeries!.every((v) => v >= 0 && v <= 1));
        assert.match(zero.note ?? '', /worker-rendered WebGL canvas/);
        // Stop lain pada halaman ?stuck=1 juga tidak pernah stabil (seluruh halaman
        // bergerak) → juga worker-canvas; yang diuji di sini: stop stabil pada halaman
        // TANPA ?stuck tetap `stable` walau workerCanvasDetected=true.
        const one = frames.find((f) => f.progress === 1)!;
        assert.equal(one.settleClass, 'worker-canvas', 'stop tak stabil lain pada halaman stuck juga worker-canvas');
        // Kontrol: tanpa flag, stop tak stabil pada halaman stuck bisa menjadi
        // `ambient` (R-D: amplitudo rendah, level tinggi) — itu klasifikasi R-D yang
        // memang sudah ada; yang DIUJI di sini: tidak pernah menjadi `worker-canvas`
        // tanpa flag, dan deret tetap tercatat.
        const { frames: legacy } = await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html', '?stuck=1'), steps: [0], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, similarity, stabilityDeadlineMs: 6000,
        });
        assert.notEqual(legacy[0]!.settleClass, 'worker-canvas', 'kontrol: tanpa workerCanvasDetected tidak pernah worker-canvas');
        assert.ok(legacy[0]!.settleClass === 'unstable' || legacy[0]!.settleClass === 'ambient', 'kontrol: kelas R-D lama (unstable/ambient)');
        assert.ok(legacy[0]!.stabilitySeries!.length >= 2, 'kontrol: stabilitySeries tetap tercatat meski kelas lama');
        // Kontrol 2: dengan flag tapi stop stabil (tanpa ?stuck) → tetap stable.
        const { frames: okFrames } = await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html'), steps: [0], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, similarity, stabilityDeadlineMs: 6000, workerCanvasDetected: true,
        });
        assert.equal(okFrames[0]!.settleClass, 'stable', 'kontrol: stop stabil tidak diubah menjadi worker-canvas');
      } finally {
        await context.close();
        await fse.remove(dir);
      }
    }

    // STAGE114 Wave 4 (S5): deadline starvation pada poll lambat — ambang 0.995 dan
    // syarat streak >= 3 tetap utuh, tetapi streak aktif (streak > 0) yang terpotong
    // deadlineMs karena overhead screenshot/similarity diizinkan menyelesaikan poll
    // tersisa hingga streak=3 (dibatasi 2× deadlineMs). Kontrol negatif: halaman
    // bergerak (streak=0) atau streak terputus ([1.0, 0.85]) tetap keluar tepat di
    // deadlineMs tanpa tambahan poll.
    {
      const os = await import('node:os');
      const fse = (await import('fs-extra')).default;
      const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'settled-frames-s5-'));
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const driver: ScrollDriverEvidence = {
        driver: 'window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0,
        wheelMovedPx: { window: 240, container: 0 }, windowMax: 3700, readySinceNavigationMs: 0,
      };
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const shotTimeouts: number[] = [];
      context.on('page', (p) => {
        const orig = p.screenshot.bind(p);
        p.screenshot = (async (opts?: Parameters<typeof p.screenshot>[0]) => {
          if (opts && typeof opts.timeout === 'number') shotTimeouts.push(opts.timeout);
          return orig(opts);
        }) as typeof p.screenshot;
      });
      try {
        // (positif) poll lambat (~2,1 dtk/poll) + deadline 3,2 dtk: pada baseline
        // loop habis di poll ke-2 (seen=[1,1], stable=false); dengan ekstensi streak
        // aktif, poll ke-3 dijalankan dan mencapai streak=3 (stable=true).
        const { frames: starved } = await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html'), steps: [0], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, stabilityDeadlineMs: 3200,
          similarity: async () => { await delay(1000); return 1.0; },
        });
        assert.equal(starved[0]!.stable, true, `poll lambat dengan streak aktif wajib mencapai stable=true (got ${JSON.stringify(starved[0])})`);
        assert.equal(starved[0]!.settleClass, 'stable');
        assert.deepEqual(starved[0]!.stabilitySeries, [1, 1, 1], `3 poll berturut >= 0.995 (got ${JSON.stringify(starved[0]!.stabilitySeries)})`);
        assert.ok(shotTimeouts.length >= 4 && shotTimeouts.every((t) => t >= 45_000), `captureSettledFrames wajib meneruskan timeout screenshot >= 45s agar tidak tercekik default context 15s (got ${JSON.stringify(shotTimeouts)})`);

        // (kontrol negatif 1) halaman terus bergerak (0.85 < 0.995, streak=0):
        // tidak mendapat ekstensi → berhenti di 2 poll.
        const { frames: moving } = await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html'), steps: [0], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, stabilityDeadlineMs: 3200,
          similarity: async () => { await delay(1000); return 0.85; },
        });
        assert.equal(moving[0]!.stable, false);
        assert.equal(moving[0]!.settleClass, 'unstable');
        assert.equal(moving[0]!.stabilitySeries?.length, 2, `kontrol moving (streak=0) keluar di deadlineMs tanpa ekstensi (got ${JSON.stringify(moving[0]!.stabilitySeries)})`);

        // (kontrol negatif 2) streak terputus ([1.0, 0.85] → streak kembali 0):
        // tidak mendapat ekstensi → berhenti di 2 poll, bukan stable.
        let calls = 0;
        const { frames: broken } = await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html'), steps: [0], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, stabilityDeadlineMs: 3200,
          similarity: async () => { await delay(1000); calls += 1; return calls === 1 ? 1.0 : calls === 2 ? 0.85 : 1.0; },
        });
        assert.equal(broken[0]!.stable, false);
        assert.equal(broken[0]!.settleClass, 'unstable');
        assert.deepEqual(broken[0]!.stabilitySeries, [1, 0.85], `kontrol streak terputus keluar tanpa ekstensi (got ${JSON.stringify(broken[0]!.stabilitySeries)})`);
        console.log('  ✓ e2e STAGE114 Wave 4 (S5): poll lambat streak aktif → stable [1,1,1]; kontrol moving & streak-putus berhenti di deadlineMs');
      } finally {
        await context.close();
        await fse.remove(dir);
      }
    }

    // STAGE114 Wave 5: `beforeFreeze` berjalan pasca-pump tepat sebelum freezePage,
    // sehingga dialog consent yang baru disuntik terlambat (setelah `prepare`) tetap
    // disembunyikan sebelum frame referensi direkam.
    {
      const os = await import('node:os');
      const fse = (await import('fs-extra')).default;
      const { hideConsentResidue } = await import('./extractor.js');
      const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'settled-frames-late-consent-'));
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const driver: ScrollDriverEvidence = {
        driver: 'window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0,
        wheelMovedPx: { window: 240, container: 0 }, windowMax: 3700, readySinceNavigationMs: 0,
      };
      let lateHiddenCount = 0;
      try {
        await captureSettledFrames(context, {
          url: fixture('scroll-settle-ambient.html'), steps: [0], driver,
          screenshotsDirAbs: dir, timeoutMs: 15000, stabilityDeadlineMs: 4000,
          similarity: async () => 1.0,
          prepare: async (arm) => {
            await hideConsentResidue(arm);
            // Simulasikan banner consent yang baru muncul 200ms SETELAH prepare selesai.
            await arm.evaluate(() => {
              setTimeout(() => {
                const el = document.createElement('div');
                el.id = 'late-cookie';
                el.style.cssText = 'position:fixed;left:0;bottom:0;width:1280px;height:160px;z-index:99;background:#d8c8a8';
                el.innerHTML = '<div>BY CONTINUING TO USE THIS WEBSITE, YOU AGREE TO OUR PRIVACY POLICY</div><a href="#">OK</a>';
                document.body.appendChild(el);
              }, 200);
            });
          },
          beforeFreeze: async (arm) => {
            lateHiddenCount += await hideConsentResidue(arm);
          },
        });
        assert.equal(lateHiddenCount, 1, `beforeFreeze harus menyembunyikan banner consent terlambat sebelum freeze (got ${lateHiddenCount})`);
        console.log('  ✓ e2e STAGE114 Wave 5: beforeFreeze menyembunyikan banner consent terlambat pasca-prepare sebelum freezePage');
      } finally {
        await context.close();
        await fse.remove(dir);
      }
    }
  }
  console.log('  ✓ e2e: proxy smooth-scroll → window (lock waited out, state converged)');
  console.log('  ✓ e2e: reference frames settle on a clean load, are reproducible, and report a stuck lock');
  console.log('  ✓ e2e: error page / different document on reload is rejected as a reference');
  console.log('  ✓ e2e: delayed snap-back is not mistaken for scroll ownership');
  console.log('  ✓ e2e: wrapper.scrollTop demonstrably bypasses page scroll logic');
  console.log('  ✓ e2e: app-shell container → container; no range / locked → explicit fallback');

  // 3h. Pre-sweep and time-arm must jump the calibrated container, never window.scrollTo.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await open(page, fixture('scroll-container.html'));
    await page.evaluate(() => {
      const holder = window as unknown as { __scrollToCalls?: number };
      holder.__scrollToCalls = 0;
      const orig = window.scrollTo.bind(window);
      window.scrollTo = ((...args: Parameters<typeof window.scrollTo>) => {
        holder.__scrollToCalls = (holder.__scrollToCalls ?? 0) + 1;
        return orig(...args);
      }) as typeof window.scrollTo;
    });
    const owner = ownerFromEvidence({ driver: 'container', selector: '#app' });
    const jumped = await jumpToScrollProgress(page, 1, owner);
    assert.equal(jumped.driver, 'container');
    assert.ok(jumped.y > 200, `container must actually move (y=${jumped.y})`);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'window offset stays 0');
    assert.equal(await page.evaluate(() => document.getElementById('app')!.scrollTop), jumped.y);
    await assert.rejects(
      () => jumpToScrollProgress(page, 0.5, { driver: 'container', selector: '#missing' }),
      /refusing window\.scrollTo/,
    );
    const swept = await preSweepScrollDom(page, [0.5, 1], owner);
    assert.equal(swept.scrollDriver, 'container');
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'pre-sweep rewind leaves the window at 0');
    assert.equal(await page.evaluate(() => document.getElementById('app')!.scrollTop), 0, 'pre-sweep rewinds the container');
    await captureScrollTime(page, [{ id: 'elem_0', selector: '#app section', tag: 'section' }], 1, 80, owner);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'time-arm does not move the window');
    assert.ok((await page.evaluate(() => document.getElementById('app')!.scrollTop)) > 200, 'time-arm jumps the container');
    const calls = await page.evaluate(() => (window as unknown as { __scrollToCalls?: number }).__scrollToCalls ?? 0);
    assert.equal(calls, 0, `container owner must not call window.scrollTo (calls=${calls})`);
    await page.close();
    console.log('  ✓ e2e: container owner — pre-sweep and time-arm refuse window.scrollTo');
  }

  // 3i. STAGE98: lazy scroll-height parity — clean-load arm must expand the lazy
  // section (bounded hydration pass) so offsetY at 0.75 matches the post-expansion
  // maxScroll; on a stable page the pass must NOT fire (zero overhead).
  {
    const os = await import('node:os');
    const fse = (await import('fs-extra')).default;
    const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'stage98-parity-'));
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
    const similarity = async (a: Buffer, b: Buffer) =>
      (await comparePngPairInBrowser(browser, dataUrl(a), dataUrl(b))).combinedScore;
    const driver: ScrollDriverEvidence = {
      driver: 'window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0,
      wheelMovedPx: { window: 240, container: 0 }, windowMax: 3800, readySinceNavigationMs: 0,
    };
    try {
      // (a) Halaman panjang dengan lazy expansion (+400px): parity pass aktif,
      // offsetY@0.75 harus mendekati round(3800 * 0.75) = 2850 (tanpa parity: 2400).
      const parityCalls: Array<{ progress: number; maxBefore: number; maxAfter: number; expectRange?: number }> = [];
      const runLazy = () => captureSettledFrames(context, {
        url: fixture('scroll-lazy-height.html'),
        steps: [0.75],
        driver,
        expect: { scrollRange: 3800 },
        screenshotsDirAbs: dir,
        timeoutMs: 15000,
        similarity,
        onParityPass: (info) => { parityCalls.push(info); },
      });
      const { frames } = await runLazy();
      assert.equal(frames[0]!.progress, 0.75);
      assert.equal(parityCalls.length, 1, `parity pass must fire exactly once (got ${parityCalls.length})`);
      assert.ok(parityCalls[0]!.maxAfter > parityCalls[0]!.maxBefore, 'lazy section expanded during the pass');
      assert.ok(Math.abs(frames[0]!.offsetY - 2850) <= 30, `offsetY@0.75 within 30px of expanded target 2850 (got ${frames[0]!.offsetY})`);
      // deterministik ×2
      const again = await runLazy();
      assert.ok(Math.abs(again.frames[0]!.offsetY - frames[0]!.offsetY) <= 4, 'offsetY reproducible across clean loads');
      console.log('  ✓ e2e STAGE98: lazy-expansion page — parity pass fires, offsetY@0.75 = ' +
        `${frames[0]!.offsetY} (target 2850 ±30), reproducible ×2`);

      // (b) Halaman stabil-tinggi (drift 0): parity pass TIDAK boleh terpicu.
      let stableCalls = 0;
      const stable = await captureSettledFrames(context, {
        url: fixture('scroll-smooth-proxy.html', '?lock=0'),
        steps: [0.5],
        driver: { ...driver, windowMax: 3700 },
        expect: { scrollRange: 3700 },
        screenshotsDirAbs: dir,
        timeoutMs: 15000,
        similarity,
        onParityPass: () => { stableCalls += 1; },
      });
      assert.equal(stableCalls, 0, 'parity pass must not fire on a stable tall page (|drift| <= 40)');
      assert.equal(stable.frames[0]!.stable, true);
      assert.ok(Math.abs(stable.frames[0]!.offsetY - Math.round(3700 * 0.5)) <= 4, 'stable page offset unchanged');
      console.log('  ✓ e2e STAGE98: stable tall page — parity pass NOT triggered (zero overhead), offset unchanged');
    } finally {
      await context.close();
      await fse.remove(dir);
    }
  }

  // 3j. STAGE99: multi-phase svg capture MUST use progressive waypoints (not a blind
  // 0 -> stop teleport) and freeze/unfreeze parity per stop; canvasFrames only pass
  // the 512-byte variance gate when the phase actually changed.
  {
    const os = await import('node:os');
    const fse = (await import('fs-extra')).default;
    const { snapshotDynamicMedia } = await import('./extractor.js');
    const { INSTALL_DETERMINISM_SCRIPT } = await import('./determinism.js');
    const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'stage99-svg-'));
    const runCapture = async (query: string) => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.addInitScript(INSTALL_DETERMINISM_SCRIPT);
      await page.goto(fixture('scroll-svg-chart.html', query));
      await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
      await page.evaluate(installDomPruner);
      const pruned = await page.evaluate(
        (opts) => window.__PROBE__!.prune(opts),
        { maxElements: 200, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1280, height: 800 } },
      );
      const svgItem = pruned.find((i) => i.tagName === 'svg');
      assert.ok(svgItem, 'fixture chart svg must be a pruned element');
      (svgItem as unknown as { svgRaster: boolean }).svgRaster = true;
      const maxScroll = await page.evaluate(() =>
        Math.max(1, document.documentElement.scrollHeight - window.innerHeight),
      );
      const steps = [0.25, 0.5, 0.75, 1];
      const settledOffsets = steps.map((p) => ({ progress: p, offsetY: Math.round(maxScroll * p) }));
      await page.evaluate(() => {
        const w = window as unknown as { __det: { freeze(): void; unfreeze(): void } & Record<string, unknown> };
        const of = w.__det.freeze.bind(w.__det);
        const ou = w.__det.unfreeze.bind(w.__det);
        w.__det.freeze = () => { (w as unknown as { __freezeCalls?: number }).__freezeCalls = ((w as unknown as { __freezeCalls?: number }).__freezeCalls ?? 0) + 1; of(); };
        w.__det.unfreeze = () => { (w as unknown as { __unfreezeCalls?: number }).__unfreezeCalls = ((w as unknown as { __unfreezeCalls?: number }).__unfreezeCalls ?? 0) + 1; ou(); };
      });
      await snapshotDynamicMedia(
        page,
        { outDir: dir, viewport: { width: 1280, height: 800 }, denseScan: true, steps },
        pruned,
        undefined,
        { settledOffsets },
      );
      const visited = await page.evaluate(() => (window as unknown as { __visited: number[] }).__visited);
      const freezeCalls = await page.evaluate(() => (window as unknown as { __freezeCalls?: number }).__freezeCalls ?? 0);
      const unfreezeCalls = await page.evaluate(() => (window as unknown as { __unfreezeCalls?: number }).__unfreezeCalls ?? 0);
      const frames = (pruned.find((i) => i.id === svgItem.id) as unknown as { canvasFrames?: Array<{ progress: number; path: string }> }).canvasFrames;
      const sizes = frames
        ? await Promise.all(frames.map(async (f) => (await fse.stat(path.join(dir, f.path))).size))
        : [];
      await page.close();
      return { frames, sizes, visited, freezeCalls, unfreezeCalls, stop025: settledOffsets[0]!.offsetY };
    };
    try {
      const a = await runCapture('');
      assert.ok(a.frames && a.frames.length >= 3, `canvasFrames must be produced (got ${a.frames?.length})`);
      const varA = Math.max(...a.sizes) - Math.min(...a.sizes);
      assert.ok(varA > 512, `frame size variance must pass the 512-byte gate (got ${varA})`);
      const intermediates = a.visited.filter((v) => v > 0 && v < a.stop025);
      assert.ok(intermediates.length >= 2, `progressive waypoints must be visited before stop 0.25 (visited=${a.visited.slice(0, 8)}..., intermediates=${intermediates.length})`);
      assert.ok(a.freezeCalls >= 2 && a.freezeCalls === a.unfreezeCalls, `freeze/unfreeze parity per stop (freeze=${a.freezeCalls}, unfreeze=${a.unfreezeCalls})`);
      // deterministik ×2: jumlah frame & ukuran per frame sama persis
      const b = await runCapture('');
      assert.equal(b.frames?.length, a.frames?.length, 'frame count reproducible ×2');
      assert.deepEqual(b.sizes, a.sizes, 'per-frame byte sizes reproducible ×2');
      console.log(`  ✓ e2e STAGE99: svg multi-phase uses progressive waypoints (intermediates=${intermediates.length}), freeze/unfreeze parity (${a.freezeCalls}/${a.unfreezeCalls}), canvasFrames=${a.frames?.length} variance=${varA}B, reproducible ×2`);

      // Gate tetap bekerja: svg statis (fase tidak berubah) → canvasFrames TIDAK terbentuk.
      const s = await runCapture('?static=1');
      assert.equal(s.frames, undefined, 'static svg must NOT produce canvasFrames (512-byte gate intact)');
      console.log('  ✓ e2e STAGE99: static svg → canvasFrames not produced (variance gate unchanged)');
    } finally {
      await fse.remove(dir);
    }
  }

  // 3k. STAGE107: transform-scroll pada halaman 100vh (maxScroll=0) — wheel harus
  // terdeteksi menggerakkan elemen transform besar → driver 'transform' wheel-verified;
  // halaman 100vh statis harus tetap static-fallback.
  {
    // positif: fixture transform-shelf (konteks eksplisit: kalibrasi transform memakai
    // halaman sekali-pakai dari context yang sama — browser.newPage() tidak mengizinkannya)
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-transform-100vh.html'));
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 9000 });
      assert.equal(evidence.driver, 'transform', `wheel-driven transform shelf must be detected (got ${evidence.driver}; note=${evidence.note ?? ''})`);
      assert.equal(evidence.method, 'wheel-verified');
      assert.ok(evidence.transform, 'transform range must be recorded');
      assert.equal(evidence.transform!.axis, 'x');
      assert.ok(Math.abs(evidence.transform!.end) >= 2000, `range harus besar (got ${evidence.transform!.end})`);
      // prepareScroll + scrollToProgress via bridge: 5 stop ter-drive, rewind bersih, det ×2
      const drive = async () => {
        const prep = await page.evaluate(() => window.__PROBE__!.prepareScroll());
        assert.equal(prep.driver, 'transform');
        const ys: number[] = [];
        for (const p of [0, 0.25, 0.5, 0.75, 1]) {
          const r = await page.evaluate((v) => window.__PROBE__!.scrollToProgress(v), p);
          ys.push(await page.evaluate(() => window.__PROBE__!.readScrollY()));
          assert.ok(Math.abs(r.y - (await page.evaluate(() => window.__PROBE__!.readScrollY()))) <= 1);
        }
        const rewound = await page.evaluate(() => window.__PROBE__!.scrollToProgress(0));
        return { ys, rewind: await page.evaluate(() => window.__PROBE__!.readScrollY()), max: rewound.maxScroll };
      };
      const d1 = await drive();
      const d2 = await drive();
      assert.deepEqual(d1.ys, d2.ys, '5 stop deterministik ×2');
      assert.equal(d1.rewind, 0, 'rewind ke posisi awal bersih');
      assert.ok(d1.ys[0] === 0 && d1.ys[4]! > d1.ys[2]! && d1.ys[2]! > d1.ys[0]!, `offset virtual harus positif & monoton naik (${d1.ys})`);
      assert.ok(Math.abs(d1.max - Math.abs(evidence.transform!.end - evidence.transform!.start)) <= 1, 'maxScroll = rentang transform');
      console.log(`  ✓ e2e STAGE107: transform-scroll terdeteksi (axis=${evidence.transform!.axis}, range=${Math.round(Math.abs(evidence.transform!.end))}px), 5 stop monoton det ×2, rewind=0`);
      await ctx.close();
    }
    // negatif: halaman 100vh benar-benar statis → tetap static-fallback
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-transform-100vh.html', '?static=1'));
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 6000 });
      assert.equal(evidence.driver, 'window');
      assert.equal(evidence.method, 'static-fallback', 'halaman 100vh statis tidak boleh terdeteksi transform');
      await ctx.close();
      console.log('  ✓ e2e STAGE107: halaman 100vh statis tetap static-fallback (tanpa deteksi palsu)');
    }
  }

  // 3l. STAGE108: sentinel negatif — driver transform dengan rentang NEGATIF (0 → -4988)
  // tidak boleh dianggap "not found"; semua referenceFrames harus stable:true.
  {
    const os = await import('node:os');
    const fse = (await import('fs-extra')).default;
    const { INSTALL_DETERMINISM_SCRIPT } = await import('./determinism.js');
    const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'stage108-sentinel-'));
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(INSTALL_DETERMINISM_SCRIPT);
    const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
    const similarity = async (a: Buffer, b: Buffer) =>
      (await comparePngPairInBrowser(browser, dataUrl(a), dataUrl(b))).combinedScore;
    try {
      const page = await context.newPage();
      await page.goto(fixture('scroll-transform-100vh.html'));
      await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 9000 });
      assert.equal(evidence.driver, 'transform');
      assert.ok(evidence.transform && evidence.transform.end < 0, 'rentang harus negatif (0 → -4988)');
      await page.close();

      const range = Math.abs(evidence.transform!.end - evidence.transform!.start);
      const { frames } = await captureSettledFrames(context, {
        url: fixture('scroll-transform-100vh.html'),
        steps: [0, 0.25, 0.5, 0.75, 1],
        driver: evidence,
        screenshotsDirAbs: dir,
        timeoutMs: 15000,
        similarity,
        expect: { scrollRange: range },
      });
      assert.equal(frames.length, 5);
      for (const f of frames) {
        assert.equal(f.stable, true, `stop ${f.progress} harus stable (note=${f.note ?? '-'}, offsetY=${f.offsetY})`);
        assert.ok(!String(f.note ?? '').includes('not found'), 'tidak boleh ada sentinel not-found palsu');
      }
      // STAGE108: offset virtual SELALU positif (semantik window.scrollY) — konsumen
      // (demo-run: window.scrollTo(0, offsetY)) tidak boleh menerima nilai negatif.
      assert.ok(frames.every((f) => f.offsetY >= 0), `offsetY tidak boleh negatif (got ${frames.map((f) => f.offsetY).join(',')})`);
      assert.ok(Math.abs(frames[4]!.offsetY - range) <= 4, `offsetY stop 1 harus ≈ +range penuh (got ${frames[4]!.offsetY})`);
      console.log(`  ✓ e2e STAGE108: sentinel NaN + offset virtual positif — driver transform (${Math.round(range)}px): 5/5 frame stable, offsetY ${frames.map((f) => f.offsetY).join(' → ')}`);
    } finally {
      await context.close();
      await fse.remove(dir);
    }
  }

  // 3m. STAGE108: semantik ABSOLUT — posisi diam shelf bukan 0 (dixonbaxi: tx=-18786).
  // start/end harus nilai absolut matrix; progress 0 = posisi diam (bukan 0), sehingga
  // langkah pertama tidak melompat sebesar offset diam.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await open(page, fixture('scroll-transform-100vh.html', '?rest=-1200'));
    await page.evaluate(installScrollSampler);
    const evidence = await calibrateScrollDriver(page, { deadlineMs: 9000 });
    assert.equal(evidence.driver, 'transform');
    assert.equal(evidence.transform!.start, -1200, `start harus nilai matrix saat diam (got ${evidence.transform!.start})`);
    assert.ok(evidence.transform!.end < -4000 && evidence.transform!.end > -6000, `end = clamp geometris konten (got ${evidence.transform!.end})`);
    assert.ok(evidence.transform!.start > evidence.transform!.end, 'arah wheel-down: start > end (bergerak ke negatif)');
    const prep = await page.evaluate(() => window.__PROBE__!.prepareScroll());
    assert.equal(prep.driver, 'transform');
    const at0 = await page.evaluate(() => {
      const r = window.__PROBE__!.scrollToProgress(0);
      const m = new DOMMatrix(getComputedStyle(document.querySelector('#shelf')!).transform);
      return { y: r.y, maxScroll: r.maxScroll, tx: Math.round(m.e) };
    });
    assert.equal(at0.y, 0);
    assert.equal(at0.tx, -1200, `progress 0 harus mengembalikan tx ke posisi diam -1200 (got ${at0.tx})`);
    assert.ok(Math.abs(at0.maxScroll - 3788) <= 2, `maxScroll = jarak dari diam ke clamp (≈3788, got ${at0.maxScroll})`);
    const at1 = await page.evaluate(() => {
      const r = window.__PROBE__!.scrollToProgress(1);
      const m = new DOMMatrix(getComputedStyle(document.querySelector('#shelf')!).transform);
      return { y: r.y, tx: Math.round(m.e) };
    });
    assert.equal(at1.tx, evidence.transform!.end, 'progress 1 = clamp geometris (absolut)');
    await ctx.close();
    console.log(`  ✓ e2e STAGE108: semantik absolut — rest tx=-1200 → start=-1200, end=${Math.round(evidence.transform!.end)}, progress 0 kembali ke -1200 (tanpa lompatan)`);
  }

  // 3n. STAGE112B: gulir HORIZONTAL pada halaman tanpa rentang vertikal (maxScrollY=0).
  // Sebelumnya halaman ini jatuh ke static-fallback dan kelima stop referensinya VACUOUS.
  {
    // (murni) putusan pemilik horizontal dari bukti wheel.
    assert.deepEqual(
      decideHorizontalOwner({ windowMoved: 0, windowRange: 0, candidates: [{ contentMoved: 120, nativeMoved: 120, vertical: 0, range: 2056 }] }),
      { kind: 'x-container', index: 0, movedPx: 120 },
      'isi kontainer bergeser horizontal → kontainer',
    );
    assert.deepEqual(
      decideHorizontalOwner({ windowMoved: 240, windowRange: 2008, candidates: [{ contentMoved: 240, nativeMoved: 0, vertical: 0, range: 2008 }] }),
      { kind: 'x-window', index: -1, movedPx: 240 },
      'scrollX window maju → window',
    );
    assert.equal(
      decideHorizontalOwner({ windowMoved: 0, windowRange: 0, candidates: [{ contentMoved: 100, nativeMoved: 0, vertical: 100, range: 900 }] }),
      null,
      'gerak dominan vertikal bukan bukti gulir horizontal',
    );
    assert.equal(
      decideHorizontalOwner({ windowMoved: 0, windowRange: 0, candidates: [{ contentMoved: 100, nativeMoved: 100, vertical: 0, range: 199 }] }),
      null,
      'rentang < 200px bukan permukaan gulir',
    );
    assert.equal(
      decideHorizontalOwner({ windowMoved: 0, windowRange: 3000, candidates: [{ contentMoved: 0, nativeMoved: 0, vertical: 0, range: 3000 }] }),
      null,
      'punya rentang tetapi tak digerakkan wheel → bukan pemilik',
    );
    assert.equal(
      decideHorizontalOwner({
        windowMoved: 0, windowRange: 0,
        candidates: [{ contentMoved: 300, nativeMoved: 0, vertical: 0, range: 400 }, { contentMoved: 300, nativeMoved: 0, vertical: 0, range: 2056 }],
      })?.index,
      1,
      'kontainer BERGERAK terbesar menang',
    );
    assert.equal(isHorizontalOwner({ driver: 'x-container' }), true);
    assert.equal(isHorizontalOwner({ driver: 'container' }), false);
    console.log('  ✓ STAGE112B (murni): decideHorizontalOwner — window menang bila scrollX maju; vertikal/rentang<200/tanpa gerak ditolak');

    const steps = [0, 0.25, 0.5, 0.75, 1];
    const driveStops = async (page: Page, expectedDriver: 'x-container' | 'x-window', selector: string | null) => {
      await trackNodes(page);
      const prepared = await page.evaluate(() => window.__PROBE__!.prepareScroll());
      assert.deepEqual(prepared, { driver: expectedDriver, selector, verified: true });
      const drive = async () => {
        const ys: number[] = [];
        for (const p of steps) {
          const r = await page.evaluate((v) => window.__PROBE__!.scrollToProgress(v), p);
          ys.push(await page.evaluate(() => window.__PROBE__!.readScrollY()));
          assert.ok(Math.abs(r.y - ys.at(-1)!) <= 1, `offset harus bertahan pada nilai yang diminta (${r.y} vs ${ys.at(-1)})`);
        }
        const rewound = await page.evaluate(() => window.__PROBE__!.scrollToProgress(0));
        return { ys, rewind: await page.evaluate(() => window.__PROBE__!.readScrollY()), max: rewound.maxScroll };
      };
      return { first: await drive(), second: await drive() };
    };
    const expectMonotonic = (ys: number[], max: number, label: string) => {
      assert.ok(ys[0] === 0 && ys[4]! > ys[3]! && ys[3]! > ys[2]! && ys[2]! > ys[1]! && ys[1]! > 0, `${label}: offset virtual positif & monoton naik (${ys})`);
      assert.ok(Math.abs(ys[4]! - max) <= 1, `${label}: stop 1 = rentang penuh (${ys[4]} vs ${max})`);
    };

    // (positif-1) deck "virtual" ala Lenis: overflow:hidden, wheel menerjemahkan kolom,
    // scrollLeft hanya bisa ditulis programatik — kasus nyata garonzi1925.
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-horizontal-100vh.html', '?mode=virtual'));
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 12000 });
      assert.equal(evidence.driver, 'x-container', `deck wheel-driven harus terdeteksi horizontal (note=${evidence.note ?? ''})`);
      assert.equal(evidence.method, 'wheel-verified');
      assert.equal(evidence.selector, '#deck');
      assert.ok(evidence.horizontal && evidence.horizontal.range >= 2000, `rentang horizontal saat diam tercatat (${JSON.stringify(evidence.horizontal)})`);
      assert.ok(evidence.horizontal!.movedPx >= 8, 'pergeseran dibuktikan wheel tepercaya');
      // Kalibrasi memakai halaman SEKALI-PAKAI: halaman utama tetap murni pada posisi diam.
      const pure = await page.evaluate(() => ({
        sl: document.getElementById('deck')!.scrollLeft,
        v: (window as unknown as { __deckState?: { v: number } }).__deckState?.v,
        colX: Math.round(document.querySelector('#track .col')!.getBoundingClientRect().left),
        sx: window.scrollX,
        sy: window.scrollY,
      }));
      assert.deepEqual(pure, { sl: 0, v: 0, colX: 24, sx: 0, sy: 0 }, 'halaman utama tidak disentuh oleh kalibrasi');
      // Sentinel: pemilik kontainer tidak boleh pernah memanggil window.scrollTo.
      await page.evaluate(() => {
        const holder = window as unknown as { __scrollToCalls?: number };
        holder.__scrollToCalls = 0;
        const orig = window.scrollTo.bind(window);
        window.scrollTo = ((...args: Parameters<typeof window.scrollTo>) => {
          holder.__scrollToCalls = (holder.__scrollToCalls ?? 0) + 1;
          return orig(...args);
        }) as typeof window.scrollTo;
      });
      const { first, second } = await driveStops(page, 'x-container', '#deck');
      assert.deepEqual(first.ys, second.ys, '5 stop deterministik ×2');
      expectMonotonic(first.ys, first.max, 'x-container');
      assert.equal(first.rewind, 0, 'rewind ke posisi awal bersih');
      assert.equal(first.max, evidence.horizontal!.range, 'maxScroll = rentang horizontal saat diam');
      const owner = ownerFromEvidence(evidence);
      assert.deepEqual(owner, { driver: 'x-container', selector: '#deck' });
      const jumped = await jumpToScrollProgress(page, 0.5, owner);
      assert.equal(jumped.driver, 'x-container');
      assert.equal(await readScrollOffset(page, owner), jumped.y);
      assert.equal(await readScrollMax(page, owner), evidence.horizontal!.range);
      await assert.rejects(() => jumpToScrollProgress(page, 0.5, { driver: 'x-container', selector: '#missing' }), /refusing window\.scrollTo/);
      // Pre-sweep + lengan waktu melompat KONTAINER, bukan window.
      const swept = await preSweepScrollDom(page, [0.5, 1], owner);
      assert.equal(swept.scrollDriver, 'x-container');
      assert.equal(await page.evaluate(() => document.getElementById('deck')!.scrollLeft), 0, 'pre-sweep mengembalikan kontainer ke 0');
      await captureScrollTime(page, [{ id: 'elem_0', selector: '#track .col', tag: 'div' }], 1, 80, owner);
      assert.ok((await page.evaluate(() => document.getElementById('deck')!.scrollLeft)) > 200, 'lengan waktu melompat kontainer');
      const calls = await page.evaluate(() => (window as unknown as { __scrollToCalls?: number }).__scrollToCalls ?? 0);
      assert.equal(calls, 0, `pemilik sumbu-X kontainer tidak boleh memanggil window.scrollTo (calls=${calls})`);
      assert.equal(await page.evaluate(() => window.scrollX + window.scrollY), 0, 'window tetap di origin');
      await ctx.close();
      console.log(`  ✓ e2e STAGE112B: deck virtual (ala Lenis) → x-container #deck wheel-verified (rentang ${evidence.horizontal!.range}px), halaman utama murni, 5 stop ${first.ys.join('/')} monoton det ×2, tanpa window.scrollTo`);
    }

    // (positif-2) deck scroll container natif (overflow-x:auto).
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-horizontal-100vh.html'));
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 12000 });
      assert.equal(evidence.driver, 'x-container', `deck natif harus terdeteksi (note=${evidence.note ?? ''})`);
      assert.equal(evidence.selector, '#deck');
      const { first, second } = await driveStops(page, 'x-container', '#deck');
      assert.deepEqual(first.ys, second.ys);
      expectMonotonic(first.ys, first.max, 'x-container natif');
      await ctx.close();
      console.log(`  ✓ e2e STAGE112B: deck natif (overflow-x:auto) → x-container, 5 stop ${first.ys.join('/')} monoton det ×2`);
    }

    // (positif-3) pemilik = window itu sendiri (dokumen lebih lebar dari viewport).
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-horizontal-window.html'));
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 12000 });
      assert.equal(evidence.driver, 'x-window', `dokumen lebar harus terdeteksi sebagai x-window (note=${evidence.note ?? ''})`);
      assert.equal(evidence.selector, null);
      const { first, second } = await driveStops(page, 'x-window', null);
      assert.deepEqual(first.ys, second.ys);
      expectMonotonic(first.ys, first.max, 'x-window');
      assert.equal(await page.evaluate(() => window.scrollY), 0, 'sumbu Y window tidak tersentuh');
      await ctx.close();
      console.log(`  ✓ e2e STAGE112B: dokumen lebar → x-window, 5 stop ${first.ys.join('/')} monoton det ×2`);
    }

    // (negatif) kontrol: halaman 100vh dengan strip lebar yang TIDAK digulir wheel
    // wajib tetap static-fallback — punya rentang ≠ halaman scroll.
    {
      for (const [url, label] of [
        [fixture('scroll-horizontal-100vh.html', '?mode=static'), 'deck statis'],
        [fixture('scroll-horizontal-window.html', '?static=1'), 'dokumen lebar statis'],
      ] as const) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await ctx.newPage();
        await open(page, url);
        await page.evaluate(installScrollSampler);
        const evidence = await calibrateScrollDriver(page, { deadlineMs: 9000 });
        assert.equal(evidence.driver, 'window', `${label}: tidak boleh terdeteksi horizontal`);
        assert.equal(evidence.method, 'static-fallback', `${label}: tetap static-fallback`);
        assert.equal(evidence.horizontal, undefined, `${label}: tanpa bukti horizontal`);
        assert.match(evidence.note ?? '', /no vertical scroll range/);
        await ctx.close();
      }
      console.log('  ✓ e2e STAGE112B: deck statis & dokumen lebar statis tetap static-fallback (tanpa deteksi palsu)');
    }

    // (frame referensi) 5 stop 0.00..1.00 sepanjang X pada beban bersih: stabil,
    // non-vacuous, offset = fraksi rentang, deterministik ×2.
    {
      const os = await import('node:os');
      const fse = (await import('fs-extra')).default;
      const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'stage112b-frames-'));
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
      const similarity = async (a: Buffer, b: Buffer) =>
        (await comparePngPairInBrowser(browser, dataUrl(a), dataUrl(b))).combinedScore;
      const url = fixture('scroll-horizontal-100vh.html', '?mode=virtual');
      try {
        const probePage = await context.newPage();
        await open(probePage, url);
        await probePage.evaluate(installScrollSampler);
        const evidence = await calibrateScrollDriver(probePage, { deadlineMs: 12000 });
        assert.equal(evidence.driver, 'x-container');
        const range = evidence.horizontal!.range;
        await probePage.close();
        const run = async () => {
          const dirRun = await fse.mkdtemp(path.join(os.tmpdir(), 'stage112b-frames-run-'));
          try {
            const { frames } = await captureSettledFrames(context, {
              url, steps, driver: evidence, expect: { scrollRange: range }, screenshotsDirAbs: dirRun,
              timeoutMs: 15000, similarity,
            });
            const shots = await Promise.all(steps.map((p) => fse.readFile(path.join(dirRun, `step_${stepLabel(p)}.png`))));
            return { frames, shots };
          } finally {
            await fse.remove(dirRun);
          }
        };
        const a = await run();
        assert.equal(a.frames.length, 5);
        for (const f of a.frames) {
          assert.equal(f.stable, true, `stop ${f.progress} harus stable: ${JSON.stringify(f)}`);
          assert.ok(Math.abs(f.offsetY - Math.round(range * f.progress)) <= 4, `offset stop ${f.progress} = fraksi rentang (got ${f.offsetY})`);
        }
        const simEnd = await similarity(a.shots[0]!, a.shots[4]!);
        assert.ok(simEnd < 0.97, `stop 1.00 bukan frame statis (similaritas s0~s1 = ${simEnd})`);
        const b = await run();
        assert.deepEqual(b.frames.map((f) => f.offsetY), a.frames.map((f) => f.offsetY), 'offset deterministik ×2');
        for (let i = 0; i < steps.length; i += 1) {
          assert.ok((await similarity(a.shots[i]!, b.shots[i]!)) >= 0.999, `frame stop ${steps[i]} reproducible ×2`);
        }
        console.log(`  ✓ e2e STAGE112B: frame referensi 5/5 stable sepanjang X (offset ${a.frames.map((f) => f.offsetY).join(' → ')}; s0~s1 = ${simEnd}), deterministik ×2`);
      } finally {
        await context.close();
        await fse.remove(dir);
      }
    }

    // (pre-sweep) kotak `data-stdir-reveal` wajib koordinat DOKUMEN juga pada pemilik
    // sumbu-X: elemen kolom jauh direkam saat kontainer sudah bergeser.
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-horizontal-100vh.html', '?mode=virtual'));
      await page.evaluate(installScrollSampler);
      const evidence = await calibrateScrollDriver(page, { deadlineMs: 12000 });
      assert.equal(evidence.driver, 'x-container');
      const rest = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('#track .col h2, #track .col p')).map((el) => {
          const r = el.getBoundingClientRect();
          return [Math.round(r.left), Math.round(r.top)] as [number, number];
        }),
      );
      const swept = await preSweepScrollDom(page, [0.5, 1], ownerFromEvidence(evidence));
      assert.equal(rest.length, 28, 'fixture: 14 kolom × 2 daun teks');
      const revealed = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('#track .col h2, #track .col p')).map((el) => el.getAttribute('data-stdir-reveal')),
      );
      const boxes = revealed.filter((v): v is string => Boolean(v));
      assert.ok(boxes.length >= 8, `daun kolom jauh harus tercatat ter-reveal (got ${boxes.length})`);
      let checked = 0;
      revealed.forEach((raw, index) => {
        if (!raw) return;
        const [x, y] = raw.split(',').map(Number) as [number, number, number, number];
        const [restX, restY] = rest[index]!;
        assert.ok(Math.abs(x - restX) <= 2 && Math.abs(y - restY) <= 2, `kotak reveal harus koordinat dokumen: dapat ${x},${y} vs diam ${restX},${restY}`);
        checked += 1;
      });
      assert.equal(await page.evaluate(() => document.getElementById('deck')!.scrollLeft), 0, 'pre-sweep mengembalikan kontainer ke 0');
      await ctx.close();
      console.log(`  ✓ e2e STAGE112B: pre-sweep merekam ${checked} kotak reveal dalam koordinat dokumen pada pemilik sumbu-X`);
    }

    // (sensor) bit styleHidden memisahkan "tersembunyi gaya" dari "di luar viewport".
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await open(page, fixture('scroll-horizontal-100vh.html', '?mode=static'));
      await page.evaluate(installScrollSampler);
      await page.evaluate(() => {
        const bridge = window.__PROBE__ as ProbeBridge;
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:400px;top:400px;z-index:9999;background:#fff';
        host.innerHTML = '<img id="hidden-thumb" style="visibility:hidden;width:40px;height:40px" alt=""><span id="shown">Shown</span>';
        document.body.appendChild(host);
        bridge.elements = [document.getElementById('hidden-thumb')!, document.getElementById('shown')!, document.querySelector('#track .col:last-child')!];
        bridge.elementIds = ['hidden', 'shown', 'offscreen'];
      });
      const states = await page.evaluate(() => window.__PROBE__!.snapshotStates(0));
      assert.equal(states.hidden!.isVisible, false);
      assert.equal(states.hidden!.styleHidden, true, 'visibility:hidden → styleHidden');
      assert.equal(states.shown!.isVisible, true);
      assert.equal(states.shown!.styleHidden, false);
      assert.equal(states.offscreen!.isVisible, false, 'kolom jauh di luar viewport');
      assert.equal(states.offscreen!.styleHidden, false, 'di luar viewport ≠ tersembunyi gaya');
      await ctx.close();
      console.log('  ✓ e2e STAGE112B: sensor — styleHidden hanya untuk visibility:hidden, bukan elemen di luar viewport');
    }

    // (wordmark) SVG kecil ber-`currentColor` (176×28 — di bawah 40px pada satu
    // sumbu; kanal raster karena markup > 8KB) di nav fixed: warnanya berganti
    // tema bersama nav → wajib mendapat frame per-stop (sebelum STAGE112B
    // gerbang 40px menolaknya: raster s=0 membekukan warna putih di semua stop).
    {
      const os = await import('node:os');
      const fse = (await import('fs-extra')).default;
      const { snapshotDynamicMedia } = await import('./extractor.js');
      const { INSTALL_DETERMINISM_SCRIPT } = await import('./determinism.js');
      const runCapture = async (query: string) => {
        const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'stage112b-wordmark-'));
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await page.addInitScript(INSTALL_DETERMINISM_SCRIPT);
        await page.goto(fixture('scroll-svg-wordmark.html', query));
        await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
        await page.evaluate(installDomPruner);
        const pruned = await page.evaluate(
          (opts) => window.__PROBE__!.prune(opts),
          { maxElements: 200, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1280, height: 800 } },
        );
        const mark = pruned.find((i) => i.tagName === 'svg');
        assert.ok(mark, 'fixture wordmark svg must be a pruned element');
        assert.ok(mark.rect.height < 40 && mark.rect.height >= 16, `fixture: pita svg kecil 16–40px (h=${mark.rect.height})`);
        // Di sumber nyata (polpharmabiologics elem_4) markup logo > 8KB → kanal raster.
        (mark as unknown as { svgRaster: boolean }).svgRaster = true;
        const maxScroll = await page.evaluate(() =>
          Math.max(1, document.documentElement.scrollHeight - window.innerHeight),
        );
        const steps = [0.25, 0.5, 0.75, 1];
        const settledOffsets = steps.map((p) => ({ progress: p, offsetY: Math.round(maxScroll * p) }));
        await snapshotDynamicMedia(
          page,
          { outDir: dir, viewport: { width: 1280, height: 800 }, denseScan: true, steps },
          pruned,
          undefined,
          { settledOffsets },
        );
        const item = pruned.find((i) => i.id === mark.id) as unknown as { shot?: string; canvasFrames?: Array<{ progress: number; path: string }> };
        const firstOpaque = async (rel: string) => page.evaluate(
          (src) => new Promise<string>((resolve) => {
            const img = new Image();
            img.onload = () => {
              const c = document.createElement('canvas');
              c.width = img.width;
              c.height = img.height;
              const ctx = c.getContext('2d')!;
              ctx.drawImage(img, 0, 0);
              const d = ctx.getImageData(0, 0, c.width, c.height).data;
              for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3]! > 200) { resolve(`${d[i]},${d[i + 1]},${d[i + 2]}`); return; }
              }
              resolve('none');
            };
            img.src = src;
          }),
          `data:image/png;base64,${(await fse.readFile(path.join(dir, rel))).toString('base64')}`,
        );
        const colors = {
          base: item.shot ? await firstOpaque(item.shot) : null,
          stops: item.canvasFrames ? await Promise.all(item.canvasFrames.filter((f) => f.progress > 0).map((f) => firstOpaque(f.path))) : [],
        };
        await page.close();
        await fse.remove(dir);
        return { shot: Boolean(item.shot), frames: item.canvasFrames ?? [], colors };
      };
      const themed = await runCapture('');
      assert.equal(themed.shot, true, 'raster statis s=0 tetap direkam');
      assert.deepEqual(themed.frames.map((f) => f.progress), [0, 800, 1600, 2400, 3200], `frame per-stop sepanjang rentang (got ${JSON.stringify(themed.frames.map((f) => f.progress))})`);
      assert.equal(themed.colors.base, '255,255,255', `s=0 di atas hero gelap: wordmark putih (got ${themed.colors.base})`);
      assert.deepEqual([...new Set(themed.colors.stops)], ['0,83,83'], `stop 0.25..1.00 nav bertema terang: wordmark #005453 (got ${JSON.stringify(themed.colors.stops)})`);
      const frozen = await runCapture('?static=1');
      assert.equal(frozen.frames.length, 0, `tema tidak berubah → tanpa canvasFrames (gate byte 512 utuh; got ${frozen.frames.length})`);
      console.log('  ✓ e2e STAGE112B: wordmark svg kecil ber-currentColor → frame per-stop (putih@s0 → #005453@s0.25..1); tema beku → tanpa canvasFrames');
    }

    // 3p. STAGE113: grid coarse dense sadar-anggaran — pada halaman yang lebih panjang
    // dari `maxDenseSamples × langkah coarse`, sweep lama berhenti di bagian awal
    // dokumen (shopify-winter2026: 36% pertama dari 54k px). Kini sweep menjangkau
    // ujung dokumen dalam anggaran yang sama.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.setContent(`<!doctype html><html><body style="margin:0;font:16px sans-serif">
        ${Array.from({ length: 8 }, (_, i) => `<section class="reveal" style="height:900px;padding:40px;box-sizing:border-box;background:${i % 2 ? '#e9e3d6' : '#f6f3ec'}"><h2 style="font-size:40px;margin:0">Tall chapter ${i + 1}</h2></section>`).join('')}
      </body></html>`);
      await page.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
      await trackNodes(page);
      await page.evaluate(() => window.__PROBE__!.prepareScroll());
      const sampled = await sampleScrollStates(page, {
        steps: [0, 0.5, 1], settleMs: 0, denseScan: true, denseStepPx: 25, denseSettleMs: 0,
        minDenseSamples: 1, maxDenseSamples: 12, captureScreenshots: false, screenshotsDirAbs: '',
      });
      const progress = sampled.dense.map((d) => d.progress);
      assert.ok(progress.length <= 15, `anggaran dihormati: 12 coarse + stop visual (got ${progress.length})`);
      assert.ok(Math.max(...progress) >= 0.99, `sweep dense menjangkau ujung dokumen (max progress ${Math.max(...progress).toFixed(3)})`);
      const spread = progress.filter((p) => p < 1).sort((a, b) => a - b);
      assert.ok(spread.length >= 10 && spread[Math.floor(spread.length / 2)]! > 0.4, `sampel tersebar sepanjang dokumen (median progress ${spread[Math.floor(spread.length / 2)]!.toFixed(3)})`);
      await page.close();
      console.log(`  ✓ e2e STAGE113: grid dense sadar-anggaran — ${progress.length} sampel menjangkau ujung dokumen (median ${spread[Math.floor(spread.length / 2)]!.toFixed(2)})`);
    }

    // 3p-b. STAGE114 (B2): stop visual digabung ke grid menaik — urutan tangkap menaik,
    //      tidak ada lompat mundur (state hantu arah-scroll hilang).
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.setContent(`<!doctype html><html><body style="margin:0;font:16px sans-serif">
        ${Array.from({ length: 8 }, (_, i) => `<section class="reveal" style="height:900px;padding:40px;box-sizing:border-box;background:${i % 2 ? '#e9e3d6' : '#f6f3ec'}"><h2 style="font-size:40px;margin:0">Tall chapter ${i + 1}</h2></section>`).join('')}
      </body></html>`);
      await page.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
      await trackNodes(page);
      await page.evaluate(() => window.__PROBE__!.prepareScroll());
      // Rekam urutan actualY yang benar-benar dibaca saat capture.
      const sampled = await sampleScrollStates(page, {
        steps: [0, 0.25, 0.5, 0.75, 1], settleMs: 0, denseScan: true, denseStepPx: 25, denseSettleMs: 0,
        minDenseSamples: 1, maxDenseSamples: 12, captureScreenshots: false, screenshotsDirAbs: '',
      });
      const ys = sampled.dense.map((d) => d.actualY);
      for (let i = 1; i < ys.length; i += 1) {
        assert.ok(ys[i]! >= ys[i - 1]! - 4, `urutan menaik tanpa lompat mundur: y[${i - 1}]=${ys[i - 1]} y[${i}]=${ys[i]}`);
      }
      // Stop visual tercatat pada `dense` (grid menaik), dan `visual` berisi entri per
      // stop yang MEMANG isVisualStep (captureScreenshots=true di sini? default true pada
      // sampleScrollStates — cek via dense saja agar tidak bergantung flag screenshot).
      const visualProgresses = [0, 0.25, 0.5, 0.75, 1];
      for (const step of visualProgresses) {
        const nearest = sampled.dense.reduce((best, d) => (Math.abs(d.progress - step) < Math.abs(best.progress - step) ? d : best));
        assert.ok(Math.abs(nearest.progress - step) < 0.02, `stop ${step} ada di grid (terdekat ${nearest.progress})`);
      }
      const visualYs = visualProgresses.map((step) => {
        const d = sampled.dense.reduce((best, x) => (Math.abs(x.progress - step) < Math.abs(best.progress - step) ? x : best));
        return d.actualY;
      });
      for (const step of [0.25, 0.5, 0.75, 1]) {
        const expected = Math.round(step * (sampled.totalScrollHeight - 800));
        const actual = visualYs[visualProgresses.indexOf(step)]!;
        assert.ok(Math.abs(actual - expected) <= 8, `stop ${step} di y=${actual} (target ${expected}) — tidak direkam setelah menyentuh dasar`);
      }
      // Telemetri B5: sampleMs tercatat.
      assert.ok(sampled.denseAdaptive?.sampleMs, 'sampleMs (min/p50/p95/max) tercatat untuk telemetri');
      await page.close();
      console.log(`  ✓ e2e STAGE114 B2: stop visual tergabung ke grid menaik (urutan y: ${ys.join(',')}); B5: sampleMs tercatat`);
    }

    // 3q. STAGE113: detektor settle — batas waktu BUKAN bukti gerak.
    //   (i) animasi ambien kontinu (rAF loop) + scroll residual 0px → konvergen jujur
    //       (slot ambien dimasking oleh kalibrasi diam — kontrol, perilaku lama);
    //   (ii) batas waktu yang habis sebelum dua poll stabil → TETAP konvergen setelah
    //       ≥ SETTLE_MIN_POLLS poll (dulu: tercatat tidak konvergen dengan residual 0 —
    //       shopify-winter2026 77/204 sampel → `reference: scroll settle` UNVERIFIED);
    //   (iii) kontrol: konten yang BENAR-BENAR masih bergerak (lerp 0,02/frame) gagal
    //       konvergen dengan alasan `moving`.
    {
      const sampleFixture = (query: string, settleDeadlineMs?: number) => {
        const run = async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await open(page, fixture('scroll-settle-ambient.html', query));
          await page.evaluate(installScrollSampler);
          await page.evaluate(() => {
            const bridge = window.__PROBE__ as ProbeBridge;
            bridge.elements = Array.from(document.querySelectorAll<HTMLElement>('section, .ambient'));
            bridge.elementIds = bridge.elements.map((_, index) => `elem_${index}`);
          });
          await page.evaluate(() => window.__PROBE__!.prepareScroll());
          const sampled = await sampleScrollStates(page, {
            steps: [0, 0.5, 1], settleMs: 0, denseScan: false, denseStepPx: 100, denseSettleMs: 0,
            minDenseSamples: 1, maxDenseSamples: 4, captureScreenshots: false, screenshotsDirAbs: '',
            ...(settleDeadlineMs !== undefined ? { settleDeadlineMs } : {}),
          });
          await page.close();
          return sampled;
        };
        return run;
      };
      const ambient = await sampleFixture('')();
      assert.equal(ambient.settle.samples, 3);
      assert.equal(ambient.settle.converged, 3, `ambien kontinu + residual 0px: semua sampel konvergen (${JSON.stringify(ambient.settle)})`);
      assert.deepEqual(ambient.settle.unconvergedProgress, []);
      assert.equal(ambient.settle.offTarget ?? 0, 0, 'offset scroll tepat sasaran (residual scroll 0px)');
      assert.ok((ambient.settle.maskedSlots ?? 0) >= 1, 'slot ambien dimasking sebagai animasi jam dinding');

      const moving = await sampleFixture('?lerp=slow')();
      assert.ok(moving.settle.converged < moving.settle.samples, `konten yang masih bergerak wajib ada yang gagal konvergen (${JSON.stringify(moving.settle)})`);
      assert.deepEqual(moving.settle.unconvergedProgress, [0.5, 1], `kedua sampel setelah lompatan gagal konvergen (${JSON.stringify(moving.settle.unconvergedProgress)})`);
      const failed = moving.settle.samples - moving.settle.converged;
      assert.equal(moving.settle.unconvergedReasons?.moving ?? 0, 0, 'lerp = gerak yang MEROSOT, bukan loop jam dinding (tidak boleh dimasker)');
      assert.equal(moving.settle.unconvergedReasons?.settling ?? 0, failed, 'alasan kegagalan = settling (isi masih mengejar offset)');
      assert.equal(moving.settle.maskedSlots, ambient.settle.maskedSlots, `hanya slot ambien (loop jam dinding) yang dimasker — slot konten yang mengejar offset tidak (masked=${moving.settle.maskedSlots})`);
      assert.ok(moving.settle.maxResidualPx > 0.5, `residual gerak tercatat (${moving.settle.maxResidualPx}px/poll)`);
      const starved = await sampleFixture('', 1)();
      assert.equal(starved.settle.samples, 3);
      assert.equal(starved.settle.converged, 3, `batas waktu habis bukan bukti gerak: sampel diam tetap konvergen setelah ≥3 poll (${JSON.stringify(starved.settle)})`);
      assert.deepEqual(starved.settle.unconvergedProgress, []);
      assert.ok((starved.settle.pollsMin ?? 0) >= 2, `konvergensi dibuktikan ≥2 poll stabil (pollsMin=${starved.settle.pollsMin})`);

      console.log(`  ✓ e2e STAGE113: settle — ambien+residual 0px konvergen ${ambient.settle.converged}/3; batas 1ms tetap konvergen ${starved.settle.converged}/3 (pollsMin ${starved.settle.pollsMin}); lerp lambat gagal ${failed}/3 (settling, residual ${moving.settle.maxResidualPx}px)`);
    }

    // 3r. STAGE113: freeze MENUNDA rAF/timer, unfreeze menghidupkan kembali.
    //   Dulu callback yang diminta saat beku dibuang → rantai requestAnimationFrame(loop)
    //   situs mati permanen pada freeze pertama (shopify-winter2026: keenam frame kanvas
    //   per-stop identik = scene awal).
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addInitScript(INSTALL_DETERMINISM_SCRIPT);
      const page = await ctx.newPage();
      await open(page, fixture('scroll-transform-100vh.html', '?static=1'));
      await page.evaluate(() => {
        const w = window as unknown as { __beat?: number; __timer?: number };
        w.__beat = 0;
        w.__timer = 0;
        const beat = () => { w.__beat = (w.__beat ?? 0) + 1; requestAnimationFrame(beat); };
        requestAnimationFrame(beat);
      });
      await page.waitForTimeout(400);
      const before = await page.evaluate(() => (window as unknown as { __beat?: number }).__beat ?? -1);
      assert.ok(before >= 5, `rantai rAF hidup sebelum freeze (beat=${before})`);
      await freezePage(page);
      // Satu frame yang SUDAH terjadwal sebelum freeze masih boleh selesai (bukan
      // permintaan baru) — beri kesempatan itu sebelum mengukur kebekuan.
      await page.waitForTimeout(150);
      const frozen = await page.evaluate(() => (window as unknown as { __beat?: number }).__beat ?? -1);
      // rAF + timer yang diminta SAAT beku: harus tertunda, tidak dibuang.
      await page.evaluate(() => {
        const w = window as unknown as { __deferred?: number; __timer?: number };
        w.__deferred = 0;
        requestAnimationFrame(() => { w.__deferred = (w.__deferred ?? 0) + 1; });
        setTimeout(() => { w.__timer = 41; }, 50);
      });
      await page.waitForTimeout(350);
      const during = await page.evaluate(() => ({
        beat: (window as unknown as { __beat?: number }).__beat ?? -1,
        deferred: (window as unknown as { __deferred?: number }).__deferred ?? -1,
        timer: (window as unknown as { __timer?: number }).__timer ?? -1,
      }));
      assert.equal(during.beat, frozen, 'saat beku rantai rAF tidak maju');
      assert.equal(during.deferred, 0, 'rAF yang diminta saat beku tertunda');
      assert.equal(during.timer, 0, 'timer yang diminta saat beku tertunda');
      await unfreezePage(page);
      await page.waitForTimeout(900);
      const after = await page.evaluate(() => ({
        beat: (window as unknown as { __beat?: number }).__beat ?? -1,
        deferred: (window as unknown as { __deferred?: number }).__deferred ?? -1,
        timer: (window as unknown as { __timer?: number }).__timer ?? -1,
      }));
      assert.ok(after.beat > during.beat + 3, `unfreeze menghidupkan kembali rantai rAF (beat ${during.beat} → ${after.beat})`);
      assert.equal(after.deferred, 1, 'rAF tertunda dijalankan setelah unfreeze');
      assert.equal(after.timer, 41, 'timer tertunda dijalankan setelah unfreeze');
      // Pembatalan saat beku: callback yang di-cancel tidak dihidupkan kembali.
      await freezePage(page);
      await page.evaluate(() => {
        const w = window as unknown as { __ghost?: number };
        w.__ghost = 0;
        const id = requestAnimationFrame(() => { w.__ghost = 1; });
        cancelAnimationFrame(id);
      });
      await unfreezePage(page);
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => (window as unknown as { __ghost?: number }).__ghost), 0, 'rAF yang dibatalkan saat beku tetap batal');
      await ctx.close();
      console.log('  ✓ e2e STAGE113: freeze menunda rAF/timer (tidak membuang) — unfreeze menghidupkan kembali; cancel saat beku tetap batal');
    }
  }
  // ── STAGE126: protokol kedatangan — glide, tunggu kotak stabil ──
  {
    const { glideToScrollProgress, waitForBoxesStable } = await import('./scroll-owner.js');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.setContent(
        '<!doctype html><html><body style="margin:0;height:12000px"><div style="position:absolute;top:6000px;left:40px;width:200px;height:100px;background:#333"></div></body></html>',
      );
      await page.evaluate(() => {
        (window as unknown as { __ys: number[] }).__ys = [];
        addEventListener('scroll', () => (window as unknown as { __ys: number[] }).__ys.push(Math.round(scrollY)), { passive: true });
      });
      await jumpToScrollProgress(page, 1);
      await page.evaluate(() => {
        (window as unknown as { __ys: number[] }).__ys = [];
      });
      await glideToScrollProgress(page, 0);
      assert.equal(await readScrollOffset(page), 0, 'glide berakhir tepat di target');
      const ys = await page.evaluate(() => (window as unknown as { __ys: number[] }).__ys);
      const hops = ys.slice(1).map((y, index) => Math.abs(y - ys[index]!));
      assert.ok(ys.length >= 20, `glide melewati posisi antara (event scroll=${ys.length})`);
      assert.ok(Math.max(...hops) <= 400, `setiap langkah ≤400px (langkah maks=${Math.max(...hops)})`);
      assert.equal(await waitForBoxesStable(page, { deadlineMs: 1500 }), true, 'halaman statis: kotak stabil');

      await page.evaluate(() => {
        const dot = document.createElement('div');
        dot.style.cssText = 'position:fixed;top:0;left:0;width:10px;height:10px;background:red';
        document.body.appendChild(dot);
        const tick = () => {
          dot.style.transform = `translateX(${Math.sin(performance.now() / 50) * 100}px)`;
          requestAnimationFrame(tick);
        };
        tick();
      });
      const startedAt = Date.now();
      assert.equal(await waitForBoxesStable(page, { deadlineMs: 400, pollMs: 60 }), false, 'animasi ambien: tidak pernah stabil → false setelah deadline');
      assert.ok(Date.now() - startedAt >= 350, `deadline dihormati (tunggu ${Date.now() - startedAt}ms)`);

      // jarak kecil (≤ satu langkah) = tanpa langkah antara: langsung ke target
      await jumpToScrollProgress(page, 1);
      await page.evaluate(() => {
        (window as unknown as { __ys: number[] }).__ys = [];
      });
      await glideToScrollProgress(page, 0.97);
      const few = await page.evaluate(() => (window as unknown as { __ys: number[] }).__ys);
      assert.ok(few.length <= 3, `jarak 400px: tanpa langkah antara berlebih (event=${few.length})`);
    } finally {
      await page.close();
    }
    console.log('  ✓ STAGE126 protokol kedatangan: glide ≤400px/langkah menuju target (jarak kecil tanpa langkah antara), waitForBoxesStable (stabil vs ambien)');
  }

  // ── 3r. STAGE128F: denseAdaptive alokasi fine berprioritas gradien & quietSegments sejati ──
  // Halaman 5.400px (maxScroll=4.600px) dengan:
  //   - 0..1.600px: seksi alir normal + header fixed statis (wajib terdeteksi quiet!);
  //   - 1.600..2.400px: perubahan opacity tipis (skor rendah);
  //   - 3.000..4.000px: transisi tajam rotasi + clip-path reveal (skor tinggi).
  // Di bawah anggaran ketat (maxDenseSamples=52), sampel fine harus diarahkan ke
  // zona 3.000..4.000px alih-alih habis di 0..1.400px.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.setContent(`<!doctype html><html><body style="margin:0;height:5400px;font:16px sans-serif;background:#f7f7f7">
        <header id="nav" style="position:fixed;top:0;left:0;right:0;height:56px;background:#111;color:#fff;z-index:10">Fixed Nav</header>
        <section id="s0" style="height:1600px;padding:80px 40px;box-sizing:border-box"><h2>Static top 1</h2></section>
        <section id="s1" style="height:1200px;padding:80px 40px;box-sizing:border-box"><div id="fade" style="width:240px;height:120px;background:#555;opacity:1">Subtle fade</div></section>
        <section id="s2" style="height:1400px;padding:80px 40px;box-sizing:border-box">
          <div id="hero-card" style="position:sticky;top:120px;width:360px;height:240px;background:#0a6;transform:rotate(0deg);clip-path:inset(80% 0% 0% 0%)">Kinetic stage</div>
        </section>
        <section id="s3" style="height:1200px;padding:80px 40px;box-sizing:border-box"><h2>Static bottom</h2></section>
        <script>
          const fade = document.getElementById('fade');
          const card = document.getElementById('hero-card');
          const update = () => {
            const y = window.scrollY;
            const fp = Math.max(0, Math.min(1, (y - 1600) / 800));
            fade.style.opacity = String(1 - 0.12 * fp);
            const kp = Math.max(0, Math.min(1, (y - 3000) / 800));
            card.style.transform = 'rotate(' + (kp * 48).toFixed(2) + 'deg) scale(' + (1 + kp * 0.25).toFixed(3) + ')';
            card.style.clipPath = 'inset(' + ((1 - kp) * 80).toFixed(1) + '% 0% 0% 0%)';
          };
          addEventListener('scroll', update, { passive: true });
          update();
        </script>
      </body></html>`);
      await page.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
      await page.evaluate(installScrollSampler);
      await page.evaluate(() => {
        const bridge = window.__PROBE__ as ProbeBridge;
        bridge.elements = Array.from(document.querySelectorAll<HTMLElement>('#nav, #s0, #fade, #hero-card, #s3'));
        bridge.elementIds = bridge.elements.map((_, i) => `elem_${i}`);
      });
      await page.evaluate(() => window.__PROBE__!.prepareScroll());
      const sampled = await sampleScrollStates(page, {
        steps: [0, 0.5, 1],
        settleMs: 0,
        denseScan: true,
        denseStepPx: 25,
        denseSettleMs: 0,
        minDenseSamples: 1,
        maxDenseSamples: 52,
        captureScreenshots: false,
        screenshotsDirAbs: '',
      });
      const da = sampled.denseAdaptive!;
      assert.equal(da.mode, 'adaptive');
      assert.equal(da.effectiveBudget, 52, 'effectiveBudget mencerminkan batas eksplisit');
      assert.ok(da.quietSegments >= 6, `seksi alir normal + fixed nav statis wajib menghasilkan quietSegments ≥ 6 (got ${da.quietSegments})`);
      assert.ok(da.fineSamplesAdded >= 8, `cadangan fine ~35% terpakai untuk refine (got ${da.fineSamplesAdded})`);
      assert.ok(da.totalSamples <= 55, `anggaran ketat dihormati (total=${da.totalSamples})`);
      assert.ok((da.prioritizedSegments ?? 0) >= 4, `prioritizedSegments tercatat (${da.prioritizedSegments})`);

      // Cek kepadatan sampel: zona kinetik 2.900..4.000px jauh lebih rapat dibanding zona tenang 0..1.400px.
      const ys = sampled.dense.map((d) => d.actualY);
      const topQuietCount = ys.filter((y) => y >= 100 && y <= 1300).length;
      const kineticCount = ys.filter((y) => y >= 2900 && y <= 4100).length;
      assert.ok(
        kineticCount > topQuietCount,
        `sampel fine harus terkonsentrasi di zona kinetik 2900..4100px (${kineticCount}) > zona statis 100..1300px (${topQuietCount})`,
      );
      console.log(
        `  ✓ e2e STAGE128F: quiet=${da.quietSegments}, refine=${da.refineSegments}, fine=${da.fineSamplesAdded}/${da.effectiveBudget}, density kinetic=${kineticCount} vs quietTop=${topQuietCount}`,
      );
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}

console.log('[test] All scroll-scroller regression guards passed.');
