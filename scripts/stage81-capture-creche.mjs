#!/usr/bin/env node
/** STAGE81 capture: crechetank.com — inventaris glb (sniffer) + 4 anchor
 *  scroll (canvas-clip screenshot + census helper idle). Protokol:
 *  docs/STAGE81_PRODUCER_IR.md §2 (frozen). Output: runs/stage81-creche/capture/ */
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';

const OUT = path.resolve('runs/stage81-creche/capture');
const URL_ = 'https://www.crechetank.com/';
const WATCHDOG_MS = 300000;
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
  setTimeout(() => { console.error('[s81] watchdog 300s — hentikan jujur'); process.exit(1); }, WATCHDOG_MS).unref();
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
  await page.waitForTimeout(7000); // muat 3D + intro
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  const clipBox = await page.evaluate(() => {
    let best = null;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const rect = canvas.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (!best || area > best.area) best = { area, x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.min(rect.width, 960), height: Math.min(rect.height, 600) };
    }
    return best;
  });
  console.log('[s81] maxScroll:', max, '| glb:', glbInventory.length, '| clip:', JSON.stringify(clipBox));

  const anchors = [];
  const stops = [0, 1 / 3, 2 / 3, 1];
  for (let index = 0; index < stops.length; index += 1) {
    const s = stops[index];
    await page.evaluate((f) => window.scrollTo(0, Math.round((document.documentElement.scrollHeight - window.innerHeight) * f)), s);
    await page.waitForTimeout(3000);
    const file = path.join(OUT, `anchor_${index}_${String(s).replace('.', '_')}.png`);
    let buf;
    try { buf = await page.screenshot({ timeout: SHOT_TIMEOUT, clip: clipBox }); }
    catch (error) { anchors.push({ s, status: 'unverified', why: `screenshot: ${String(error).slice(0, 60)}` }); continue; }
    await fs.writeFile(file, buf);
    const c = await censusBuf(helper, buf);
    anchors.push({ s, file: path.basename(file), census: c });
    console.log(`[s81] s=${s.toFixed(3)}: ${JSON.stringify(c)}`);
  }

  await browser.close();
  await fs.writeJson(path.join(OUT, 'capture.json'), {
    url: URL_, generatedAt: new Date().toISOString(), maxScroll: max, clipBox,
    glbInventory, anchors,
  }, { spaces: 2 });
  console.log('[s81] selesai → runs/stage81-creche/capture/capture.json');
}

main().catch((error) => { console.error('[s81] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
