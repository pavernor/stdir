#!/usr/bin/env node
/**
 * Stage 5 — generator fixture checks (5.1 measured inset, 5.2 fill host,
 * 5.3 runtime lifecycle).
 *
 * Compiles the two fixture specs through the real compiler, serves the built
 * playground page, and verifies:
 *   02: measured inset preserved, host not repainted, fallback is its own layer,
 *       exactly one poster/content/fallback layer.
 *   03: content fills the host, no transient shadow offset, kinetics target the
 *       host only, and the four lifecycle states behave
 *       (loading / ready / timeout / error — poster stays, no gray flash).
 *
 * Usage: node scripts/media-fixture-generator-check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PLAYGROUND = path.join(ROOT, 'playground');
const SPECS = [
  { name: '02-poster-video', spec: 'fixtures/media/specs/02-poster-video.json', port: 4291 },
  { name: '03-shadow-media-element', spec: 'fixtures/media/specs/03-shadow-media-element.json', port: 4292 },
  { name: '04-native-video', spec: 'fixtures/media/specs/04-native-video.json', port: 4293 },
  { name: '05-f2-aspect', spec: 'fixtures/media/specs/05-f2-aspect.json', port: 4294 },
];
const OUT_DIR = path.join(ROOT, 'runs/fixtures-generator');
const ASSETS = ['test-video.webm', 'poster.png'];

const rectOffset = (host, target) => [0, 1, 2, 3].map((i) => Math.round((target[i] - host[i]) * 100) / 100);
const within = (actual, expected, tolerance) => actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance);

function runSync(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not start at ${url}`);
}

async function observe(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [Math.round(r.x * 100) / 100, Math.round(r.y * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100];
    };
    const bg = (el) => (el ? getComputedStyle(el).backgroundColor : null);
    const host = document.querySelector('[data-media-host]');
    const poster = document.querySelector('[data-media-poster]');
    const content = document.querySelector('[data-media-content]');
    const fallback = document.querySelector('[data-media-fallback]');
    return {
      hostTag: host ? host.tagName.toLowerCase() : null,
      hostRect: rect(host),
      hostBg: bg(host),
      // Layer poster = <img>; video native memakai marker data-media-poster di
      // elemen content (atribut poster), jadi hitung per-tag.
      posterCount: document.querySelectorAll('img[data-media-poster]').length,
      contentCount: document.querySelectorAll('[data-media-content]').length,
      fallbackCount: document.querySelectorAll('div[data-media-fallback]').length,
      posterRect: rect(poster),
      posterReady: poster ? poster.complete && poster.naturalWidth > 0 : null,
      posterVisibility: poster ? getComputedStyle(poster).visibility : null,
      contentRect: rect(content),
      contentLeft: content ? content.style.left : null,
      contentReadyState: content ? content.readyState : null,
      contentErrorCode: content && content.error ? content.error.code : null,
      contentSrc: content ? content.currentSrc : null,
      contentPoster: content ? content.getAttribute('poster') : null,
      fallbackRect: rect(fallback),
      fallbackBg: bg(fallback),
      childOrder: host ? Array.from(host.children).map((child) => {
        if (child.hasAttribute('data-media-fallback')) return 'fallback';
        if (child.hasAttribute('data-media-poster')) return 'poster';
        if (child.hasAttribute('data-media-content')) return 'content';
        return child.tagName.toLowerCase();
      }) : [],
    };
  });
}

function check(id, pass, detail) {
  return { id, pass: Boolean(pass), detail };
}

async function checkFixture02(page) {
  const host = 'http://localhost:4291/';
  await page.goto(host, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  const o = await observe(page);
  const offset = o.hostRect && o.contentRect ? rectOffset(o.hostRect, o.contentRect) : null;
  const checks = [
    check('one-host', o.hostTag === 'poster-video', `hostTag=${o.hostTag}`),
    check('one-layer-each', o.posterCount === 1 && o.contentCount === 1 && o.fallbackCount === 1,
      `poster=${o.posterCount} content=${o.contentCount} fallback=${o.fallbackCount}`),
    check('layer-order', JSON.stringify(o.childOrder.slice(0, 3)) === JSON.stringify(['fallback', 'poster', 'content']),
      `order=${o.childOrder.join(',')}`),
    check('host-bg-measured', o.hostBg === 'rgb(204, 204, 204)', `hostBg=${o.hostBg}`),
    check('fallback-is-own-layer', o.fallbackBg === 'rgb(204, 204, 204)', `fallbackBg=${o.fallbackBg}`),
    check('measured-inset-preserved', offset !== null && within(offset, [10, -10, 0, 0], 2), `offset=${JSON.stringify(offset)}`),
    check('no-forced-inset-zero', o.contentLeft === '10px', `contentLeft=${o.contentLeft}`),
  ];
  return { fixture: '02-poster-video', checks };
}

async function checkFixture03(browser) {
  const url = 'http://localhost:4292/';
  const videoPattern = '**/fixtures/test-video.webm';
  // Fresh context per lifecycle state: the same context would serve the video
  // from cache and the abort/stall routes would never apply.
  const withState = async (routeHandler, settleMs, waitReady = false) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    try {
      if (routeHandler) await context.route(videoPattern, routeHandler);
      await page.goto(url, { waitUntil: 'load' });
      if (waitReady) {
        await page.waitForFunction(() => {
          const video = document.querySelector('[data-media-content]');
          return video && (video.readyState >= 2 || video.error);
        }, null, { timeout: 8000 }).catch(() => undefined);
      }
      await page.waitForTimeout(settleMs);
      return await observe(page);
    } finally {
      await context.close();
    }
  };

  const ready = await withState(null, 500, true);
  const readyOffset = ready.hostRect && ready.contentRect ? rectOffset(ready.hostRect, ready.contentRect) : null;
  const loading = await withState(async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    await route.continue().catch(() => undefined);
  }, 350);
  const error = await withState((route) => route.abort(), 700);
  const timeout = await withState(() => new Promise(() => { /* never fulfils */ }), 1200);

  const kinetics = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures/media/generated/03-shadow-media-element/kinetics.json'), 'utf8'));
  const targets = new Set();
  for (const timeline of kinetics.timelines ?? kinetics.kinetics ?? kinetics) {
    for (const track of timeline.tracks ?? []) targets.add(String(track.targetId).replace(/__wrap$/, ''));
  }
  const hostId = 'q3.0#1';

  const posterVisible = (o) => o.posterReady === true && o.posterVisibility !== 'hidden';
  const hostUntouched = (o) => o.hostBg !== 'rgb(12, 10, 10)' && o.hostBg !== 'rgb(204, 204, 204)';

  const checks = [
    check('one-host', ready.hostTag === 'shadow-media-player', `hostTag=${ready.hostTag}`),
    check('layer-counts', ready.posterCount === 1 && ready.contentCount === 1 && ready.fallbackCount === 0,
      `poster=${ready.posterCount} content=${ready.contentCount} fallback=${ready.fallbackCount}`),
    check('ready-fills-host', readyOffset !== null && within(readyOffset, [0, 0, 0, 0], 2), `offset=${JSON.stringify(readyOffset)}`),
    check('ready-state', ready.contentReadyState >= 2, `readyState=${ready.contentReadyState}`),
    check('no-transient-shadow-offset', readyOffset !== null && !within(readyOffset, [-11, 84, 0, 0], 2), `offset=${JSON.stringify(readyOffset)}`),
    check('loading-poster-visible', posterVisible(loading) && loading.contentReadyState === 0,
      `posterReady=${loading.posterReady} readyState=${loading.contentReadyState}`),
    check('loading-host-untouched', hostUntouched(loading), `hostBg=${loading.hostBg}`),
    check('error-poster-kept', error.contentErrorCode !== null && posterVisible(error),
      `errorCode=${error.contentErrorCode} posterReady=${error.posterReady}`),
    check('error-host-untouched', hostUntouched(error), `hostBg=${error.hostBg}`),
    check('timeout-poster-kept', timeout.contentReadyState === 0 && posterVisible(timeout),
      `readyState=${timeout.contentReadyState} posterReady=${timeout.posterReady}`),
    check('timeout-host-untouched', hostUntouched(timeout), `hostBg=${timeout.hostBg}`),
    check('kinetics-target-host-only', targets.size === 1 && targets.has(hostId), `targets=${[...targets].join(',')}`),
  ];
  return { fixture: '03-shadow-media-element', checks };
}

