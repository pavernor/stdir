#!/usr/bin/env tsx
/**
 * STAGE90 — Live Playwright end-to-end sensor & paint-channel proof (×2 deterministic).
 * Proves:
 *  1. Zero-height full-width `<header style="width:100%;height:0">` wrapping a
 *     fixed top navbar (logo + 5 links + CTA) under tight maxElements budget (28)
 *     with 30 competing body cards & footer links retains top chrome.
 *  2. `boxShadow` on elevated white/transparent card & nav, `textShadow` on hero
 *     heading, and `objectFit: cover` + `objectPosition: 50% 18%` on cropped `<img>`
 *     all flow live Playwright probe -> buildSTDIR -> compileReact -> computed CSS.
 *  3. Internal scrollable container (`overflow-y: auto`) pre-scrolled to scrollTop=72
 *     records `scrollOffset: [0, 72]` in trace.json.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeAllBrowsers, createConfig, runProbe } from '../src/probe/extractor.js';
import { buildSTDIR } from '../src/dsl/build-stdir.js';
import { compileReact } from '../src/compiler/react-generator.js';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFElEQVR42mP8z8BQz0AEYBxVSF8FAI4bAwX3f5/DAAAAAElFTkSuQmCC';

function buildFixtureHtml(): string {
  const cards = Array.from({ length: 24 }, (_, i) => `
    <article class="card" style="width:280px;height:140px;padding:16px;background:#f4f4f5;border-radius:12px;">
      <h3>Card ${i + 1}</h3>
      <p>Competing content block number ${i + 1} designed to pressure element budget.</p>
    </article>`).join('\n');
  const footerLinks = Array.from({ length: 18 }, (_, i) =>
    `<a href="#f${i}" style="display:inline-block;margin:6px 10px;color:#555;">Footer Link ${i + 1}</a>`,
  ).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>STAGE90 Sensor & Paint Fixture</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #ffffff; color: #111111; font-family: system-ui, sans-serif; min-height: 2400px; }
    header.zero-shell { width: 100%; height: 0px; overflow: visible; }
    nav.top-nav {
      position: fixed; top: 0; left: 0; width: 100%; height: 64px;
      display: flex; align-items: center; justify-content: space-between; padding: 0 32px;
      background: #ffffff; box-shadow: 0px 4px 18px 0px rgba(0, 0, 0, 0.12); z-index: 50;
    }
    .nav-links { display: flex; gap: 20px; align-items: center; }
    .nav-links a { color: #111111; text-decoration: none; font-size: 15px; padding: 6px 10px; }
    .nav-cta { background: #111111; color: #ffffff !important; border-radius: 999px; padding: 8px 18px !important; }
    main { padding: 100px 48px 48px; }
    h1.hero { font-size: 56px; font-weight: 700; color: #111111; text-shadow: 0px 3px 12px rgba(0, 0, 0, 0.28); margin-bottom: 24px; }
    .elevated-card {
      width: 420px; height: 140px; padding: 20px; border-radius: 16px;
      background: rgba(255, 255, 255, 0); box-shadow: 0px 10px 30px 0px rgba(15, 23, 42, 0.18);
      margin-bottom: 24px;
    }
    .hero-img { width: 420px; height: 240px; object-fit: cover; object-position: 50% 18%; border-radius: 12px; display: block; margin-bottom: 24px; }
    .scroll-sidebar {
      width: 260px; height: 180px; overflow-y: auto; border: 1px solid #e5e7eb; padding: 12px; margin-bottom: 24px;
    }
    .scroll-sidebar p { height: 48px; }
    .grid { display: flex; flex-wrap: wrap; gap: 16px; margin-bottom: 40px; }
    footer { padding: 40px 48px; background: #fafafa; }
  </style>
</head>
<body>
  <header class="zero-shell">
    <nav class="top-nav" aria-label="Primary">
      <a href="#top" class="brand" style="font-weight:700;font-size:20px;">Stage90Brand</a>
      <div class="nav-links">
        <a href="#services">Services</a>
        <a href="#projects">Projects</a>
        <a href="#about">About</a>
        <a href="#blog">Blog</a>
        <a href="#contacts" class="nav-cta">Contacts</a>
      </div>
    </nav>
  </header>
  <main>
    <h1 class="hero">Precision Sensor Fixture</h1>
    <div class="elevated-card">Shadow-only elevated card on white ground</div>
    <img class="hero-img" src="data:image/png;base64,${TINY_PNG_B64}" alt="Cropped portrait" />
    <aside class="scroll-sidebar" id="sidebar">
      <p>Sidebar item 1</p><p>Sidebar item 2</p><p>Sidebar item 3</p>
      <p>Sidebar item 4</p><p>Sidebar item 5</p><p>Sidebar item 6</p>
    </aside>
    <section class="grid">${cards}</section>
  </main>
  <footer>${footerLinks}</footer>
  <script>
    document.getElementById('sidebar').scrollTop = 72;
  </script>
</body>
</html>`;
}

function findNode(node: any, pred: (n: any) => boolean): any {
  if (!node) return null;
  if (pred(node)) return node;
  for (const c of node.children ?? []) {
    const hit = findNode(c, pred);
    if (hit) return hit;
  }
  return null;
}

async function runSingle(baseUrl: string, runIdx: number, tmpRoot: string) {
  const outDir = path.join(tmpRoot, `run-${runIdx}`);
  const tightDir = path.join(tmpRoot, `run-${runIdx}-tight`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(tightDir, { recursive: true });
  const trace = await runProbe(createConfig({
    url: baseUrl,
    outDir,
    viewport: { width: 1440, height: 900 },
    steps: [0, 0.5, 1],
    maxElements: 120,
    minWidth: 16,
    minHeight: 16,
    maxTextLength: 240,
    headless: true,
    settleMs: 120,
    warmupMs: 200,
    denseScan: false,
    captureAssets: false,
    captureScreenshots: false,
    dismissConsent: false,
  }));
  const tightTrace = await runProbe(createConfig({
    url: baseUrl,
    outDir: tightDir,
    viewport: { width: 1440, height: 900 },
    steps: [0, 1],
    maxElements: 20,
    minWidth: 16,
    minHeight: 16,
    maxTextLength: 240,
    headless: true,
    settleMs: 80,
    warmupMs: 120,
    denseScan: false,
    captureAssets: false,
    captureScreenshots: false,
    dismissConsent: false,
  }));
  const { spec } = buildSTDIR(trace, { slugDir: outDir });
  const compiled = compileReact(spec);

  const navTexts = ['Stage90Brand', 'Services', 'Projects', 'About', 'Blog', 'Contacts'];
  const capturedNavTexts = navTexts.filter((label) =>
    trace.elements.some((el) => (el.text ?? '').includes(label)),
  );
  const tightNavTexts = navTexts.filter((label) =>
    tightTrace.elements.some((el) => (el.text ?? '').includes(label)),
  );
  const navEl = trace.elements.find((el) => el.tag === 'nav');
  const elevatedCardEl = trace.elements.find((el) => (el.text ?? '').includes('Shadow-only elevated card'));
  const heroEl = trace.elements.find((el) => el.tag === 'h1');
  const imgEl = trace.elements.find((el) => el.tag === 'img');
  const sidebarEl = trace.elements.find((el) => el.tag === 'aside');

  const navNode = findNode(spec.root, (n) => n.tag === 'nav');
  const heroNode = findNode(spec.root, (n) => n.tag === 'h1');
  const imgNode = findNode(spec.root, (n) => n.tag === 'img');

  const checks = {
    collapsedHeaderNavCaptured: capturedNavTexts.length === navTexts.length,
    tightBudget20RetainsAll6NavItems: tightNavTexts.length === navTexts.length,
    navBoxShadowInTrace: Boolean(navEl?.style?.bsh && navEl.style.bsh.includes('18px')),
    elevatedCardBoxShadowInTrace: Boolean(elevatedCardEl?.style?.bsh && elevatedCardEl.style.bsh.includes('30px')),
    heroTextShadowInTrace: Boolean(heroEl?.style?.tsh && heroEl.style.tsh.includes('12px')),
    imgObjectFitAndPosInTrace: imgEl?.style?.of === 'cover' && imgEl?.style?.op === '50% 18%',
    sidebarScrollOffsetInTrace: Array.isArray(sidebarEl?.scrollOffset) && sidebarEl!.scrollOffset[1] === 72,
    navBoxShadowInSpec: Boolean(navNode?.visual?.boxShadow?.includes('18px')),
    heroTextShadowInSpec: Boolean(heroNode?.visual?.textShadow?.includes('12px')),
    imgObjectPosInSpec: imgNode?.visual?.objectFit === 'cover' && imgNode?.visual?.objectPosition === '50% 18%',
    boxShadowInReact: compiled.source.includes('boxShadow:'),
    textShadowInReact: compiled.source.includes('textShadow:'),
    objectPositionInReact: compiled.source.includes('objectPosition: "50% 18%"'),
  };

  return {
    runIdx,
    elementCount: trace.elements.length,
    capturedNavTexts,
    tightBudget20NavCount: tightNavTexts.length,
    navBsh: navEl?.style?.bsh ?? null,
    cardBsh: elevatedCardEl?.style?.bsh ?? null,
    heroTsh: heroEl?.style?.tsh ?? null,
    imgOfOp: { of: imgEl?.style?.of ?? null, op: imgEl?.style?.op ?? null },
    sidebarScrollOffset: sidebarEl?.scrollOffset ?? null,
    checks,
  };
}

async function main() {
  const html = buildFixtureHtml();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/`;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-stage90-'));

  try {
    const r1 = await runSingle(baseUrl, 1, tmpRoot);
    const r2 = await runSingle(baseUrl, 2, tmpRoot);
    const allChecksPass =
      Object.values(r1.checks).every(Boolean) && Object.values(r2.checks).every(Boolean);
    const deterministic =
      JSON.stringify({ ...r1, runIdx: 0 }) === JSON.stringify({ ...r2, runIdx: 0 });
    const proof = {
      stage: 'STAGE90',
      generatedAt: new Date().toISOString(),
      allPass: allChecksPass && deterministic,
      deterministic,
      runs: [r1, r2],
    };
    const outDir = path.join(process.cwd(), 'runs', 'stage90-sensor-paint');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
    console.log(`[stage90] allPass=${proof.allPass} deterministic=${deterministic} nav=${r1.capturedNavTexts.length}/6 tight20=${r1.tightBudget20NavCount}/6`);
    for (const [k, v] of Object.entries(r1.checks)) {
      console.log(`  ${v ? '✓' : '✗'} ${k}`);
    }
    if (!proof.allPass) process.exitCode = 1;
  } finally {
    await closeAllBrowsers().catch(() => undefined);
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void main();
