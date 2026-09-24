// Kalibrasi defek #3: ukur jadwal scrub shelf referensi (live) —
// posisi x kartu pada scroll vertikal identik dengan screenshot step_*.
const { chromium } = require('playwright');

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('https://wearecollins.com/', { waitUntil: 'networkidle', timeout: 180000 });
  await p.waitForTimeout(6000); // font + GSAP init
  const maxScroll = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  console.log('maxScroll referensi live =', maxScroll);

  // temukan wadah kartu: img lebar ~330-420 pada shelf works
  const measure = async () => p.evaluate(() => {
    const out = [];
    for (const img of document.querySelectorAll('img')) {
      const r = img.getBoundingClientRect();
      if (r.width > 300 && r.width < 430 && r.height > 200 && r.bottom > 0 && r.top < window.innerHeight) {
        out.push(Math.round(r.x));
      }
    }
    return [...new Set(out)].sort((a, b) => a - b);
  });

  for (const y of [1167, 1750, 2334, 2917, 3501, 4084]) {
    await p.evaluate((yy) => window.scrollTo(0, yy), y);
    await p.waitForTimeout(2500);
    console.log('scroll', y, '→ x kartu:', JSON.stringify(await measure()));
  }
  await b.close();
})();
