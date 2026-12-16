/**
 * Screenshot capture at matching scroll stops for both sides of a comparison.
 *
 * The IR preview and the exported app must be captured with the same viewport and
 * the same absolute scroll offsets; comparing by "fraction of document height"
 * silently misaligns when the two documents differ in height by even a few pixels.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium, type Browser } from 'playwright';
import { serveDir, waitForSettled } from './measure.js';

export interface CaptureOptions {
  /** Directory served as the site root. */
  siteDir: string;
  /** Entry HTML relative to siteDir, e.g. `index.html` or `preview.html`. */
  entry: string;
  viewport: [number, number];
  /** Absolute scroll offsets in CSS pixels. */
  offsets: number[];
  outDir: string;
  prefix: string;
  browser?: Browser;
  /** Extra settle time after load (fonts, initial animations). */
  settleMs?: number;
  /**
   * Upper bound for waiting on a stable render at each offset. A fixed delay cannot
   * capture "settled": on raw-garonzi1925 the entrance animation still sits at
   * opacity 0.022 after 1200 ms and only finishes later, so a fixed wait captured a
   * faded page on whichever side used it.
   */
  settleCapMs?: number;
  /** Clip screenshot to this box in page coordinates (per-panel storyboard crops). */
  clip?: { x: number; y: number; width: number; height: number };
  /** Hide everything except this selector before capturing (panel isolation). */
  isolate?: string;
}

export interface CaptureResult {
  documentHeight: number;
  shots: Array<{ offset: number; path: string }>;
}

export async function captureAtOffsets(options: CaptureOptions): Promise<CaptureResult> {
  const server = await serveDir(options.siteDir);
  const ownBrowser = !options.browser;
  const browser = options.browser ?? (await chromium.launch({ headless: true }));
  const page = await browser.newPage({ viewport: { width: options.viewport[0], height: options.viewport[1] } });
  await fs.mkdir(options.outDir, { recursive: true });
  const shots: CaptureResult['shots'] = [];
  try {
    await page.goto(`${server.url}${options.entry}`.replace(/([^:])\/\//g, '$1/'), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(options.settleMs ?? 1200);
    if (options.isolate) {
      await page.evaluate((sel) => {
        for (const el of document.querySelectorAll('[data-ir]')) {
          const node = el as HTMLElement;
          const inTree = node.matches(sel) || node.querySelector(sel) !== null || node.closest(sel) !== null;
          if (!inTree) node.style.display = 'none';
        }
      }, options.isolate);
      await page.waitForTimeout(120);
    }
    const documentHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    for (const offset of options.offsets) {
      await page.evaluate((y) => window.scrollTo(0, y), offset);
      await waitForSettled(page, options.settleCapMs ?? 15000);
      const file = path.join(options.outDir, `${options.prefix}_${String(offset).padStart(6, '0')}.png`);
      // A clip can extend past the viewport (storyboard panels sit side by side),
      // so ask for a full-page capture whenever a clip is given.
      await page.screenshot({ path: file, ...(options.clip ? { clip: options.clip, fullPage: true } : {}) });
      shots.push({ offset, path: file });
    }
    return { documentHeight, shots };
  } finally {
    await page.close();
    if (ownBrowser) await browser.close();
    await server.close();
  }
}
