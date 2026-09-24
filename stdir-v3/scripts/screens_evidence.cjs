/** Bukti visual build terkini: 3 fase ekspansi + perbandingan ref vs gen. */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
const OUT = '/home/alvn/Documents/Riset/OpenCode/runs/demo/wearecollins-v3/proof';

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });

  // 1) Generated: tiga fase kartu (tilted → transisi → terbuka) + dua posisi penuh
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('http://127.0.0.1:4196', { waitUntil: 'load', timeout: 60000 });
  await p.waitForTimeout(2000);
  const max = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  for (const f of [0.30, 0.44, 0.50]) {
    await p.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await p.waitForTimeout(900);
    await p.screenshot({ path: `${OUT}/phase-${String(f).replace('.', '')}.png` });
  }
  const snap = await p.evaluate(() => {
    const el = document.querySelector('[data-node="q0.1.0.0.1.0.3.1.0.0"]');
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const n = cs.transform.includes('matrix') ? cs.transform.slice(cs.transform.indexOf('(')+1, -1).split(',').map(Number) : null;
    const rx = n && n.length === 16 ? Math.round(Math.acos(Math.max(-1, Math.min(1, n[5]))) * 180 / Math.PI) : 0;
    return { rx, h: Math.round(r.height), clip: cs.clipPath === 'none' ? 'open' : cs.clipPath.slice(0, 22) };
  });
  console.log('kartu di f=0.50 →', JSON.stringify(snap));
  for (const f of [0, 0.5]) {
    await p.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
    await p.waitForTimeout(800);
    await p.screenshot({ path: `${OUT}/gen-full-${String(f).replace('.', '')}.png` });
  }
  await p.close();

  // 2) Referensi pada posisi yang sama
  const r = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await r.goto('https://www.wearecollins.com/', { waitUntil: 'load', timeout: 60000 });
  await r.waitForTimeout(3500);
  const rmax = await r.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  for (const f of [0, 0.5]) {
    await r.evaluate((y) => window.scrollTo(0, y), Math.round(rmax * f));
    await r.waitForTimeout(1100);
    await r.screenshot({ path: `${OUT}/ref-full-${String(f).replace('.', '')}.png` });
  }
  await r.close();

  await b.close();
  console.log('screens ok →', OUT);
})();