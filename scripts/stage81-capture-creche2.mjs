#!/usr/bin/env node
/**
 * STAGE81 capture iterasi-2: drive via scroll-owner (bukan scrollTo mentah).
 *   1. calibrateScrollDriver → bukti pemilik gulir (window/container/wheel-hijack)
 *   2. strategi drive: scrollTop owner → bila tidak ada yang bergerak
 *      (virtual/transform-driven) → wheel kumulatif (delta px terukur)
 *   3. anchor [0, ⅓, ⅔, 1] × rentang terukur; canvas-clip + census helper idle
 * Output: runs/stage81-creche/capture2/{anchor_*.png, capture.json}
 */
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import { calibrateScrollDriver } from '../src/probe/scroll-sampler.js';

const OUT = path.resolve('runs/stage81-creche/capture2');
const URL_ = 'https://www.crechetank.com/';
const WATCHDOG_MS = 360000;
const SHOT_TIMEOUT = 20000;

const censusBuf = (helper, buffer) => {
  const dataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
  return Promise.race([
    helper.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const copy = document.createElement('canvas');
      copy.width = img.naturalWidth;
      copy.height = img.naturalHeight;
      const ctx = copy.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
      let nonBg = 0, total = 0, lum = 0, sumX = 0, sumY = 0;
      const cols = copy.width;
      for (let index = 0; index < data.length; index += 4 * 13) {
        const px = index / 4;
        const x = px % cols, y = Math.floor(px / cols);
        total += 1;
        const r = data[index], g = data[index + 1], b = data[index + 2];
        if (r + g + b > 24) { nonBg += 1; sumX += x; sumY += y; }
        lum += (r + g + b) / 3;
      }
      return {
        ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
        luminance: Number((lum / Math.max(1, total)).toFixed(2)),
        centroidX: nonBg ? Number((sumX / nonBg / cols).toFixed(4)) : null,
        centroidY: nonBg ? Number((sumY / nonBg / copy.height).toFixed(4)) : null,
      };
    }, dataUrl),
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
};

async function main() {
  setTimeout(() => { console.error('[s81b] watchdog 360s — hentikan jujur'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.ensureDir(OUT);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const helper = await browser.newPage({ viewport: { width: 320, height: 320 } });
  await helper.goto('about:blank');

  const glbInventory = [];
  page.on('response', (response) => {
    const url = response.url();
    if (/\.glb(\?|$)/i.test(url)) glbInventory.push({ url: url.slice(0, 160), status: response.status() });
  });

  await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(7000);
  await page.mouse.move(480, 300);

  console.log('[s81b] kalibrasi scroll-owner (wheel ticks terpercaya)…');
  const evidence = await calibrateScrollDriver(page, { deadlineMs: 30000, tickPx: 240 });
  console.log('[s81b] evidence:', JSON.stringify(evidence).slice(0, 400));

  // Rentang target: dari evidence (containerRange/window range) atau fallback
  // docH lama (3600 − 600 viewport = 3000 px virtual).
  const measuredRange = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
  // Rentang virtual: wheel px yang benar-benar bergerak saat kalibrasi, atau
  // fallback docH bench2 (3600 − 600 viewport = 3000 px, bukti trace lama).
  const totalRange = Math.max(
    evidence?.wheelMovedPx?.container ?? 0,
    evidence?.wheelMovedPx?.window ?? 0,
    measuredRange > 100 ? measuredRange : 0,
    3000,
  );
  const anchorsPx = [0, 1, 2, 3].map((index) => Math.round((totalRange / 3) * index));
  console.log('[s81b] totalRange:', totalRange, '| anchorsPx:', anchorsPx);

  const clipBox = await page.evaluate(() => {
    let best = null;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const rect = canvas.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (!best || area > best.area) best = { area, x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.min(rect.width, 960), height: Math.min(rect.height, 600) };
    }
    return best;
  });

  const anchors = [];
  const censusSamples = [];
  for (let index = 0; index < anchorsPx.length; index += 1) {
    const target = anchorsPx[index];
    if (index > 0) {
      // Wheel-drive maju bertahap menuju target (24 tick × ~40px, jeda antar tick).
      let driven = 0;
      while (driven < target - (anchorsPx[index - 1] ?? 0)) {
        await page.mouse.wheel(0, 240);
        driven += 240;
        await page.waitForTimeout(120);
      }
    }
    await page.waitForTimeout(2500); // settle animasi/lerp situs
    const file = path.join(OUT, `anchor_${index}.png`);
    let buf;
    try { buf = await page.screenshot({ timeout: SHOT_TIMEOUT, clip: clipBox }); }
    catch (error) { anchors.push({ anchor: index, status: 'unverified', why: `screenshot: ${String(error).slice(0, 60)}` }); continue; }
    await fs.writeFile(file, buf);
    const c = await censusBuf(helper, buf);
    const prev = censusSamples[censusSamples.length - 1]?.census;
    const delta = prev && c ? Math.abs(c.ratio - prev.ratio) + Math.abs(c.luminance - prev.luminance) * 0.05 : null;
    anchors.push({ anchor: index, s: target / Math.max(1, totalRange), file: path.basename(file), census: c, deltaFromPrev: delta === null ? null : Number(delta.toFixed(4)) });
    censusSamples.push({ census: c });
    console.log(`[s81b] anchor ${index} (px≈${target}): ${JSON.stringify(c)} d=${delta === null ? 'n/a' : delta.toFixed(4)}`);
  }

  await browser.close();
  await fs.writeJson(path.join(OUT, 'capture.json'), {
    url: URL_, generatedAt: new Date().toISOString(), driverEvidence: evidence, totalRange, anchors, glbInventory,
  }, { spaces: 2 });
  console.log('[s81b] selesai → runs/stage81-creche/capture2/capture.json');
}

main().catch((error) => { console.error('[s81b] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
