/** Probe mux-player di halaman generated: ukuran/posisi/opacity per scroll. */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('http://127.0.0.1:4196', { waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const rows = [];
  for (const f of [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1]) {
    const max = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await p.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await p.waitForTimeout(500);
    const m = await p.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('[data-node^="q0.1.0.0.1.0.1.0.0.0"]')) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        out.push({
          id: el.getAttribute('data-node').slice(-8), tag: el.tagName,
          x: Math.round(r.x), yDoc: Math.round(r.top + window.scrollY),
          w: Math.round(r.width), h: Math.round(r.height),
          mt: cs.marginTop, minH: cs.minHeight, hStyle: el.style.height || '-', o: Number(cs.opacity).toFixed(2),
        });
      }
      return out;
    });
    rows.push({ f, nodes: m });
  }
  for (const r of rows) {
    console.log(`f=${r.f.toFixed(2)}`);
    for (const n of r.nodes) console.log(`   ${n.id.padEnd(9)} ${n.tag.padEnd(10)} x=${String(n.x).padStart(5)} yDoc=${String(n.yDoc).padStart(5)} w=${String(n.w).padStart(5)} h=${String(n.h).padStart(5)} mt=${n.mt.padEnd(8)} minH=${n.minH.padEnd(9)} style.h=${n.hStyle} o=${n.o}`);
  }
  await b.close();
})();