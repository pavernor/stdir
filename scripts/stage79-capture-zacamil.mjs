#!/usr/bin/env node
/**
 * STAGE79: capture referensi scene clock-driven dari coloniazacamil.com.
 * Protokol: docs/STAGE79_CAPTURE_ZACAMIL.md (frozen sebelum eksekusi).
 *
 * Pelajaran hang (2026-11-18): page.evaluate pada halaman yang main-thread-nya
 * diblokir situs (pasca-arming) menggantung tanpa batas dan menjaga proses
 * tetap hidup. Aturan harness: JANGAN PERNAH evaluate di halaman sibuk —
 * piksel via page.screenshot (compositor, tetap bekerja), census via halaman
 * pembantu idle yang memuat PNG sebagai data-URL.
 *
 * Watchdog global 240 dtk; semua screenshot timeout 10 dtk.
 * Output: runs/stage79-zacamil/{tau0,mid,end}.png, samples/, timeline.json
 */
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';

const OUT = path.resolve('runs/stage79-zacamil');
const REF = path.join(OUT, 'reference');
const URL_ = 'https://coloniazacamil.com/';
const WATCHDOG_MS = 300000;
const SHOT_TIMEOUT = 10000;
// Koleksi di module-scope: watchdog menulis timeline PARSIAL sebelum keluar
// (exit(1) tidak boleh membuang bukti yang sudah terkumpul — pelajaran run
// 240s: 29 sampel screenshot tersimpan tetapi sensus hilang).
const COLLECTED = { tau0: null, samples: [], mid: null, endTau: null, endCensus: null };

function writeTimeline(partial) {
  const s = COLLECTED.samples.filter((x) => x.census);
  const band = (values) => (values.length ? { min: Math.min(...values), max: Math.max(...values) } : null);
  const timeline = {
    url: URL_,
    generatedAt: new Date().toISOString(),
    partial,
    tau0: COLLECTED.tau0,
    mid: COLLECTED.mid,
    end: { tau: COLLECTED.endTau, census: COLLECTED.endCensus },
    samples: COLLECTED.samples,
    ambientBand: s.length >= 4 ? {
      ratio: band(s.map((x) => x.census.ratio)),
      luminance: band(s.map((x) => x.census.luminance)),
      centroidX: band(s.map((x) => x.census.centroidX).filter((v) => v !== null)),
      centroidY: band(s.map((x) => x.census.centroidY).filter((v) => v !== null)),
    } : null,
    note: 'kamera transien — frame anchor = screenshot sampel saat itu; census via halaman pembantu idle (anti-hang)',
  };
  fs.writeJsonSync(path.join(OUT, 'timeline.json'), timeline, { spaces: 2 });
}