async function checkNativeVideo(page) {
  await page.goto('http://localhost:4293/', { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const video = document.querySelector('[data-media-content]');
    return video && (video.readyState >= 2 || video.error);
  }, null, { timeout: 8000 }).catch(() => undefined);
  const o = await observe(page);
  const offset = o.hostRect && o.contentRect ? rectOffset(o.hostRect, o.contentRect) : null;
  const checks = [
    check('host-is-wrapper-div', o.hostTag === 'div', `hostTag=${o.hostTag}`),
    // Native: poster sebagai ATRIBUT video + marker, bukan layer <img> kedua
    // (dua simpul media bertumpuk memicu COMPOUND_MEDIA_COLLISION palsu).
    check('native-poster-attr', typeof o.contentPoster === 'string' && o.contentPoster.endsWith('/fixtures/poster.png'),
      `poster=${o.contentPoster}`),
    check('single-content-node', o.posterCount === 0 && o.contentCount === 1 && o.fallbackCount === 0,
      `poster=${o.posterCount} content=${o.contentCount} fallback=${o.fallbackCount}`),
    check('content-fills-host', offset !== null && within(offset, [0, 0, 0, 0], 2), `offset=${JSON.stringify(offset)}`),
    check('content-ready', o.contentReadyState >= 2, `readyState=${o.contentReadyState}`),
    check('content-src-plain', typeof o.contentSrc === 'string' && o.contentSrc.endsWith('/fixtures/test-video.webm'), `src=${o.contentSrc}`),
    check('host-not-video', o.hostTag !== 'video', `hostTag=${o.hostTag}`),
  ];
  return { fixture: '04-native-video', checks };
}

