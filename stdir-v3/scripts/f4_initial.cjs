const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');
(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('http://127.0.0.1:4196', { waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const m = await p.evaluate(() => {
    const el = document.querySelector('[data-node="q0.1.0.0.1.0.3.1.0.0"]');
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const t = cs.transform;
    const n = t.includes('matrix') ? t.slice(t.indexOf('(')+1, -1).split(',').map(Number) : null;
    const rx = n && n.length === 16 ? Math.round(Math.acos(Math.max(-1, Math.min(1, n[5]))) * 180 / Math.PI) : (n && n.length === 6 ? Math.round(Math.atan2(n[1], n[0]) * 180 / Math.PI) : 0);
    return { rx, h: Math.round(r.height), w: Math.round(r.width), inlineT: (el.style.transform || '(kosong)').slice(0, 44) };
  });
  console.log('scroll 0 → rx =', m.rx, '° | h =', m.h, 'px | w =', m.w, 'px | inline:', m.inlineT);
  console.log('referensi scroll 0 → 50°, 332 px (tilted ✓)');
  await b.close();
})();