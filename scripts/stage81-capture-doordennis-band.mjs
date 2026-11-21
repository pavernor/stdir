#!/usr/bin/env node
/** STAGE81 capture band rapat (doordennis):
 *  Menyampel `#backgroundSequenceCanvas` (kanal canvasFrames) pada 17 stop
 *  scroll rapat s ∈ [0, 1] (step 0.0625) untuk menangkap seluruh busur fase
 *  rotasi — menutup celah §2.6 (≥3 anchor bermakna berbeda secara census).
 * Output: runs/stage81-doordennis/probe-band-dense/{trace.json,frames/*.png}
 */
import path from 'node:path';
import fs from 'fs-extra';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

const URL_ = 'https://www.doordennis.nl/';
const OUT = path.resolve('runs/stage81-doordennis/probe-band-dense');
const FRAMES_DIR = path.join(OUT, 'frames');
const WATCHDOG_MS = 300000;
const STOPS = 17; // 0, 1/16, 2/16, ..., 1

const censusPng = (helper, buffer) => Promise.race([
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
      width: copy.width,
      height: copy.height,
      ratio: Number((nonBg / Math.max(1, total)).toFixed(4)),
      luminance: Number((lum / Math.max(1, total)).toFixed(2)),
      centroidX: nonBg ? Number((sumX / nonBg / cols).toFixed(4)) : null,
      centroidY: nonBg ? Number((sumY / nonBg / copy.height).toFixed(4)) : null,
    };
  }, `data:image/png;base64,${buffer.toString('base64')}`),
  new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
]);

async function main() {
  setTimeout(() => { console.error('[band-cap] watchdog 300s'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.ensureDir(FRAMES_DIR);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const helper = await browser.newPage({ viewport: { width: 320, height: 320 } });
  await helper.goto('about:blank');

  await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(7000);

  const meta = await page.evaluate(() => ({
    viewport: [window.innerWidth, window.innerHeight],
    totalScrollHeight: document.documentElement.scrollHeight,
    canvases: Array.from(document.querySelectorAll('canvas')).map((c, i) => ({
      index: i,
      id: c.id || null,
      w: c.width,
      h: c.height,
    })),
  }));
  const maxScroll = Math.max(1, meta.totalScrollHeight - meta.viewport[1]);
  console.log('[band-cap] meta:', JSON.stringify(meta), 'maxScroll:', maxScroll);

  const canvasFrames = [];
  for (let i = 0; i < STOPS; i += 1) {
    const s = i / (STOPS - 1);
    const y = Math.round(maxScroll * s);
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(900);

    const dataUrl = await page.evaluate(() => {
      const c = document.querySelector('#backgroundSequenceCanvas') ?? document.querySelector('canvas');
      if (!c) return null;
      try { return c.toDataURL('image/png'); } catch { return null; }
    });
    if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
      console.log(`[band-cap] stop ${i} s=${s.toFixed(4)}: tidak terbaca`);
      continue;
    }
    const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const relPath = `frames/stop_${String(i).padStart(2, '0')}.png`;
    await fs.writeFile(path.join(OUT, relPath), buf);
    const census = await censusPng(helper, buf);
    canvasFrames.push({
      index: i,
      s: Number(s.toFixed(4)),
      progress: y,
      path: relPath,
      hash,
      bytes: buf.length,
      census,
    });
    console.log(`[band-cap] #${String(i).padStart(2, '0')} s=${s.toFixed(4)} y=${y} lum=${census?.luminance} ratio=${census?.ratio} cx=${census?.centroidX} cy=${census?.centroidY} hash=${hash}`);
  }

  const trace = {
    url: URL_,
    capturedAt: new Date().toISOString(),
    metadata: { viewport: meta.viewport, totalScrollHeight: meta.totalScrollHeight, maxScroll },
    elements: [
      {
        id: 'backgroundSequenceCanvas',
        tag: 'canvas',
        canvasFrames,
      },
    ],
  };
  await fs.writeJson(path.join(OUT, 'trace.json'), trace, { spaces: 2 });
  await browser.close();
  console.log(`[band-cap] selesai (${canvasFrames.length} stop) → ${OUT}/trace.json`);
}

main().catch((err) => { console.error('[band-cap] fatal:', String(err).slice(0, 300)); process.exitCode = 1; });
