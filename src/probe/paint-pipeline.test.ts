import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { chromium } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { toCompactElement } from './extractor.js';
import { buildSTDIR } from '../dsl/build-stdir.js';
import { compileReact } from '../compiler/react-generator.js';
import { buildKineticsModule } from '../compiler/gsap-builder.js';
import { verifyBehavior } from '../eval/demo-contract.js';
import type { ProbeOutput } from './types.js';

const require = createRequire(import.meta.url);
const playgroundRequire = createRequire(path.resolve('playground/package.json'));
const { compile } = playgroundRequire('@tailwindcss/node');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const image = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="32"%3E%3Crect width="32" height="32" fill="red"/%3E%3C/svg%3E';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  await page.setContent(`<style>body{margin:0;font:16px Arial}*{box-sizing:border-box}p{margin:0} img{vertical-align:middle}</style>
    <main id="hero" style="position:relative;width:960px;height:600px">
      <p id="headline" style="position:absolute;left:100px;top:100px;width:600px;font-size:42px;line-height:50px;text-align:center;font-kerning:none">Alpha <img id="flag" src='${image}' style="width:32px;height:32px;translate:-6px -4px">beta<br>Second line</p>
      <p id="second" style="position:absolute;left:100px;top:260px;width:600px;font-size:40px;line-height:48px">Gamma<img id="flag2" src='${image}' style="width:28px;height:28px;translate:11px 3px"> delta</p>
      <div id="diamond" style="position:absolute;left:820px;top:100px;width:84px;height:84px;rotate:45deg;background:#ff5229"></div>
      <div id="translated" style="position:absolute;left:120px;top:380px;width:100px;height:100px;transform:translateX(-120px);background:#ffaf01"></div>
      <div id="pill" style="position:absolute;left:400px;top:520px;width:300px;height:56px;border:1px solid #ccc;border-radius:8px">
        <a id="action" class="js-slider-item" href="https://example.com/news" style="display:flex;align-items:center;gap:16px;width:298px;height:54px;padding:8px"><img id="icon" src='${image}' style="width:32px;height:32px"><p id="label">Read the announcement</p></a>
      </div>
    </main>${Array.from({ length: 80 }, (_, i) => `<div class="card" style="width:960px;height:120px;background:#eee">Card ${i}</div>`).join('')}`);
  await page.evaluate(() => { (globalThis as any).__name = (fn: unknown) => fn; });
  await page.evaluate(installDomPruner);
  const capture = await page.evaluate(() => {
    const items = window.__PROBE__!.prune({ maxElements: 32, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 960, height: 720 } });
    const names = Object.fromEntries(window.__PROBE__!.elements.map((el, i) => [el.id, window.__PROBE__!.elementIds[i]!]).filter(([name]) => name));
    return { items, names, height: document.documentElement.scrollHeight };
  });
  for (const name of ['headline', 'flag', 'second', 'flag2', 'diamond', 'translated', 'pill', 'action', 'icon', 'label']) {
    assert.ok(capture.names[name], `${name} survives budget pressure as a complete visual/action`);
  }
  const elements = capture.items.map(item => toCompactElement(item, [], 80, 'Arial'));
  const trace: ProbeOutput = { metadata: {
    url: 'https://example.com/', slug: 'paint-test', title: 'paint-test', viewport: [960, 720], totalScrollHeight: capture.height,
    scrollSteps: [0], denseScanCount: 0, keyframeCoverage: 1, sampledAt: '2026-10-09T00:00:00Z', elementCount: elements.length,
    rawDomNodeCount: 120, domTokensEstimate: 0, estimatedTokens: 0, renderingParadigm: 'dom', dominantFontFamily: 'Arial', consentDismissed: null, userAgent: 'test',
  }, elements, screenshots: [], legend: '' };
  const { spec } = buildSTDIR(trace);
  const output = compileReact(spec);
  // Exercise the generated JSX and the actual Tailwind preflight/utilities.
  // Only motion is stubbed during SSR; browser layout runs unmodified.
  const module = { exports: {} as any };
  const javascript = ts.transpileModule(output.source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', javascript)((id: string) =>
    id === './kinetics.json' ? JSON.parse(output.kineticsJson) : id === 'gsap' ? { registerPlugin() {} } : id === 'gsap/ScrollTrigger' ? {} : require(id), module, module.exports);
  const html = renderToStaticMarkup(React.createElement(module.exports.default));
  const tailwind = await compile('@import "tailwindcss";', { base: path.resolve('playground'), onDependency() {} });
  const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1]!.split(/\s+/));
  const css = tailwind.build(classes);
  await page.setContent(`<style>${css}</style>${html}`);
  await page.evaluate(() => document.fonts.ready);
  for (const name of ['headline', 'flag', 'flag2', 'diamond', 'translated', 'pill', 'action', 'icon', 'label']) {
    const id = capture.names[name]!;
    const expected = elements.find(e => e.id === id)!.rect;
    const actual = await page.locator(`[data-node="${id}"]`).boundingBox();
    assert.ok(actual, `${name} rendered`);
    for (const [i, value] of [actual.x, actual.y, actual.width, actual.height].entries()) {
      assert.ok(Math.abs(value - expected[i]!) < 2, `${name} ${['x','y','w','h'][i]}: ${value} vs ${expected[i]}`);
    }
  }
  assert.equal(await page.locator(`[data-node="${capture.names.action}"]`).innerText(), 'Read the announcement');
  assert.equal(await page.locator(`[data-node="${capture.names.action}"]`).getAttribute('href'), 'https://example.com/news');
  console.log('  ✓ Paint pipeline: 84px diamond, translation, two distinct inline offsets/space orders, complete CTA under pruning pressure');

  const nativeFixed = { ...spec, root: { ...spec.root, children: [{ id: 'native-fixed', kind: 'leaf' as const, role: 'section' as const, layout: { position: 'fixed' as const }, children: [] }] }, kinetics: [{ id: 'pin', triggerId: 'native-fixed', start: 'top top', end: 'bottom bottom', pin: true, tracks: [] }] };
  assert.equal(JSON.parse(buildKineticsModule(nativeFixed).kineticsJson)[0].pin, false, 'native fixed never receives a synthetic pin spacer');

  // A real overlay must FAIL interaction verification, and must not be disabled.
  await page.setContent('<div data-node="scope" data-behavior-state="s0"><button data-node="control">Next</button></div><div class="pin-spacer" style="position:fixed;inset:0;z-index:100"></div>');
  const blockedSpec = { ...spec, interactions: [{ id: 'blocked', scopeId: 'scope', initial: 's0', states: { s0: {}, s1: {} }, transitions: [{ controlId: 'control', from: 's0', to: 's1', frames: [{ t: 0, values: {} }] }] }] };
  const result = await verifyBehavior(page, blockedSpec, trace);
  assert.ok(result.some(check => check.name.endsWith('hit-test') && check.status === 'fail'));
  assert.equal(await page.locator('.pin-spacer').evaluate(el => (el as HTMLElement).style.pointerEvents), '');
  console.log('  ✓ Native fixed stays native; blocked clicks fail without DOM repair');
} finally { await browser.close(); }
