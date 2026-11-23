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
} from './scroll-sampler.js';
import { captureScrollTime } from './early-time.js';
import { jumpToScrollProgress, ownerFromEvidence } from './scroll-owner.js';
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
} finally {
  await browser.close();
}

console.log('[test] All scroll-scroller regression guards passed.');
