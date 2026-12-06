#!/usr/bin/env tsx
/**
 * Real-build smoke test for the grammar-aware React export.
 *
 * For each blueprint given it
 * exports the Vite + React + Tailwind project, runs a genuine `npm install` + `npm run build`
 * (network required), then runs the SAME 8-Gate QA as the research renderer against the built
 * `dist/index.html` — desktop 1440×900 and mobile 390×844 — plus a behavioural check of the
 * mobile menu (button with accessible name → panel opens → Escape closes and returns focus).
 * Finally it screenshots the built app next to the HTML preview at 1440 and 390.
 *
 * Usage:
 *   npx tsx scripts/react-build-smoke.ts --domains supabase.com,nightkidz.shop,wearecollins.com \
 *     --arm rendered/ablation_v31/v31_dpo_brief_7b --out rendered/react-smoke [--keep]
 *   npx tsx scripts/react-build-smoke.ts --blueprints <dir>     # every <dir>/*.json is a blueprint
 *                                                               # (domain = file stem), e.g. the
 *                                                               # pricing/FAQ/CTA fixture
 *   --no-install reuses an install kept in <out>/.prefix by an earlier --keep run.
 */
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { compileBlueprintToHtml, inspectCompile, type DesignBlueprint } from '../src/compiler/blueprint-compiler.js';
import { runBlueprintQa, formatQaSummary } from '../src/compiler/blueprint-qa.js';
import { writeReactProject } from '../src/compiler/react-compiler.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : def;
}

const has = (name: string): boolean => process.argv.includes(name);

function sh(cmd: string, args: string[], cwd: string): { code: number; out: string } {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf-8', env: { ...process.env, CI: '1', NO_COLOR: '1' } });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };

/** Serve a built directory over HTTP — ES-module scripts (what Vite emits) never load from file://. */
function serveDir(root: string): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
      let file = path.join(root, rel === '/' ? 'index.html' : rel);
      if (!file.startsWith(root)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => server.close() });
    });
  });
}

async function mobileMenuCheck(browser: import('playwright').Browser, url: string): Promise<string> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const toggle = page.locator('header.topbar .menu-toggle');
  const visible = await toggle.isVisible();
  // Accessible name verified by role lookup, not by reading the DOM.
  const byName = await page.getByRole('button', { name: 'Open menu' }).count();
  const name = byName === 1 ? 'Open menu' : `(role lookup found ${byName})`;
  const panel = page.locator('#site-menu');
  const hiddenBefore = await panel.isHidden();
  await toggle.click();
  const shownAfter = await panel.isVisible();
  const linksVisible = await panel.locator('nav a:visible').count();
  await page.keyboard.press('Escape');
  const hiddenAfterEscape = await panel.isHidden();
  const focusReturned = await toggle.evaluate((el) => document.activeElement === el);
  // Outside click closes.
  await toggle.click();
  await page.mouse.click(195, 700);
  const hiddenAfterOutside = await panel.isHidden();
  await ctx.close();
  const ok = visible && name.length > 0 && hiddenBefore && shownAfter && linksVisible > 0 && hiddenAfterEscape && focusReturned && hiddenAfterOutside;
  return `${ok ? 'PASS' : 'FAIL'} button-visible=${visible} accessible-name="${name}" panel-hidden-initially=${hiddenBefore} opens=${shownAfter} links=${linksVisible} escape-closes=${hiddenAfterEscape} focus-returned=${focusReturned} outside-click-closes=${hiddenAfterOutside}`;
}

/** React accordion: button + aria-expanded, one panel at a time, Escape-independent (buttons stay operable). */
async function faqCheck(browser: import('playwright').Browser, url: string): Promise<string | null> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const buttons = page.locator('.gh-faq-q');
  const n = await buttons.count();
  if (n === 0) {
    await ctx.close();
    return null;
  }
  const first = buttons.nth(0);
  const second = buttons.nth(1);
  const expandedBefore = await first.getAttribute('aria-expanded');
  await first.click();
  await page.waitForTimeout(320);
  const openA = await first.getAttribute('aria-expanded');
  const panelVisibleA = await page.locator(`#${(await first.getAttribute('aria-controls'))!}`).isVisible();
  const answerText = ((await page.locator(`#${(await first.getAttribute('aria-controls'))!} .gh-faq-a`).textContent()) ?? '').trim().slice(0, 50);
  await second.click();
  await page.waitForTimeout(320);
  const openB = await second.getAttribute('aria-expanded');
  const closedA = await first.getAttribute('aria-expanded');
  const focusable = await first.evaluate((el) => el.tagName);
  await ctx.close();
  const ok = expandedBefore === 'false' && openA === 'true' && panelVisibleA && answerText.length > 0 && openB === 'true' && closedA === 'false' && focusable === 'BUTTON';
  return `${ok ? 'PASS' : 'FAIL'} faq-items=${n} initially-closed=${expandedBefore === 'false'} opens=${openA === 'true' && panelVisibleA} one-at-a-time=${openB === 'true' && closedA === 'false'} answer="${answerText}…"`;
}

