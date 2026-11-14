#!/usr/bin/env node
/**
 * Scroll-driver audit — behavioural ground truth for "what moves the narrative".
 *
 * The reference is REAL USER INPUT (trusted mouse wheel through CDP), never a
 * programmatic guess. Each programmatic driver is then judged by how closely
 * its settled frame matches the wheel frame at the same scroll offset.
 *
 * A driver that can move `scrollTop` but leaves the page's own scroll logic
 * (ScrollTrigger/ScrollSmoother/Lenis) un-notified produces frames that differ
 * from the wheel frame — that driver is INVALID no matter how far it "moved".
 *
 * Usage:
 *   npx tsx scripts/scroll-driver-audit.ts --url https://site/ --out runs/demo/x/scroll-driver-audit
 *                                          [--at 0.25,0.5] [--channel chrome]
 */
import { chromium, type Browser, type Page } from 'playwright';
import fs from 'fs-extra';
import path from 'node:path';
import { comparePngPairInBrowser } from '../src/eval/visual-diff.js';

interface Args { url: string; out: string; at: number[]; channel?: string }

function parseArgs(argv: string[]): Args {
  const args: Args = { url: '', out: 'runs/scroll-driver-audit', at: [0.25, 0.5] };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--url' && value) args.url = value;
    else if (flag === '--out' && value) args.out = value;
    else if (flag === '--at' && value) args.at = value.split(',').map(Number).filter(Number.isFinite);
    else if (flag === '--channel' && value) args.channel = value;
  }
  if (!args.url) throw new Error('--url is required');
  return args;
}

interface Reading {
  windowY: number;
  windowMax: number;
  containers: Array<{ sel: string; overflowY: string; scrollTop: number; delta: number }>;
  visibleTextChars: number;
  visibleTextSample: string;
}

