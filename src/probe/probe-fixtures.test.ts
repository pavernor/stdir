/**
 * STAGE117 — Probe-Output Contract Validator + Local Deterministic HTML Probe Fixtures
 *
 * Offline, zero-network, deterministic Playwright Chromium end-to-end suite
 * exercising the full upstream pipeline:
 *   Local HTTP HTML fixture -> runProbe() -> validateProbeTrace() -> buildSTDIR() -> invariants -> validateSTDIR()
 *
 * Covers the real-world failure classes uncovered in STAGE114–115 without
 * relying on live third-party websites or external CDNs:
 *   1. Pure unit tests for all 7 Probe-Output Contracts (P1–P7).
 *   2. Fixture 1 (Lenis / `html,body { height: 100% }`): window scroll-owner
 *      never stalls on body; settledGeometry advances cleanly across stops.
 *   3. Fixture 2 (Deep route `/story/melvaer-co` with `<base href="/">`,
 *      hidden full-viewport `<canvas>`, and fixed transformed pill):
 *      asset localization, hidden canvas integrity (I2), and anti-double-translate (I3).
 *   4. Fixture 3 (`-webkit-text-fill-color: transparent` bare vs gradient,
 *      negative-coordinate fixed cursor `[-38,-38]`, and wide multi-column link row).
 *   5. Fixture 4 (Native `position: sticky` stage + scroll-driven motion):
 *      zero lockedCompensationTracks, zero duplicateTextNodes, valid STDIR.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { createConfig, runProbe } from './extractor.js';
import { validateProbeTrace } from './trace-contract.js';
import { PageIntegrityError, assessPageIntegrity, describePageIntegrityFailure } from './page-integrity.js';
import { detectRenderingParadigm } from './consent-and-fonts.js';
import { PROBE_INIT_SCRIPT } from './init-script.js';
import type { CompactElement, PageIntegritySnapshot, ProbeOutput } from './types.js';
import { buildSTDIR } from '../dsl/build-stdir.js';
import type { STDIRNode } from '../dsl/types.js';

let passed = 0;
function pass(name: string): void {
  passed += 1;
  console.log(`  ok  ${name}`);
}

function findNode(root: STDIRNode, predicate: (node: STDIRNode) => boolean): STDIRNode | undefined {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return undefined;
}

function makeSyntheticTrace(
  elements: CompactElement[],
  metaOverrides: Partial<ProbeOutput['metadata']> = {},
  screenshots: ProbeOutput['screenshots'] = [],
): ProbeOutput {
  return {
    metadata: {
      url: 'https://example.test/page',
      slug: 'test',
      title: 'Test',
      viewport: [1440, 900],
      totalScrollHeight: 3600,
      scrollProgressMode: 'maxScroll',
      scrollSteps: [0, 0.5, 1],
      denseScanCount: 3,
      keyframeCoverage: 1,
      sampledAt: new Date(0).toISOString(),
      elementCount: elements.length,
      rawDomNodeCount: elements.length,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'sans-serif',
      consentDismissed: null,
      userAgent: 'test',
      ...metaOverrides,
    },
    legend: '',
    elements,
    screenshots,
  };
}

console.log('STAGE117 — Probe-Output Contract Validator & Deterministic Chromium Fixtures');

// ── Part 1: Pure unit tests for P1–P7 ────────────────────────────────────────
{
  const clean = makeSyntheticTrace(
    [
      { id: 'elem_0', tag: 'body', d: 0, role: 'container', rect: [0, 0, 1440, 3600], states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: -2700, v: 1 }] },
      { id: 'elem_1', p: 'elem_0', tag: 'h1', d: 1, role: 'heading', text: 'Hello', rect: [40, 80, 400, 60], states: [{ s: 0, y: 80, v: 1 }, { s: 1, y: -2620, v: 1 }] },
    ],
    {
      settledGeometry: [
        { progress: 0, scrollY: 0, boxes: {} },
        { progress: 0.5, scrollY: 1350, boxes: {} },
        { progress: 1, scrollY: 2700, boxes: {} },
      ],
      referenceFrames: [
        { progress: 0, source: 'settled-arm', offsetY: 0, stable: true, waitedMs: 100, lastStability: 1, threshold: 0.995 },
        { progress: 1, source: 'settled-arm', offsetY: 2700, stable: true, waitedMs: 100, lastStability: 1, threshold: 0.995 },
      ],
    },
    [
      { progress: 0, path: 'screenshots/step-0.png' },
      { progress: 1, path: 'screenshots/step-1.png' },
    ],
  );
  const res = validateProbeTrace(clean);
  assert.equal(res.valid, true, `clean trace must pass: ${JSON.stringify(res.errors)}`);
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 0);
  pass('P1–P7 clean synthetic trace passes with 0 errors and 0 warnings');
}

{
  // P1 + P2 violations: bad viewport, elementCount mismatch, duplicate ID, dangling parent, NaN rect
  const broken = makeSyntheticTrace(
    [
      { id: 'elem_0', tag: 'div', d: 0, role: 'container', rect: [0, 0, 1440, 900], states: [] },
      { id: 'elem_0', p: 'elem_missing', tag: 'div', d: 1, role: 'container', rect: [0, Number.NaN, -5, 10], states: [] },
    ],
    { viewport: [0, 900], elementCount: 99 },
  );
  const res = validateProbeTrace(broken);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === 'P1_CORE_METADATA' && e.detail.includes('viewport')));
  assert.ok(res.errors.some((e) => e.code === 'P1_CORE_METADATA' && e.detail.includes('elementCount')));
  assert.ok(res.errors.some((e) => e.code === 'P2_ELEMENT_GRAPH_INTEGRITY' && e.detail.includes('duplicate')));
  assert.ok(res.errors.some((e) => e.code === 'P2_ELEMENT_GRAPH_INTEGRITY' && e.detail.includes('dangling')));
  assert.ok(res.errors.some((e) => e.code === 'P2_ELEMENT_GRAPH_INTEGRITY' && e.detail.includes('invalid rect')));
  pass('P1 & P2 catch invalid viewport, elementCount mismatch, duplicate ID, dangling parent, and NaN/negative rect');
}

{
  // P3 + P4 + P5 violations: non-monotonic states, non-scrollable container driver, misaligned referenceFrames, stuck scrollY
  const broken = makeSyntheticTrace(
    [
      {
        id: 'elem_0',
        tag: 'body',
        d: 0,
        role: 'container',
        rect: [0, 0, 1440, 3600],
        states: [
          { s: 0.5, y: 0, v: 1 },
          { s: 0.25, y: 0, v: 1 },
        ],
      },
    ],
    {
      scrollDriver: {
        driver: 'container',
        selector: '#broken',
        method: 'wheel-verified',
        readyAfterMs: 0,
        lockedAttempts: 0,
        wheelMovedPx: { window: 300, container: 0 },
        windowMax: 2700,
      },
      settledGeometry: [
        { progress: 0, scrollY: 0, boxes: {} },
        { progress: 0.5, scrollY: 0, boxes: {} },
      ],
      referenceFrames: [
        { progress: 0, source: 'settled-arm', offsetY: 0, stable: true, waitedMs: 100, lastStability: 1, threshold: 0.995 },
      ],
    },
    [
      { progress: 0, path: 'screenshots/step-0.png' },
      { progress: 1, path: 'screenshots/step-1.png' },
    ],
  );
  const res = validateProbeTrace(broken);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === 'P3_SCROLL_STATE_MONOTONICITY'));
  assert.ok(res.errors.some((e) => e.code === 'P4_SCROLL_DRIVER_COHERENCE'));
  assert.ok(res.errors.some((e) => e.code === 'P5_SETTLED_REFERENCE_ALIGNMENT'));
  assert.ok(res.warnings.some((w) => w.code === 'P5_SETTLED_REFERENCE_ALIGNMENT' && w.detail.includes('scroll-owner stall')));
  pass('P3, P4 & P5 catch non-monotonic states, non-scrollable container driver, frame mismatch, and scroll-owner stall');
}

{
  // P6 + P7 warnings: bare relative media URL on deep route + bare text-fill transparent
  const warnTrace = makeSyntheticTrace(
    [
      {
        id: 'elem_img',
        tag: 'img',
        d: 1,
        role: 'media',
        rect: [0, 0, 400, 300],
        src: 'media/t/mco-02.jpg',
        states: [],
      },
      {
        id: 'elem_h',
        tag: 'h2',
        d: 1,
        role: 'heading',
        text: 'HUMAN THINKING',
        rect: [0, 320, 400, 60],
        style: { tfc: 'transparent', c: '#111111', fs: 48 },
        states: [],
      },
    ],
    { url: 'https://www.studioblunt.com/story/melvaer-co', totalScrollHeight: 900 },
  );
  const res = validateProbeTrace(warnTrace);
  assert.equal(res.valid, true, 'P6/P7 are diagnostic warnings, not hard errors');
  assert.ok(res.warnings.some((w) => w.code === 'P6_MEDIA_URL_HYGIENE' && w.elementId === 'elem_img'));
  assert.ok(res.warnings.some((w) => w.code === 'P7_UPSTREAM_SEMANTIC_GUARD' && w.elementId === 'elem_h'));
  pass('P6 & P7 flag deep-route bare relative media URL and bare text-fill:transparent heading');
}

// ── Part 1b: STAGE127 — aturan integritas (murni) + kontrak P8 ────────────────
{
  // Angka = insiden contentarchitecture.dev (2026-12-03): baseline sehat setelah load.
  const baseline = { href: 'https://www.contentarchitecture.dev/', title: 'Agent-Ready Sanity Kit', nodeCount: 4610, scrollRange: 20414 };
  const intact: PageIntegritySnapshot = {
    href: baseline.href,
    title: baseline.title,
    nodeCount: 5200,
    scrollRange: 20414,
    bodyTextHead: 'The stack agents don’t reinvent. GET ACCESS WATCH REEL',
    errorMarkers: [],
    pageErrors: [],
    unhandledRejections: 0,
  };
  const nextError: PageIntegritySnapshot = {
    href: baseline.href,
    title: '',
    nodeCount: 186,
    scrollRange: 0,
    bodyTextHead: 'This page couldn’t load Reload to try again, or go back. Reload Back',
    errorMarkers: ['#__next_error__'],
    pageErrors: ["TypeError: Cannot read properties of null (reading 'sibling') at it (chunk.js:1:81429)"],
    unhandledRejections: 0,
  };
  const assess = (current: PageIntegritySnapshot, extraRanges?: number[], earlyWindow = false) =>
    assessPageIntegrity(baseline, current, { viewportHeight: 900, extraRanges, earlyWindow });

  assert.equal(assess(intact).collapsed, false);
  assert.deepEqual(assess(intact).signals, []);
  assert.equal(assess(nextError).collapsed, true);
  assert.ok(assess(nextError).signals.includes('error-marker:#__next_error__'));
  // Tanpa penanda kerangka kerja: tiga sinyal saling menguatkan tetap menangkap.
  assert.equal(assess({ ...nextError, errorMarkers: [], pageErrors: [] }).collapsed, true, 'rentang + node + judul berubah');
  assert.equal(assess({ ...nextError, errorMarkers: [], pageErrors: [], title: baseline.title }).collapsed, true, 'rentang + node + teks error');
  // Error boundary BERSARANG (hanya sebagian halaman diganti): error + teks + salah satu penyusutan.
  assert.equal(assess({ ...intact, scrollRange: 5000, pageErrors: ['Error: x'], bodyTextHead: 'Something went wrong' }).collapsed, true);
  assert.equal(assess({ ...intact, nodeCount: 100, pageErrors: ['Error: x'], bodyTextHead: 'Something went wrong' }).collapsed, true);
  // Sinyal tunggal TIDAK fatal.
  assert.equal(assess({ ...intact, scrollRange: 0 }).collapsed, false, 'hanya rentang runtuh (mis. aplikasi kanvas)');
  assert.equal(assess({ ...intact, nodeCount: 100 }).collapsed, false, 'hanya DOM menyusut (mis. preloader dibongkar)');
  assert.equal(assess({ ...intact, title: '' }).collapsed, false, 'hanya judul berubah');
  assert.equal(assess({ ...intact, pageErrors: ['Error: noise'] }).collapsed, false, 'hanya uncaught error');
  assert.equal(assess({ ...intact, pageErrors: ['Error: noise'], bodyTextHead: 'something went wrong in our demo' }).collapsed, false, 'error + teks tanpa penyusutan');
  // Rentang hasil sweep ikut diadili; halaman yang memang tak menggulir tidak rentan.
  assert.equal(assess({ ...intact, nodeCount: 100, title: '' }, [0]).collapsed, true, 'rentang sweep runtuh + node + judul');
  assert.equal(assess(intact, [0]).collapsed, false, 'rentang sweep runtuh saja tidak cukup');
  assert.equal(assessPageIntegrity({ ...baseline, scrollRange: 0 }, { ...intact, scrollRange: 0 }, { viewportHeight: 900 }).collapsed, false);
  // Jendela load (acuan = dokumen yang baru di-parse; terukur: dengan script determinisme
  // lama error page sudah menggantikan dokumen SEBELUM baseline pasca-load dibaca).
  const shrink: PageIntegritySnapshot = {
    ...intact, scrollRange: 0, nodeCount: 100, title: 'Acme | App', bodyTextHead: 'Welcome to the app',
  };
  assert.equal(assess(shrink, undefined, true).collapsed, false, 'load: penyusutan + judul berubah tanpa bukti error (mis. preloader digantikan aplikasi)');
  assert.equal(assess({ ...shrink, pageErrors: ['Error: x'] }, undefined, true).collapsed, true, 'load: + error tak tertangkap');
  assert.equal(assess({ ...shrink, bodyTextHead: 'Something went wrong' }, undefined, true).collapsed, true, 'load: + teks error');
  assert.equal(assess(shrink).collapsed, true, 'fase sesudahnya (baseline sehat pasca-load): judul berubah cukup');
  // Dokumen berpindah URL (antar-alamat → aplikasi, rute SPA): bukan keruntuhan; penanda tetap berlaku.
  const elsewhere: PageIntegritySnapshot = { ...nextError, errorMarkers: [], href: 'https://www.contentarchitecture.dev/app/' };
  assert.equal(assess(elsewhere).collapsed, false, 'URL berubah → aturan umum tidak dipakai');
  assert.ok(assess(elsewhere).signals.some((s) => s.startsWith('document navigated ')));
  assert.equal(assess({ ...elsewhere, errorMarkers: ['#__next_error__'] }).collapsed, true, 'penanda berlaku walau URL berubah');
  const message = describePageIntegrityFailure('pre-sweep', assess(nextError), nextError);
  assert.match(message, /saat pre-sweep/);
  assert.match(message, /error-marker:#__next_error__/);
  assert.match(message, /scroll-range 20414→0px/);
  assert.match(message, /Cannot read properties of null/);
  pass('assessPageIntegrity: error page Next.js (penanda / tiga sinyal / boundary bersarang) tertangkap; sinyal tunggal, jendela load tanpa bukti error, dan URL berubah tidak fatal');
}

{
  const body: CompactElement[] = [
    { id: 'elem_0', tag: 'body', d: 0, role: 'container', rect: [0, 0, 1440, 3600], states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: -2700, v: 1 }] },
  ];
  const shots: ProbeOutput['screenshots'] = [{ progress: 0, path: 'screenshots/step-0.png' }];
  const report: NonNullable<ProbeOutput['metadata']['pageIntegrity']> = {
    baseline: { href: 'https://example.test/page', title: 'Test', nodeCount: 4000, scrollRange: 2700 },
    checkpoints: [],
    pageErrors: [],
    unhandledRejections: 0,
    collapsed: false,
  };
  const p8w = (trace: ProbeOutput) => validateProbeTrace(trace).warnings.filter((w) => w.code === 'P8_PAGE_INTEGRITY');
  const p8e = (trace: ProbeOutput) => validateProbeTrace(trace).errors.filter((e) => e.code === 'P8_PAGE_INTEGRITY');

  assert.equal(p8w(makeSyntheticTrace(body, {}, shots)).length, 0, 'trace bersih: tanpa peringatan P8');
  const flagged = makeSyntheticTrace(body, { pageIntegrity: { ...report, collapsed: true, collapseReason: 'x' } }, shots);
  assert.equal(p8e(flagged).length, 1, 'kolaps tercatat = error kontrak');
  assert.equal(validateProbeTrace(flagged).valid, false);
  const noisy = makeSyntheticTrace(body, { pageIntegrity: { ...report, pageErrors: ['Error: noise'] } }, shots);
  assert.ok(p8w(noisy).some((w) => w.detail.includes('1 uncaught page error')));
  assert.equal(validateProbeTrace(noisy).valid, true, 'error jinak = peringatan');
  const collapsedFrame = makeSyntheticTrace(
    body,
    {
      referenceFrames: [
        {
          progress: 0, source: 'settled-arm', offsetY: 0, stable: false, settleClass: 'unstable',
          documentCollapsed: { expected: 2700, actual: 0, reason: 'scroll-range' },
          waitedMs: 10, lastStability: 1, threshold: 0.995,
        },
      ],
    },
    shots,
  );
  assert.ok(p8w(collapsedFrame).some((w) => w.detail.includes('reference frame 0') && w.detail.includes('2700 → 0')));
  assert.equal(validateProbeTrace(collapsedFrame).valid, true, 'frame lengan runtuh = vacuous + peringatan (keputusan STAGE126 tetap)');
  // Trace pra-STAGE127 tanpa bukti integritas: kalibrasi 20414px, tinggi akhir 900px.
  const legacy = makeSyntheticTrace(
    body,
    {
      totalScrollHeight: 900,
      scrollDriver: { driver: 'window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0, wheelMovedPx: { window: 238, container: 0 }, windowMax: 20414 },
    },
    shots,
  );
  assert.ok(p8w(legacy).some((w) => w.detail.includes('scroll range collapsed since calibration')));
  pass('P8_PAGE_INTEGRITY: kolaps = error; error jinak / frame lengan runtuh / kontradiksi trace lama = peringatan');
}

// ── Part 2: Local Deterministic Chromium End-to-End Probe Fixtures ───────────
const SVG_CARD = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#1e3a5f"/><circle cx="160" cy="100" r="64" fill="#f59e0b"/></svg>`;

const FIXTURE_LENIS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Lenis Body 100vh</title>
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: #ffffff; color: #111111; font-family: sans-serif; }
    header { position: fixed; top: 0; left: 0; width: 100%; height: 64px; background: #111111; color: #ffffff; display: flex; align-items: center; padding: 0 32px; z-index: 20; box-sizing: border-box; }
    main { padding-top: 80px; }
    section { height: 900px; padding: 48px; box-sizing: border-box; border-bottom: 1px solid #e5e7eb; }
    .hero-title { font-size: 64px; font-weight: 700; margin: 0 0 24px 0; }
    .card { width: 420px; height: 220px; background: #2563eb; color: #ffffff; padding: 24px; border-radius: 12px; will-change: transform; }
  </style>
</head>
<body>
  <header>FIXED NAV</header>
  <main>
    <section>
      <h1 class="hero-title">Lenis Body 100% Fixture</h1>
      <p>Ensures window scroll owner advances even when html/body declare height: 100%.</p>
    </section>
    <section>
      <div id="parallax-card" class="card">Parallax Card Section 2</div>
    </section>
    <section>
      <h2>Section 3 Heading</h2>
      <p>Deep scroll anchor content.</p>
    </section>
    <section>
      <h2>Footer Section 4</h2>
      <p>Bottom of document.</p>
    </section>
  </main>
  <script>
    window.addEventListener('scroll', () => {
      const card = document.getElementById('parallax-card');
      if (card) card.style.transform = 'translate3d(0px, ' + Math.round(window.scrollY * -0.05) + 'px, 0px)';
    }, { passive: true });
  </script>
</body>
</html>`;

const FIXTURE_DEEP_ROUTE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <base href="/" />
  <title>Fixture Deep Route Base Href</title>
  <style>
    :root { --brand-primary: #e11d48; --brand-ink: #0f172a; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #f8fafc; color: #0f172a; font-family: sans-serif; }
    .stage { position: relative; width: 1440px; height: 900px; }
    canvas#bg-hidden { position: fixed; top: 0; left: 0; width: 1440px; height: 900px; visibility: hidden; pointer-events: none; z-index: 1; }
    .pill { position: fixed; top: 0; left: 0; transform: translate3d(4px, 20px, 0); width: 96px; height: 40px; background: #0f172a; color: #ffffff; display: flex; align-items: center; justify-content: center; border-radius: 20px; z-index: 30; }
    .story-card { position: absolute; top: 140px; left: 120px; width: 640px; padding: 32px; background: #ffffff; border: 1px solid #cbd5e1; z-index: 10; }
    .story-card img { display: block; width: 320px; height: 200px; }
    .brand-mark { display: block; width: 48px; height: 48px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <canvas id="bg-hidden" width="1440" height="900"></canvas>
  <div class="pill">CLOSE</div>
  <main class="stage">
    <article class="story-card">
      <svg class="brand-mark" viewBox="0 0 48 48" width="48" height="48" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id="g1"><stop offset="0%" stop-color="var(--brand-primary)" /><stop offset="100%" stop-color="var(--brand-ink)" /></radialGradient>
        </defs>
        <circle cx="24" cy="24" r="20" fill="var(--brand-primary)" stroke="var(--brand-ink)" stroke-width="2" />
      </svg>
      <h1>Deep Route Story</h1>
      <img src="media/card.svg" alt="Story Card" />
    </article>
  </main>
</body>
</html>`;

const FIXTURE_TYPO_CURSOR_COLS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Transparent Text Negative Cursor Columns</title>
  <style>
    html, body { margin: 0; padding: 0; background: #ffffff; color: #111111; font-family: sans-serif; }
    .cursor { position: fixed; top: -38px; left: -38px; width: 32px; height: 32px; border-radius: 50%; background: #111111; pointer-events: none; z-index: 99; }
    .wrap { width: 1200px; margin: 0 auto; padding: 80px 0 240px; }
    h1.bare-tfc { font-size: 56px; color: #111111; -webkit-text-fill-color: transparent; margin: 0 0 32px; }
    h2.grad-tfc { font-size: 56px; background-image: linear-gradient(90deg, #2563eb, #9333ea); -webkit-background-clip: text; -webkit-text-fill-color: transparent; margin: 0 0 48px; }
    .col-row { display: flex; justify-content: space-between; width: 1000px; font-size: 18px; padding: 24px 0; border-top: 1px solid #d1d5db; }
    .col-row a { color: #111111; text-decoration: none; width: 200px; display: block; }
    .spacer { height: 1400px; }
  </style>
</head>
<body>
  <div class="cursor" aria-hidden="true"></div>
  <main class="wrap">
    <h1 class="bare-tfc">HUMAN THINKING</h1>
    <h2 class="grad-tfc">GRADIENT TITLE</h2>
    <div class="col-row">
      <a href="#a">Column Alpha</a>
      <a href="#b">Column Beta</a>
      <a href="#c">Column Gamma</a>
    </div>
    <div class="spacer"></div>
  </main>
</body>
</html>`;

const FIXTURE_STICKY_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Sticky Track</title>
  <style>
    html, body { margin: 0; padding: 0; background: #ffffff; color: #111111; font-family: sans-serif; }
    .intro { height: 700px; padding: 48px; box-sizing: border-box; background: #f1f5f9; }
    .sticky-track { position: relative; height: 2200px; background: #ffffff; padding: 40px; box-sizing: border-box; }
    .sticky-box { position: sticky; top: 40px; width: 640px; height: 320px; background: #0f172a; color: #ffffff; padding: 32px; box-sizing: border-box; }
    .outro { height: 700px; padding: 48px; box-sizing: border-box; background: #e2e8f0; }
  </style>
</head>
<body>
  <section class="intro"><h1>Sticky Intro</h1></section>
  <section class="sticky-track">
    <div class="sticky-box"><h2>Sticky Feature Stage</h2><p>Remains pinned inside track.</p></div>
  </section>
  <section class="outro"><h2>Sticky Outro</h2></section>
</body>
</html>`;

// STAGE126: mesin keadaan scroll ala pinned hero ber-smoothing (switchblade) —
// mengikuti scroll selama perpindahan per event kecil (x=636 di bawah 3000px,
// x=290 di atas), tetapi LOMPATAN BESAR ke atas (teleport > 500px dalam satu
// event scroll) membuatnya berhenti mengikuti: keadaan tertinggal di fase basi
// sampai halaman dimuat ulang. Pre-sweep lama melompat 1.0 → 0, sehingga rect
// prune mengukur hero di x=636 padahal muatan segar (lengan referensi) x=290.
const FIXTURE_ARRIVAL_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Arrival Protocol</title>
  <style>
    html, body { margin: 0; padding: 0; background: #ffffff; color: #111111; font-family: sans-serif; }
    body { height: 6000px; }
    #hero { position: fixed; left: 290px; top: 60px; width: 400px; height: 220px; background: #1d4ed8; color: #ffffff; }
    #card { position: absolute; left: 120px; top: 2500px; width: 320px; height: 160px; background: #dbeafe; }
  </style>
</head>
<body>
  <div id="hero">HERO</div>
  <div id="card">CARD</div>
  <script>
    let last = window.scrollY;
    let stuck = false;
    const apply = () => { document.getElementById('hero').style.left = (window.scrollY > 3000 ? 636 : 290) + 'px'; };
    window.addEventListener('scroll', () => {
      const delta = window.scrollY - last;
      last = window.scrollY;
      if (delta < -500) stuck = true;
      if (stuck) return;
      apply();
    }, { passive: true });
    apply();
  </script>
</body>
</html>`;

// STAGE126: dokumen RUNTUH setelah scroll (halaman error SPA mengganti isi —
// "This page couldn't load"). Lengan referensi lama memotretnya sebagai frame
// "stabil" (halaman error memang diam) → stop visual diadili terhadap halaman
// error (terukur switchblade @0.75).
const FIXTURE_COLLAPSE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Collapse</title>
  <style>
    html, body { margin: 0; padding: 0; background: #ffffff; color: #111111; font-family: sans-serif; }
    /* Tinggi dokumen berasal dari section (4 × 1500px) — setelah isi diganti halaman
       error, dokumen menyusut ke 100vh seperti halaman error SPA sungguhan. */
    section { height: 1500px; padding: 48px; box-sizing: border-box; border-bottom: 1px solid #e5e7eb; }
    .error { height: 100vh; display: grid; place-items: center; font-size: 24px; }
  </style>
</head>
<body>
  <section><h1>Collapse Fixture Top</h1></section>
  <section><h2>Second</h2></section>
  <section><h2>Third</h2></section>
  <section><h2>Fourth</h2></section>
  <script>
    let collapsed = false;
    window.addEventListener('scroll', () => {
      if (collapsed || window.scrollY < 2500) return;
      collapsed = true;
      document.body.innerHTML = "<div class='error'>This page couldn't load</div>";
    }, { passive: true });
  </script>
</body>
</html>`;

// STAGE127: halaman error SISI KLIEN — HTTP 200, error boundary SPA mengganti seluruh
// dokumen saat digulir (meniru insiden contentarchitecture.dev). Dua varian:
//   `/spa-error`        — ui error bawaan Next.js (<html id="__next_error__">, tanpa <title>)
//   `/spa-error-plain`  — tanpa penanda kerangka kerja; judul diganti, DOM menyusut >70%
// Dua-duanya menjawab 200: penjaga HTTP tidak menyala, jadi integrity yang menjaga.
const SPA_ERROR_SECTIONS = `
  <section><h1>SPA Error Fixture Top</h1></section>
  <section><h2>Second</h2></section>
  <section><h2>Third</h2></section>
  <section><h2>Fourth</h2></section>`;
const SPA_ERROR_STYLE = `<style>
    html, body { margin: 0; padding: 0; font-family: sans-serif; }
    section { height: 1500px; padding: 48px; box-sizing: border-box; border-bottom: 1px solid #e5e7eb; }
    .error { height: 100vh; display: grid; place-items: center; font-size: 24px; }
  </style>`;
const FIXTURE_SPA_ERROR_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture SPA Error</title>
  ${SPA_ERROR_STYLE}
</head>
<body>
  ${SPA_ERROR_SECTIONS}
  <script>
    let collapsed = false;
    window.addEventListener('scroll', () => {
      if (collapsed || window.scrollY < 600) return;
      collapsed = true;
      document.title = '';
      document.documentElement.id = '__next_error__';
      document.body.innerHTML = "<main class='error'><h1>This page couldn’t load</h1><button>Reload</button></main>";
    }, { passive: true });
  </script>
</body>
</html>`;
const FIXTURE_SPA_ERROR_PLAIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture SPA Error Plain</title>
  ${SPA_ERROR_STYLE}
</head>
<body>
  ${SPA_ERROR_SECTIONS}
  <script>
    // 200 node pengisi: penyusutan DOM terukur (baseline >= 50 node).
    const fill = document.createElement('div');
    for (let i = 0; i < 200; i += 1) {
      const p = document.createElement('p');
      p.className = 'fill';
      p.textContent = 'filler ' + i;
      fill.appendChild(p);
    }
    document.body.appendChild(fill);
    let collapsed = false;
    window.addEventListener('scroll', () => {
      if (collapsed || window.scrollY < 600) return;
      collapsed = true;
      document.title = 'Error — Fixture';
      document.body.innerHTML = "<main class='error'><h1>Terjadi kesalahan</h1></main>";
    }, { passive: true });
  </script>
</body>
</html>`;

// STAGE127: runtuh SEBELUM warmup selesai — 100 ms setelah `load`, tanpa penanda kerangka
// kerja dan tanpa error yang dilaporkan ke window (pola handler default kerangka kerja
// non-React). Terukur di situs asli dengan script determinisme lama: baseline pasca-load
// SUDAH error page (186 node, rentang 0) — hanya bacaan awal di domcontentloaded yang
// dapat mendeteksinya.
const FIXTURE_EARLY_ERROR_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Early Error</title>
  ${SPA_ERROR_STYLE}
</head>
<body>
  ${SPA_ERROR_SECTIONS}
  <script>
    const fill = document.createElement('div');
    for (let i = 0; i < 200; i += 1) {
      const p = document.createElement('p');
      p.textContent = 'filler ' + i;
      fill.appendChild(p);
    }
    document.body.appendChild(fill);
    window.addEventListener('load', () => {
      setTimeout(() => {
        document.title = 'Error — Fixture';
        document.body.innerHTML = "<main class='error'><h1>Something went wrong</h1></main>";
      }, 100);
    });
  </script>
</body>
</html>`;

// STAGE127: error tak tertangkap yang JINAK — handler scroll melempar sekali, dokumen
// tetap utuh. Error saja (tanpa sinyal runtuh) tidak boleh menjadi kegagalan fatal.
const FIXTURE_BENIGN_ERROR_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Benign Error</title>
  <style>
    html, body { margin: 0; padding: 0; font-family: sans-serif; }
    section { height: 1500px; padding: 48px; box-sizing: border-box; border-bottom: 1px solid #e5e7eb; }
  </style>
</head>
<body>
  ${SPA_ERROR_SECTIONS}
  <script>
    let thrown = false;
    window.addEventListener('scroll', () => {
      if (thrown) return;
      thrown = true;
      throw new Error('benign scroll-handler noise');
    }, { passive: true });
  </script>
</body>
</html>`;

// STAGE127: runtuh HANYA di lengan. Halaman pertama di konteks (halaman utama probe)
// mengklaim slot di localStorage; halaman yang dimuat belakangan (lengan referensi,
// storage sama) runtuh saat digulir >= 2500px — dua kali, termasuk percobaan ulang.
const FIXTURE_COLLAPSE_ARM_ONLY_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Fixture Collapse Arm</title>
  <style>
    html, body { margin: 0; padding: 0; font-family: sans-serif; }
    section { height: 1500px; padding: 48px; box-sizing: border-box; border-bottom: 1px solid #e5e7eb; }
    .error { height: 100vh; display: grid; place-items: center; font-size: 24px; }
  </style>
</head>
<body>
  <section><h1>Collapse Arm Fixture Top</h1></section>
  <section><h2>Second</h2></section>
  <section><h2>Third</h2></section>
  <section><h2>Fourth</h2></section>
  <script>
    let main = false;
    try {
      main = !localStorage.getItem('stdir-claim');
      if (main) localStorage.setItem('stdir-claim', '1');
    } catch (e) { /* storage tak tersedia: semua halaman runtuh */ }
    let collapsed = false;
    window.addEventListener('scroll', () => {
      if (main || collapsed || window.scrollY < 2500) return;
      collapsed = true;
      document.body.innerHTML = "<div class='error'>This page couldn't load</div>";
    }, { passive: true });
  </script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  if (pathname === '/lenis') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_LENIS_HTML);
  } else if (pathname === '/story/melvaer-co') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_DEEP_ROUTE_HTML);
  } else if (pathname === '/media/card.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    res.end(SVG_CARD);
  } else if (pathname === '/typo-cursor-cols') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_TYPO_CURSOR_COLS_HTML);
  } else if (pathname === '/sticky') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_STICKY_HTML);
  } else if (pathname === '/arrival') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_ARRIVAL_HTML);
  } else if (pathname === '/collapse') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_COLLAPSE_HTML);
  } else if (pathname === '/spa-error') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_SPA_ERROR_HTML);
  } else if (pathname === '/spa-error-plain') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_SPA_ERROR_PLAIN_HTML);
  } else if (pathname === '/early-error') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_EARLY_ERROR_HTML);
  } else if (pathname === '/benign-error') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_BENIGN_ERROR_HTML);
  } else if (pathname === '/collapse-arm-only') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_COLLAPSE_ARM_ONLY_HTML);
  } else {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const addr = server.address();
assert.ok(addr && typeof addr === 'object');
const baseUrl = `http://127.0.0.1:${addr.port}`;
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-probe-fixtures-'));

try {
  const fastProbeOpts = (url: string, name: string, captureScreenshots = false) =>
    createConfig({
      url,
      outDir: path.join(tmpRoot, name),
      steps: [0, 0.5, 1],
      viewport: { width: 1440, height: 900 },
      settleMs: 80,
      warmupMs: 120,
      denseSettleMs: 10,
      denseStepPx: 100,
      mediaTimeoutMs: 1500,
      captureScreenshots,
      dismissCookies: false,
    });

  // Fixture 1: Lenis / height: 100% body scroll-owner + settledGeometry
  {
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/lenis`, 'lenis', true));
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `lenis contract errors: ${JSON.stringify(probed.contract.errors)}`);
    assert.ok(probed.metadata.totalScrollHeight >= 3000, `expected scrollable height >= 3000, got ${probed.metadata.totalScrollHeight}`);
    assert.equal(
      probed.contract.warnings.filter((w) => w.code === 'P5_SETTLED_REFERENCE_ALIGNMENT').length,
      0,
      `scroll-owner must not stall on body height:100%: ${JSON.stringify(probed.contract.warnings)}`,
    );
    const settled = probed.metadata.settledGeometry ?? [];
    assert.ok(settled.some((sg) => sg.progress >= 0.5 && sg.scrollY > 500), 'settledGeometry must advance scrollY > 500 at s >= 0.5');

    const { spec, report } = buildSTDIR(probed, { slugDir: probed.outDir });
    assert.equal(report.validation.valid, true, `lenis STDIR invalid: ${JSON.stringify(report.validation.errors)}`);
    assert.equal(report.invariants?.warnings.length, 0);
    assert.equal(report.invariants?.lockedCompensationTracks.length, 0);
    assert.ok(spec.root.children.length > 0);
    pass('Fixture 1 (Lenis body height:100%): window scroll-owner advances cleanly, 0 contract errors, valid STDIR');
  }

  // Fixture 2: True non-scrollable 100vh SPA on deep route <base href="/"> +
  // hidden canvas (STAGE119: hid=1 on 3-sample 100vh + skipped in canvas snapshot) +
  // inline SVG CSS custom properties (`var(--brand-primary)`) + fixed transformed pill
  {
    const t0 = Date.now();
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/story/melvaer-co`, 'deep-route'));
    const elapsedMs = Date.now() - t0;
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `deep-route contract errors: ${JSON.stringify(probed.contract.errors)}`);

    // STAGE119: CSS custom properties inside inline <svg> must be resolved to concrete colors.
    const svgEl = probed.elements.find((e) => e.tag === 'svg');
    assert.ok(svgEl?.svg, 'inline SVG logo must be retained');
    assert.ok(!svgEl.svg.includes('var(--'), `inline SVG must not leak unresolved CSS vars: ${svgEl.svg}`);
    assert.ok(svgEl.svg.includes('rgb(225, 29, 72)') || svgEl.svg.includes('#e11d48'), `expected resolved --brand-primary in SVG: ${svgEl.svg}`);

    // STAGE119: hidden <canvas> on true 100vh non-scrollable page must get hid=1
    // and must NOT burn snapshotDynamicMedia capturing bogus canvasFrames.
    const hiddenCanvasEl = probed.elements.find((e) => e.tag === 'canvas');
    assert.ok(hiddenCanvasEl, 'hidden canvas retained in trace');
    assert.equal(hiddenCanvasEl.hid, 1, 'hidden canvas on 100vh non-scrollable SPA must receive hid=1');
    assert.equal(hiddenCanvasEl.canvasFrames, undefined, 'hidden canvas must not capture multi-phase canvasFrames');

    const { spec, report } = buildSTDIR(probed, { slugDir: probed.outDir });
    assert.equal(report.validation.valid, true, `deep-route STDIR invalid: ${JSON.stringify(report.validation.errors)}`);
    assert.equal(
      report.invariants?.warnings.filter((w) => w.code === 'I5_RELATIVE_MEDIA_URL').length,
      0,
      `deep-route media must localize cleanly without bare relative URL: ${JSON.stringify(report.invariants?.warnings)}`,
    );
    const imgNode = findNode(spec.root, (n) => n.tag === 'img');
    assert.ok(imgNode?.visual?.src?.startsWith('/assets/media/'), `expected localized /assets/media/ src, got ${imgNode?.visual?.src}`);

    const canvasNode = findNode(spec.root, (n) => n.tag === 'canvas');
    assert.ok(canvasNode, 'canvas node present in STDIR');
    assert.equal(canvasNode.visual?.visibility, 'hidden', 'hidden canvas must stay visibility:hidden (I2)');

    const pillNode = findNode(spec.root, (n) => (n.content ?? '').includes('CLOSE'));
    assert.ok(pillNode, 'fixed CLOSE pill must be retained');
    if (pillNode.layout?.position === 'fixed' && pillNode.visual?.transform) {
      assert.ok(
        pillNode.layout.inset?.includes('top-[0px]') && pillNode.layout.inset?.includes('left-[0px]'),
        `fixed transformed pill must subtract (4,20) to pre-transform inset (0,0), got ${pillNode.layout.inset}`,
      );
    }
    pass(`Fixture 2 (100vh SPA <base href="/"> + hidden canvas [${elapsedMs}ms] + SVG var() + fixed pill): all contracts hold end-to-end`);
  }

  // Fixture 3: bare text-fill:transparent vs gradient, negative fixed cursor, wide column links
  {
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/typo-cursor-cols`, 'typo-cursor-cols'));
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `typo-cursor-cols contract errors: ${JSON.stringify(probed.contract.errors)}`);
    // P7 upstream guard should notice bare tfc:transparent in the raw probe trace
    assert.ok(
      probed.contract.warnings.some((w) => w.code === 'P7_UPSTREAM_SEMANTIC_GUARD'),
      'P7 should warn on bare -webkit-text-fill-color:transparent heading in raw trace',
    );

    const { spec, report } = buildSTDIR(probed, { slugDir: probed.outDir });
    assert.equal(report.validation.valid, true);
    const bareH = findNode(spec.root, (n) => (n.content ?? '').includes('HUMAN THINKING'));
    const gradH = findNode(spec.root, (n) => (n.content ?? '').includes('GRADIENT TITLE'));
    assert.ok(bareH, 'bare transparent heading retained');
    assert.equal(bareH.visual?.textFill, undefined, 'bare textFill:transparent must be stripped (I1)');
    assert.ok(gradH, 'gradient heading retained');
    assert.equal(gradH.visual?.textFill, 'transparent', 'gradient heading preserves textFill:transparent');

    const colRow = findNode(spec.root, (n) => n.children.some((c) => (c.content ?? '').includes('Column Alpha')));
    assert.ok(colRow, 'multi-column row retained');
    assert.equal(colRow.contentSegments, undefined, 'wide multi-column link row must not collapse into inline contentSegments');

    // Negative-coordinate fixed cursor must retain negative coordinates if pruned in
    const negCursor = probed.elements.find((e) => e.style?.pos === 'fixed' && e.rect[1] < -10);
    assert.ok(negCursor, 'dom-pruner must retain negative-coordinate fixed element (-38, -38)');
    const negNode = findNode(spec.root, (n) => n.id === negCursor.id);
    if (negNode?.layout?.position === 'fixed') {
      assert.ok(negNode.layout.inset?.includes('top-[-38px]'), `expected top-[-38px], got ${negNode.layout.inset}`);
    }
    pass('Fixture 3 (bare/gradient tfc, negative fixed cursor, multi-col row): upstream + DSL contracts hold end-to-end');
  }

  // Fixture 4: Native sticky track
  {
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/sticky`, 'sticky'));
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `sticky contract errors: ${JSON.stringify(probed.contract.errors)}`);
    const { report } = buildSTDIR(probed, { slugDir: probed.outDir });
    assert.equal(report.validation.valid, true);
    assert.equal(report.invariants?.lockedCompensationTracks.length, 0);
    assert.equal(report.invariants?.duplicateTextNodes.length, 0);
    pass('Fixture 4 (sticky stage track): 0 contract errors, 0 lockedCompensationTracks, 0 duplicateTextNodes');
  }

  // Fixture 5 (STAGE126): protokol kedatangan — mesin keadaan scroll yang berhenti
  // mengikuti setelah lompatan besar ke atas. Dengan protokol aktif, rect prune
  // hero = keadaan s=0 yang benar (290) dan paritas lengan 0 selisih; dengan
  // STDIR_GLIDE_ARRIVAL=0 (perilaku lama) hero tertinggal di 636 — bukti test ini
  // membedakan, bukan lulus tanpa syarat.
  {
    // captureScreenshots = true → lengan referensi dijalankan (paritas lengan diukur di sana).
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/arrival`, 'arrival', true));
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `arrival contract errors: ${JSON.stringify(probed.contract.errors)}`);
    const hero = probed.elements.find((e) => (e.text ?? '').includes('HERO'));
    assert.ok(hero, 'hero lolos prune');
    assert.equal(Math.round(hero.rect[0]!), 290, `rect prune hero harus keadaan s=0 yang benar (290), bukan fase basi pasca-lompatan (got ${JSON.stringify(hero.rect)})`);
    const parity = probed.metadata.armParity;
    assert.ok(parity, 'trace membawa bukti armParity (STAGE126)');
    assert.ok(parity.compared >= 2 && parity.unmatched === 0, `hero dan kartu berpasangan dengan lengan referensi (got compared=${parity.compared}, unmatched=${parity.unmatched})`);
    assert.equal(parity.differ, 0, `paritas lengan s=0 harus 0 selisih: ${JSON.stringify(parity.top)}`);
    const settledZero = (probed.metadata.settledGeometry ?? []).find((sample) => sample.progress === 0);
    const heroSettled = settledZero?.boxes[hero.id];
    assert.ok(heroSettled, 'geometri settle s=0 membawa kotak hero');
    assert.equal(Math.round(heroSettled.rendered[0]!), 290, `geometri settle s=0 hero juga 290 (got ${JSON.stringify(heroSettled.rendered)})`);

    process.env.STDIR_GLIDE_ARRIVAL = '0';
    try {
      const legacy = await runProbe(fastProbeOpts(`${baseUrl}/arrival`, 'arrival-legacy', true));
      const legacyHero = legacy.elements.find((e) => (e.text ?? '').includes('HERO'));
      assert.ok(legacyHero, 'hero lolos prune (mode lama)');
      assert.equal(Math.round(legacyHero.rect[0]!), 636, `tanpa protokol kedatangan hero tertinggal di fase basi 636 (got ${JSON.stringify(legacyHero.rect)})`);
      assert.ok(legacy.metadata.armParity && legacy.metadata.armParity.differ >= 1, 'paritas lengan mendeteksi dunia basi (≥1 elemen berselisih)');
    } finally {
      delete process.env.STDIR_GLIDE_ARRIVAL;
    }
    pass('Fixture 5 (arrival protocol): rect prune + geometri settle s=0 hero = 290, arm-parity 0 selisih; mode lama = 636 dan terdeteksi');
  }

  // Fixture 6 (STAGE126): penjaga dokumen runtuh di lengan referensi — frame stop
  // yang halamannya runtuh = tidak stabil (stop visual jadi vacuous), tanpa kotak
  // expandedLayout, dan dicoba ulang sekali pada muatan segar.
  {
    const { chromium } = await import('playwright');
    const { captureSettledFrames } = await import('./settled-frames.js');
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const shotsDir = path.join(tmpRoot, 'collapse-shots');
    await fs.ensureDir(shotsDir);
    try {
      const { frames, boxSamples } = await captureSettledFrames(context, {
        url: `${baseUrl}/collapse`,
        steps: [0, 0.5],
        driver: null,
        screenshotsDirAbs: shotsDir,
        timeoutMs: 15000,
        expect: { title: 'Fixture Collapse', scrollRange: 5100 },
        boxSampling: true,
        pruneOptions: { maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 }, preserveSelectors: [] },
        stabilityDeadlineMs: 2500,
        parallel: 1,
        similarity: async () => 1,
      });
      const zero = frames.find((frame) => frame.progress === 0);
      const half = frames.find((frame) => frame.progress === 0.5);
      assert.ok(zero && half, 'kedua stop menghasilkan frame');
      assert.equal(zero.documentCollapsed, undefined, 'stop 0 tidak runtuh');
      assert.equal(zero.stable, true);
      assert.ok(half.documentCollapsed, `stop 0.5 terdeteksi runtuh: ${JSON.stringify(half)}`);
      assert.equal(half.stable, false, 'frame runtuh tidak boleh lolos sebagai referensi stabil');
      assert.equal(half.settleClass, 'unstable');
      assert.match(half.note ?? '', /document collapsed after arrival/);
      assert.ok(!boxSamples.some((sample) => sample.progress === 0.5), 'frame runtuh tidak membawa kotak expandedLayout');
      assert.ok(boxSamples.some((sample) => sample.progress === 0), 'stop yang sehat tetap membawa kotak');
      pass('Fixture 6 (document collapse guard): frame stop runtuh = unstable tanpa kotak (visual stop = vacuous), dicoba ulang sekali');
    } finally {
      await context.close();
      await browser.close();
    }
  }

  // Fixture 7 (STAGE127): halaman error SISI KLIEN (HTTP 200) dengan penanda
  // kerangka kerja — probe harus GAGAL sebelum prune, menulis bukti, tanpa trace.
  // Sebelum STAGE117+127 ini: trace 6 elemen "valid", exit 0.
  {
    const opts = fastProbeOpts(`${baseUrl}/spa-error`, 'spa-error');
    await assert.rejects(
      runProbe(opts),
      (error: unknown) => error instanceof PageIntegrityError && /saat pre-sweep/.test(error.message) && /error-marker:#__next_error__/.test(error.message),
    );
    const evidence = await fs.readJson(path.join(opts.outDir, 'integrity-failure.json'));
    assert.equal(evidence.phase, 'pre-sweep');
    assert.equal(Math.round(evidence.baseline.scrollRange), 5100);
    assert.deepEqual(evidence.current.errorMarkers, ['#__next_error__']);
    assert.equal(await fs.pathExists(path.join(opts.outDir, 'trace.json')), false, 'trace tidak ditulis untuk halaman error');
    pass('Fixture 7 (client-side error page, HTTP 200): runProbe menolak (PageIntegrityError) sebelum prune + integrity-failure.json, tanpa trace');
  }

  // Fixture 8 (STAGE127): halaman error TANPA penanda kerangka kerja — aturan
  // tiga sinyal (rentang runtuh + DOM menyusut + judul berubah) yang menangkap.
  {
    await assert.rejects(
      runProbe(fastProbeOpts(`${baseUrl}/spa-error-plain`, 'spa-error-plain')),
      (error: unknown) =>
        error instanceof PageIntegrityError &&
        /scroll-range \d+→0px/.test(error.message) &&
        /dom-nodes \d+→\d+/.test(error.message) &&
        /title "Fixture SPA Error Plain"→"Error — Fixture"/.test(error.message) &&
        !/error-marker/.test(error.message),
    );
    pass('Fixture 8 (error page tanpa penanda kerangka kerja): tertangkap oleh tiga sinyal yang saling menguatkan');
  }

  // Fixture 8b (STAGE127): runtuh sebelum warmup selesai, tanpa penanda & tanpa error
  // yang dilaporkan — baseline pasca-load sudah error page; bacaan awal di
  // domcontentloaded yang mendeteksi (titik pemeriksa `load`).
  {
    await assert.rejects(
      runProbe(fastProbeOpts(`${baseUrl}/early-error`, 'early-error')),
      (error: unknown) =>
        error instanceof PageIntegrityError &&
        /saat load: /.test(error.message) &&
        /scroll-range \d+→0px/.test(error.message) &&
        /error-page text/.test(error.message) &&
        !/error-marker/.test(error.message),
    );
    pass('Fixture 8b (collapse before warmup ends, no marker, no reported error): caught at the load checkpoint by the domcontentloaded baseline');
  }

  // Fixture 9 (STAGE127): error tak tertangkap yang JINAK — dokumen tetap utuh,
  // capture berhasil, kontrak memberi PERINGATAN (bukan kegagalan).
  {
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/benign-error`, 'benign-error'));
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `error jinak tidak boleh membatalkan capture: ${JSON.stringify(probed.contract.errors)}`);
    const integrity = probed.metadata.pageIntegrity;
    assert.ok(integrity, 'trace membawa bukti pageIntegrity');
    assert.equal(integrity.collapsed, false);
    assert.ok(integrity.pageErrors.some((e) => e.includes('benign scroll-handler noise')), `error tercatat: ${JSON.stringify(integrity.pageErrors)}`);
    assert.ok(integrity.checkpoints.map((c) => c.phase).join(',') === 'load,pre-sweep,dense-scan,sebelum tulis trace', `empat titik pemeriksaan: ${JSON.stringify(integrity.checkpoints.map((c) => c.phase))}`);
    assert.ok(probed.contract.warnings.some((w) => w.code === 'P8_PAGE_INTEGRITY' && w.detail.includes('uncaught page error')));
    pass('Fixture 9 (uncaught error jinak): capture berhasil, error tercatat, P8 = peringatan');
  }

  // Fixture 10 (STAGE127): runtuh HANYA di lengan referensi (halaman utama utuh).
  // Keputusan STAGE126 dipertahankan: frame = unstable/vacuous + dicoba ulang sekali;
  // STAGE127 menambahkan: `expect.scrollRange` dari nilai kalibrasi tetap aktif dan
  // kolaps lengan tidak berlalu diam-diam (peringatan P8 per frame).
  {
    const probed = await runProbe(fastProbeOpts(`${baseUrl}/collapse-arm-only`, 'collapse-arm-only', true));
    assert.ok(probed.contract, 'runProbe must attach contract result');
    assert.equal(probed.contract.valid, true, `halaman utama utuh — kolaps lengan bukan error: ${JSON.stringify(probed.contract.errors)}`);
    assert.equal(probed.metadata.pageIntegrity?.collapsed, false);
    const collapsed = (probed.metadata.referenceFrames ?? []).filter((frame) => frame.documentCollapsed);
    assert.deepEqual(collapsed.map((frame) => frame.progress), [0.5, 1], `stop 0.5 dan 1 runtuh di lengan (stop 0 sehat): ${JSON.stringify(probed.metadata.referenceFrames?.map((f) => [f.progress, f.documentCollapsed]))}`);
    assert.ok(collapsed.every((frame) => !frame.stable && frame.documentCollapsed?.reason === 'scroll-range'));
    const frameWarnings = probed.contract.warnings.filter((w) => w.code === 'P8_PAGE_INTEGRITY' && w.detail.includes('reference frame'));
    assert.equal(frameWarnings.length, 2, `satu peringatan P8 per frame runtuh: ${JSON.stringify(frameWarnings)}`);
    pass('Fixture 10 (collapse only in the reference arm): stop 0.5/1 = vacuous, dicoba ulang, 2 peringatan P8; halaman utama utuh');
  }

  // Fixture 11 (STAGE127): detectRenderingParadigm tidak membuat konteks — canvas
  // yang belum diinisialisasi aplikasi tetap bebas konteks (2D masih bisa dibuat),
  // dan canvas WebGL sungguhan tetap terklasifikasi lewat registri init script.
  {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1200, height: 400 } });
      await context.addInitScript({ content: PROBE_INIT_SCRIPT });
      const page = await context.newPage();
      await page.setContent(
        `<!doctype html><html><head><title>ctx</title></head><body style="margin:0;display:flex">
          <canvas id="a" width="300" height="400" style="width:300px;height:400px"></canvas>
          <canvas id="b" width="300" height="400" style="width:300px;height:400px"></canvas>
          <canvas id="c" width="300" height="400" style="width:300px;height:400px"></canvas>
          <canvas id="d" width="300" height="400" style="width:300px;height:400px"></canvas>
        </body></html>`,
      );
      // Versi lama memanggil getContext('webgl2') di tiap canvas → mengembalikan 'webgl-canvas'.
      assert.equal(await detectRenderingParadigm(page), 'dom', 'canvas tanpa konteks bukan kanvas WebGL');
      const stillFree = await page.evaluate(() =>
        ['a', 'b', 'c', 'd'].map((id) => {
          const canvas = document.getElementById(id) as HTMLCanvasElement;
          const ctx = canvas.getContext('2d');
          return ctx !== null;
        }),
      );
      assert.deepEqual(stillFree, [true, true, true, true], 'deteksi tidak boleh membuat konteks di canvas aplikasi (2D masih tersedia)');

      // Canvas WebGL sungguhan (dibuat aplikasi) menutupi seluruh viewport → terklasifikasi.
      await page.setContent(
        `<!doctype html><html><head><title>gl</title></head><body style="margin:0">
          <canvas id="gl" width="1200" height="400" style="display:block;width:1200px;height:400px"></canvas>
          <script>window.__glOk = !!document.getElementById('gl').getContext('webgl');</script>
        </body></html>`,
      );
      const glOk = await page.evaluate(() => (window as unknown as { __glOk?: boolean }).__glOk === true);
      if (glOk) {
        assert.equal(await detectRenderingParadigm(page), 'webgl-canvas');
      } else {
        console.log('  (WebGL tidak tersedia di lingkungan ini — klasifikasi positif dilewati)');
      }
    } finally {
      await browser.close();
    }
    pass('Fixture 11 (canvas context registry): detectRenderingParadigm tidak membuat konteks; kanvas WebGL aplikasi tetap terdeteksi');
  }
} finally {
  server.close();
  await fs.remove(tmpRoot).catch(() => undefined);
}

console.log(`\nPASS: ${passed} probe contract & Chromium fixture tests`);
