// One-page font diagnostic: why does a compiled page pass or fail the `real_fonts_loaded` gate here?
// Usage (the page dir is any rendered probe dir):  node font-diag.mjs <dir-with-index.html> [display] [body]
// Prints every Google Fonts request with its status and every face in document.fonts with its status.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [dir, display = '', body = ''] = process.argv.slice(2);
// `--qa-url` opens the page the way blueprint-qa.ts does (`file://` + path.resolve()); the default uses
// pathToFileURL(). On Windows the two differ: `file://E:\dir\index.html` versus `file:///E:/dir/index.html`.
const qaUrl = process.argv.includes('--qa-url');
const pageUrl = qaUrl ? `file://${path.resolve(dir, 'index.html')}` : pathToFileURL(path.resolve(dir, 'index.html')).href;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const net = [];
page.on('response', (r) => {
  if (/fonts\.g(oogleapis|static)\.com/.test(r.url())) net.push(`${r.status()} ${r.request().resourceType()} ${r.url().replace(/\?.*$/, '?…').slice(0, 120)}`);
});
page.on('requestfailed', (r) => {
  if (/fonts\.g(oogleapis|static)\.com/.test(r.url())) net.push(`FAILED ${r.failure()?.errorText} ${r.url().slice(0, 120)}`);
});
const t0 = Date.now();
await page.goto(pageUrl, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
const ready = Date.now() - t0;
const faces = await page.evaluate(() =>
  Array.from(document.fonts)
    .map((f) => `${f.family} wght=${f.weight} ${f.status} range=${f.unicodeRange.slice(0, 24)}`)
    .sort(),
);
const loads = await page.evaluate(async (names) => {
  const out = {};
  for (const n of names) {
    if (!n) continue;
    try {
      const faces = await document.fonts.load(`48px "${n}"`, 'AaBbGg 0123');
      out[n] = faces.length;
    } catch (err) {
      out[n] = `error ${String(err).slice(0, 80)}`;
    }
  }
  return out;
}, [display, body]);
console.log(`host=${process.platform} | url=${qaUrl ? 'QA form' : 'fileURL form'}: ${page.url()} | document.fonts.ready after ${ready}ms | faces declared: ${faces.length}`);
console.log(`document.fonts.load("48px <name>") -> loaded faces: ${JSON.stringify(loads)}`);
// The same test the `real_fonts_loaded` gate runs: is the face distinguishable from every generic
// fallback by canvas glyph metrics? (This is what makes a font INSTALLED on the machine count.)
const widths = await page.evaluate((names) => {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const sample = 'Architecture of Light 0123456789 WMmwilQ&';
  const out = {};
  for (const name of names) {
    if (!name) continue;
    const row = {};
    for (const base of ['sans-serif', 'serif', 'monospace']) {
      ctx.font = `48px ${base}`;
      const baseW = ctx.measureText(sample).width;
      ctx.font = `48px "${name}", ${base}`;
      row[base] = Math.round((ctx.measureText(sample).width - baseW) * 10) / 10;
    }
    out[name] = { deltaVsBase: row, fontsCheck: document.fonts.check(`48px "${name}"`) };
  }
  return out;
}, [display, body]);
for (const [name, v] of Object.entries(widths)) console.log(`gate-style canvas test for "${name}": ${JSON.stringify(v)}`);
for (const f of faces) console.log(`  ${f}`);
console.log('network (Google Fonts):');
for (const n of net) console.log(`  ${n}`);
await browser.close();
