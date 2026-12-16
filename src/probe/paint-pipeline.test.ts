import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { chromium } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { installScrollSampler } from './scroll-sampler.js';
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
      <div id="rot-anc" style="position:absolute;left:500px;top:360px;width:120px;height:120px;transform:rotate(40deg)">
        <div id="rot-child" style="position:absolute;left:0;top:0;width:120px;height:120px;background:#9c93e8;clip-path:polygon(25% 0px,75% 0px,51% 100%,49% 100%)"></div>
      </div>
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
  for (const name of ['headline', 'flag', 'second', 'flag2', 'diamond', 'rot-child', 'translated', 'pill', 'action', 'icon', 'label']) {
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
  for (const name of ['headline', 'flag', 'flag2', 'diamond', 'rot-child', 'translated', 'pill', 'action', 'icon', 'label']) {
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

  // STAGE128A end-to-end pixel fidelity regression (iventions.com hero pattern):
  // <figure rotate(-3.15deg)> → goo-host (translate + filter:url(#goo)) → rot-40 →
  // dua chevron ber-clip-path + <svg xmlns:xlink> defs ter-klip + bingkai overflow:hidden
  // + wordmark mix-blend-mode:overlay di bawah banjir 60 <section><h3> dengan maxElements=40.
  {
    const heroPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const wordmarkSvg = 'data:image/svg+xml,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1392" height="200"><text x="20" y="160" font-size="180" font-family="Arial" font-weight="bold" fill="#1e1e1e">IVENTIONS</text></svg>',
      );
      await heroPage.setContent(`<!doctype html><html><body style="margin:0;background:#f3efeb;font-family:Arial,sans-serif">
        <main style="position:relative;width:1440px;height:16664px">
          <div id="hero-track" style="position:relative;width:1440px;height:1800px;overflow:clip">
            <div id="hero-sticky" style="position:sticky;top:0;width:1440px;height:900px">
              <div id="clip-bg" style="position:absolute;left:0;top:0;width:1440px;height:900px;overflow:hidden;background:rgb(234,227,220);pointer-events:none">
                <figure id="hero-fig" style="margin:0;position:relative;left:0;top:0;width:1440px;height:900px;transform:rotate(-3.15deg);pointer-events:none">
                  <div id="goo-host" style="position:absolute;left:720px;top:450px;width:1584px;height:1584px;transform:translate(-792px,-792px);filter:url(#goo);pointer-events:none">
                    <div id="rot-40" style="width:1584px;height:1584px;transform:rotate(40deg);pointer-events:none">
                      <div id="chev-a" style="position:absolute;left:0;top:-720px;width:1584px;height:1584px;background:rgb(156,147,232);clip-path:polygon(25% 0px, 75% 0px, 51% 100%, 49% 100%);pointer-events:none"></div>
                      <div id="chev-b" style="position:absolute;left:0;top:720px;width:1584px;height:1584px;background:rgb(156,147,232);clip-path:polygon(49% 0px, 51% 0px, 180% 100%, -100% 100%);pointer-events:none"></div>
                    </div>
                    <svg id="goo-svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="width:1584px;height:1584px;overflow:hidden;pointer-events:none"><defs><filter id="goo"><feGaussianBlur in="SourceGraphic" stdDeviation="20" result="name"></feGaussianBlur><feColorMatrix in="name" mode="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 30 -15" result="aab"></feColorMatrix><feBlend in="SourceGraphic" in2="aab"></feBlend></filter></defs></svg>
                  </div>
                </figure>
              </div>
              <div id="wordmark-wrap" style="position:absolute;left:24px;top:676.5px;width:1392px;height:199.5px;overflow:clip;mix-blend-mode:overlay">
                <img id="wordmark" src="${wordmarkSvg}" alt="home-hero-text" style="position:absolute;left:0;top:0;width:1392px;height:199.5px;overflow:clip" />
              </div>
            </div>
          </div>
          ${Array.from({ length: 60 }, (_, i) => `<section style="width:1440px;height:220px;margin-top:20px;background:#fff"><h3>Section ${i}</h3><p>Body ${i}</p></section>`).join('')}
        </main>
      </body></html>`);
      const refPng = await heroPage.screenshot({ type: 'png' });
      await heroPage.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
      await heroPage.evaluate(installDomPruner);
      await heroPage.evaluate(installScrollSampler);
      const heroCap = await heroPage.evaluate(() => {
        const items = window.__PROBE__!.prune({ maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } });
        const snap0 = window.__PROBE__!.snapshotStates(0);
        return { items, snap0, height: document.documentElement.scrollHeight };
      });
      const heroElements = heroCap.items.map((item) => toCompactElement(item, [{ progress: 0, scrollY: 0, states: heroCap.snap0 } as any], 80, 'Arial'));
      const heroTrace: ProbeOutput = {
        metadata: {
          url: 'https://iventions.com/', slug: 'iventions-hero', title: 'Iventions', viewport: [1440, 900],
          totalScrollHeight: heroCap.height, scrollSteps: [0], denseScanCount: 1, keyframeCoverage: 1,
          sampledAt: '2026-12-13T00:00:00Z', elementCount: heroElements.length, rawDomNodeCount: 250,
          domTokensEstimate: 0, estimatedTokens: 0, renderingParadigm: 'dom', dominantFontFamily: 'Arial',
          canvasBackground: '#f3efeb', consentDismissed: null, userAgent: 'test',
        },
        elements: heroElements, screenshots: [], legend: '',
      };
      const heroSpec = buildSTDIR(heroTrace, { layoutMode: 'measured' }).spec;
      const heroOut = compileReact(heroSpec);
      const heroMod = { exports: {} as any };
      const heroJs = ts.transpileModule(heroOut.source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
      new Function('require', 'module', 'exports', heroJs)((id: string) =>
        id === './kinetics.json' ? JSON.parse(heroOut.kineticsJson) : id === 'gsap' ? { registerPlugin() {} } : id === 'gsap/ScrollTrigger' ? {} : require(id), heroMod, heroMod.exports);
      const heroHtml = renderToStaticMarkup(React.createElement(heroMod.exports.default));
      const heroCss = tailwind.build([...heroHtml.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)));
      await heroPage.setContent(`<!doctype html><html><head><style>${heroCss}</style></head><body style="margin:0">${heroHtml}</body></html>`);
      await heroPage.evaluate(() => document.fonts.ready);
      const hasGoo = await heroPage.evaluate(() => Boolean(document.getElementById('goo')));
      assert.ok(hasGoo, 'filter <filter id="goo"> ter-render inline di DOM hasil kompilasi');
      const genPng = await heroPage.screenshot({ type: 'png' });
      const mae = await heroPage.evaluate(async ([r, g]: [string, string]) => {
        const load = (b: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b; });
        const [i1, i2] = await Promise.all([load(r), load(g)]);
        const pixels = (img: HTMLImageElement) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d')!; x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; };
        const d1 = pixels(i1), d2 = pixels(i2);
        let sum = 0;
        for (let p = 0; p < d1.length; p += 4) sum += (Math.abs(d1[p]! - d2[p]!) + Math.abs(d1[p + 1]! - d2[p + 1]!) + Math.abs(d1[p + 2]! - d2[p + 2]!)) / 3;
        return sum / (i1.width * i1.height);
      }, [refPng.toString('base64'), genPng.toString('base64')] as [string, string]);
      assert.ok(mae < 1.0, `hero chevron + filter #goo + mix-blend-mode MAE harus < 1.0/255 (got ${mae.toFixed(3)})`);
      console.log(`  ✓ STAGE128A hero end-to-end pixel fidelity: #goo inline active, MAE=${mae.toFixed(3)}/255 under 60-section budget pressure`);
    } finally {
      await heroPage.close();
    }
  }

  // STAGE128A mid-scroll GSAP playback regression: pruned rotating ancestor (40° → 85°)
  // orbiting off-center 1584×1584 chevrons inside #goo filter must preserve pixel fidelity
  // across s=0, s=0.25, and s=0.5 (without AABB-shrink double-counting in `lm`).
  {
    const gsapPkgPath = playgroundRequire.resolve('gsap/dist/gsap.min.js');
    const stPkgPath = playgroundRequire.resolve('gsap/dist/ScrollTrigger.min.js');
    const rotPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const genPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await rotPage.setContent(`<!doctype html><html><body style="margin:0;background:#f3efeb">
        <main style="position:relative;width:1440px;height:3600px">
          <div id="hero-track" style="position:relative;width:1440px;height:2700px;overflow:clip">
            <div id="hero-sticky" style="position:sticky;top:0;width:1440px;height:900px">
              <div id="clip-bg" style="position:absolute;left:0;top:0;width:1440px;height:900px;overflow:hidden;background:rgb(234,227,220)">
                <figure id="hero-fig" style="margin:0;position:relative;width:1440px;height:900px;transform:rotate(-3.15deg)">
                  <div id="goo-host" style="position:absolute;left:720px;top:450px;width:1584px;height:1584px;transform:translate(-792px,-792px);filter:url(#goo)">
                    <div id="rot-40" style="width:1584px;height:1584px;transform:rotate(40deg)">
                      <div id="chev-a" style="position:absolute;left:0;top:-720px;width:1584px;height:1584px;background:rgb(156,147,232);clip-path:polygon(25% 0px, 75% 0px, 51% 100%, 49% 100%)"></div>
                      <div id="chev-b" style="position:absolute;left:0;top:720px;width:1584px;height:1584px;background:rgb(156,147,232);clip-path:polygon(49% 0px, 51% 0px, 180% 100%, -100% 100%)"></div>
                    </div>
                    <svg id="goo-svg" style="width:1584px;height:1584px;overflow:hidden"><defs><filter id="goo"><feGaussianBlur in="SourceGraphic" stdDeviation="20" result="name"></feGaussianBlur><feColorMatrix in="name" mode="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 30 -15" result="aab"></feColorMatrix><feBlend in="SourceGraphic" in2="aab"></feBlend></filter></defs></svg>
                  </div>
                </figure>
              </div>
            </div>
          </div>
        </main>
        <script>
          addEventListener('scroll', () => {
            const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
            const p = Math.min(1, Math.max(0, window.scrollY / maxScroll));
            const deg = 40 + Math.min(1, p * 2) * 45;
            document.getElementById('rot-40').style.transform = 'rotate(' + deg + 'deg)';
          });
        </script>
      </body></html>`);
      await rotPage.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
      await rotPage.evaluate(installDomPruner);
      await rotPage.evaluate(installScrollSampler);
      const maxScroll = 2700;
      const items = await rotPage.evaluate(() =>
        window.__PROBE__!.prune({ maxElements: 40, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 1440, height: 900 } }),
      );
      const denseSamples: any[] = [];
      for (let i = 0; i <= 20; i += 1) {
        const p = i / 20;
        const y = Math.round(p * maxScroll);
        await rotPage.evaluate(async (scrollY) => {
          window.scrollTo(0, scrollY);
          await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        }, y);
        denseSamples.push({ progress: p, targetY: y, actualY: y, maxScroll, states: await rotPage.evaluate((prog) => window.__PROBE__!.snapshotStates(prog), p) });
      }
      const refShots: Record<string, string> = {};
      for (const p of [0, 0.25, 0.5]) {
        await rotPage.evaluate(async (scrollY) => {
          window.scrollTo(0, scrollY);
          await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        }, Math.round(p * maxScroll));
        refShots[String(p)] = (await rotPage.screenshot({ type: 'png' })).toString('base64');
      }
      const rotElements = items.map((item) => toCompactElement(item, denseSamples, 80, 'Arial'));
      const rotTrace: ProbeOutput = {
        metadata: {
          url: 'https://iventions.com/', slug: 'rot-scroll', title: 'Rot', viewport: [1440, 900],
          totalScrollHeight: 3600, scrollSteps: [0, 0.25, 0.5], denseScanCount: denseSamples.length, keyframeCoverage: 1,
          scrollProgressMode: 'maxScroll', sampledAt: '2026-12-13T00:00:00Z', elementCount: rotElements.length, rawDomNodeCount: 20,
          domTokensEstimate: 0, estimatedTokens: 0, renderingParadigm: 'dom', dominantFontFamily: 'Arial',
          canvasBackground: '#f3efeb', consentDismissed: null, userAgent: 'test',
        },
        elements: rotElements, screenshots: [], legend: '',
      };
      const rotSpec = buildSTDIR(rotTrace, { layoutMode: 'measured' }).spec;
      const rotOut = compileReact(rotSpec);
      const rotMod = { exports: {} as any };
      const rotJs = ts.transpileModule(rotOut.source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
      new Function('require', 'module', 'exports', rotJs)((id: string) =>
        id === './kinetics.json' ? JSON.parse(rotOut.kineticsJson) : id === 'gsap' ? { registerPlugin() {} } : id === 'gsap/ScrollTrigger' ? {} : require(id), rotMod, rotMod.exports);
      const rotHtml = renderToStaticMarkup(React.createElement(rotMod.exports.default));
      const rotCss = tailwind.build([...rotHtml.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)));
      await genPage.setContent(`<!doctype html><html><head><style>${rotCss}</style></head><body style="margin:0">${rotHtml}</body></html>`);
      await genPage.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
      await genPage.addScriptTag({ path: gsapPkgPath });
      await genPage.addScriptTag({ path: stPkgPath });
      const idxStart = rotOut.source.indexOf('const PROPERTY_MAP');
      const idxEnd = rotOut.source.indexOf('function applyRecordedBehavior');
      const kinSrc = rotOut.source.slice(idxStart >= 0 ? idxStart : rotOut.source.indexOf('function applyKinetics'), idxEnd);
      const kinJs = ts.transpileModule(kinSrc, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
      await genPage.evaluate(({ kinJs, kinJson }) => {
        const gsap = (window as any).gsap;
        const ScrollTrigger = (window as any).ScrollTrigger;
        gsap.registerPlugin(ScrollTrigger);
        const fn = new Function('gsap', 'ScrollTrigger', `${kinJs}; return applyKinetics;`)(gsap, ScrollTrigger);
        fn(document.body.firstElementChild, JSON.parse(kinJson));
        ScrollTrigger.refresh();
      }, { kinJs, kinJson: rotOut.kineticsJson });
      const stopMaes: Record<string, number> = {};
      for (const p of [0, 0.25, 0.5]) {
        await genPage.evaluate((scrollY) => { window.scrollTo(0, scrollY); (window as any).ScrollTrigger.update(); }, Math.round(p * maxScroll));
        await genPage.waitForTimeout(1050);
        const genShot = (await genPage.screenshot({ type: 'png' })).toString('base64');
        const mae = await genPage.evaluate(async ([r, g]: [string, string]) => {
          const load = (b: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b; });
          const [i1, i2] = await Promise.all([load(r), load(g)]);
          const pixels = (img: HTMLImageElement) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d')!; x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; };
          const d1 = pixels(i1), d2 = pixels(i2);
          let sum = 0;
          for (let q = 0; q < d1.length; q += 4) sum += (Math.abs(d1[q]! - d2[q]!) + Math.abs(d1[q + 1]! - d2[q + 1]!) + Math.abs(d1[q + 2]! - d2[q + 2]!)) / 3;
          return sum / (i1.width * i1.height);
        }, [refShots[String(p)]!, genShot] as [string, string]);
        stopMaes[String(p)] = Number(mae.toFixed(4));
        assert.ok(mae < 0.5, `GSAP mid-scroll folded rotation MAE@${p} harus < 0.5/255 (got ${mae.toFixed(3)})`);
      }
      console.log(`  ✓ STAGE128A mid-scroll GSAP folded rotation + orbit fidelity: MAEs=${JSON.stringify(stopMaes)}/255`);

      // Also verify mask-image url(#id) + linear-gradient + display:none <svg><defs><filter> + plain-div rotated card pixel fidelity.
      const visPage = await browser.newPage({ viewport: { width: 800, height: 500 } });
      try {
        await visPage.setContent(`<!doctype html><html><body style="margin:0;background:#fff;font-family:Arial,sans-serif;width:800px;height:500px">
          <svg id="mask-defs" style="position:absolute;width:0;height:0"><defs><mask id="circle-mask"><rect width="160" height="160" fill="black"/><circle cx="80" cy="80" r="64" fill="white"/></mask></defs></svg>
          <svg id="disp-none-svg" style="display:none" width="100" height="100"><defs><filter id="red-to-green"><feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 1  0 0 0 0 0  0 0 0 1 0"/></filter></defs><rect width="100" height="100" fill="blue"/></svg>
          <div id="masked-url" style="position:absolute;left:30px;top:30px;width:160px;height:160px;background:#e11;mask-image:url(#circle-mask);-webkit-mask-image:url(#circle-mask)"></div>
          <div id="masked-grad" style="position:absolute;left:220px;top:30px;width:160px;height:160px;background:#11e;mask-image:linear-gradient(to bottom, black 50%, transparent);-webkit-mask-image:linear-gradient(to bottom, black 50%, transparent)"></div>
          <div id="disp-filtered" style="position:absolute;left:410px;top:30px;width:120px;height:120px;background:rgb(255,0,0);filter:url(#red-to-green)"></div>
          <div id="plain-rot" class="css-4af9ja" style="position:absolute;left:200px;top:240px;width:280px;height:180px;transform:rotate(-12deg)">
            <div id="rot-card" class="css-1a2b3c" style="width:280px;height:180px;background:#9c93e8;padding:18px;box-sizing:border-box">
              <h3 style="margin:0;font-size:22px;line-height:28px;color:#111">Rotated Card</h3>
              <p style="margin:10px 0 0;font-size:15px;line-height:20px;color:#222">Intact plain-div wrapper</p>
            </div>
          </div>
        </body></html>`);
        const visRef = (await visPage.screenshot({ type: 'png' })).toString('base64');
        await visPage.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
        await visPage.evaluate(installDomPruner);
        await visPage.evaluate(installScrollSampler);
        const visCap = await visPage.evaluate(() => {
          const prunedItems = window.__PROBE__!.prune({ maxElements: 50, minWidth: 0.5, minHeight: 0.5, maxTextLength: 0, viewport: { width: 800, height: 500 } });
          return { prunedItems, snap0: window.__PROBE__!.snapshotStates(0) };
        });
        const visEls = visCap.prunedItems.map((it) => toCompactElement(it, [{ progress: 0, scrollY: 0, states: visCap.snap0 } as any], 80, 'Arial'));
        const visTrace: ProbeOutput = {
          metadata: {
            url: 'https://example.com/', slug: 'mask-card', title: 'MC', viewport: [800, 500],
            totalScrollHeight: 500, scrollSteps: [0], denseScanCount: 1, keyframeCoverage: 1,
            sampledAt: '2026-12-13T00:00:00Z', elementCount: visEls.length, rawDomNodeCount: 15,
            domTokensEstimate: 0, estimatedTokens: 0, renderingParadigm: 'dom', dominantFontFamily: 'Arial',
            canvasBackground: '#fff', consentDismissed: null, userAgent: 'test',
          },
          elements: visEls, screenshots: [], legend: '',
        };
        const visOut = compileReact(buildSTDIR(visTrace, { layoutMode: 'measured' }).spec);
        const visMod = { exports: {} as any };
        const visJs = ts.transpileModule(visOut.source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
        new Function('require', 'module', 'exports', visJs)((id: string) =>
          id === './kinetics.json' ? JSON.parse(visOut.kineticsJson) : id === 'gsap' ? { registerPlugin() {} } : id === 'gsap/ScrollTrigger' ? {} : require(id), visMod, visMod.exports);
        const visHtml = renderToStaticMarkup(React.createElement(visMod.exports.default));
        const visCss = tailwind.build([...visHtml.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)));
        await visPage.setContent(`<!doctype html><html><head><style>${visCss}</style></head><body style="margin:0">${visHtml}</body></html>`);
        await visPage.evaluate(() => { (globalThis as unknown as { __name?: unknown }).__name = (fn: unknown) => fn; });
        const visGen = (await visPage.screenshot({ type: 'png' })).toString('base64');
        const visMae = await visPage.evaluate(async ([r, g]: [string, string]) => {
          const load = (b: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b; });
          const [i1, i2] = await Promise.all([load(r), load(g)]);
          const pixels = (img: HTMLImageElement) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d')!; x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; };
          const d1 = pixels(i1), d2 = pixels(i2);
          let sum = 0;
          for (let q = 0; q < d1.length; q += 4) sum += (Math.abs(d1[q]! - d2[q]!) + Math.abs(d1[q + 1]! - d2[q + 1]!) + Math.abs(d1[q + 2]! - d2[q + 2]!)) / 3;
          return sum / (i1.width * i1.height);
        }, [visRef, visGen] as [string, string]);
        assert.ok(visMae < 1.0, `mask url(#id) + gradient + display:none filter + plain-div rotated card MAE harus < 1.0/255 (got ${visMae.toFixed(3)})`);
        console.log(`  ✓ STAGE128A mask/display:none-filter/plain-rotated-card end-to-end pixel fidelity: MAE=${visMae.toFixed(3)}/255`);
      } finally {
        await visPage.close();
      }
    } finally {
      await rotPage.close();
      await genPage.close();
    }
  }
} finally { await browser.close(); }
