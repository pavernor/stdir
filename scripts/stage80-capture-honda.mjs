#!/usr/bin/env node
/**
 * STAGE80 capture referensi: honda-wing-mark (scroll-driven hybrid).
 *   - anchor scroll [0, 0.25, 0.5, 0.75, 1.0], fresh-load
 *   - screenshot TER-CLIP ke bbox canvas terbesar (layer WebGL saja —
 *     lapisan DOM teks di luar eksekutor scene, dideklarasikan STAGE80 §3)
 *   - census via halaman pembantu idle (aturan anti-hang STAGE79)
 * Output: runs/stage80-honda/reference/{anchor_<s>.png,census.json}
 */
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';

const OUT = path.resolve('runs/stage80-honda/reference');
const URL_ = 'https://global.honda/jp/wingmark/';
const WATCHDOG_MS = 300000;
const SHOT_TIMEOUT = 20000;

async function censusImage(helper, buffer) {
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
}

async function main() {
  setTimeout(() => { console.error('[s80] watchdog 300s — hentikan jujur'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.ensureDir(OUT);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const helper = await browser.newPage({ viewport: { width: 320, height: 320 } });
  await helper.goto('about:blank');

  await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(6000); // muat aset 3D + intro
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  // Canvas terbesar = panggung scene (5 canvas; lainnya ikon/overlay kecil).
  const clipBox = await page.evaluate(() => {
    let best = null;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const rect = canvas.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (!best || area > best.area) best = { area, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    return best;
  });
  console.log('[s80] maxScroll:', max, '| clip:', JSON.stringify(clipBox));

  const anchors = [];
  for (const s of [0, 0.25, 0.5, 0.75, 1]) {
    await page.evaluate((f) => window.scrollTo(0, Math.round((document.documentElement.scrollHeight - window.innerHeight) * f)), s);
    await page.waitForTimeout(2500);
    let buf;
    try { buf = await page.screenshot({ timeout: SHOT_TIMEOUT, clip: clipBox }); }
    catch (error) { anchors.push({ s, status: 'unverified', why: `screenshot: ${String(error).slice(0, 60)}` }); continue; }
    const file = path.join(OUT, `anchor_${String(s).replace('.', '_')}.png`);
    await fs.writeFile(file, buf);
    const c = await censusImage(helper, buf);
    anchors.push({ s, file: path.basename(file), census: c });
    console.log(`[s80] s=${s}: ${JSON.stringify(c)}`);
  }

  await browser.close();
  await fs.writeJson(path.join(OUT, 'census.json'), { url: URL_, clipBox, anchors, generatedAt: new Date().toISOString() }, { spaces: 2 });
  console.log('[s80] selesai → runs/stage80-honda/reference/census.json');
}

main().catch((error) => { console.error('[s80] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