async function checkF2Aspect(page) {
  await page.goto('http://localhost:4294/', { waitUntil: 'load' });
  await page.waitForTimeout(600);
  const boxes = await page.evaluate(() => {
    const read = (id) => {
      const el = document.querySelector(`[data-node="${id}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
    };
    return { wide: read('q5.0'), row: read('q5.1') };
  });
  const ratio = (box) => (box && box.h > 0 ? box.w / box.h : null);
  const wideRatio = ratio(boxes.wide);
  const rowRatio = ratio(boxes.row);
  // F2 no-new-collision: tidak ada pasangan box media/img yang bertumpuk
  // >=0.85 (ambang MEDIA_COLLISION_OVERLAP evaluator). Kedua img fixture di
  // posisi berbeda (top 216 vs 300) sehingga tidak boleh bertabrakan —
  // kontrol bahwa perbaikan aspek tidak menciptakan tabrakan baru.
  const mediaBoxes = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('img, video, [data-media-host], [data-media-content]')) {
      const r = el.getBoundingClientRect();
      if (r.width >= 8 && r.height >= 8) {
        out.push({
          id: el.getAttribute('data-node') || el.tagName.toLowerCase(),
          box: [Math.round(r.x * 100) / 100, Math.round(r.y * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100],
        });
      }
    }
    return out;
  });
  const overlapMin = (a, b) => {
    const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
    const y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
    const smallest = Math.min(a[2] * a[3], b[2] * b[3]);
    return smallest > 0 ? (x * y) / smallest : 0;
  };
  let maxOverlap = 0;
  let maxPair = null;
  for (let i = 0; i < mediaBoxes.length; i += 1) {
    for (let j = i + 1; j < mediaBoxes.length; j += 1) {
      const overlap = overlapMin(mediaBoxes[i].box, mediaBoxes[j].box);
      if (overlap > maxOverlap) {
        maxOverlap = overlap;
        maxPair = `${mediaBoxes[i].id}+${mediaBoxes[j].id}`;
      }
    }
  }
  maxOverlap = Math.round(maxOverlap * 1000) / 1000;
  const checks = [
    check('wide-renders', boxes.wide !== null, `box=${JSON.stringify(boxes.wide)}`),
    // Reference 325.81x28 (aspect 11.64): rendered height must stay ~28px,
    // not collapse to a 326x326 square.
    check('wide-aspect-preserved',
      boxes.wide !== null && Math.abs(boxes.wide.w - 325.81) <= 3 && Math.abs(boxes.wide.h - 28) <= 3,
      `box=${JSON.stringify(boxes.wide)} expected≈[325.81,28]`),
    check('wide-ratio', wideRatio !== null && Math.abs(wideRatio - 325.81 / 28) <= 0.5, `ratio=${wideRatio}`),
    // Reference 994x112 (aspect 8.88): same contract on the second geometry.
    check('row-aspect-preserved',
      boxes.row !== null && Math.abs(boxes.row.w - 994) <= 3 && Math.abs(boxes.row.h - 112) <= 4,
      `box=${JSON.stringify(boxes.row)} expected≈[994,112]`),
    check('row-ratio', rowRatio !== null && Math.abs(rowRatio - 994 / 112) <= 0.5, `ratio=${rowRatio}`),
    check('no-new-collision', maxOverlap < 0.85, `maxOverlap=${maxOverlap} pair=${maxPair} boxes=${mediaBoxes.length}`),
  ];
  return { fixture: '05-f2-aspect', checks };
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.join(PLAYGROUND, 'public', 'fixtures'), { recursive: true });
  for (const asset of ASSETS) {
    fs.copyFileSync(path.join(ROOT, 'fixtures/media/assets', asset), path.join(PLAYGROUND, 'public', 'fixtures', asset));
  }

  const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const results = [];
  try {
    for (const fixture of SPECS) {
      const outDir = path.join(ROOT, 'fixtures/media/generated', fixture.name);
      runSync('npx', ['tsx', 'src/compiler/run.ts', '--spec', fixture.spec, '--out', outDir], ROOT);
      fs.copyFileSync(path.join(outDir, 'GeneratedPage.tsx'), path.join(PLAYGROUND, 'src', 'GeneratedPage.tsx'));
      fs.copyFileSync(path.join(outDir, 'kinetics.json'), path.join(PLAYGROUND, 'src', 'kinetics.json'));
      fs.writeFileSync(path.join(PLAYGROUND, 'src', 'fonts.css'), '/* fixture build: no captured fonts */\n');
      runSync('npm', ['run', 'build'], PLAYGROUND);

      const server = spawn('npx', ['vite', 'preview', '--port', String(fixture.port), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await waitForServer(`http://localhost:${fixture.port}/`);
        const result = fixture.name === '02-poster-video'
          ? await checkFixture02(page)
          : fixture.name === '03-shadow-media-element'
            ? await checkFixture03(browser)
            : fixture.name === '04-native-video'
              ? await checkNativeVideo(page)
              : await checkF2Aspect(page);
        result.allPass = result.checks.every((entry) => entry.pass);
        results.push(result);
        fs.writeFileSync(path.join(OUT_DIR, `${fixture.name}.json`), JSON.stringify(result, null, 2));
        const failing = result.checks.filter((entry) => !entry.pass).map((entry) => `${entry.id}(${entry.detail})`).join(' ');
        console.log(`[fixture-gen] ${fixture.name.padEnd(24)} ${result.allPass ? 'PASS' : 'FAIL'}${failing ? `  ${failing}` : ''}`);
      } finally {
        await page.close();
        server.kill('SIGTERM');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  } finally {
    await browser.close();
  }

  const summary = results.map((result) => `| ${result.fixture} | ${result.checks.filter((entry) => entry.pass).length}/${result.checks.length} | ${result.allPass ? 'PASS' : 'FAIL'} |`);
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  fs.writeFileSync(
    path.join(OUT_DIR, 'summary.md'),
    ['# Stage 5 generator fixture checks', '', '| Fixture | Checks | Verdict |', '|---|---|---|', ...summary, ''].join('\n'),
  );
  if (!results.every((result) => result.allPass)) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(`[fixture-gen] fatal: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
