const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
const fs = require('fs');
(async () => {
  const ref = JSON.parse(fs.readFileSync('runs/demo/wearecollins-v3/trace.json', 'utf8'));
  const refRect = {};
  for (const e of ref.elements) refRect[e.id] = e.rect; // [x,y,w,h] doc-space
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1911, height: 988 } });
  await page.goto('http://127.0.0.1:4196', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  const stats = await page.evaluate((rects) => {
    const els = [...document.querySelectorAll('[data-node]')];
    const info = els.map((el) => {
      let p = el.parentElement, pid = null;
      while (p) { const a = p.getAttribute && p.getAttribute('data-node'); if (a) { pid = a; break; } p = p.parentElement; }
      return { el, id: el.getAttribute('data-node'), pid };
    });
    const byId = new Map(info.map((o) => [o.id, o]));
    let placed = 0, skipped = 0;
    for (const it of info) {
      const r = rects[it.id];
      if (!r) { skipped++; continue; }
      // cari leluhur terdekat yang punya rect referensi
      let par = it.pid ? byId.get(it.pid) : null, pr = par ? rects[par.id] : null;
      let guard = 0;
      while (par && !pr && guard++ < 20) { par = par.pid ? byId.get(par.pid) : null; pr = par ? rects[par.id] : null; }
      const left = pr ? r[0] - pr[0] : r[0];
      const top = pr ? r[1] - pr[1] : r[1];
      it.el.style.position = 'absolute';
      it.el.style.left = `${Math.round(left * 100) / 100}px`;
      it.el.style.top = `${Math.round(top * 100) / 100}px`;
      if (r[2] > 0) it.el.style.width = `${Math.round(r[2] * 100) / 100}px`;
      if (r[3] > 0) it.el.style.height = `${Math.round(r[3] * 100) / 100}px`;
      it.el.style.margin = '0';
      placed++;
    }
    const root = document.querySelector('#root > div');
    if (root) { root.style.position = 'relative'; root.style.height = '5658px'; root.style.minHeight = '5658px'; root.style.overflow = 'visible'; }
    document.body.style.height = '5658px';
    return { placed, skipped, docH: document.documentElement.scrollHeight };
  }, refRect);
  console.log('ditempatkan:', stats.placed, '| dilewati (tak ada rect ref):', stats.skipped, '| docH:', stats.docH);
  const vis = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-node]')];
    const vis = els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < window.innerHeight; }).length;
    const onPage = els.filter((el) => { const r = el.getBoundingClientRect(); return (r.top + window.scrollY) < document.documentElement.scrollHeight + 50 && r.width > 2; }).length;
    return { total: els.length, visibleInViewport: vis, onPage };
  });
  console.log(JSON.stringify(vis));
  for (const f of [0, 0.35, 0.5, 1]) {
    const max = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await page.waitForTimeout(700);
    await page.screenshot({ path: `/tmp/opencode/absexp3-${String(f).replace('.', '')}.png` });
  }
  console.log('screenshots ok');
  await browser.close();
})();
