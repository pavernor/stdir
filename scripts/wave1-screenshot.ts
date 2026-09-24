#!/usr/bin/env node
// Gerbang visual Gelombang 1 — screenshot kandidat pada posisi scroll kanonik
// (0 / 0.25 / 0.5 / 0.75 / 1.0, viewport 1911×988) + posisi shelf, plus
// Bukti: gambar gagal muat (404) dan error konsol/hidrasi React.
// Artifak disimpan di repositori (bukan /tmp) untuk mencegah tertimpa.
import { chromium } from 'playwright';
import fs from 'node:fs';

const PAGE_URL = process.env.PAGE_URL ?? 'http://localhost:4271/';
const OUT = process.env.OUT ?? 'runs/demo/wearecollins-v3/proof';
const PORT_TAG = new URL(PAGE_URL).port;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1911, height: 988 } });
const errors: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

await page.goto(PAGE_URL, { waitUntil: 'networkidle', timeout: 180_000 });
await page.waitForTimeout(2500);

fs.mkdirSync(OUT, { recursive: true });
await page.screenshot({ path: `${OUT}/wave1-gen-hero.png` });

const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
console.log(`[${PORT_TAG}] maxScroll=${maxScroll}`);

for (const f of [0.25, 0.5, 0.75, 1.0]) {
  await page.evaluate((y) => window.scrollTo(0, y), Math.round(maxScroll * f));
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `${OUT}/wave1-gen-step_${f}.png` });
}

// Posisi shelf: kartu pertama dengan poster mux thumbnail
const shelf = page.locator('img[src*="image.mux.com"]').first();
if ((await shelf.count()) > 0) {
  await shelf.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `${OUT}/wave1-gen-shelf.png` });
  const box = await shelf.boundingBox();
  console.log(`[${PORT_TAG}] shelf card bbox:`, JSON.stringify(box));
} else {
  console.log(`[${PORT_TAG}] WARN: tidak ada img mux thumbnail ditemukan`);
}

// Bukti C4: gambar yang gagal dimuat
const imgs = await page.evaluate(() =>
  Array.from(document.images).map((i) => ({ src: i.currentSrc.slice(0, 110), ok: i.complete && i.naturalWidth > 0 })),
);
const broken = imgs.filter((i) => !i.ok);
console.log(`[${PORT_TAG}] gambar total=${imgs.length} gagal_muat=${broken.length}`);
for (const b of broken.slice(0, 6)) console.log(`  BROKEN: ${b.src}`);

// Bukti C3/DOM: error konsol & hidrasi
console.log(`[${PORT_TAG}] error_konsol=${errors.length}`);
for (const e of errors.slice(0, 10)) console.log(`  ${e.slice(0, 220)}`);

await browser.close();
