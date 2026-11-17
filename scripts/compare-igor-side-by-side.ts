import { chromium } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

async function main() {
  const browser = await chromium.launch({ headless: true });
  
  const compDir = path.resolve('runs/demo/igor_comparison');
  if (!fs.existsSync(compDir)) fs.mkdirSync(compDir, { recursive: true });

  const pageReal = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageLocal = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  console.log('Navigating to real site https://www.madebyigor.com/ ...');
  await pageReal.goto('https://www.madebyigor.com/', { waitUntil: 'networkidle', timeout: 35000 });
  await pageReal.waitForTimeout(2000);

  console.log('Navigating to local site http://127.0.0.1:4198 ...');
  await pageLocal.goto('http://127.0.0.1:4198', { waitUntil: 'networkidle', timeout: 35000 });
  await pageLocal.waitForTimeout(2000);

  const testCases = [
    { name: '01_hero_initial', scrollY: 0, mouseX: 0, mouseY: 0 },
    { name: '02_hero_hover_panotive', scrollY: 0, mouseX: 300, mouseY: 250 },
    { name: '03_scroll_portrait', scrollY: 1550, mouseX: 720, mouseY: 450 },
    { name: '04_scroll_globe_3500', scrollY: 3500, mouseX: 720, mouseY: 450 },
    { name: '05_scroll_globe_6000', scrollY: 6000, mouseX: 720, mouseY: 450 },
    { name: '06_scroll_lab_11000', scrollY: 11000, mouseX: 720, mouseY: 450 },
    { name: '07_scroll_outro_17000', scrollY: 17000, mouseX: 720, mouseY: 450 },
  ];

  for (const tc of testCases) {
    // Real
    if (tc.scrollY > 0) {
      await pageReal.evaluate((y) => window.scrollTo(0, y), tc.scrollY);
    } else {
      await pageReal.evaluate(() => window.scrollTo(0, 0));
    }
    if (tc.mouseX > 0) {
      await pageReal.mouse.move(tc.mouseX, tc.mouseY);
    }
    await pageReal.waitForTimeout(600);
    const realImgPath = path.join(compDir, `real_${tc.name}.png`);
    await pageReal.screenshot({ path: realImgPath });

    // Local
    if (tc.scrollY > 0) {
      await pageLocal.evaluate((y) => window.scrollTo(0, y), tc.scrollY);
    } else {
      await pageLocal.evaluate(() => window.scrollTo(0, 0));
    }
    if (tc.mouseX > 0) {
      await pageLocal.mouse.move(tc.mouseX, tc.mouseY);
    }
    await pageLocal.waitForTimeout(600);
    const localImgPath = path.join(compDir, `local_${tc.name}.png`);
    await pageLocal.screenshot({ path: localImgPath });

    console.log(`Captured comparison: ${tc.name}`);
  }

  // Create side-by-side comparison images using a canvas in a helper page
  const helperPage = await browser.newPage({ viewport: { width: 2880, height: 900 } });
  for (const tc of testCases) {
    const realData = fs.readFileSync(path.join(compDir, `real_${tc.name}.png`)).toString('base64');
    const localData = fs.readFileSync(path.join(compDir, `local_${tc.name}.png`)).toString('base64');

    await helperPage.setContent(`
      <!DOCTYPE html>
      <html>
      <body style="margin:0; padding:0; background:#000; overflow:hidden; font-family:sans-serif;">
        <div style="display:flex; width:2880px; height:900px;">
          <div style="position:relative; width:1440px; height:900px;">
            <div style="position:absolute; top:12px; left:12px; background:rgba(0,0,0,0.75); color:#00ffcc; padding:6px 14px; font-weight:bold; font-size:14px; border-radius:4px; z-index:9999;">REAL WEBSITE (madebyigor.com)</div>
            <img src="data:image/png;base64,${realData}" style="width:1440px; height:900px;" />
          </div>
          <div style="position:relative; width:1440px; height:900px; border-left: 2px solid #ff0055;">
            <div style="position:absolute; top:12px; left:12px; background:rgba(0,0,0,0.75); color:#ff3366; padding:6px 14px; font-weight:bold; font-size:14px; border-radius:4px; z-index:9999;">LOCAL PORT 4198 (playground-igor-glm53)</div>
            <img src="data:image/png;base64,${localData}" style="width:1440px; height:900px;" />
          </div>
        </div>
      </body>
      </html>
    `);

    await helperPage.waitForTimeout(200);
    await helperPage.screenshot({ path: path.join(compDir, `side_by_side_${tc.name}.png`) });
    console.log(`Generated side_by_side_${tc.name}.png`);
  }

  await browser.close();
  console.log('Side-by-side comparison finished!');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
