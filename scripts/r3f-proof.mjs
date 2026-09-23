#!/usr/bin/env node
/**
 * Fase 4.6 living proof (review item 4): scroll-driven R3F render of a `.glb`
 * that the probe sniffer captured off an Awwwards page.
 *
 * Pipeline:
 *   1. build playground-r3f (vite)
 *   2. serve the dist
 *   3. Playwright: wait for the GLTF to load, then drive three scroll positions,
 *      capture screenshots and an in-page WebGL pixel census that proves the
 *      model (not a blank canvas) is on screen and rotates with scroll progress.
 *
 * Evidence lands in runs/r3f-proof/ (screenshots + proof.json + this MD report).
 *
 * Usage: node scripts/r3f-proof.mjs [--port 4188]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const PLAYGROUND = 'playground-r3f';
const OUT_DIR = 'runs/r3f-proof';
const PORT = process.argv.includes('--port')
  ? Number.parseInt(process.argv[process.argv.indexOf('--port') + 1], 10)
  : 4188;
const BASE = `http://localhost:${PORT}`;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: options.stdio ?? 'ignore' });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited ${code}`))));
    child.on('error', reject);
  });
}

async function waitForServer(url, timeoutMs = 30000) {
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

async function main() {
  const hasDeps = await fs.stat(path.join(PLAYGROUND, 'node_modules')).catch(() => null);
  if (!hasDeps) {
    console.log('[r3f] installing dependencies');
    await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: PLAYGROUND, stdio: 'inherit' });
  }

  console.log('[r3f] building');
  await run('npm', ['run', 'build'], { cwd: PLAYGROUND, stdio: 'inherit' });

  await fs.mkdir(OUT_DIR, { recursive: true });
  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: PLAYGROUND,
    stdio: 'ignore',
  });

  try {
    await waitForServer(BASE);
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(BASE, { waitUntil: 'load', timeout: 30000 });

    // Wait for the GLTF scene to be mounted and traverseable.
    await page.waitForFunction(() => Boolean(window.__proof?.loaded), undefined, { timeout: 45000 });
    const scene = await page.evaluate(() => ({ ...window.__proof }));

    const scrollPositions = [0, 0.5, 1];
    const samples = [];
    for (const progress of scrollPositions) {
      await page.evaluate((p) => {
        const max = document.documentElement.scrollHeight - window.innerHeight;
        window.scrollTo(0, Math.round(max * p));
      }, progress);
      await page.waitForTimeout(900);
      const state = await page.evaluate(() => ({ ...window.__proof }));
      const pixels = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        if (!canvas) return null;
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const ctx = copy.getContext('2d');
        ctx.drawImage(canvas, 0, 0);
        const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
        let nonBackground = 0;
        let total = 0;
        let luminance = 0;
        for (let index = 0; index < data.length; index += 4 * 13) {
          const r = data[index];
          const g = data[index + 1];
          const b = data[index + 2];
          total += 1;
          luminance += (r + g + b) / 3;
          if (Math.abs(r - 5) > 14 || Math.abs(g - 7) > 14 || Math.abs(b - 12) > 14) nonBackground += 1;
        }
        return {
          width: copy.width,
          height: copy.height,
          nonBackground,
          total,
          nonBackgroundRatio: Math.round((nonBackground / total) * 10000) / 10000,
          meanLuminance: Math.round((luminance / total) * 100) / 100,
        };
      });
      const shot = path.join(OUT_DIR, `scroll_${progress.toFixed(2)}.png`);
      await page.screenshot({ path: shot });
      samples.push({ scrollProgress: progress, modelRotationY: Math.round(state.rotationY * 1000) / 1000, pixels, screenshot: shot });
      console.log(`[r3f] scroll=${progress} rotationY=${state.rotationY.toFixed(3)} nonBg=${pixels?.nonBackgroundRatio} lum=${pixels?.meanLuminance}`);
    }
    await browser.close();

    const rotations = samples.map((sample) => sample.modelRotationY);
    const nonBg = samples.map((sample) => sample.pixels?.nonBackgroundRatio ?? 0);
    const proof = {
      generatedAt: new Date().toISOString(),
      source: 'runs/bench2/creche-the-tank/assets/models/octopus.glb (captured by the probe sniffer from https://www.crechetank.com/)',
      model: 'octopus.glb',
      triangles: scene.triangles,
      playwright: {
        scrollPositions,
        samples,
      },
      checks: {
        modelLoaded: scene.loaded === true,
        trianglesRendered: scene.triangles > 0,
        rotationFollowsScroll: rotations[rotations.length - 1] - rotations[0] > Math.PI,
        modelVisible: nonBg.every((value) => value > 0.005),
        canvasRecomposedAcrossScroll: new Set(nonBg.map((value) => value.toFixed(4))).size > 1,
      },
    };
    await fs.writeFile(path.join(OUT_DIR, 'proof.json'), JSON.stringify(proof, null, 2));
    const lines = [
      '# R3F Living Proof — captured .glb',
      '',
      `generated: ${proof.generatedAt}`,
      `model: ${proof.model} (${proof.source})`,
      `triangles: ${proof.triangles}`,
      '',
      '| scroll | rotation Y (rad) | non-background px ratio | mean luminance |',
      '|---|---|---|---|',
      ...samples.map((sample) =>
        `| ${sample.scrollProgress} | ${sample.modelRotationY} | ${sample.pixels?.nonBackgroundRatio ?? 0} | ${sample.pixels?.meanLuminance ?? 0} |`),
      '',
      ...Object.entries(proof.checks).map(([key, value]) => `- ${key}: ${value ? 'PASS' : 'FAIL'}`),
    ];
    await fs.writeFile(path.join(OUT_DIR, 'README.md'), lines.join('\n'));
    console.log(lines.join('\n'));
    const allPassed = Object.values(proof.checks).every(Boolean);
    if (!allPassed) process.exitCode = 1;
  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

await main().catch((error) => {
  console.error(`[r3f] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});