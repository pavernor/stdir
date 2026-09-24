/** A/B/C: referensi vs layout flow (lama) vs measured (baru). */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');

const pages = [
  { tag: 'ref', url: 'https://wearecollins.com/', wait: 3500 },
  { tag: 'flow', url: 'http://127.0.0.1:4197', wait: 1500 },
  { tag: 'measured', url: 'http://127.0.0.1:4196', wait: 1500 },
];

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  for (const spec of pages) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await p.goto(spec.url, { waitUntil: 'load', timeout: 60000 });
    await p.waitForTimeout(spec.wait);
    if (spec.tag !== 'ref') {
      const m = await p.evaluate(() => {
        const els = [...document.querySelectorAll('[data-node]')];
        const docH = document.documentElement.scrollHeight;
        const vis = els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < window.innerHeight; }).length;
        const onPage = els.filter((el) => { const r = el.getBoundingClientRect(); return (r.top + window.scrollY) < docH + 50 && r.width > 2; }).length;
        const card = document.querySelector('[data-node="q0.1.0.0.1.0.3.1.0.0"]');
        const cr = card ? card.getBoundingClientRect() : null;
        return { total: els.length, visibleInViewport: vis, onPage,
                 card: cr ? [Math.round(cr.x), Math.round(cr.y + window.scrollY), Math.round(cr.width), Math.round(cr.height)] : null };
      });
      console.log(`${spec.tag.padEnd(9)} → ${JSON.stringify(m)}`);
    }
    for (const f of [0, 0.5]) {
      const max = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      await p.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
      await p.waitForTimeout(spec.tag === 'ref' ? 1100 : 800);
      await p.screenshot({ path: `/tmp/opencode/abc-${spec.tag}-${String(f).replace('.', '')}.png` });
    }
    await p.close();
  }
  await browser.close();
})();