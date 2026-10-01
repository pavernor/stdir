#!/usr/bin/env node
/**
 * Demo runner: build one generated page with its font scaffold, serve it with
 * vite preview (detached, so it keeps running), and verify it in a real browser
 * (console errors + screenshots at three scroll positions).
 *
 * Usage:
 *   npx tsx scripts/demo-run.ts --spec-dir runs/demo/14islands --slug 14islands
 *                               [--suffix -det] [--playground playground-demo] [--port 4190]
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'fs-extra';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildFontScaffold } from '../src/compiler/font-scaffold.js';
import type { STDIRSpec } from '../src/dsl/types.js';

interface Options {
  slug: string;
  specDir: string;
  suffix: string;
  playground: string;
  port: number;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { slug: '14islands', specDir: 'runs/demo/14islands', suffix: '-det', playground: 'playground-demo', port: 4190 };
  for (let index = 2; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--slug' && value) options.slug = value;
    else if (flag === '--spec-dir' && value) options.specDir = value;
    else if (flag === '--suffix' && value !== undefined) options.suffix = value;
    else if (flag === '--playground' && value) options.playground = value;
    else if (flag === '--port' && value) options.port = Number.parseInt(value, 10);
  }
  return options;
}

function runSync(command: string, args: string[], cwd?: string): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${result.status}`);
}

async function waitForServer(url: string, timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`preview server did not start at ${url}`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv);
  const BASE = `http://127.0.0.1:${options.port}`;
  const playground = options.playground;

  // 1. Prepare a dedicated playground (fresh copy, shared node_modules).
  await fs.remove(playground);
  await fs.ensureDir(path.join(playground, 'src'));
  for (const file of ['vite.config.ts', 'index.html', 'package.json']) {
    await fs.copy(path.join('playground', file), path.join(playground, file));
  }
  for (const file of ['main.tsx', 'index.css']) {
    await fs.copy(path.join('playground', 'src', file), path.join(playground, 'src', file));
  }
  await fs.symlink(path.resolve('playground/node_modules'), path.join(playground, 'node_modules'), 'dir');

  // 2. Copy the generated component and scaffold the captured fonts.
  const generatedDir = path.join('src/generated', `${options.slug}${options.suffix}`);
  await fs.copy(path.join(generatedDir, 'GeneratedPage.tsx'), path.join(playground, 'src', 'GeneratedPage.tsx'));
  // STAGE74: kinetics.json juga harus disalin — GeneratedPage.tsx mengimpor
  // ./kinetics.json; tanpa file ini build gagal (bug validator: hanya
  // komponen yang disalin, JSON tetap diperlukan meski isinya []).
  const kineticsSrc = path.join(generatedDir, 'kinetics.json');
  const kineticsDst = path.join(playground, 'src', 'kinetics.json');
  if (await fs.pathExists(kineticsSrc)) {
    await fs.copy(kineticsSrc, kineticsDst);
  } else {
    await fs.writeFile(kineticsDst, '[]', 'utf8');
  }
  const specPath = path.join(options.specDir, 'stdir.json');
  const scaffold = await buildFontScaffold({
    spec: (await fs.readJson(specPath)) as STDIRSpec,
    slugDir: options.specDir,
    publicDir: path.join(playground, 'public', 'fonts'),
    clean: true,
  });
  await fs.writeFile(path.join(playground, 'src', 'fonts.css'), scaffold.css.length > 0 ? scaffold.css : '/* no captured fonts */\n');
  console.log(`[demo] fonts: ${scaffold.fontCount} captured + ${scaffold.fallbackCount} metric fallback(s) [${scaffold.families.join(', ')}]`);

  // 3. Build and serve (detached so the server outlives this process).
  runSync('npm', ['run', 'build'], playground);
  const server = spawn('npx', ['vite', 'preview', '--port', String(options.port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: playground,
    stdio: 'ignore',
    detached: true,
  });
  server.unref();
  await waitForServer(BASE);
  console.log(`[demo] serving ${BASE}`);

  // 4. Verify in a real browser: console errors + scroll screenshots.
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 200));
  });
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)));
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1500);

  const proofDir = path.join('runs/demo', options.slug, 'proof');
  await fs.ensureDir(proofDir);
  const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  const positions = [0, 0.5, 1];
  for (const progress of positions) {
    await page.evaluate((value) => window.scrollTo(0, value), Math.round(maxScroll * progress));
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(proofDir, `scroll_${progress.toFixed(2)}.png`) });
    console.log(`[demo] screenshot scroll=${progress} -> runs/demo/${options.slug}/proof/scroll_${progress.toFixed(2)}.png`);
  }
  const metrics = await page.evaluate(() => ({
    documentHeight: document.documentElement.scrollHeight,
    dataNodes: document.querySelectorAll('[data-node]').length,
    fonts: Array.from(document.fonts).filter((face) => face.status === 'loaded').map((face) => face.family),
    canvasCount: document.querySelectorAll('canvas').length,
  }));
  await browser.close();
  await fs.writeJson(path.join(proofDir, 'verify.json'), { url: BASE, metrics, consoleErrors: errors, screenshots: positions }, { spaces: 2 });
  console.log(`[demo] documentHeight=${metrics.documentHeight}px dataNodes=${metrics.dataNodes} loadedFonts=[${metrics.fonts.join(', ')}] canvases=${metrics.canvasCount}`);
  console.log(`[demo] console errors: ${errors.length === 0 ? 'none' : errors.join(' | ')}`);
  console.log(`[demo] server left running at ${BASE} (kill with: pkill -f "vite preview --port ${options.port}")`);
}

await main().catch((error) => {
  console.error(`[demo] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});