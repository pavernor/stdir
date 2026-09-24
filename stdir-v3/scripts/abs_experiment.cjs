/**
 * Eksperimen: apakah penempatan ABSOLUT dari rect terukur membuat halaman
 * generated menampilkan konten? (dijalankan di halaman hidup, tanpa ubah kode)
 */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
const fs = require('fs');

(async () => {
  const dump = JSON.parse(fs.readFileSync('/tmp/opencode/gen_trace.json', 'utf8'));
  const base = dump.samples[0].nodes;
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1911, height: 988 } });
  await page.goto('http://127.0.0.1:4196', { waitUntil: 'load' });
  await page.waitForTimeout(1500);

  const stats = await page.evaluate((nodes) => {
    let placed = 0;
    for (const [id, n] of Object.entries(nodes)) {
      const el = document.querySelector(`[data-node="${id}"]`);
      if (!el) continue;
      el.style.position = 'absolute';
      el.style.left = `${n.x}px`;
      el.style.top = `${n.y}px`;
      if (n.w > 0) el.style.width = `${n.w}px`;
      if (n.h > 0) el.style.height = `${n.h}px`;
      el.style.margin = '0';
      placed += 1;
    }
    // root: tinggi = tinggi dokumen terukur
    const root = document.querySelector('#root > div') || document.querySelector('#root');
    if (root) {
      root.style.position = 'relative';
      root.style.height = '5658px';
      root.style.minHeight = '5658px';
      root.style.overflow = 'visible';
    }
    document.body.style.height = '5658px';
    return { placed, docH: document.documentElement.scrollHeight };
  }, base);
  console.log('ditempatkan absolut:', stats.placed, '| docH:', stats.docH);

  await page.waitForTimeout(800);
  const vis = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-node]')];
    const visible = els.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < window.innerHeight;
    }).length;
    const onPage = els.filter((el) => {
      const r = el.getBoundingClientRect();
      const topDoc = r.top + window.scrollY;
      return topDoc < document.documentElement.scrollHeight && r.width > 2;
    }).length;
    return { total: els.length, visibleInViewport: visible, onPage };
  });
  console.log(JSON.stringify(vis));

  for (const f of [0, 0.35, 0.5]) {
    const max = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await page.waitForTimeout(700);
    await page.screenshot({ path: `/tmp/opencode/absexp-${String(f).replace('.', '')}.png` });
  }
  console.log('screenshot: /tmp/opencode/absexp-*.png');
  await browser.close();
})();