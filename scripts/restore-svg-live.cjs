// Pulihkan aset SVG untuk trace lama: ekstrak markup svg dari situs live,
// cocokkan ke node trace berdasarkan rect (x,w,h presisi; y toleran),
// tulis sebagai data-URI ke trace-bridged.json.
const { chromium } = require('playwright');
const fs = require('fs');

const TRACE = 'runs/demo/wearecollins-v3/trace-bridged.json';
const OUT = 'runs/demo/wearecollins-v3/assets/svg-live.json';

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1911, height: 988 } });
  await p.goto('https://wearecollins.com/', { waitUntil: 'networkidle', timeout: 180000 });
  await p.waitForTimeout(6000);

  // kumpulkan semua svg (flow normal — rect absolut stabil; nav fixed tetap y~25)
  const live = await p.evaluate(() => {
    const out = [];
    for (const svg of document.querySelectorAll('svg')) {
      const r = svg.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.width > 400) continue;
      const color = getComputedStyle(svg).color;
      let markup = svg.outerHTML;
      if (/currentColor/.test(markup)) markup = markup.replace(/currentColor/g, color);
      out.push({
        x: Math.round(r.x * 10) / 10, y: Math.round((r.y + window.scrollY) * 10) / 10,
        w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
        markup,
      });
    }
    return out;
  });
  // nav fixed: ukur juga pada scroll bawah agar rect nav (y kecil) terwakili
  await p.evaluate(() => window.scrollTo(0, 4000));
  await p.waitForTimeout(1500);
  const live2 = await p.evaluate(() => {
    const out = [];
    for (svg of document.querySelectorAll('svg')) {
      const r = svg.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.width > 400 || r.y > 120) continue; // hanya nav
      const color = getComputedStyle(svg).color;
      let markup = svg.outerHTML;
      if (/currentColor/.test(markup)) markup = markup.replace(/currentColor/g, color);
      out.push({ x: Math.round(r.x * 10) / 10, y: 25, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, markup });
    }
    return out;
  });
  const all = [...live, ...live2];
  console.log('svg live terkumpul:', all.length, '(nav:', live2.length + ')');

  const trace = JSON.parse(fs.readFileSync(TRACE, 'utf8'));
  const els = trace.elements ?? trace;
  const svgs = els.filter((e) => e.tag === 'svg' && !e.src);
  const used = new Set();
  let matched = 0;
  for (const e of svgs) {
    const [x, y, w, h] = e.rect;
    let best = -1, bestD = 1e9;
    all.forEach((cand, i) => {
      if (used.has(i)) return;
      if (Math.abs(cand.w - w) > 1.6 || Math.abs(cand.h - h) > 1.6 || Math.abs(cand.x - x) > 12) return;
      const d = Math.abs(cand.y - y);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best >= 0 && bestD < 140) {
      used.add(best);
      e.src = 'data:image/svg+xml,' + encodeURIComponent(all[best].markup);
      matched++;
      console.log('  cocok', e.id.slice(-22), w + 'x' + h, '@' + x + ',' + y, 'Δy=' + bestD);
    } else {
      console.log('  GAGAL', e.id.slice(-22), w + 'x' + h, '@' + x + ',' + y);
    }
  }
  fs.writeFileSync(TRACE, JSON.stringify(trace));
  fs.writeFileSync(OUT, JSON.stringify(all));
  console.log('terpasang:', matched, '/', svgs.length);
  await b.close();
})();