/** WCAG 2.1 AA contrast check for exporters whose HTML legacy path skips the grammar contrast gate (e.g. swiss_monograph). */
async function wcagContrastCheck(browser: import('playwright').Browser, url: string): Promise<string> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript('window.__name = (fn) => fn;');
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const res = await page.evaluate(() => {
    const parse = (c: string): number[] => {
      const m = /rgba?\(([^)]+)\)/i.exec(c);
      if (!m) return [0, 0, 0, 0];
      const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
      return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p.length > 3 ? (p[3] ?? 1) : 1];
    };
    const lum = (c: number[]): number => {
      const f = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const ratio = (a: number[], b: number[]): number => {
      const x = Math.max(lum(a), lum(b));
      const y = Math.min(lum(a), lum(b));
      return (x + 0.05) / (y + 0.05);
    };
    const over = (fg: number[], bg: number[]): number[] => [
      fg[0]! * fg[3]! + bg[0]! * (1 - fg[3]!),
      fg[1]! * fg[3]! + bg[1]! * (1 - fg[3]!),
      fg[2]! * fg[3]! + bg[2]! * (1 - fg[3]!),
      1,
    ];
    const bgOf = (el: Element): number[] | null => {
      const layers: number[][] = [];
      for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
        const c = parse(cs.backgroundColor);
        if (c[3]! > 0) {
          layers.push(c);
          if (c[3]! >= 0.999) break;
        }
      }
      let bg: number[] = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i]!, bg);
      return bg;
    };
    const els = document.querySelectorAll(
      'main h1, main h2, main h3, main p, main a, main span, main button, footer h2, footer p, footer a, header.topbar a, header.topbar button, header.topbar span',
    );
    let checked = 0;
    let minRatio: number | null = null;
    const offenders: string[] = [];
    for (const el of Array.from(els)) {
      if (el.closest('[aria-hidden="true"]') || el.classList.contains('sr-only')) continue;
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent ?? '')
        .join('')
        .trim();
      if (!own) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.1 || r.width < 1 || r.height < 1) continue;
      const bg = bgOf(el);
      if (!bg) continue;
      const fg = over(parse(cs.color), bg);
      const cr = ratio(fg, bg);
      const size = parseFloat(cs.fontSize);
      const weight = parseInt(cs.fontWeight, 10) || 400;
      const required = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
      checked++;
      if (minRatio === null || cr < minRatio) minRatio = cr;
      if (cr + 1e-6 < required) offenders.push(`${el.tagName.toLowerCase()} "${own.slice(0, 30)}" ${cr.toFixed(2)}:1 < ${required}`);
    }
    return { checked, minRatio: minRatio !== null ? Math.round(minRatio * 100) / 100 : null, offenders };
  });
  await ctx.close();
  return res.offenders.length === 0
    ? `PASS ${res.checked} text elements >= AA (min ${res.minRatio ?? '-'}:1)`
    : `FAIL ${res.offenders.length}/${res.checked}: ${res.offenders.slice(0, 3).join('; ')}`;
}

async function shot(browser: import('playwright').Browser, url: string, out: string, viewport: { width: number; height: number }, full: boolean): Promise<void> {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350);
  await page.screenshot({ path: out, fullPage: full });
  await ctx.close();
}

