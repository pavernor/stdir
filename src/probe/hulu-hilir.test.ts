import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import { decomposeMatrix3D, requiresAxisDecomposition } from './matrix.js';
import { installDomPruner } from './dom-pruner.js';
import { toCompactElement } from './extractor.js';
import { captureEarlyTime, registerEarlyTime } from './early-time.js';
import { extractWebglAndBundleIntelligence, preSweepScrollDom } from './webgl-intelligence.js';
import { buildSTDIR } from '../dsl/build-stdir.js';
import { deriveObservedTimeTracks } from '../dsl/observed-time.js';
import { validateSTDIR } from '../dsl/validate.js';
import { compileReact } from '../compiler/react-generator.js';
import { verifyForegroundOcclusion, verifyLayout } from '../eval/layout-contract.js';
import { comparePngPairInBrowser } from '../eval/visual-diff.js';
import type { BrowserPrunedElement, DenseScrollSample, ProbeOutput } from './types.js';
import type { STDIRNode } from '../dsl/types.js';

console.log('[hulu-hilir] Starting end-to-end upstream-to-downstream regression suite...');

function findNode(root: STDIRNode, id: string): STDIRNode | null {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// ── Test 1: Sensor Schism Parity (3D matrix3d ax + col + bg + sz + pos → STDIR tracks) ──
{
  const rad = (45 * Math.PI) / 180;
  const cos = Number(Math.cos(rad).toFixed(6));
  const sin = Number(Math.sin(rad).toFixed(6));
  // CSS rotateY(45deg) + translate3d(24px, -36px, -120px)
  const m3d = `matrix3d(${cos}, 0, ${-sin}, 0, 0, 1, 0, 0, ${sin}, 0, ${cos}, 0, 24, -36, -120, 1)`;
  assert.equal(requiresAxisDecomposition(m3d), true, 'matrix3d requires 3D axis decomposition');
  const ax = decomposeMatrix3D(m3d);
  assert.ok(ax, 'decomposeMatrix3D parses valid 16-value CSS matrix3d');
  assert.deepEqual(ax.t, [24, -36, -120]);
  assert.ok(Math.abs((ax.r?.[1] ?? 0) - 45) <= 1, `expected rotateY ~45deg, got ${ax.r?.[1]}`);

  const rawItem: BrowserPrunedElement = {
    id: 'elem_card3d',
    tagName: 'div',
    semanticRole: 'card',
    text: '3D PORTFOLIO CARD',
    rect: { x: 200, y: 180, width: 320, height: 420 },
    paint: { size: [320, 420], offset: [0, 0], transform: 'matrix(1, 0, 0, 1, 0, 0)', origin: '160px 210px' },
    styles: {
      fontSize: '20px',
      fontWeight: '600',
      color: 'rgb(255, 255, 255)',
      bg: 'rgb(20, 20, 24)',
      borderRadius: '16px',
      fontFamily: 'Inter',
      letterSpacing: 'normal',
      textTransform: 'none',
      textAlign: 'start',
      fontVariation: 'normal',
      wordSpacing: 'normal',
      whiteSpace: 'normal',
      overflowWrap: 'normal',
      hyphens: 'manual',
      textWrap: 'wrap',
      textStrokeWidth: '0px',
      textStrokeColor: 'rgb(255, 255, 255)',
      textFillColor: 'rgb(255, 255, 255)',
      borderLeftWidth: '0px',
      borderLeftStyle: 'none',
      borderLeftColor: 'rgb(0, 0, 0)',
      borderTopWidth: '0px',
      borderTopStyle: 'none',
      borderTopColor: 'rgb(0, 0, 0)',
      backgroundImage: 'none',
      overflow: 'hidden',
      position: 'relative',
      zIndex: '12',
      backdropFilter: 'blur(18px) saturate(160%)',
      filter: 'drop-shadow(0px 8px 24px rgba(0, 0, 0, 0.35))',
      mixBlendMode: 'normal',
      pointerEvents: 'auto',
      perspective: '900px',
      transformStyle: 'preserve-3d',
    },
    parentRef: null,
    domDepth: 1,
  };

  const samples: DenseScrollSample[] = [
    {
      progress: 0,
      actualY: 0,
      maxScroll: 2000,
      states: {
        elem_card3d: {
          scrollProgress: 0,
          viewportX: 200,
          viewportY: 180,
          width: 320,
          height: 420,
          opacity: 1,
          transformMatrix: null,
          isVisible: true,
          isPinned: true,
          color: 'rgb(255, 255, 255)',
          bgColor: 'rgb(20, 20, 24)',
          position: 'relative',
          zIndex: 12,
        },
      },
    },
    {
      progress: 0.5,
      actualY: 1000,
      maxScroll: 2000,
      states: {
        elem_card3d: {
          scrollProgress: 0.5,
          viewportX: 224,
          viewportY: 144,
          width: 360,
          height: 460,
          opacity: 1,
          transformMatrix: m3d,
          isVisible: true,
          isPinned: true,
          color: 'rgb(61, 202, 190)',
          bgColor: 'rgb(245, 245, 250)',
          position: 'fixed',
          zIndex: 12,
        },
      },
    },
    {
      progress: 1,
      actualY: 2000,
      maxScroll: 2000,
      states: {
        elem_card3d: {
          scrollProgress: 1,
          viewportX: 224,
          viewportY: 144,
          width: 360,
          height: 460,
          opacity: 1,
          transformMatrix: m3d,
          isVisible: true,
          isPinned: true,
          color: 'rgb(61, 202, 190)',
          bgColor: 'rgb(245, 245, 250)',
          position: 'fixed',
          zIndex: 12,
        },
      },
    },
  ];

  const compact = toCompactElement(rawItem, samples, 900, 'Inter');
  assert.equal(compact.style?.pos, 'relative', 'first non-static position captured on CompactStyle');
  assert.equal(compact.style?.zi, 12);
  assert.equal(compact.style?.bflt, 'blur(18px) saturate(160%)');
  assert.equal(compact.style?.persp, '900px');
  assert.equal(compact.style?.tstyle, 'preserve-3d');
  assert.ok(compact.states.some((s) => s.ax?.r?.[1] !== undefined), '3D state.ax populated in live extractor');
  assert.ok(compact.states.some((s) => s.col === '#3dcabe'), 'animated text color state.col populated');
  assert.ok(compact.states.some((s) => s.bg === '#f5f5fa'), 'animated bgColor state.bg populated');
  assert.ok(compact.states.some((s) => s.sz?.[0] === 360), 'dynamic size state.sz populated');
  assert.ok(compact.states.some((s) => s.ps === 'fixed'), 'position transition state.ps populated');

  const trace: ProbeOutput = {
    metadata: {
      url: 'https://example.com/',
      slug: 'sensor-parity',
      title: 'sensor-parity',
      viewport: [1440, 900],
      totalScrollHeight: 2900,
      scrollSteps: [0, 0.5, 1],
      denseScanCount: 3,
      keyframeCoverage: 1,
      sampledAt: new Date().toISOString(),
      elementCount: 1,
      rawDomNodeCount: 5,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      consentDismissed: null,
      userAgent: 'test',
    },
    legend: '',
    elements: [compact],
    screenshots: [],
  };

  const { spec } = buildSTDIR(trace);
  const validation = validateSTDIR(spec);
  assert.equal(validation.valid, true, `STDIR schema validation failed: ${validation.errors.join('; ')}`);
  const props = spec.kinetics.flatMap((tl) => tl.tracks.map((t) => t.property));
  assert.ok(props.includes('rotateY'), `expected rotateY track from live probe ax, got [${props.join(', ')}]`);
  assert.ok(props.includes('translateZ'), `expected translateZ track from live probe ax, got [${props.join(', ')}]`);
  assert.ok(props.includes('color'), `expected color track from live probe state.col, got [${props.join(', ')}]`);
  assert.ok(props.includes('backgroundColor'), `expected backgroundColor track from live probe state.bg, got [${props.join(', ')}]`);
  console.log('  ✓ Test 1: Sensor Schism closed — live probe emits 3D ax/col/bg/sz/pos & lowers to valid GSAP 3D/color tracks');
}

// ── Browser-backed Tests 2, 3, 5 + Real Trace Test 4 ──
const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-hulu-hilir-'));
const browser = await chromium.launch({ headless: true });
try {
  // ── Test 2: Glassmorphism, Blur, Blend, WebGL Proxy Retention & Multi-Scroll Pre-Sweep ──
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const proxyImg = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="64" height="64"%3E%3Crect width="64" height="64" fill="%233dcabe"/%3E%3C/svg%3E';
    await page.setContent(`
      <style>
        body { margin: 0; height: 3200px; font-family: Arial, sans-serif; background: #0d0d12; color: #fff; }
        #bg-canvas-wrap { position: fixed; inset: 0; z-index: 0; pointer-events: none; }
        #webgl { width: 1280px; height: 800px; display: block; }
        main { position: relative; z-index: 10; min-height: 3200px; }
        #glass-pill {
          position: absolute; left: 80px; top: 120px; width: 360px; height: 96px;
          background: rgba(255, 255, 255, 0.08);
          backdrop-filter: blur(16px) saturate(180%);
          -webkit-backdrop-filter: blur(16px) saturate(180%);
          border-radius: 24px; pointer-events: none;
        }
        #glow-orb {
          position: absolute; left: 500px; top: 100px; width: 180px; height: 180px;
          background: #3dcabe; filter: blur(28px); mix-blend-mode: screen;
        }
        #stage-3d {
          position: absolute; left: 80px; top: 280px; width: 400px; height: 260px;
          perspective: 1000px; transform-style: preserve-3d;
        }
        #ghost-proxy {
          position: absolute; left: 720px; top: 160px; width: 220px; height: 280px;
          visibility: hidden;
        }
      </style>
      <div id="bg-canvas-wrap"><canvas id="webgl" width="1280" height="800"></canvas></div>
      <main id="page-main">
        <div id="glass-pill"></div>
        <div id="glow-orb"></div>
        <div id="stage-3d"><p id="hero-copy">GLASS &amp; MOTION</p></div>
        <img id="ghost-proxy" data-ghost-image="work-01" src="${proxyImg}" alt="Ghost Card" />
        <div id="lazy-mount-slot" style="position:absolute;left:80px;top:1400px;width:500px;height:80px"></div>
      </main>
      <script>
        window.addEventListener('scroll', () => {
          if (window.scrollY >= 400) {
            const slot = document.getElementById('lazy-mount-slot');
            if (slot && !document.getElementById('scrambled-outro')) {
              const p = document.createElement('h2');
              p.id = 'scrambled-outro';
              p.textContent = 'LET US BUILD SOMETHING REMARKABLE';
              slot.appendChild(p);
            }
          }
        });
      </script>
    `);

    await page.evaluate(() => { (globalThis as any).__name = (fn: unknown) => fn; });
    await preSweepScrollDom(page, [0, 0.25, 0.5, 0.75, 1]);
    const intel = await extractWebglAndBundleIntelligence(page, tmpDir);
    assert.equal(intel.canvases.length, 1);
    assert.equal(intel.canvases[0]!.stackRelationToMain, 'behind-main', 'canvas stacking relation behind <main> detected');
    assert.ok(intel.domProxies.length >= 1, 'data-ghost-image WebGL proxy detected');

    await page.evaluate(installDomPruner);
    const captured = await page.evaluate(() => {
      const items = window.__PROBE__!.prune({
        maxElements: 50,
        minWidth: 1,
        minHeight: 1,
        maxTextLength: 0,
        viewport: { width: 1280, height: 800 },
      });
      const idByDom = Object.fromEntries(
        window.__PROBE__!.elements.map((el, idx) => [el.id, window.__PROBE__!.elementIds[idx]!]).filter(([domId]) => domId),
      );
      return { items, idByDom };
    });

    assert.ok(captured.idByDom['glass-pill'], 'empty glassmorphism surface survives pruning');
    assert.ok(captured.idByDom['glow-orb'], 'blurred mix-blend-mode orb survives pruning');
    assert.ok(captured.idByDom['ghost-proxy'], 'visibility:hidden WebGL proxy img survives pruning');
    assert.ok(captured.idByDom['scrambled-outro'], 'scroll-mounted node materialized by preSweepScrollDom survives pruning');

    const compactElements = captured.items.map((item) => toCompactElement(item, [], 800, 'Arial'));
    const trace: ProbeOutput = {
      metadata: {
        url: 'https://example.com/',
        slug: 'glass-test',
        title: 'glass-test',
        viewport: [1280, 800],
        totalScrollHeight: 3200,
        scrollSteps: [0],
        denseScanCount: 0,
        keyframeCoverage: 1,
        sampledAt: new Date().toISOString(),
        elementCount: compactElements.length,
        rawDomNodeCount: 25,
        domTokensEstimate: 0,
        estimatedTokens: 0,
        renderingParadigm: 'webgl-canvas',
        dominantFontFamily: 'Arial',
        consentDismissed: null,
        userAgent: 'test',
      },
      legend: '',
      elements: compactElements,
      screenshots: [],
    };
    const { spec } = buildSTDIR(trace);
    assert.equal(validateSTDIR(spec).valid, true);
    const compiled = compileReact(spec);
    assert.ok(compiled.source.includes('backdropFilter: "blur(16px)'), `backdropFilter emitted in JSX: ${compiled.source}`);
    assert.ok(compiled.source.includes('WebkitBackdropFilter: "blur(16px)'), 'WebkitBackdropFilter emitted in JSX');
    assert.ok(compiled.source.includes('filter: "blur(28px)"'), 'CSS filter blur emitted in JSX');
    assert.ok(compiled.source.includes('mixBlendMode: "screen"'), 'mixBlendMode emitted in JSX');
    assert.ok(compiled.source.includes('perspective: "1000px"'), '3D perspective emitted in JSX');
    assert.ok(compiled.source.includes('transformStyle: "preserve-3d"'), '3D transformStyle emitted in JSX');
    await page.close();
    console.log('  ✓ Test 2: Glassmorphism, blur, mix-blend-mode, 3D stage, WebGL proxy & scroll-mounted DOM preserved end-to-end');
  }

  // ── Test 3: early-time.ts GSAP translate3d (matrix3d) Entrance Ramp Capture ──
  {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.addInitScript(() => { (globalThis as any).__name = (fn: unknown) => fn; });
    await registerEarlyTime(page, [{ id: 'elem_hero', selector: '#gsap-hero', tag: 'h1' }], 650);
    const htmlDoc = `<!doctype html><html><body style="margin:0">
      <h1 id="gsap-hero" style="opacity:0;transform:translate3d(0px, 60px, 4px);will-change:transform,opacity;">IGOR</h1>
      <script>
        const el = document.getElementById('gsap-hero');
        const t0 = performance.now();
        function tick(now) {
          const dt = now - t0;
          const p = Math.max(0, Math.min(1, (dt - 60) / 320));
          const y = 60 * (1 - p);
          const z = 4 * (1 - p);
          el.style.opacity = String(p);
          el.style.transform = 'translate3d(0px, ' + y.toFixed(2) + 'px, ' + z.toFixed(2) + 'px)';
          if (dt < 550) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      </script>
    </body></html>`;
    const early = await captureEarlyTime(page, `data:text/html;charset=utf-8,${encodeURIComponent(htmlDoc)}`, 650, 10000);
    assert.equal(early.length, 1);
    const dummyTrace: ProbeOutput = {
      metadata: {
        url: 'https://example.com/',
        slug: 'early-3d',
        title: 'early-3d',
        viewport: [1000, 700],
        totalScrollHeight: 700,
        scrollSteps: [0],
        denseScanCount: 0,
        keyframeCoverage: 1,
        sampledAt: new Date().toISOString(),
        elementCount: 1,
        rawDomNodeCount: 3,
        domTokensEstimate: 0,
        estimatedTokens: 0,
        renderingParadigm: 'dom',
        dominantFontFamily: 'Arial',
        consentDismissed: null,
        userAgent: 'test',
      },
      legend: '',
      elements: [],
      screenshots: [],
      timeObservations: early,
    };
    const derived = deriveObservedTimeTracks(dummyTrace);
    assert.ok(derived.some((t) => t.property === 'translateY' && t.from > 30 && Math.abs(t.to) < 1), 'translate3d matrix3d entrance ramp captured as translateY timeTrack');
    assert.ok(derived.some((t) => t.property === 'opacity'), 'opacity entrance ramp captured alongside translate3d');
    await page.close();
    console.log('  ✓ Test 3: early-time.ts captures GSAP force3D translate3d (matrix3d) entrance ramps instead of dropping non-2D frames');
  }

  // ── Test 4: Synthetic zIndex Inversion Fix & Multi-Phase canvasFrames Crossfade ──
  {
    const syntheticCanvasTrace: ProbeOutput = {
      metadata: {
        url: 'https://synthetic.example/canvas-stage',
        slug: 'synthetic-canvas-stage',
        title: 'Synthetic Canvas Stage',
        viewport: [1440, 900],
        totalScrollHeight: 3600,
        scrollSteps: [0, 0.5, 1],
        denseScanCount: 3,
        keyframeCoverage: 1,
        sampledAt: new Date().toISOString(),
        elementCount: 5,
        rawDomNodeCount: 5,
        domTokensEstimate: 10,
        estimatedTokens: 10,
        renderingParadigm: 'hybrid',
        dominantFontFamily: 'Inter',
        consentDismissed: null,
        userAgent: 'test',
      },
      legend: '',
      elements: [
        {
          id: 'elem_0',
          tag: 'div',
          role: 'container',
          rect: [0, 0, 1440, 900],
          style: { pos: 'fixed', zi: -1 },
          states: [
            { s: 0, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 0.5, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 1, y: 0, o: 1, v: 1, p: 1, pv: 1 },
          ],
        },
        {
          id: 'elem_1',
          p: 'elem_0',
          tag: 'canvas',
          role: 'media',
          rect: [0, 0, 1440, 900],
          style: { pos: 'absolute' },
          shot: 'assets/media/canvas-canvas-0.png',
          canvasFrames: [
            { progress: 0, path: 'assets/media/canvas-canvas-0.png', meanLuminance: 0.68 },
            { progress: 0.5, path: 'assets/media/canvas-canvas-0-s50.png', meanLuminance: 0.64 },
            { progress: 1, path: 'assets/media/canvas-canvas-0-s100.png', meanLuminance: 0.08 },
          ],
          states: [
            { s: 0, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 0.5, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 1, y: 0, o: 1, v: 1, p: 1, pv: 1 },
          ],
        },
        {
          id: 'elem_2',
          tag: 'header',
          role: 'container',
          rect: [0, 0, 1440, 64],
          style: { pos: 'fixed', zi: 30 },
          text: 'Brand Nav',
          states: [
            { s: 0, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 0.5, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 1, y: 0, o: 1, v: 1, p: 1, pv: 1 },
          ],
        },
        {
          id: 'elem_9',
          tag: 'main',
          role: 'container',
          rect: [0, 0, 1440, 3600],
          style: { pos: 'relative' },
          states: [
            { s: 0, y: 0, o: 1, v: 1 },
            { s: 0.5, y: -1350, o: 1, v: 1 },
            { s: 1, y: -2700, o: 1, v: 1 },
          ],
        },
        {
          id: 'elem_10',
          p: 'elem_9',
          tag: 'h1',
          role: 'heading',
          rect: [120, 220, 800, 96],
          style: { pos: 'relative', fs: 64, c: '#f5f5f7' },
          text: 'Foreground Hero Copy',
          states: [
            { s: 0, y: 220, o: 1, v: 1 },
            { s: 0.5, y: -1130, o: 1, v: 1 },
            { s: 1, y: -2480, o: 1, v: 1 },
          ],
        },
      ],
      screenshots: [],
    };

    const { spec } = buildSTDIR(syntheticCanvasTrace);
    assert.equal(validateSTDIR(spec).valid, true);
    const elem0 = findNode(spec.root, 'elem_0');
    const elem1 = findNode(spec.root, 'elem_1');
    const elem2 = findNode(spec.root, 'elem_2');
    const elem9 = findNode(spec.root, 'elem_9');
    assert.ok(elem0 && elem1 && elem2 && elem9);
    assert.equal(elem0.layout?.zIndex, 0, 'elem_0 fixed background canvas container MUST be zIndex 0 (never 30/50)');
    assert.equal(elem0.visual?.pointerEvents, 'none', 'elem_0 fixed background canvas container MUST have pointerEvents: none');
    assert.equal(elem9.layout?.zIndex, 10, 'elem_9 <main> page content MUST be zIndex 10 (above elem_0 zIndex 0)');
    assert.ok((elem2.layout?.zIndex ?? 0) >= 30, 'elem_2 fixed top navbar MUST sit above <main> (>= 30)');

    const compiled = compileReact(spec);
    assert.ok(compiled.source.includes('data-canvas-frames="true"'), 'multi-phase canvasFrames container emitted');
    assert.ok(compiled.source.includes('data-canvas-frame="1"'), 'progress=1 canvas frame emitted');
    assert.ok(compiled.source.includes('disposeCanvasFrames'), 'scroll-reactive crossfade runtime emitted');
    console.log('  ✓ Test 4: Synthetic background canvas trace verified — elem_0 z-0 < elem_9 <main> z-10 < elem_2 nav z-30 + multi-phase canvasFrames');
  }

  // ── Test 5: Hilir Occlusion Contract & Perceptual Visual Diff Gate ──
  {
    const traceFixture: ProbeOutput = {
      metadata: {
        url: 'https://example.com/',
        slug: 'occlusion-test',
        title: 'occlusion-test',
        viewport: [800, 600],
        totalScrollHeight: 600,
        scrollSteps: [0, 1],
        denseScanCount: 0,
        keyframeCoverage: 1,
        sampledAt: new Date().toISOString(),
        elementCount: 3,
        rawDomNodeCount: 6,
        domTokensEstimate: 0,
        estimatedTokens: 0,
        renderingParadigm: 'webgl-canvas',
        dominantFontFamily: 'Arial',
        consentDismissed: null,
        userAgent: 'test',
      },
      legend: '',
      elements: [
        {
          id: 'elem_bg',
          tag: 'div',
          role: 'container',
          rect: [0, 0, 800, 600],
          style: { fs: 16, bg: '#3dcabe' },
          states: [{ s: 0, y: 0, v: 1, p: 1 }],
        },
        {
          id: 'elem_title',
          tag: 'h1',
          role: 'heading',
          text: 'CREATIVE DEVELOPER',
          rect: [120, 200, 340, 40],
          paint: { size: [340, 40], offset: [0, 0], transform: 'none', origin: '170px 20px' },
          style: { fs: 32, fw: 700, c: '#000000' },
          states: [{ s: 0, y: 200, v: 1 }],
        },
      ],
      screenshots: [],
    };
    const { spec } = buildSTDIR(traceFixture);

    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    // Case A: Broken z-index (fixed z-30 pointer-events:none canvas burying <main> z-0)
    await page.setContent(`
      <style>body { margin: 0; font-family: Arial, sans-serif; }</style>
      <div data-node="elem_bg" style="position:fixed;inset:0;z-index:30;pointer-events:none;background:#3dcabe"></div>
      <main style="position:relative;z-index:0">
        <h1 data-node="elem_title" style="position:absolute;left:120px;top:200px;margin:0;width:340px;height:40px;font-size:32px;line-height:40px;color:#000">CREATIVE DEVELOPER</h1>
      </main>
    `);
    const brokenOcc = await verifyForegroundOcclusion(page, traceFixture, '0.00');
    assert.equal(brokenOcc.status, 'fail', `expected broken z-30 pointer-events:none backdrop to FAIL occlusion check, got: ${JSON.stringify(brokenOcc)}`);
    const cyanShot = path.join(tmpDir, 'cyan_buried.png');
    await page.screenshot({ path: cyanShot });

    // Case B: Fixed z-index (fixed z-0 behind <main> z-10)
    await page.setContent(`
      <style>body { margin: 0; font-family: Arial, sans-serif; }</style>
      <div data-node="elem_bg" style="position:fixed;inset:0;z-index:0;pointer-events:none;background:#3dcabe"></div>
      <main style="position:relative;z-index:10">
        <h1 data-node="elem_title" style="position:absolute;left:120px;top:200px;margin:0;width:340px;height:40px;font-size:32px;line-height:40px;color:#000">CREATIVE DEVELOPER</h1>
      </main>
    `);
    const fixedChecks = await verifyLayout(page, spec, traceFixture);
    assert.ok(fixedChecks.every((c) => c.status === 'pass'), `expected fixed z-index layout & occlusion to PASS: ${JSON.stringify(fixedChecks)}`);
    const goodShot = path.join(tmpDir, 'good_hero.png');
    await page.screenshot({ path: goodShot });

    // Dark reference outro screenshot vs frozen cyan candidate screenshot → polarity inversion caught!
    await page.setContent(`
      <style>body { margin: 0; background: #050507; color: #ffffff; font-family: Arial, sans-serif; }</style>
      <div style="padding:220px 120px;font-size:42px">DARK OUTRO GODRAYS</div>
    `);
    const darkOutroShot = path.join(tmpDir, 'dark_outro_ref.png');
    await page.screenshot({ path: darkOutroShot });
    await page.close();

    const sameDiff = await comparePngPairInBrowser(browser, goodShot, goodShot, 0);
    assert.ok(sameDiff.combinedScore >= 0.99 && !sameDiff.polarityInverted, 'identical screenshots score >= 0.99');

    const invertedDiff = await comparePngPairInBrowser(browser, darkOutroShot, cyanShot, 1);
    assert.equal(invertedDiff.polarityInverted, true, 'frozen cyan screen vs dark outro triggers polarityInverted');
    assert.ok(invertedDiff.combinedScore < 0.55, `expected low score on inverted screen, got ${invertedDiff.combinedScore}`);
    console.log('  ✓ Test 5: Hilir verifyLayout + verifyForegroundOcclusion + visual-diff catch pointer-events:none canvas burial & polarity inversion');
  }

  // ── Test 6: SplitText Atomic Host, Ancestor z-index Propagation, oklab Spacing & Sticky/Fixed Pin Guard ──
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(`
      <style>
        body { margin: 0; font-family: Arial, sans-serif; }
        .word { display: inline-block; }
      </style>
      <div id="sticky-pane" style="position:sticky;top:0;width:1280px;height:800px;overflow:clip">
        <div id="z40-wrapper" style="position:absolute;inset:0;z-index:40;pointer-events:none">
          <section id="hero-stage" style="position:relative;width:1280px;height:800px">
            <h2 id="split-heading" style="text-align:right;font-size:48px">
              <div class="word">GLIMPSES</div>
              <div class="word">OF</div>
              <div class="word">WORK</div>
            </h2>
            <p id="scramble-el" data-scramble-text="CREATIVE TECHNOLOGIST" style="font-size:24px">FWBWETQIWREAKN</p>
          </section>
        </div>
        <div id="under-stage" style="position:absolute;inset:0;background:#171220;width:1280px;height:800px">
          <h3>SIGNATURE MOMENTS</h3>
        </div>
      </div>
    `);
    await page.evaluate(() => { (globalThis as any).__name = (fn: unknown) => fn; });
    await page.evaluate(installDomPruner);
    const pruned = await page.evaluate(() =>
      window.__PROBE__!.prune({
        maxElements: 20,
        minWidth: 1,
        minHeight: 1,
        maxTextLength: 0,
        viewport: { width: 1280, height: 800 },
      }),
    );
    const splitHeading = pruned.find((item) => item.tagName === 'h2');
    assert.ok(splitHeading, 'SplitText h2 host retained');
    assert.equal(splitHeading.text, 'GLIMPSES OF WORK', 'SplitText h2 keeps full sentence text');
    assert.ok(
      !pruned.some((item) => item.text === 'GLIMPSES' || item.text === 'WORK' || item.text === 'OF'),
      'SplitText .word fragments are coalesced into atomic host instead of fragmenting budget',
    );
    const scrambleNode = pruned.find((item) => item.tagName === 'p');
    assert.equal(scrambleNode?.text, 'CREATIVE TECHNOLOGIST', 'data-scramble-text overrides mid-scramble cipher text');
    const heroStage = pruned.find((item) => item.tagName === 'section');
    assert.equal(heroStage?.styles.zIndex, '40', 'un-retained div.z-40 wrapper propagates zIndex 40 to retained <section>');
    await page.close();

    const syntheticStickyTrace: ProbeOutput = {
      metadata: {
        url: 'https://synthetic.example/sticky-stage',
        slug: 'synthetic-sticky-stage',
        title: 'Synthetic Sticky Stage',
        viewport: [1440, 900],
        totalScrollHeight: 3600,
        scrollSteps: [0, 0.5, 1],
        denseScanCount: 3,
        keyframeCoverage: 1,
        sampledAt: new Date().toISOString(),
        elementCount: 4,
        rawDomNodeCount: 4,
        domTokensEstimate: 10,
        estimatedTokens: 10,
        renderingParadigm: 'dom',
        dominantFontFamily: 'Inter',
        consentDismissed: null,
        userAgent: 'test',
      },
      legend: '',
      elements: [
        {
          id: 'elem_0',
          tag: 'div',
          role: 'container',
          rect: [0, 0, 1440, 900],
          style: { pos: 'fixed', zi: -1 },
          states: [
            { s: 0, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 0.5, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 1, y: 0, o: 1, v: 1, p: 1, pv: 1 },
          ],
        },
        {
          id: 'elem_1',
          tag: 'main',
          role: 'container',
          rect: [0, 0, 1440, 3600],
          style: { pos: 'relative' },
          states: [
            { s: 0, y: 0, o: 1, v: 1 },
            { s: 0.5, y: -1350, o: 1, v: 1 },
            { s: 1, y: -2700, o: 1, v: 1 },
          ],
        },
        {
          id: 'elem_2',
          p: 'elem_1',
          tag: 'div',
          role: 'container',
          rect: [0, 0, 1440, 900],
          style: { pos: 'fixed', pe: 'none' },
          states: [
            { s: 0, y: 0, o: 1, v: 1, p: 1, pv: 1, bg: 'oklab(0.18 0.01 -0.02)' },
            { s: 0.5, y: 0, o: 1, v: 1, p: 1, pv: 1, bg: 'oklab(0.32 -0.02 0.04)' },
            { s: 1, y: 0, o: 1, v: 1, p: 1, pv: 1, bg: 'oklab(0.92 0.00 0.00)' },
          ],
        },
        {
          id: 'elem_3',
          p: 'elem_1',
          tag: 'section',
          role: 'container',
          rect: [0, 0, 1440, 900],
          style: { pos: 'sticky', zi: 40 },
          text: 'Sticky Hero Stage',
          states: [
            { s: 0, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 0.5, y: 0, o: 1, v: 1, p: 1, pv: 1 },
            { s: 1, y: 0, o: 0, v: 0, p: 1, pv: 1 },
          ],
        },
      ],
      screenshots: [],
    };
    const { spec: stickySpec } = buildSTDIR(syntheticStickyTrace);
    const elem0 = findNode(stickySpec.root, 'elem_0');
    const mainNode = findNode(stickySpec.root, 'elem_1');
    const backdropNode = findNode(stickySpec.root, 'elem_2');
    const heroNode = findNode(stickySpec.root, 'elem_3');

    assert.equal(elem0?.layout?.zIndex, 0, 'elem_0 (zi:-1 fixed texture) gets zIndex 0');
    assert.equal(mainNode?.layout?.zIndex, 10, '<main> gets zIndex 10 above elem_0');
    assert.equal(backdropNode?.layout?.zIndex, -1, 'fixed color backdrop inside <main> gets zIndex -1 behind sections');
    const tlBackdrop = stickySpec.kinetics.find((tl) => tl.id === 'tl_elem_2');
    const bgTrack = tlBackdrop?.tracks.find((t) => t.property === 'backgroundColor');
    assert.ok(
      bgTrack && bgTrack.pivots.every((p) => typeof p.value === 'string' && p.value.includes(' ')),
      'oklab(...) backgroundColor pivots preserve CSS Color 4 spaces',
    );
    assert.equal(heroNode?.layout?.zIndex, 40, 'Hero stage inside sticky pane gets zIndex 40');
    const tlHero = stickySpec.kinetics.find((tl) => tl.id === 'tl_elem_3');
    const opTrackHero = tlHero?.tracks.find((t) => t.property === 'opacity');
    assert.ok(opTrackHero && opTrackHero.pivots.some((p) => p.value === 0), 'Hero stage emits opacity->0 track on in-place stage hide');
    assert.equal(stickySpec.kinetics.filter((tl) => tl.pin).length, 0, 'sticky/fixed subtrees never receive duplicate GSAP pin spacers');
    console.log('  ✓ Test 6: SplitText atomic host, z-index wrapper propagation, oklab spacing, and sticky/fixed pin guard verified');
  }

  // ── Test 7: STAGE122 — verifyForegroundOcclusion ignores CSS-clipped hover text (clip-path) over z-index:-1 background canvas ──
  {
    const traceClip: ProbeOutput = {
      metadata: {
        slug: 'stage122-clip-occlusion',
        title: 'Clip-Path Hover Layer Test',
        url: 'http://127.0.0.1/clip-test',
        viewport: [800, 600],
        totalScrollHeight: 600,
        scrollSteps: [0],
        denseScanCount: 1,
        keyframeCoverage: 1,
        elementCount: 3,
        rawDomNodeCount: 3,
        domTokensEstimate: 50,
        estimatedTokens: 50,
        renderingParadigm: 'webgl-canvas',
        dominantFontFamily: 'Arial',
        consentDismissed: null,
        userAgent: 'test',
        sampledAt: new Date(0).toISOString(),
      },
      legend: '',
      elements: [
        {
          id: 'elem_canvas_bg',
          tag: 'canvas',
          d: 1,
          role: 'media',
          rect: [0, 0, 800, 600],
          style: { pos: 'fixed', zi: 0, pe: 'none' },
          states: [{ s: 0, y: 0, v: 1, p: 1 }],
        },
        {
          id: 'elem_rest_label',
          tag: 'span',
          d: 2,
          role: 'typography',
          text: 'Book a call',
          rect: [120, 220, 140, 24],
          paint: { size: [140, 24], offset: [0, 0], transform: 'none', origin: '70px 12px' },
          style: { fs: 18, fw: 600, c: '#ffffff' },
          states: [{ s: 0, y: 220, v: 1 }],
        },
        {
          id: 'elem_hover_label',
          tag: 'span',
          d: 3,
          role: 'typography',
          text: 'Book a call',
          rect: [120, 220, 140, 24],
          paint: { size: [140, 24], offset: [0, 0], transform: 'none', origin: '70px 12px' },
          style: { fs: 18, fw: 600, c: '#fe4701' },
          states: [{ s: 0, y: 220, v: 1 }],
        },
      ],
      screenshots: [],
    };
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(`
      <style>body { margin: 0; font-family: Arial, sans-serif; }</style>
      <div style="position:fixed;inset:0;z-index:50">
        <div data-node="elem_canvas_bg" style="position:fixed;inset:0;z-index:-1;background:#222222;pointer-events:none"></div>
        <main style="position:absolute;inset:0">
          <a style="position:absolute;left:60px;top:210px;width:220px;height:48px;background:#fe4701;display:block">
            <span data-node="elem_rest_label" style="position:absolute;left:60px;top:10px;width:140px;height:24px;color:#fff">Book a call</span>
            <span style="position:absolute;inset:2px;background:#fff;clip-path:inset(0 calc(100% - 44px) 0 0 round 22px)">
              <span data-node="elem_hover_label" style="position:absolute;left:58px;top:8px;width:140px;height:24px;color:#fe4701">Book a call</span>
            </span>
          </a>
        </main>
      </div>
    `);
    const clipOcc = await verifyForegroundOcclusion(page, traceClip, '0.00');
    assert.equal(clipOcc.status, 'pass', `clip-path hover label must NOT be falsely flagged as occluded by z-index:-1 canvas: ${JSON.stringify(clipOcc)}`);
    assert.ok(clipOcc.detail.includes('1 visible text node(s) unoccluded'), `rest label sampled & unoccluded, clipped hover label skipped: ${clipOcc.detail}`);
    await page.close();
    console.log('  ✓ Test 7: STAGE122 — verifyForegroundOcclusion ignores clip-path hover labels while keeping real occlusion failures strict');
  }
} finally {
  await browser.close();
  await fs.remove(tmpDir);
}

console.log('[hulu-hilir] All upstream-to-downstream regression tests passed successfully!\n');
