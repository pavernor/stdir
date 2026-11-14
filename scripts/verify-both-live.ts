import { chromium } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

async function testSite(name: string, url: string, outDir: string) {
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const consoleLogs: string[] = [];
  page.on('console', (msg) => {
    consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
  });

  console.log(`\n================ Testing ${name} at ${url} ================`);
  await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(2000);

  // Initial screenshot
  await page.screenshot({ path: path.join(outDir, '01_hero_initial.png') });
  console.log(`[${name}] Saved 01_hero_initial.png`);

  // Check custom globals / debug
  const debugInfo = await page.evaluate(() => {
    return {
      ghostDebug: (window as any).__ghostDebug,
      title: document.title,
      scrollHeight: document.documentElement.scrollHeight,
      scrollY: window.scrollY,
    };
  });
  console.log(`[${name}] Debug info:`, debugInfo);

  // Mouse move across hero to test hover / glass / tilt
  await page.mouse.move(720, 450);
  await page.waitForTimeout(500);
  await page.mouse.move(300, 300);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(outDir, '02_hero_mouse_interact.png') });
  console.log(`[${name}] Saved 02_hero_mouse_interact.png`);

  // Scroll through page to inspect GSAP motion and transitions
  const scrollSteps = [0.2, 0.4, 0.6, 0.8, 1.0];
  for (const frac of scrollSteps) {
    await page.evaluate((f) => {
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo({ top: maxScroll * f, behavior: 'instant' });
    }, frac);
    await page.waitForTimeout(1000);
    const stepName = `03_scroll_${(frac * 100).toFixed(0)}pct.png`;
    await page.screenshot({ path: path.join(outDir, stepName) });
    console.log(`[${name}] Saved ${stepName}`);
  }

  // Check for duplicate visual issues in DOM
  const domChecks = await page.evaluate(() => {
    const elem131 = document.querySelector('[data-node="elem_131"]');
    const elem126 = document.querySelector('[data-node="elem_126"]');
    const rect131 = elem131 ? elem131.getBoundingClientRect() : null;
    const style131 = elem131 ? window.getComputedStyle(elem131) : null;
    const rect126 = elem126 ? elem126.getBoundingClientRect() : null;
    const style126 = elem126 ? window.getComputedStyle(elem126) : null;

    const elem159 = document.querySelector('[data-node="elem_159"]');
    const elem160 = document.querySelector('[data-node="elem_160"]');
    const elem22 = document.querySelector('[data-node="elem_22"]');
    const marquee = document.querySelector('.jj-marquee-track');

    return {
      elem131Found: !!elem131,
      rect131: rect131 ? { top: rect131.top, height: rect131.height, width: rect131.width } : null,
      clip131: style131 ? style131.clipPath : null,
      display131: style131 ? style131.display : null,
      elem126Found: !!elem126,
      rect126: rect126 ? { top: rect126.top, height: rect126.height, width: rect126.width } : null,
      opacity126: style126 ? style126.opacity : null,
      elem159Text: elem159?.textContent?.slice(0, 50),
      elem160Found: !!elem160,
      elem22Found: !!elem22,
      marqueeFound: !!marquee,
    };
  });
  console.log(`[${name}] DOM checks:`, domChecks);

  await browser.close();
  return { consoleLogs, debugInfo, domChecks };
}

async function main() {
  const igorRes = await testSite('madebyigor', 'http://127.0.0.1:4198', 'runs/demo/igor-glm53/proof_live');
  const jjettasRes = await testSite('jjettas', 'http://127.0.0.1:4199', 'runs/demo/jjettas-glm53/proof_live');
  console.log('\nVerification complete!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
