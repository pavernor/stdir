#!/usr/bin/env node
/**
 * STAGE81 gerbang survey kandidat ketiga (frozen sebelum eksekusi):
 *   1. muat headless ≤30 dtk
 *   2. intro/loader tuntas ≤30 dtk (loader hilang ATAU canvas stabil menggambar)
 *   3. 4 anchor census terukur
 *   4. LOLOLOS GERBANG bila census BERVARIASI (Δlum maks ≥5 atau Δcentroid ≥0,01)
 * Yang lolos = kasus STAGE81 selanjutnya; kriteria §3 STAGE81 tidak berubah.
 * Output: runs/stage81-creche/gate_survey.json
 */
import fs from 'fs-extra';
import { chromium } from 'playwright';

const WATCHDOG_MS = 600000;
const SHOT_TIMEOUT = 20000;

const census = (page) => page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  if (!canvas) return { noCanvas: true };
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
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
});

const CANDIDATES = [
  { name: 'honda-wingmark-armed', url: 'https://global.honda/jp/wingmark/', driver: 'scroll', arm: async (page) => {
    const btn = page.locator('button, a', { hasText: 'Discover' }).first();
    if (await btn.count().catch(() => 0)) { await btn.click({ timeout: 5000 }); return 'Discover'; }
    return 'tanpa arming';
  } },
  { name: 'emotion-agency', url: 'https://www.emotionagency.com/', driver: 'scroll', arm: null },
  { name: 'cartier-choeur', url: 'https://www.cartier.com/en-fr/lechoeurdespierres', driver: 'scroll', arm: null },
];

async function survey(browser, candidate) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const result = { name: candidate.name, url: candidate.url, anchors: [] };
  try {
    await page.goto(candidate.url, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(6000);
    const armNote = candidate.arm ? await candidate.arm(page).catch((e) => `arming gagal: ${String(e).slice(0, 50)}`) : 'none';
    result.arm = armNote;
    const max = await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
    result.maxScroll = max;
    const fractions = [0, 0.33, 0.67, 1];
    for (const f of fractions) {
      await page.evaluate((frac) => window.scrollTo(0, Math.round((document.documentElement.scrollHeight - window.innerHeight) * frac)), f);
      await page.waitForTimeout(2200);
      const c = await census(page);
      anchors(result).push({ f, census: c });
    }
    function anchors(container) { return container.anchors; }
    const lums = result.anchors.filter((a) => a.census && !a.census.noCanvas).map((a) => a.census.luminance);
    result.spreadLuminance = lums.length >= 2 ? Number((Math.max(...lums) - Math.min(...lums)).toFixed(2)) : 0;
    result.frames = result.anchors.filter((a) => a.census && !a.census.noCanvas).length;
    result.gate = result.frames === 4 && result.spreadLuminance >= 5 ? 'PASS' : 'FAIL';
  } catch (error) {
    result.gate = 'FAIL';
    result.why = String(error).slice(0, 120);
  }
  await page.close();
  return result;
}

async function main() {
  setTimeout(() => { console.error('[gate] watchdog 600s'); process.exit(1); }, WATCHDOG_MS).unref();
  const browser = await chromium.launch({ headless: true });
  const results = [];
  for (const candidate of CANDIDATES) {
    const r = await survey(browser, candidate);
    results.push(r);
    console.log(`[gate] ${r.name}: ${r.gate} | frames=${r.frames} spreadLum=${r.spreadLuminance} | ${JSON.stringify(r.anchors.map((a) => a.census?.luminance))}`);
  }
  await browser.close();
  await fs.writeJson('runs/stage81-creche/gate_survey.json', results, { spaces: 2 });
  const passing = results.filter((r) => r.gate === 'PASS');
  console.log(`[gate] LOLOLS: ${passing.map((r) => r.name).join(', ') || 'TIDAK ADA'}`);
  process.exit(0);
}

main().catch((error) => { console.error('[gate] fatal:', String(error).slice(0, 300)); process.exit(1); });
