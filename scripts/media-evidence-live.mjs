#!/usr/bin/env node
/**
 * Stage 1 — live corroboration probe (read-only).
 *
 * The frozen v3 trace carries geometry, per-state transforms and clip, but no
 * per-node readyState/networkState/error.  This probe revisits the reference
 * URL in the same environment and records phases:
 *   afterLoad   — immediately after load (pre-hydration; COLLINS defers the
 *                 mux player, so this is the real "loading" observation)
 *   heroLoading — scrolled to the hero before the stream is ready
 *   heroReady   — same scroll position after every video reached readyState>=2
 *   shelf       — the horizontal case-study shelf after readiness
 *
 * It never asserts; it only annotates the evidence packet with timestamps,
 * scroll positions and media states. Geometry authority stays with the frozen
 * trace.
 *
 * Usage:
 *   node scripts/media-evidence-live.mjs \
 *     --url https://wearecollins.com/ \
 *     --meta runs/site/wearecollins/meta.json \
 *     --out runs/demo/wearecollins-v3/media-evidence-live.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { snapshotMedia, waitMediaReady } from './lib/media-observe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const URL = option('url', 'https://wearecollins.com/');
const META_PATH = path.resolve(ROOT, option('meta', 'runs/site/wearecollins/meta.json'));
const OUT_PATH = path.resolve(ROOT, option('out', 'runs/demo/wearecollins-v3/media-evidence-live.json'));
const HERO_SCROLL = Number.parseInt(option('hero-scroll', '850'), 10);
const SHELF_SCROLL = Number.parseInt(option('shelf-scroll', '2334'), 10);

async function main() {
  const meta = fs.existsSync(META_PATH) ? JSON.parse(fs.readFileSync(META_PATH, 'utf8')) : null;
  const env = meta?.scan?.env ?? {};
  const viewport = env.viewport
    ? { width: env.viewport[0], height: env.viewport[1] }
    : { width: 1911, height: 988 };

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: env.deviceScaleFactor ?? 1,
    userAgent: env.userAgent,
    locale: env.locale ?? 'en-US',
    colorScheme: env.colorScheme ?? 'light',
    reducedMotion: env.reducedMotion ?? 'no-preference',
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    const afterLoad = await snapshotMedia(page);

    await page.evaluate((y) => window.scrollTo(0, y), HERO_SCROLL);
    await page.waitForTimeout(500);
    const heroLoading = await snapshotMedia(page);

    const readiness = await waitMediaReady(page, 20000);
    await page.waitForTimeout(300);
    const heroReady = await snapshotMedia(page);

    await page.evaluate((y) => window.scrollTo(0, y), SHELF_SCROLL);
    await page.waitForTimeout(600);
    const shelf = await snapshotMedia(page);

    const payload = {
      generatedAt: new Date().toISOString(),
      url: URL,
      environment: {
        viewport,
        deviceScaleFactor: env.deviceScaleFactor ?? 1,
        userAgent: env.userAgent ?? null,
        locale: env.locale ?? 'en-US',
        colorScheme: env.colorScheme ?? 'light',
        reducedMotion: env.reducedMotion ?? 'no-preference',
        scrollPositions: { hero: HERO_SCROLL, shelf: SHELF_SCROLL },
      },
      readiness,
      consoleErrors,
      phases: { afterLoad, heroLoading, heroReady, shelf },
    };
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2));
    console.log(`[live] wrote ${path.relative(ROOT, OUT_PATH)}`);
    console.log(`[live] readiness: ${JSON.stringify(readiness)}`);
  } finally {
    await browser.close();
  }
}

void main().catch((error) => {
  console.error(`[live] fatal: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
