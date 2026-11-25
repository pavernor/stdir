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
  stepLabel,
} from './scroll-sampler.js';
import { captureScrollTime } from './early-time.js';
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
  }
} finally {
  await browser.close();
}

console.log('[test] All scroll-scroller regression guards passed.');
