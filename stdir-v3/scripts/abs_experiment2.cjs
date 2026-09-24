const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1911, height: 988 } });
  await page.goto('http://127.0.0.1:4196', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  const stats = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-node]')];
    const info = els.map((el) => {
      const r = el.getBoundingClientRect();
      let p = el.parentElement, pid = null;
      while (p) { const a = p.getAttribute && p.getAttribute('data-node'); if (a) { pid = a; break; } p = p.parentElement; }
      return { el, id: el.getAttribute('data-node'), x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height, pid };
    });
    const byId = new Map(info.map((o) => [o.id, o]));
    let placed = 0;
    for (const it of info) {
      const par = it.pid ? byId.get(it.pid) : null;
      const left = par ? it.x - par.x : it.x;
      const top = par ? it.y - par.y : it.y;
      it.el.style.position = 'absolute';
      it.el.style.left = `${Math.round(left * 100) / 100}px`;
      it.el.style.top = `${Math.round(top * 100) / 100}px`;
      if (it.w > 0) it.el.style.width = `${Math.round(it.w * 100) / 100}px`;
      if (it.h > 0) it.el.style.height = `${Math.round(it.h * 100) / 100}px`;
      it.el.style.margin = '0';
      placed += 1;
    }
    const root = document.querySelector('#root > div');
    if (root) { root.style.position = 'relative'; root.style.height = '5658px'; root.style.minHeight = '5658px'; root.style.overflow = 'visible'; }
    document.body.style.height = '5658px';
    return { placed, docH: document.documentElement.scrollHeight };
  });
  console.log('ditempatkan:', stats.placed, '| docH:', stats.docH);
  const vis = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-node]')];
    const vis = els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < window.innerHeight; }).length;
    const onPage = els.filter((el) => { const r = el.getBoundingClientRect(); return (r.top + window.scrollY) < document.documentElement.scrollHeight && r.width > 2; }).length;
    return { total: els.length, visibleInViewport: vis, onPage };
  });
  console.log(JSON.stringify(vis));
  for (const f of [0, 0.35, 0.5]) {
    const max = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await page.waitForTimeout(700);
    await page.screenshot({ path: `/tmp/opencode/absexp2-${String(f).replace('.', '')}.png` });
  }
  console.log('screenshots ok');
  await browser.close();
})();