async function censusImage(page, buffer) {
  const dataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
  return Promise.race([
    page.evaluate(async (src) => {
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
  setTimeout(() => { console.error('[s79] watchdog 300s — tulis timeline parsial, hentikan jujur'); writeTimeline(true); process.exit(1); }, WATCHDOG_MS).unref();
  await fs.ensureDir(REF);
  const sampleDir = path.join(OUT, 'samples');
  await fs.remove(sampleDir).catch(() => {});
  await fs.ensureDir(sampleDir);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  const helper = await browser.newPage({ viewport: { width: 320, height: 320 } });
  await helper.goto('about:blank');

  await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(4000);
  const tau0Buf = await page.screenshot({ timeout: SHOT_TIMEOUT });
  await fs.writeFile(path.join(REF, 'tau0.png'), tau0Buf);
  const tau0 = await censusImage(helper, tau0Buf);
  COLLECTED.tau0 = { file: 'tau0.png', census: tau0 };
  console.log('[s79] tau0 (hero):', JSON.stringify(tau0));

  // Arming berantai (iterasi 3): Discover → tunggu kabut intro → pilih rute
  // (thumbnail aerial di pill bawah) → PRESENT (mulai tur terpandu) → sampel.
  const button = page.locator('button, a', { hasText: 'Discover' }).first();
  const href = await button.evaluate((el) => el.closest('a[href]')?.getAttribute('href') ?? '').catch(() => 'lookup failed');
  if (href && !href.startsWith('#')) throw new Error(`arming ditolak: navigasi ke ${href}`);
  const t0 = Date.now();
  await button.click({ timeout: 5000 });
  console.log('[s79] arming-1 Discover ok — tunggu kabut intro 7 dtk');
  await page.waitForTimeout(7000);
  // Pilih rute: kandidat selector thumbnail/aerial di pill bawah.
  const routeCandidates = [
    'img[src*="route"]',
    '[class*="route"] img',
    'button:has(img[src*="thumb"])',
    'img[src*="thumb"]',
  ];
  let routeClicked = '';
  for (const selector of routeCandidates) {
    const loc = page.locator(selector).first();
    if (await loc.count().catch(() => 0)) {
      try { await loc.click({ timeout: 3000 }); routeClicked = selector; break; } catch {}
    }
  }
  console.log(`[s79] arming-2 route: ${routeClicked || 'TIDAK ADA kandidat selector cocok'}`);
  // PRESENT: mulai tur.
  const present = page.locator('button, a, div[role="button"]', { hasText: 'PRESENT' }).first();
  const presentCount = await present.count().catch(() => 0);
  if (presentCount) {
    await present.click({ timeout: 3000 });
    console.log('[s79] arming-3 PRESENT ok — tur terpandu mulai');
  } else {
    console.log('[s79] arming-3: [PRESENT] tidak ditemukan — sampling explorer steady saja');
  }

  const samples = [];
  let stableStreak = 0;
  let endTau = null;
  for (let tau = 4000; tau <= 150000; tau += 4000) {
    const wait = t0 + tau - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    let buf;
    try { buf = await page.screenshot({ timeout: 45000 }); }
    catch (error) { console.log(`[s79] tau=${tau}: screenshot gagal (${String(error).slice(0, 60)})`); continue; }
    const file = path.join(sampleDir, `tau_${String(tau).padStart(5, '0')}.png`);
    await fs.writeFile(file, buf);
    const c = await censusImage(helper, buf);
    const prev = samples[samples.length - 1]?.census;
    const delta = c && prev ? Math.abs(c.ratio - prev.ratio) + Math.abs(c.luminance - prev.luminance) * 0.05 : 1;
    samples.push({ tau, census: c, deltaFromPrev: Number(delta.toFixed(4)), file: path.relative(OUT, file) });
    COLLECTED.samples.push(samples[samples.length - 1]);
    if (!c) { console.log(`[s79] tau=${tau}: census timeout (sampel tetap disimpan)`); continue; }
    console.log(`[s79] tau=${tau / 1000}s ratio=${c.ratio.toFixed(4)} lum=${c.luminance.toFixed(1)} d=${delta.toFixed(4)}`);
    stableStreak = delta < 0.002 ? stableStreak + 1 : 0;
    if (stableStreak >= 2) { endTau = samples[Math.max(0, samples.length - 2)].tau; break; }
  }
  const usable = samples.filter((s) => s.census);
  if (endTau === null) endTau = usable[usable.length - 1]?.tau ?? 0;

  const firstHalf = usable.slice(0, Math.max(1, Math.floor(usable.length / 2)));
  const mid = [...firstHalf].sort((a, b) => b.deltaFromPrev - a.deltaFromPrev)[0] ?? usable[0];
  const endSample = samples.find((s) => s.tau === endTau) ?? usable[usable.length - 1];
  COLLECTED.mid = mid ? { tau: mid.tau, census: mid.census, deltaFromPrev: mid.deltaFromPrev, file: mid.file } : null;
  COLLECTED.endTau = endSample?.tau ?? endTau;
  COLLECTED.endCensus = endSample?.census ?? null;

  if (mid?.file) await fs.copy(path.join(OUT, mid.file), path.join(REF, 'mid.png'));
  if (endSample?.file) await fs.copy(path.join(OUT, endSample.file), path.join(REF, 'end.png'));

  await browser.close();
  COLLECTED.tau0 = { file: 'tau0.png', census: tau0 };
  writeTimeline(false);
  console.log('[s79] selesai → runs/stage79-zacamil/timeline.json');
}

main().catch((error) => { console.error('[s79] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
