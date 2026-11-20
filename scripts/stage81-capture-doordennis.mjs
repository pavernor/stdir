#!/usr/bin/env node
/** STAGE81 capture doordennis: sampel sensus rapat → pilih ≥3 anchor
 *  bermakna berbeda (kontrak STAGE81 §2.6) → referensi frame + census. */
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';

const OUT = path.resolve('runs/stage81-doordennis/capture');
const URL_ = 'https://www.doordennis.nl/';
const WATCHDOG_MS = 360000;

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
  setTimeout(() => { console.error('[s81d] watchdog 360s'); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.ensureDir(OUT);
  const sampleDir = path.join(OUT, 'samples');
  await fs.ensureDir(sampleDir);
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
  const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  console.log('[s81d] maxScroll:', max);

  // Sampel sensus rapat (9 stop) — screenshot viewport + census via helper.
  const samples = [];
  for (let index = 0; index < 9; index += 1) {
    const f = index / 8;
    await page.evaluate((frac) => window.scrollTo(0, Math.round((document.documentElement.scrollHeight - window.innerHeight) * frac)), f);
    await page.waitForTimeout(2200);
    const file = path.join(sampleDir, `s_${String(index).padStart(2, '0')}.png`);
    const buf = await page.screenshot({ path: file, timeout: 15000 });
    const c = await censusBuf(helper, buf);
    samples.push({ s: Number(f.toFixed(3)), census: c, file: path.basename(file) });
    console.log(`[s81d] s=${f.toFixed(3)}: ${JSON.stringify(c)}`);
  }

  // Pilih 3 anchor paling diskriminatif (greedy: jarak luminans maks dari
  // yang sudah terpilih; kontrak §2.6 — jangan paksakan fase identik).
  const valid = samples.filter((s) => s.census && !s.census.noCanvas);
  const chosen = [valid[0]];
  while (chosen.length < Math.min(3, valid.length)) {
    let best = null; let bestDist = -1;
    for (const sample of valid) {
      if (chosen.includes(sample)) continue;
      const dist = Math.min(...chosen.map((c) => Math.abs(c.census.luminance - sample.census.luminance)));
      if (dist > bestDist) { bestDist = dist; best = sample; }
    }
    if (!best || bestDist < 5) break; // sisanya fase sama — abstain (kontrak §2.6)
    chosen.push(best);
  }
  chosen.sort((a, b) => a.s - b.s);
  console.log('[s81d] anchor terpilih:', chosen.map((c) => `s=${c.s} lum=${c.census.luminance}`).join(' | '));

  await browser.close();
  await fs.writeJson(path.join(OUT, 'samples.json'), {
    url: URL_, maxScroll: max, glbInventory, samples,
    chosenAnchors: chosen.map((c) => ({ s: c.s, census: c.census, file: c.file })),
  }, { spaces: 2 });
  console.log('[s81d] selesai → capture/samples.json');
}

main().catch((error) => { console.error('[s81d] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
