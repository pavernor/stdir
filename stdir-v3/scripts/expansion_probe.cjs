/** Ukur perilaku ekspansi kartu: halaman generated vs referensi, fraksi sama. */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');

async function series(url, selector, wait) {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto(url, { waitUntil: 'load', timeout: 60000 });
  await p.waitForTimeout(wait);
  const rows = [];
  for (const f of [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.7, 1]) {
    const max = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await p.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await p.waitForTimeout(650);
    const m = await p.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const n = cs.transform.includes('matrix') ? cs.transform.slice(cs.transform.indexOf('(')+1, -1).split(',').map(Number) : null;
      const rx = n && n.length === 16 ? Math.round(Math.acos(Math.max(-1, Math.min(1, n[5]))) * 180 / Math.PI) : (n && n.length === 6 ? Math.round(Math.atan2(n[1], n[0]) * 180 / Math.PI) : null);
      return {
        w: Math.round(r.width), h: Math.round(r.height), rx,
        clip: cs.clipPath === 'none' ? 'open' : cs.clipPath.slice(6, 14),
        vis: r.top < window.innerHeight && r.bottom > 0,
        topDoc: Math.round(r.top + window.scrollY),
      };
    }, selector);
    rows.push({ f, ...m });
  }
  await b.close();
  return rows;
}

(async () => {
  console.log('── GENERATED (:4196) — kartu wrapper q0.1.0.0.1.0.3.1.0.0');
  const g = await series('http://127.0.0.1:4196', '[data-node="q0.1.0.0.1.0.3.1.0.0"]', 1500);
  for (const r of g) console.log(`  f=${r.f.toFixed(2)} w=${r.w} h=${r.h} rx=${r.rx}° clip=${r.clip} topDoc=${r.topDoc} vis=${r.vis}`);
  console.log('\n── REFERENSI (live) — .card__inner pertama');
  const r2 = await series('https://www.wearecollins.com/', '.card__inner', 3500);
  for (const r of r2) console.log(`  f=${r.f.toFixed(2)} w=${r.w} h=${r.h} rx=${r.rx}° clip=${r.clip.slice(0,12)} topDoc=${r.topDoc} vis=${r.vis}`);
})();