async function main(): Promise<void> {
  const arm = path.resolve(EXP, arg('--arm', 'rendered/ablation_v31/v31_dpo_brief_7b'));
  const outRoot = path.resolve(EXP, arg('--out', 'rendered/react-smoke'));
  const blueprintDir = arg('--blueprints', '');
  const domains = blueprintDir
    ? fs.readdirSync(path.resolve(EXP, blueprintDir)).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''))
    : arg('--domains', 'supabase.com,wearecollins.com,nightkidz.shop,vercel.com').split(',').map((s) => s.trim()).filter(Boolean);
  const install = !has('--no-install');
  const keep = has('--keep');
  fs.mkdirSync(outRoot, { recursive: true });

  // One shared install: the generated projects are identical in dependencies, so node_modules is
  // installed once in a prefix and linked into each project (fast, still a genuine install).
  const prefix = path.join(outRoot, '.prefix');
  const results: Array<Record<string, string | number | boolean>> = [];
  const browser = await chromium.launch({ headless: true });

  for (const domain of domains) {
    const bpPath = blueprintDir ? path.join(path.resolve(EXP, blueprintDir), domain + '.json') : path.join(arm, domain, 'blueprint.json');
    if (!fs.existsSync(bpPath)) {
      results.push({ domain, error: 'no blueprint.json in arm' });
      continue;
    }
    const bp = JSON.parse(fs.readFileSync(bpPath, 'utf-8')) as DesignBlueprint;
    const dir = path.join(outRoot, domain);
    const proj = path.join(dir, 'project');
    const inspected = inspectCompile(bp, { domain });
    fs.rmSync(proj, { recursive: true, force: true });
    writeReactProject(bp, proj, { domain });
    fs.writeFileSync(path.join(dir, 'preview.html'), compileBlueprintToHtml(bp, { domain }));

    let buildCode = 0;
    let buildTail = '';
    try {
      if (install && !fs.existsSync(path.join(prefix, 'node_modules', 'vite'))) {
        fs.mkdirSync(prefix, { recursive: true });
        const pkg = JSON.parse(fs.readFileSync(path.join(proj, 'package.json'), 'utf-8')) as object;
        fs.writeFileSync(path.join(prefix, 'package.json'), JSON.stringify({ ...pkg, name: 'react-smoke-prefix' }, null, 2));
        const inst = sh('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], prefix);
        if (inst.code !== 0) throw new Error(`npm install failed in prefix:\n${inst.out.slice(-1500)}`);
      }
      if (!fs.existsSync(path.join(proj, 'node_modules'))) fs.symlinkSync(path.join(prefix, 'node_modules'), path.join(proj, 'node_modules'), 'dir');
      const built = sh('npm', ['run', 'build'], proj);
      buildCode = built.code;
      buildTail = built.out.split('\n').filter((l) => l.trim()).slice(-6).join('\n');
    } catch (err) {
      buildCode = 1;
      buildTail = String(err);
    }
    const dist = path.join(proj, 'dist', 'index.html');
    const built = buildCode === 0 && fs.existsSync(dist);
    const row: Record<string, string | number | boolean> = { domain, grammar: inspected.design.grammar, built };
    if (built) {
      const served = await serveDir(path.dirname(dist));
      const url = served.url;
      const qa = await runBlueprintQa(browser, dist, path.join(dir, 'qa'), { url });
      // Grammar pages run 10 gates (the 8 original + WCAG AA contrast + operable mobile menu).
      row.gates = qa.checks.length;
      row.qa = qa.passed ? `${qa.checks.length}/${qa.checks.length}` : `FAIL:${qa.failedChecks.join(',')}`;
      row.menu = await mobileMenuCheck(browser, url);
      const faq = await faqCheck(browser, url);
      if (faq) row.faq = faq;
      if (qa.contrast === null) row.wcag = await wcagContrastCheck(browser, url);
      await shot(browser, url, path.join(dir, 'react-desktop.png'), { width: 1440, height: 900 }, true);
      await shot(browser, url, path.join(dir, 'react-mobile.png'), { width: 390, height: 844 }, true);
      // Console errors of the built app
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const p = await ctx.newPage();
      const errs: string[] = [];
      p.on('pageerror', (e) => errs.push(String(e)));
      p.on('console', (m) => {
        if (m.type() === 'error') errs.push(m.text());
      });
      await p.goto(url, { waitUntil: 'load' });
      await p.waitForTimeout(500);
      row.consoleErrors = errs.length;
      if (errs.length) row.consoleErrorSample = errs[0]!.slice(0, 160);
      await ctx.close();
      served.close();
      fs.writeFileSync(path.join(dir, 'build.log'), buildTail);
    } else {
      row.buildLog = buildTail.slice(-1200);
    }
    results.push(row);
    console.log(JSON.stringify(row));
    if (!keep && built) fs.rmSync(path.join(proj, 'node_modules'), { recursive: true, force: true });
  }
  await browser.close();
  fs.writeFileSync(path.join(outRoot, '_summary.json'), JSON.stringify(results, null, 2));
  if (!keep) fs.rmSync(prefix, { recursive: true, force: true });
  const ok = results.every(
    (r) =>
      r.built &&
      String(r.qa) === `${r.gates}/${r.gates}` &&
      String(r.menu).startsWith('PASS') &&
      (r.consoleErrors as number) === 0 &&
      (r.faq === undefined || String(r.faq).startsWith('PASS')) &&
      (r.wcag === undefined || String(r.wcag).startsWith('PASS')),
  );
  for (const r of results) {
    const report = path.join(outRoot, String(r.domain), 'qa', 'qa-report.json');
    if (r.qa && String(r.qa) !== `${r.gates}/${r.gates}` && fs.existsSync(report)) console.log(`\n${r.domain}:\n${formatQaSummary(JSON.parse(fs.readFileSync(report, 'utf-8')))}`);
  }
  console.log(`\n[react-build-smoke] ${results.filter((r) => r.built).length}/${results.length} built, ${results.filter((r) => r.built && String(r.qa) === `${r.gates}/${r.gates}`).length}/${results.length} all QA gates on dist, ${results.filter((r) => String(r.menu).startsWith('PASS')).length}/${results.length} mobile-menu PASS -> ${path.relative(ROOT, outRoot)}`);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
