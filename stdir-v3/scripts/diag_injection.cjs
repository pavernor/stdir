/** Cek langsung: apakah content script v3 terinjeksi di CfT 153 (+NM host). */
const { chromium } = require('/home/alvn/Documents/Riset/OpenCode/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/home/alvn/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1911, height: 988 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.text().includes('stdir')) errs.push(m.text().slice(0, 140)); });
  await page.goto('https://www.wearecollins.com/', { waitUntil: 'load', timeout: 60000 }).catch(() => page.goto('https://www.wearecollins.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }));
  await page.waitForTimeout(3500);
  const res = await page.evaluate(() => ({
    sensor: typeof window.__STDIR_SENSOR__,
    time: typeof window.__STDIR_TIME__,
    scroller: typeof window.__STDIR_SCROLLER__,
    url: location.href.slice(0, 50),
  }));
  console.log(JSON.stringify(res, null, 1));
  console.log('console errors/stdir:', errs.length ? errs.slice(0, 4) : '(tidak ada)');
  await browser.close();
})();