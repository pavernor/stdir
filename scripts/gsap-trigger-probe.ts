/**
 * Probe empiris: konfigurasi ScrollTrigger mana yang onEnter-nya menyala saat
 * scroll tepat di `start` (= maxScroll, kasus cuberto progress 1)?
 * Varian:
 *   A: start fn saja            (kode behavior-builder sekarang)
 *   B: start fn + end fn sama   (rentang nol)
 *   C: start fn + end: "max"
 *   D: start fn + end fn start+200 (end di luar jangkauan scroll)
 *   E: kontrol tengah (start 750, harus menyala di semua konfigurasi benar)
 *   F: scroll listener manual (fallback kandidat)
 */
import { chromium } from 'playwright';

const html = `<!doctype html>
<html><head><style>body{height:2400px;margin:0}
.t{position:absolute;left:0;width:10px;height:10px}</style></head>
<body>
<div class="t" id="a" style="top:2000px"></div>
<div class="t" id="b" style="top:2010px"></div>
<div class="t" id="c" style="top:2020px"></div>
<div class="t" id="d" style="top:2030px"></div>
<div class="t" id="e" style="top:1000px"></div>
<script src="/gsap.min.js"></script>
<script src="/ScrollTrigger.min.js"></script>
<script>
gsap.registerPlugin(ScrollTrigger);
const fired = {};
const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
function mk(id, vars) {
  ScrollTrigger.create({ ...vars, once: true, onEnter: () => { fired[id] = true; } });
}
mk('A', { trigger: '#a', start: () => 1 * maxScroll() });
mk('B', { trigger: '#b', start: () => 1 * maxScroll(), end: () => 1 * maxScroll() });
mk('C', { trigger: '#c', start: () => 1 * maxScroll(), end: 'max' });
mk('D', { trigger: '#d', start: () => 1 * maxScroll(), end: () => 1 * maxScroll() + 200 });
mk('E', { trigger: '#e', start: () => 0.5 * maxScroll() });
window.__manual = false;
const manual = () => { if (scrollY >= 1 * maxScroll() - 0.5) { window.__manual = true; removeEventListener('scroll', manual); } };
addEventListener('scroll', manual, { passive: true });
window.__fired = fired;
window.__st = () => ScrollTrigger.getAll().map(t => ({ trigger: t.trigger.id, start: Math.round(t.start), end: Math.round(t.end), progress: +t.progress.toFixed(3) }));
</script>
</body></html>`;

async function main(): Promise<void> {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.endsWith('.js')) {
      const name = url.split('/').pop() ?? '';
      const body = await import('node:fs/promises').then((fs) =>
        fs.readFile(`playground/node_modules/gsap/dist/${name}`),
      );
      await route.fulfill({ body, contentType: 'text/javascript' });
    } else {
      await route.fulfill({ body: html, contentType: 'text/html' });
    }
  });
  await page.goto('https://probe.local/');
  await page.waitForTimeout(600);
  const before = await page.evaluate(() => ({
    maxScroll: document.documentElement.scrollHeight - innerHeight,
    st: (window as any).__st(),
  }));
  console.log('maxScroll', before.maxScroll);
  console.log('triggers sebelum scroll', JSON.stringify(before.st));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - innerHeight));
  await page.waitForTimeout(800);
  const after = await page.evaluate(() => ({
    scrollY: window.scrollY,
    fired: (window as any).__fired,
    manual: (window as any).__manual,
    st: (window as any).__st(),
  }));
  console.log('scrollY', after.scrollY);
  console.log('fired', JSON.stringify(after.fired), 'manual', after.manual);
  console.log('triggers sesudah', JSON.stringify(after.st));
  await browser.close();
}
void main();
