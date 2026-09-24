// Audit perilaku nav & video referensi live lintas scroll
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('https://wearecollins.com/', { waitUntil: 'networkidle', timeout: 180000 });
  await p.waitForTimeout(6000);
  const probe = () => p.evaluate(() => {
    const nav = document.querySelector('header, nav') ?? document.querySelector('a[href="/"]');
    const navEl = document.querySelector('header') ?? document.querySelector('nav');
    const vid = document.querySelector('video');
    const vr = vid ? vid.getBoundingClientRect() : null;
    const mux = vid ? vid.closest('mux-player') : null;
    const mr = mux ? mux.getBoundingClientRect() : null;
    // img blur-up dekat video (y 800-1100)
    let blur = null;
    for (const img of document.querySelectorAll('img')) {
      const r = img.getBoundingClientRect();
      const ay = r.y + window.scrollY;
      if (r.width > 1000 && ay > 700 && ay < 1200) {
        const cs = getComputedStyle(img);
        blur = { y: Math.round(ay), w: Math.round(r.width), h: Math.round(r.height), op: cs.opacity, vis: cs.visibility, disp: cs.display };
        break;
      }
    }
    return {
      scroll: Math.round(window.scrollY),
      nav: navEl ? { y: Math.round(navEl.getBoundingClientRect().y), pos: getComputedStyle(navEl).position, tag: navEl.tagName } : null,
      video: vr ? { y: Math.round(vr.y + window.scrollY), w: Math.round(vr.width), h: Math.round(vr.height), transform: getComputedStyle(vid).transform.slice(0, 60) } : null,
      mux: mr ? { y: Math.round(mr.y + window.scrollY), w: Math.round(mr.width), h: Math.round(mr.height) } : null,
      blur,
    };
  });
  for (const y of [0, 400, 800, 1200, 1600, 2000, 2400]) {
    await p.evaluate((yy) => window.scrollTo(0, yy), y);
    await p.waitForTimeout(1200);
    console.log(JSON.stringify(await probe()));
  }
  await b.close();
})();
