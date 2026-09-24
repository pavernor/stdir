// Temukan player media (custom element / shadow) + ukur skalanya lintas scroll
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('https://wearecollins.com/', { waitUntil: 'networkidle', timeout: 180000 });
  await p.waitForTimeout(6000);
  const inv = await p.evaluate(() => {
    const customs = [];
    for (const el of document.querySelectorAll('*')) {
      const t = el.tagName;
      if (t.includes('-')) {
        const r = el.getBoundingClientRect();
        if (r.width > 400) customs.push({ tag: t.toLowerCase(), y: Math.round(r.y + window.scrollY), w: Math.round(r.width), h: Math.round(r.height), shadow: !!el.shadowRoot });
      }
    }
    const vids = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.shadowRoot) for (const v of el.shadowRoot.querySelectorAll('video')) vids.push({ host: el.tagName.toLowerCase(), paused: v.paused });
    }
    return { customs, vids, iframes: document.querySelectorAll('iframe').length };
  });
  console.log('custom elements lebar>400:', JSON.stringify(inv.customs, null, 0).slice(0, 600));
  console.log('video dalam shadow:', JSON.stringify(inv.vids), '| iframe:', inv.iframes);

  // ukur elemen media utama lintas scroll (custom player pertama / fallback img)
  const targetSel = inv.customs.find(c => c.shadow || /player|video|media/.test(c.tag));
  for (const y of [1600, 1900, 2200, 2500, 2800, 3100]) {
    await p.evaluate((yy) => window.scrollTo(0, yy), y);
    await p.waitForTimeout(1300);
    const m = await p.evaluate((sel) => {
      const els = [...document.querySelectorAll('*')].filter(e => e.tagName.includes('-'));
      const el = els.find(e => (e.getBoundingClientRect().width > 500));
      const big = els.map(e => ({ tag: e.tagName.toLowerCase(), r: e.getBoundingClientRect(), tr: getComputedStyle(e).transform.slice(0, 40) })).filter(x => x.r.width > 500).slice(0, 3);
      return { scroll: Math.round(window.scrollY), big: big.map(x => ({ tag: x.tag, y: Math.round(x.r.y + window.scrollY), w: Math.round(x.r.width), h: Math.round(x.r.height), tr: x.tr })) };
    }, targetSel);
    console.log(JSON.stringify(m));
  }
  await b.close();
})();
