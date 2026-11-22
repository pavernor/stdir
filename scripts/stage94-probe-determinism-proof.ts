#!/usr/bin/env npx tsx
/**
 * STAGE94 — Upstream Probe Determinism, Progressive Hydration & Inner Scrollport Proof (×2).
 *
 * Verifies 3 real upstream probe fixes on a local self-contained test server
 * (×2 deterministic) via live Playwright `runProbe`:
 *   1. CSS @keyframes + SVG SMIL hero loop freezes cleanly under freezePage()
 *      so referenceFrames[0] reaches stable=true (lastStability >= 0.995),
 *      eliminating false-vacuous ambient failures (lume-land class).
 *   2. Tall 16,000px scrollytelling page with lazy IntersectionObserver chart
 *      hydrates cleanly during captureSettledFrames progressive waypoints,
 *      keeping clean-load referenceFrames aligned with post-sweep settledGeometry
 *      (pudding-ew class).
 *   3. Inner overflow-y:auto sticky sidebar auto-scrolled during pre-sweep
 *      (scrollTop = 72px) resets to scrollTop = 0 before prune/s=0 capture,
 *      eliminating -72px initial sidebar rect drift (howvideo class).
 *   4. videoFreeze records `{ seekSec: 0.5, synchronized: true }`.
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { closeAllBrowsers, createConfig, runProbe } from '../src/probe/extractor.js';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, 'runs', 'stage94-probe-determinism');

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>STAGE94 Probe Determinism Fixture</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: system-ui, sans-serif; background: #fafaf7; color: #111; }
  @keyframes floatBubble {
    0% { transform: translate(0px, 0px) scale(1); opacity: 1; }
    50% { transform: translate(65px, -45px) scale(1.25); opacity: 0.55; }
    100% { transform: translate(-45px, 35px) scale(0.9); opacity: 1; }
  }
  .hero {
    position: relative;
    height: 900px;
    padding: 80px;
    background: #ffffff;
    border-bottom: 1px solid #ddd;
    overflow: hidden;
  }
  .hero h1 { font-size: 56px; margin-bottom: 20px; }
  .flame-blob {
    position: absolute;
    right: 120px;
    top: 180px;
    width: 340px;
    height: 340px;
    border-radius: 50%;
    background: radial-gradient(circle, #ff4d4d, #cc1133);
    animation: floatBubble 0.6s linear infinite alternate;
  }
  .smil-svg { position: absolute; right: 100px; top: 540px; width: 380px; height: 120px; }
  .layout { display: flex; position: relative; min-height: 15100px; }
  .sidebar-track { width: 320px; position: relative; padding-left: 32px; }
  .sidebar-sticky {
    position: sticky;
    top: 0;
    height: 400px;
    overflow-y: auto;
    background: #fff;
    border-right: 1px solid #ddd;
    padding-top: 80px;
  }
  .toc-item { height: 70px; font-size: 18px; font-weight: 700; padding: 12px; }
  .article { flex: 1; position: relative; padding: 40px 80px; }
  .chapter {
    position: absolute;
    left: 80px;
    right: 80px;
    height: 600px;
    background: #fff;
    border: 1px solid #ddd;
    padding: 32px;
  }
  .chart-slot {
    width: 100%;
    height: 420px;
    background: #f5f5ef;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 28px;
    font-weight: 700;
  }
  .chart-slot.hydrated {
    background: #0f172a;
    color: #38bdf8;
  }
</style>
</head>
<body>
  <section class="hero">
    <h1>STAGE94 Ambient Freeze</h1>
    <p style="font-size: 20px; max-width: 520px;">CSS keyframes and SVG SMIL loops must freeze cleanly during reference-frame settlement.</p>
    <div class="flame-blob" aria-hidden="true"></div>
    <svg class="smil-svg" viewBox="0 0 380 120">
      <rect x="0" y="10" width="90" height="90" rx="16" fill="#2563eb">
        <animate attributeName="x" from="0" to="280" dur="0.5s" repeatCount="indefinite" />
      </rect>
    </svg>
  </section>
  <section class="layout">
    <aside class="sidebar-track">
      <div id="toc-scroller" class="sidebar-sticky">
        <div id="toc-top" class="toc-item">Chapter 1: Intro</div>
        <div class="toc-item">Chapter 2: Stream</div>
        <div class="toc-item">Chapter 3: Buffer</div>
        <div class="toc-item">Chapter 4: Codec</div>
        <div class="toc-item">Chapter 5: Mux</div>
        <div class="toc-item">Chapter 6: Delivery</div>
        <div class="toc-item">Chapter 7: Final</div>
      </div>
    </aside>
    <main class="article">
      <div class="chapter" style="top: 3000px;"><h2>Mid Section A</h2></div>
      <div class="chapter" style="top: 7200px;"><h2>Mid Section B</h2></div>
      <div id="lazy-trigger" class="chapter" style="top: 10400px;">
        <h2>Lazy Trigger Zone</h2>
        <div id="lazy-chart" class="chart-slot">UNHYDRATED</div>
      </div>
      <div class="chapter" style="top: 11200px;">
        <h2>Target 0.75 Chart Section</h2>
        <div id="target-chart" class="chart-slot">WAITING FOR TRIGGER</div>
      </div>
      <div class="chapter" style="top: 14200px;"><h2>Footer Finale</h2></div>
    </main>
  </section>
  <script>
    // Simulate howvideo scroll-spy scrolling inner overflow container when scrolling deep
    window.addEventListener('scroll', () => {
      if (window.scrollY > 9000) {
        const scroller = document.getElementById('toc-scroller');
        if (scroller && scroller.scrollTop < 72) scroller.scrollTop = 72;
      }
    }, { passive: true });

    // Simulate pudding-ew lazy IntersectionObserver chart hydration that fires only
    // when the viewport actually passes through the trigger zone (~10,400px).
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          const c1 = document.getElementById('lazy-chart');
          const c2 = document.getElementById('target-chart');
          if (c1) { c1.classList.add('hydrated'); c1.textContent = 'HYDRATED BAR CHART'; }
          if (c2) { c2.classList.add('hydrated'); c2.textContent = 'HYDRATED 0.75 CHART'; }
        }
      }
    }, { threshold: 0.05 });
    io.observe(document.getElementById('lazy-trigger'));
  </script>
</body>
</html>`;

function startServer(): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(FIXTURE_HTML);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function inspectPngDarkRatio(pngPath: string): Promise<number> {
  // Pure-Node PNG check: decode IDAT? Simpler — use sharp/playwright not needed;
  // check via Playwright canvas or inspect file size/dark ratio with chromium.
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    const b64 = (await fs.readFile(pngPath)).toString('base64');
    return await page.evaluate(async (src: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${src}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, c.width, c.height);
      let darkBlue = 0;
      let total = 0;
      for (let i = 0; i < data.length; i += 4 * 11) {
        total += 1;
        // #0f172a hydrated chart background (r<35, g<45, b<70)
        if (data[i]! < 35 && data[i + 1]! < 45 && data[i + 2]! < 70) darkBlue += 1;
      }
      return Number((darkBlue / Math.max(1, total)).toFixed(4));
    }, b64);
  } finally {
    await browser.close();
  }
}

await fs.ensureDir(OUT_DIR);
const { server, url } = await startServer();
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-stage94-'));

try {
  const runs = [];
  for (let rep = 1; rep <= 2; rep += 1) {
    const outDir = path.join(tmpRoot, `r${rep}`);
    const cfg = createConfig({
      url,
      outDir,
      viewport: { width: 1440, height: 900 },
      steps: [0, 0.25, 0.5, 0.75, 1],
      denseScan: true,
      denseStepPx: 250,
      timeWindowMs: 0,
      interactionDiscovery: false,
      captureScreenshots: true,
      maxElements: 80,
      maxKeyframes: 40,
      dismissCookies: false,
    });
    const trace = await runProbe(cfg);
    const refFrames = trace.metadata.referenceFrames ?? [];
    const rf0 = refFrames.find((f) => f.progress === 0);
    const allRefStable = refFrames.length === 5 && refFrames.every((f) => f.stable && f.lastStability >= 0.995);

    const tocTop = trace.elements.find((e) => (e.text ?? '').includes('Chapter 1: Intro'));
    const tocTopY = tocTop ? tocTop.rect[1] : null;
    // Expected clean y = hero(900) + sidebar paddingTop(80) = 980px (if stuck at scrollTop=72, it would be 908px!)
    const sidebarResetClean = tocTopY !== null && Math.abs(tocTopY - 980) <= 4;

    const shot75 = path.join(outDir, 'screenshots', 'step_0.75.png');
    const darkChartRatio75 = await inspectPngDarkRatio(shot75);
    const lazyChartHydratedAt75 = darkChartRatio75 >= 0.12;

    const videoFreezeSynced = trace.metadata.videoFreeze?.synchronized === true;

    runs.push({
      rep,
      rf0Stable: rf0?.stable ?? false,
      rf0Stability: rf0?.lastStability ?? 0,
      allRefStable,
      tocTopY,
      sidebarResetClean,
      darkChartRatio75,
      lazyChartHydratedAt75,
      videoFreezeSynced,
    });
    console.log(
      `[stage94] r${rep}: rf0=${rf0?.lastStability} allStable=${allRefStable} tocTopY=${tocTopY} (reset=${sidebarResetClean}) chart75Dark=${darkChartRatio75} (hydrated=${lazyChartHydratedAt75}) vfSynced=${videoFreezeSynced}`,
    );
  }

  const deterministic =
    runs[0]!.allRefStable === runs[1]!.allRefStable &&
    runs[0]!.sidebarResetClean === runs[1]!.sidebarResetClean &&
    runs[0]!.lazyChartHydratedAt75 === runs[1]!.lazyChartHydratedAt75 &&
    runs[0]!.tocTopY === runs[1]!.tocTopY;

  const allPass =
    deterministic &&
    runs.every(
      (r) => r.allRefStable && r.sidebarResetClean && r.lazyChartHydratedAt75 && r.videoFreezeSynced,
    );

  const proof = {
    stage: 'STAGE94',
    generatedAt: new Date().toISOString(),
    allPass,
    deterministic,
    runs,
  };
  await fs.writeJson(path.join(OUT_DIR, 'proof.json'), proof, { spaces: 2 });
  console.log(`\n[stage94] SUMMARY: allPass=${allPass} deterministic=${deterministic}`);
  if (!allPass) process.exitCode = 1;
} finally {
  await closeAllBrowsers();
  server.close();
  await fs.remove(tmpRoot);
}