async function read(page: Page): Promise<Reading> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(() => {
    const se = document.scrollingElement || document.documentElement;
    const containers = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .filter((el) => el.clientHeight >= innerHeight * 0.5 && el.scrollHeight - el.clientHeight > 200)
      .map((el) => ({
        sel: el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}.${(el.className?.toString?.() ?? '').split(/\s+/)[0] ?? ''}`,
        overflowY: getComputedStyle(el).overflowY,
        scrollTop: Math.round(el.scrollTop),
        delta: el.scrollHeight - el.clientHeight,
      }))
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 4);
    const effectivelyVisible = (el: Element): boolean => {
      let node: Element | null = el;
      let opacity = 1;
      while (node && node !== document.documentElement) {
        const cs = getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        opacity *= Number.parseFloat(cs.opacity || '1');
        node = node.parentElement;
      }
      return opacity > 0.1;
    };
    const texts: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const raw = (n.textContent || '').replace(/\s+/g, ' ').trim();
      if (raw.length < 2) continue;
      const el = (n as Text).parentElement;
      if (!el || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom < 4 || r.top > innerHeight - 4 || r.right < 4 || r.left > innerWidth - 4) continue;
      if (!effectivelyVisible(el)) continue;
      texts.push(raw);
    }
    const joined = texts.join(' | ');
    return {
      windowY: Math.round(window.scrollY),
      windowMax: Math.max(0, se.scrollHeight - innerHeight),
      containers,
      visibleTextChars: joined.length,
      visibleTextSample: joined.slice(0, 220),
    };
  });
}

/** Wait until two consecutive frames (250 ms apart) are byte-identical, or deadline. */
async function settleVisually(page: Page, deadlineMs = 6000): Promise<{ settled: boolean; waitedMs: number }> {
  const t0 = Date.now();
  let prev = await page.screenshot();
  while (Date.now() - t0 < deadlineMs) {
    await page.waitForTimeout(250);
    const next = await page.screenshot();
    if (prev.equals(next)) return { settled: true, waitedMs: Date.now() - t0 };
    prev = next;
  }
  return { settled: false, waitedMs: Date.now() - t0 };
}

async function freshPage(browser: Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  await page.waitForTimeout(3000);
  return page;
}

type Driver = 'wheel' | 'window.scrollTo' | 'container.scrollTop';

async function driveTo(page: Page, driver: Driver, targetY: number, containerSel: string | null): Promise<void> {
  if (driver === 'wheel') {
    await page.mouse.move(720, 450);
    // Trusted wheel input in bounded ticks; stop when the page's own offset
    // (window or any container) reaches the target or stops advancing.
    let last = -1;
    let stalled = 0;
    for (let i = 0; i < 400; i += 1) {
      const pos = await page.evaluate((sel) => {
        const c = sel ? document.querySelector<HTMLElement>(sel) : null;
        return Math.max(window.scrollY, c?.scrollTop ?? 0);
      }, containerSel);
      if (pos >= targetY - 2) break;
      stalled = pos === last ? stalled + 1 : 0;
      if (stalled > 25) break;
      last = pos;
      await page.mouse.wheel(0, Math.min(400, Math.max(20, targetY - pos)));
      await page.waitForTimeout(60);
    }
  } else if (driver === 'window.scrollTo') {
    await page.evaluate((y) => window.scrollTo(0, y), targetY);
  } else if (containerSel) {
    await page.evaluate(({ sel, y }) => { const el = document.querySelector<HTMLElement>(sel); if (el) el.scrollTop = y; }, { sel: containerSel, y: targetY });
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  await fs.ensureDir(args.out);
  const browser = await chromium.launch({ headless: true, channel: args.channel });
  const report: Record<string, unknown> = { url: args.url, capturedAt: new Date().toISOString(), viewport: [1440, 900], stops: [] };
  try {
    const scout = await freshPage(browser, args.url);
    const base = await read(scout);
    await scout.context().close();
    const containerSel = base.containers[0]?.sel ?? null;
    const range = Math.max(base.windowMax, base.containers[0]?.delta ?? 0);
    report.inventory = base;
    console.log(`[audit] windowMax=${base.windowMax} containers=${JSON.stringify(base.containers)}`);

    for (const frac of args.at) {
      const targetY = Math.round(range * frac);
      const stop: Record<string, unknown> = { progress: frac, targetY, drivers: {} };
      const shots: Partial<Record<Driver, string>> = {};
      for (const driver of ['wheel', 'window.scrollTo', 'container.scrollTop'] as Driver[]) {
        if (driver === 'container.scrollTop' && !containerSel) continue;
        const page = await freshPage(browser, args.url);
        await driveTo(page, driver, targetY, containerSel);
        const settle = await settleVisually(page);
        const reading = await read(page);
        const shot = path.join(args.out, `p${frac.toFixed(2)}_${driver.replace(/\W+/g, '-')}.png`);
        await page.screenshot({ path: shot });
        shots[driver] = shot;
        (stop.drivers as Record<string, unknown>)[driver] = { ...reading, settle, shot };
        console.log(`[audit] p=${frac} ${driver}: winY=${reading.windowY} cont=${reading.containers.map((c) => `${c.sel}:${c.scrollTop}`).join(',')} textChars=${reading.visibleTextChars} settled=${settle.settled}(${settle.waitedMs}ms) :: ${reading.visibleTextSample.slice(0, 90)}`);
        await page.context().close();
      }
      const agreement: Record<string, number> = {};
      for (const driver of ['window.scrollTo', 'container.scrollTop'] as Driver[]) {
        if (!shots[driver] || !shots.wheel) continue;
        const diff = await comparePngPairInBrowser(browser, shots.wheel, shots[driver]!, frac);
        agreement[driver] = diff.combinedScore;
      }
      stop.agreementWithWheel = agreement;
      console.log(`[audit] p=${frac} agreement-with-wheel ${JSON.stringify(agreement)}`);
      (report.stops as unknown[]).push(stop);
    }
  } finally {
    await browser.close();
  }
  await fs.writeJson(path.join(args.out, 'audit.json'), report, { spaces: 2 });
  console.log(`[audit] wrote ${path.join(args.out, 'audit.json')}`);
}

await main().catch((error) => { console.error(error); process.exitCode = 1; });
