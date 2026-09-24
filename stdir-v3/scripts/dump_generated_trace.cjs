/**
 * Tracer halaman GENERATED untuk evaluator v3.
 * Grid scroll = 25 px (sama seperti trace referensi v3), dump per `[data-node]`:
 * rect, transform computed (mentah), clip-path, opacity, textAlign, scrollLeft.
 *
 * + h-pass (paritas protokol sensor): sweep scrollLeft tiap scroller horizontal
 *   → hsamples [{id, sl, maxSl, frames:[{sl, x per node}]}] — menutup false-fire
 *   FROZEN_CONTAINER_F6 (gen "frozen" padahal scrollable).
 *
 * Pemakaian: node dump_generated_trace.cjs [url] [outJson]
 * Default  : http://127.0.0.1:4196 → /tmp/opencode/gen_trace.json
 */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
const fs = require('fs');

const URL = process.argv[2] ?? 'http://127.0.0.1:4196';
const OUT = process.argv[3] ?? '/tmp/opencode/gen_trace.json';

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1911, height: 988 } });
  await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(1800);

  const meta = await page.evaluate(() => ({
    docH: document.documentElement.scrollHeight,
    maxScroll: document.documentElement.scrollHeight - window.innerHeight,
  }));
  const step = 25;
  const samples = [];
  for (let y = 0; y <= meta.maxScroll; y += step) {
    await page.evaluate((target) => window.scrollTo(0, target), y);
    await page.waitForTimeout(45);
    const nodes = await page.evaluate(() => {
      const out = {};
      for (const el of document.querySelectorAll('[data-node]')) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        out[el.getAttribute('data-node')] = {
          x: Math.round(r.x * 100) / 100,
          y: Math.round((r.y + window.scrollY) * 100) / 100,
          w: Math.round(r.width * 100) / 100,
          h: Math.round(r.height * 100) / 100,
          t: cs.transform === 'none' ? null : cs.transform,
          clip: cs.clipPath === 'none' ? null : cs.clipPath,
          o: Number(cs.opacity),
          ta: cs.textAlign,
          ff: cs.fontFamily,
          fs: Number.parseFloat(cs.fontSize) || 16,
          fw: cs.fontWeight,
          col: /rgba\(0, 0, 0, 0\)|transparent/.test(cs.color) ? null : cs.color,
          bg: /rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) ? null : cs.backgroundColor,
          sl: el.scrollLeft || 0,
        };
      }
      return out;
    });
    samples.push({ y, progress: Math.round((y / meta.docH) * 1e6) / 1e6, nodes });
  }

  // ── h-pass: sweep tiap scroller horizontal (protokol setara sensor) ──────
  const hsamples = await page.evaluate(async () => {
    const scrollers = [];
    for (const el of document.querySelectorAll('[data-node]')) {
      const cs = getComputedStyle(el);
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        scrollers.push(el);
      }
    }
    const out = [];
    for (const sc of scrollers) {
      const id = sc.getAttribute('data-node');
      const maxSl = sc.scrollWidth - sc.clientWidth;
      const frames = [];
      const N = 12;
      for (let i = 0; i <= N; i++) {
        const sl = Math.round((maxSl * i) / N);
        sc.scrollLeft = sl;
        await new Promise((r) => setTimeout(r, 60));
        const nodes = {};
        for (const el of sc.querySelectorAll('[data-node]')) {
          const r = el.getBoundingClientRect();
          nodes[el.getAttribute('data-node')] = { x: Math.round(r.x * 100) / 100 };
        }
        nodes[id] = { x: Math.round(sc.getBoundingClientRect().x * 100) / 100, sl };
        frames.push({ sl, nodes });
      }
      sc.scrollLeft = 0;
      out.push({ id, maxSl, frames });
    }
    return out;
  });

  fs.writeFileSync(OUT, JSON.stringify({ ...meta, step, samples, hsamples }));
  const size = fs.statSync(OUT).size;
  console.log(`gen trace: ${samples.length} sampel, ${Object.keys(samples[0].nodes).length} node, hpass=${hsamples.length} scroller, ${(size / 1e6).toFixed(1)} MB → ${OUT}`);
  await browser.close();
})();
