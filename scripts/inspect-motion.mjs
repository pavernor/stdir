/**
 * Motion inventory v2 — stable keys, stationary control, mechanism classification.
 *
 * For every element it samples x/width/height across scroll progress, compares to
 * the first sample, and reports non-flow movers. A second sample at the same
 * scroll position separates scroll-linked movement from time-based animation.
 *
 * Usage: node scripts/inspect-motion.mjs <url> --scan
 */
import { chromium } from 'playwright';

const url = process.argv[2];
const browser = await chromium.launch({ headless: true, args: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url, { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(2500);
await page.evaluate(() => document.fonts.ready).catch(() => undefined);

const snapshot = async () =>
  page.evaluate(() => {
    const out = [];
    const counts = new Map();
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const tag = el.tagName.toLowerCase();
      const cls = (el.getAttribute('class') ?? '').slice(0, 44);
      const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 24);
      const base = `${tag}|${cls}|${text}`;
      const occurrence = counts.get(base) ?? 0;
      counts.set(base, occurrence + 1);
      const cs = getComputedStyle(el);
      out.push({
        key: `${base}#${occurrence}`,
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
        transform: cs.transform === 'none' ? '' : cs.transform.slice(0, 80),
        scale: cs.scale === 'none' ? '' : cs.scale,
        translate: cs.translate === 'none' ? '' : cs.translate,
        rotate: cs.rotate === 'none' ? '' : cs.rotate,
        animation: cs.animationName === 'none' ? '' : cs.animationName.slice(0, 30),
        animTimeline: (cs.animationTimeline ?? 'auto') === 'auto' ? '' : cs.animationTimeline,
        transition: cs.transitionDuration === '0s' ? '' : `${cs.transitionProperty.split(',')[0]?.trim()} ${cs.transitionDuration}`,
      });
    }
    return out;
  });

const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
const fractions = [0, 0.15, 0.3, 0.4, 0.5, 0.6, 0.75, 0.9, 1];
const samples = [];
for (const fraction of fractions) {
  await page.evaluate((y) => window.scrollTo(0, y), Math.round(maxScroll * fraction));
  await page.waitForTimeout(650);
  samples.push({ fraction, rows: await snapshot() });
}
// Stationary control: same scroll position, later in time.
await page.evaluate((y) => window.scrollTo(0, y), Math.round(maxScroll * 0.5));
await page.waitForTimeout(2200);
const control = await snapshot();

const first = samples[0];
const byKeyFirst = new Map(first.rows.map((row) => [row.key, row]));
const controlByKey = new Map(control.map((row) => [row.key, row]));

const movers = new Map();
for (const sample of samples.slice(1)) {
  for (const row of sample.rows) {
    const origin = byKeyFirst.get(row.key);
    if (!origin) {
      // Element only appears later; record appearance.
      const entry = movers.get(row.key) ?? { row, samples: [], appeared: true };
      entry.samples.push({ at: sample.fraction, dx: 0, dw: 0, dh: 0, ...row });
      movers.set(row.key, entry);
      continue;
    }
    const dx = row.x - origin.x;
    const dw = row.w - origin.w;
    const dh = row.h - origin.h;
    if (Math.abs(dx) < 24 && Math.abs(dw) < 16 && Math.abs(dh) < 16) continue;
    const entry = movers.get(row.key) ?? { row, samples: [], appeared: false };
    entry.samples.push({ at: sample.fraction, dx, dw, dh, ...row });
    movers.set(row.key, entry);
  }
}

console.log(`[scan] scrollHeight=${maxScroll + 900}px elements=${first.rows.length} non-flow movers=${movers.size}\n`);
const amplitude = (entry) => Math.max(...entry.samples.map((s) => Math.max(Math.abs(s.dx), Math.abs(s.dw), Math.abs(s.dh))));
const ranked = [...movers.entries()].sort((a, b) => amplitude(b[1]) - amplitude(a[1]));

for (const [key, entry] of ranked.slice(0, 20)) {
  const controlRow = controlByKey.get(key);
  const controlDelta = controlRow && entry.row
    ? Math.max(Math.abs(controlRow.x - entry.row.x), Math.abs(controlRow.w - entry.row.w), Math.abs(controlRow.h - entry.row.h))
    : null;
  const mechanisms = new Set();
  for (const sample of entry.samples) {
    if (sample.transform.includes('matrix3d')) mechanisms.add('matrix3d');
    else if (sample.transform.startsWith('matrix')) mechanisms.add('matrix2d');
    if (sample.scale) mechanisms.add(`scale:${sample.scale}`);
    if (sample.translate) mechanisms.add(`translate:${sample.translate}`);
    if (sample.rotate) mechanisms.add(`rotate:${sample.rotate}`);
    if (sample.animation) mechanisms.add(`keyframes:${sample.animation}`);
    if (sample.animTimeline) mechanisms.add(`animation-timeline:${sample.animTimeline}`);
    if (sample.transition) mechanisms.add(`transition:${sample.transition}`);
  }
  if (entry.appeared) mechanisms.add('appears-later');
  console.log(`— ${key}`);
  console.log(`    amplitude≈${amplitude(entry)}px  stationary-drift=${controlDelta}px  mechanisms=[${[...mechanisms].join(' | ')}]`);
  for (const sample of entry.samples.slice(0, 6)) {
    console.log(`      s=${sample.at.toFixed(2)} dx=${String(sample.dx).padStart(6)} dw=${String(sample.dw).padStart(5)} dh=${String(sample.dh).padStart(5)} y=${sample.y} ` +
      `t=${sample.transform.slice(0, 60)} animTl=${sample.animTimeline} an=${sample.animation} tr=${sample.transition}`);
  }
  console.log('');
}
await browser.close();