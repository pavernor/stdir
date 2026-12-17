#!/usr/bin/env node
/** STAGE86 — A/B bukti Responsive Mobile Reflow (< 768px, nol regresi desktop)
 *  Menguji 4 situs nyata (`brittanychiang`, `overreacted`, `howvideo`, `door-dennis`):
 *  - Arm A (`--no-responsive`): baseline pra-STAGE86 (desktop absolut + scale-to-fit)
 *  - Arm B (default responsive): reflow mobile `< 768px` + `gsap.matchMedia()`
 *  Mengukur ×2 fresh-load deterministik:
 *  1) Desktop parity: max Δbbox antara Arm A vs Arm B pada viewport desktop (target 0px)
 *  2) Mobile 390×844:
 *     - spill@390 (persis rumus src/eval/run.ts: x + w > 392 || x < -2), target < 5%
 *     - horizontal page overflow (scrollWidth <= 392)
 *     - effective font size (computedFontSize * scaleX), median >= 13px (vs ~4px saat scale(0.27))
 *  Output: runs/stage86-responsive/proof.json + screenshot mobile 390px per situs.
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const OUT = path.resolve('runs/stage86-responsive');
const DEMO_NM = fs.existsSync(path.resolve('playground/node_modules/.bin/vite'))
  ? path.resolve('playground/node_modules')
  : path.resolve('playground-demo/node_modules');
const R3F_THREE = path.resolve('playground-r3f/node_modules/three');
const VITE_BIN = path.join(DEMO_NM, '.bin', 'vite');

const SITES = [
  { slug: 'brittanychiang', spec: 'runs/cohort75/brittanychiang/stdir.json' },
  { slug: 'overreacted', spec: 'runs/cohort75/overreacted/stdir.json' },
  { slug: 'howvideo', spec: 'runs/cohort75/howvideo/stdir.json' },
  { slug: 'door-dennis', spec: 'runs/bench2/door-dennis/stdir.json', sceneIr: 'playground-r3f/public/scene-ir-doordennis-3d.json' },
];

const run = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'pipe', ...options });
  let err = '';
  child.stderr?.on('data', (d) => { err += String(d); });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exit ${code}: ${err.slice(-400)}`))));
});

const waitServer = async (url) => {
  for (let i = 0; i < 60; i += 1) {
    try { await fetch(url); return; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  throw new Error(`server timeout: ${url}`);
};

async function buildApp(appDir, site, responsive) {
  await fs.emptyDir(appDir);
  await fs.ensureDir(path.join(appDir, 'src'));
  await fs.ensureDir(path.join(appDir, 'public'));
  const args = [
    'tsx', 'src/compiler/run.ts',
    '--spec', site.spec,
    '--out', path.join(appDir, 'src'),
    '--public-dir', path.join(appDir, 'public'),
    '--no-fonts',
  ];
  if (site.sceneIr) args.push('--scene-ir', site.sceneIr);
  if (!responsive) args.push('--no-responsive');
  await run('npx', args);

  // Salin aset media lokal jika ada agar gambar ikut ter-render
  const mediaSrc = path.join(path.dirname(path.resolve(site.spec)), 'assets', 'media');
  if (await fs.pathExists(mediaSrc)) {
    await fs.copy(mediaSrc, path.join(appDir, 'public', 'assets', 'media'));
  }

  await fs.writeFile(path.join(appDir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n');
  await fs.writeFile(path.join(appDir, 'src/index.css'), '@import "tailwindcss";\nhtml,body{margin:0;padding:0;}\n');
  await fs.writeFile(path.join(appDir, 'src/main.tsx'), 'import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport GeneratedPage from "./GeneratedPage";\nimport "./index.css";\ncreateRoot(document.getElementById("root")!).render(<StrictMode><GeneratedPage /></StrictMode>);\n');
  await fs.writeFile(path.join(appDir, 'vite.config.ts'), `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  resolve: { alias: { three: ${JSON.stringify(R3F_THREE)} } },
  server: { fs: { allow: [${JSON.stringify(ROOT)}] } },
  build: { outDir: 'dist', assetsInlineLimit: 0 },
});\n`);
  await fs.symlink(DEMO_NM, path.join(appDir, 'node_modules'), 'dir');
  await run(VITE_BIN, ['build'], { cwd: appDir });
}

async function measurePage(browser, url, viewport, screenshotPath = null) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForFunction(() => [...document.images].every((img) => img.complete), { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const data = await page.evaluate((vw) => {
      const scope = document.querySelector('[data-stdir-root="true"]') || document.querySelector('#root > div');
      let scaleX = 1;
      if (scope) {
        const tf = getComputedStyle(scope).transform;
        if (tf && tf !== 'none') {
          const m = /matrix\(([^)]+)\)/.exec(tf);
          if (m) {
            const a = Number.parseFloat(m[1].split(',')[0]);
            if (Number.isFinite(a) && a > 0) scaleX = a;
          }
        }
      }
      const nodes = Array.from(document.querySelectorAll('[data-node]'))
        .filter((el) => !(el.dataset.node || '').endsWith('__wrap'))
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const fontSize = Number.parseFloat(cs.fontSize) || 0;
          const ownText = Array.from(el.childNodes)
            .filter((n) => n.nodeType === 3)
            .map((n) => (n.textContent || '').trim())
            .join('')
            .length > 0;
          return {
            id: el.dataset.node,
            x: Math.round(r.x * 10) / 10,
            y: Math.round(r.y * 10) / 10,
            w: Math.round(r.width * 10) / 10,
            h: Math.round(r.height * 10) / 10,
            visible: cs.display !== 'none' && cs.visibility !== 'hidden' && Number.parseFloat(cs.opacity) > 0.01 && r.width >= 4 && r.height >= 4,
            ownText,
            effectiveFontPx: Math.round(fontSize * scaleX * 100) / 100,
          };
        });
      const visibleNodes = nodes.filter((n) => n.visible);
      const spillNodes = visibleNodes.filter((n) => n.x + n.w > vw + 2 || n.x < -2);
      const textSizes = visibleNodes
        .filter((n) => n.ownText && n.effectiveFontPx > 0)
        .map((n) => n.effectiveFontPx)
        .sort((a, b) => a - b);
      const medianFontPx = textSizes.length === 0 ? 0 : textSizes[Math.floor(textSizes.length / 2)];
      const minFontPx = textSizes.length === 0 ? 0 : textSizes[0];
      const maxFontPx = textSizes.length === 0 ? 0 : textSizes[textSizes.length - 1];
      return {
        viewportMode: scope?.dataset?.stdirViewportMode ?? 'legacy',
        scaleX: Math.round(scaleX * 1000) / 1000,
        scrollWidth: document.documentElement.scrollWidth,
        docHeight: document.documentElement.scrollHeight,
        totalNodes: nodes.length,
        visibleNodes: visibleNodes.length,
        spillCount: spillNodes.length,
        spillRate: visibleNodes.length === 0 ? 0 : Math.round((spillNodes.length / visibleNodes.length) * 10000) / 10000,
        worstSpills: spillNodes.slice(0, 5).map((n) => ({ id: n.id, x: n.x, w: n.w })),
        medianEffectiveFontPx: medianFontPx,
        minEffectiveFontPx: minFontPx,
        maxEffectiveFontPx: maxFontPx,
        boxes: Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y, n.w, n.h]])),
      };
    }, viewport.width);
    if (screenshotPath) {
      await page.screenshot({ path: screenshotPath });
    }
    return data;
  } finally {
    await page.close();
  }
}

function maxBoxDelta(boxesA, boxesB) {
  let maxDelta = 0;
  let compared = 0;
  for (const [id, a] of Object.entries(boxesA)) {
    const b = boxesB[id];
    if (!b) continue;
    compared += 1;
    for (let i = 0; i < 4; i += 1) {
      maxDelta = Math.max(maxDelta, Math.abs(a[i] - b[i]));
    }
  }
  return { compared, maxDeltaPx: Math.round(maxDelta * 10) / 10 };
}

async function main() {
  await fs.emptyDir(OUT);
  const browser = await chromium.launch({ headless: true });
  const results = {};
  let port = 4460;

  try {
    for (const site of SITES) {
      const specJson = await fs.readJson(site.spec);
      const desktopVp = {
        width: specJson.metadata?.viewport?.[0] ?? 1440,
        height: specJson.metadata?.viewport?.[1] ?? 900,
      };
      console.log(`\n[s86] === ${site.slug} (desktop ${desktopVp.width}×${desktopVp.height}) ===`);

      const appBaseDir = path.join(OUT, `${site.slug}-baseline`);
      const appRespDir = path.join(OUT, `${site.slug}-responsive`);
      await buildApp(appBaseDir, site, false);
      await buildApp(appRespDir, site, true);

      const pBase = port++;
      const pResp = port++;
      const srvBase = spawn(VITE_BIN, ['preview', '--port', String(pBase), '--strictPort'], { cwd: appBaseDir, stdio: 'ignore' });
      const srvResp = spawn(VITE_BIN, ['preview', '--port', String(pResp), '--strictPort'], { cwd: appRespDir, stdio: 'ignore' });
      try {
        await Promise.all([waitServer(`http://127.0.0.1:${pBase}`), waitServer(`http://127.0.0.1:${pResp}`)]);
        const urlBase = `http://127.0.0.1:${pBase}`;
        const urlResp = `http://127.0.0.1:${pResp}`;

        // 1) Desktop parity check (Arm A vs Arm B)
        const deskBase = await measurePage(browser, urlBase, desktopVp);
        const deskResp = await measurePage(browser, urlResp, desktopVp);
        const parity = maxBoxDelta(deskBase.boxes, deskResp.boxes);

        // 2) Mobile 390×844 A/B (Arm B diukur ×2 fresh-load deterministik)
        const mobBase = await measurePage(browser, urlBase, { width: 390, height: 844 });
        const mobResp1 = await measurePage(browser, urlResp, { width: 390, height: 844 }, path.join(OUT, `${site.slug}_mobile390.png`));
        const mobResp2 = await measurePage(browser, urlResp, { width: 390, height: 844 });
        const deterministic = mobResp1.spillRate === mobResp2.spillRate
          && mobResp1.scrollWidth === mobResp2.scrollWidth
          && mobResp1.medianEffectiveFontPx === mobResp2.medianEffectiveFontPx
          && mobResp1.visibleNodes === mobResp2.visibleNodes;

        const strip = ({ boxes: _b, ...rest }) => rest;
        const pass = parity.maxDeltaPx <= 0.5
          && mobResp1.spillRate < 0.05
          && mobResp1.scrollWidth <= 392
          && mobResp1.scaleX === 1
          && mobResp1.medianEffectiveFontPx >= 13
          && deterministic;

        results[site.slug] = {
          desktopViewport: desktopVp,
          desktopParity: parity,
          mobile390Baseline: strip(mobBase),
          mobile390ResponsiveRun1: strip(mobResp1),
          mobile390ResponsiveRun2: strip(mobResp2),
          deterministic,
          pass,
        };
        console.log(
          `[s86] ${site.slug}: deskΔ=${parity.maxDeltaPx}px (${parity.compared} nodes) | ` +
          `390 base(scale=${mobBase.scaleX}, spill=${(mobBase.spillRate * 100).toFixed(1)}%, medFont=${mobBase.medianEffectiveFontPx}px) -> ` +
          `resp(scale=${mobResp1.scaleX}, spill=${(mobResp1.spillRate * 100).toFixed(1)}%, scrollW=${mobResp1.scrollWidth}, medFont=${mobResp1.medianEffectiveFontPx}px) | ` +
          `det=${deterministic} pass=${pass}`,
        );
      } finally {
        srvBase.kill();
        srvResp.kill();
      }
    }

    const allPass = Object.values(results).every((r) => r.pass);
    await fs.writeJson(path.join(OUT, 'proof.json'), { generatedAt: new Date().toISOString(), allPass, results }, { spaces: 2 });
    console.log(`\n[s86] allPass=${allPass} -> runs/stage86-responsive/proof.json`);
    if (!allPass) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((err) => { console.error('[s86] fatal:', err); process.exitCode = 1; });
