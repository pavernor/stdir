#!/usr/bin/env npx tsx
/**
 * STAGE114 — audit `freeze()` pada loop WebGL hero (inspeksi singkat, BUKAN probe penuh).
 *
 * Pertanyaan (Gelombang 2): mengapa `__det.freeze()` tidak menghentikan perubahan kanvas hero
 * floema (`elem_21`, awan citra WebGL) padahal `reference: frames settled` mencatat
 * `lastStability 0.8858 < 0.995` selama 20 dtk? Driver pasti apa, dan dapatkah dihentikan di
 * sisi probe TANPA memasker region kanvas (±84% viewport)?
 *
 * Metode: satu muat halaman dengan init-script probe yang sama (preserveDrawingBuffer +
 * determinisme), lalu init-script penghitung driver: draw call WebGL, rAF yang di-lookup saat
 * dipanggil, requestIdleCallback, requestVideoFrameCallback, Worker/OffscreenCanvas,
 * MessageChannel, event load <img>, jumlah Web Animations running. Tiap fase 2 dtk:
 * delta penghitung per detik + apakah piksel kanvas berubah (dua tangkapan 1 dtk berselang).
 *
 *   npx tsx scripts/stage114-freeze-audit.ts [--url …] [--out runs/stage114/freeze-audit] [--channel chrome]
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { INSTALL_DETERMINISM_SCRIPT, VIDEO_FREEZE_SEC, freezeVideosOnPage } from '../src/probe/determinism.js';

const arg = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const url = arg('url') ?? 'https://floema.com/en';
const outDir = arg('out') ?? path.join('runs', 'stage114', 'freeze-audit');
const channel = arg('channel') ?? 'chrome';
const viewport = { width: 1440, height: 900 };

/** Init script kedua (setelah skrip probe): penghitung driver + rAF NATIF untuk heartbeat. */
const AUDIT_SCRIPT = `
(() => {
  if (globalThis.__fa) return;
  const A = globalThis.__fa = { draw: 0, tex: 0, rafLookup: 0, ric: 0, rvfc: 0, offscreen: 0, msgChannel: 0, load: 0, workers: [], contexts: [], nativeFrames: 0 };
  A.nativeRAF = window.requestAnimationFrame.bind(window);
  const beat = () => { A.nativeFrames += 1; A.nativeRAF(beat); };
  A.nativeRAF(beat);
  const wrapProto = (P, names, key) => {
    if (!P || !P.prototype) return;
    for (const name of names) {
      const orig = P.prototype[name];
      if (typeof orig !== 'function') continue;
      P.prototype[name] = function (...args) { A[key] += 1; return orig.apply(this, args); };
    }
  };
  for (const P of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    wrapProto(P, ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'], 'draw');
    wrapProto(P, ['texImage2D', 'compressedTexImage2D'], 'tex');
  }
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    const ctx = origGetContext.call(this, type, attrs);
    if (ctx && String(type).indexOf('webgl') === 0 && A.contexts.indexOf(this) < 0) A.contexts.push(this);
    return ctx;
  };
  const OrigWorker = window.Worker;
  if (OrigWorker) {
    const WrappedWorker = function (workerUrl, opts) { const w = new OrigWorker(workerUrl, opts); A.workers.push(w); return w; };
    WrappedWorker.prototype = OrigWorker.prototype;
    window.Worker = WrappedWorker;
  }
  if (HTMLCanvasElement.prototype.transferControlToOffscreen) {
    const tco = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = function (...a) { A.offscreen += 1; return tco.apply(this, a); };
  }
  if (window.requestIdleCallback) {
    const ric = window.requestIdleCallback;
    window.requestIdleCallback = function (...a) { A.ric += 1; return ric.apply(window, a); };
  }
  if (HTMLCanvasElement.prototype.requestVideoFrameCallback) {
    const rvfc = HTMLCanvasElement.prototype.requestVideoFrameCallback;
    HTMLCanvasElement.prototype.requestVideoFrameCallback = function (...a) { A.rvfc += 1; return rvfc.apply(this, a); };
  }
  const OMC = window.MessageChannel;
  window.MessageChannel = function (...a) { A.msgChannel += 1; return new OMC(...a); };
  window.MessageChannel.prototype = OMC.prototype;
  document.addEventListener('load', (e) => { const t = e.target; if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'LINK')) A.load += 1; }, true);
  // rAF yang di-lookup lewat window SAAT dipanggil (bukan referensi tersimpan saat modul dimuat).
  const current = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) { A.rafLookup += 1; return current.call(window, cb); };
})();
`;

type CounterKey = 'draw' | 'tex' | 'rafLookup' | 'ric' | 'rvfc' | 'msgChannel' | 'load' | 'nativeFrames' | 'animRunning';
const RATE_KEYS: CounterKey[] = ['draw', 'tex', 'rafLookup', 'ric', 'rvfc', 'msgChannel', 'load', 'nativeFrames', 'animRunning'];

async function readCounters(page: Page): Promise<Record<CounterKey | 'animTotal' | 'workers' | 'offscreen' | 'contexts', number>> {
  return page.evaluate(() => {
    const A = ((globalThis as unknown as { __fa?: Record<string, unknown> }).__fa ?? {}) as Record<string, number | unknown[]>;
    const anims = document.getAnimations();
    const num = (key: string): number => Number(A[key] ?? 0);
    return {
      draw: num('draw'), tex: num('tex'), rafLookup: num('rafLookup'), ric: num('ric'), rvfc: num('rvfc'), msgChannel: num('msgChannel'), load: num('load'),
      nativeFrames: num('nativeFrames'), animRunning: anims.filter((a) => a.playState === 'running').length,
      animTotal: anims.length, workers: (A.workers as unknown[] ?? []).length, offscreen: num('offscreen'), contexts: (A.contexts as unknown[] ?? []).length,
    };
  });
}

/** Dua tangkapan klip kanvas pertama (irisan viewport), 1 dtk berselang → apakah pikselnya berubah? */
async function canvasProbe(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<{ changed: boolean; pngA: Buffer; pngB: Buffer }> {
  const a = await page.screenshot({ clip });
  await page.waitForTimeout(1000);
  const b = await page.screenshot({ clip });
  return { changed: !a.equals(b), pngA: a, pngB: b };
}

async function phase(page: Page, name: string, note: string, clip: { x: number; y: number; width: number; height: number }, shotDir: string, apply: () => Promise<void>): Promise<Record<string, unknown>> {
  await apply();
  const before = await readCounters(page);
  const probe = await canvasProbe(page, clip);
  const after = await readCounters(page);
  const rate: Record<string, number> = {};
  for (const key of RATE_KEYS) rate[`${key}_per_s`] = Math.round(((after[key] - before[key]) / 2) * 10) / 10;
  fs.writeFileSync(path.join(shotDir, `${name}-a.png`), probe.pngA);
  fs.writeFileSync(path.join(shotDir, `${name}-b.png`), probe.pngB);
  const active = RATE_KEYS.filter((key) => rate[`${key}_per_s`] !== 0 || key === 'draw');
  console.log(`[freeze-audit] ${name.padEnd(26)} canvasChanged=${String(probe.changed).padEnd(5)} ${active.map((key) => `${key}=${rate[`${key}_per_s`]}`).join(' ')} anims(running/total)=${after.animRunning}/${after.animTotal} workers=${after.workers} offscreen=${after.offscreen} glCtx=${after.contexts}`);
  return { phase: name, note, canvasPixelsChanged: probe.changed, ...rate, animationsRunning: after.animRunning, animationsTotal: after.animTotal, workers: after.workers, offscreenTransfers: after.offscreen, webglContexts: after.contexts };
}

const det = (page: Page, method: 'freeze' | 'unfreeze'): Promise<void> =>
  page.evaluate((m) => ((globalThis as unknown as { __det: Record<string, () => void> }).__det)[m]!(), method);

async function main(): Promise<void> {
  const shotDir = path.join(outDir, 'shots');
  fs.mkdirSync(shotDir, { recursive: true });
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true, channel });
  } catch (error) {
    console.warn(`[freeze-audit] channel "${channel}" unavailable (${error instanceof Error ? error.message.slice(0, 120) : String(error)}) — bundled chromium`);
    browser = await chromium.launch({ headless: true });
  }
  const rows: Record<string, unknown>[] = [];
  let info: Record<string, unknown> = {};
  let clip = { x: 360, y: 200, width: 720, height: 450 };
  try {
    const context = await browser.newContext({ viewport });
    // Urutan identik dengan probe: override getContext + determinisme; penghitung audit sesudahnya.
    await context.addInitScript({
      content: [
        'globalThis.__name = globalThis.__name || ((fn) => fn);',
        '(() => {',
        '  const orig = HTMLCanvasElement.prototype.getContext;',
        '  HTMLCanvasElement.prototype.getContext = function (type, attrs) {',
        '    if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {',
        '      attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });',
        '    }',
        '    return orig.call(this, type, attrs);',
        '  };',
        '})();',
        INSTALL_DETERMINISM_SCRIPT,
      ].join('\n'),
    });
    await context.addInitScript({ content: AUDIT_SCRIPT });
    const page = await context.newPage();
    const startedAt = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    // Tunggu hero termuat (± lengan referensi: readyAfterNav + splash + gambar) sebelum baseline.
    await page.waitForTimeout(10000);
    info = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll('canvas')).map((c) => {
        const r = c.getBoundingClientRect();
        let renderer = '';
        try {
          const gl = (c.getContext as (id: string) => WebGL2RenderingContext | WebGLRenderingContext | null)('webgl2')
            || (c.getContext as (id: string) => WebGLRenderingContext | null)('webgl');
          if (gl) {
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'webgl';
          }
        } catch { renderer = 'n/a'; }
        return { buffer: [c.width, c.height], css: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], position: getComputedStyle(c).position, zIndex: getComputedStyle(c).zIndex, renderer };
      });
      const globals = Object.keys(window).filter((k) => /three|gsap|ogl|lenis|ScrollTrigger|pixi|Nuxt|__NUXT|__VUE|__vue|pinia|lusion|curtains|Vu(e|rano)/i.test(k)).slice(0, 30);
      return {
        canvases,
        globals,
        scripts: Array.from(document.scripts).map((s) => s.src).filter(Boolean).map((s) => s.replace(/^https?:\/\/[^/]+/, '')).slice(0, 60),
        detReady: Boolean((globalThis as unknown as { __det?: unknown }).__det),
        countersReady: Boolean((globalThis as unknown as { __fa?: unknown }).__fa),
      };
    });
    // Klip = irisan viewport dengan kanvas pertama (hero) — bukan potongan tengah, agar luas
    // piksel berubah terukur relatif viewport penuh (gerak sprite di tepi ikut terhitung).
    const first = (info.canvases as Array<{ css: number[] }>)[0];
    if (first) {
      const [x = 0, y = 0, w = 0, h = 0] = first.css;
      clip = {
        x: Math.max(0, Math.round(x)),
        y: Math.max(0, Math.round(y)),
        width: Math.max(0, Math.min(viewport.width, Math.round(x + w)) - Math.max(0, Math.round(x))),
        height: Math.max(0, Math.min(viewport.height, Math.round(y + h)) - Math.max(0, Math.round(y))),
      };
    }
    console.log(`[freeze-audit] loaded in ${Date.now() - startedAt}ms; canvases=${JSON.stringify(info.canvases)}; globals=${JSON.stringify(info.globals)}; det=${String(info.detReady)} counters=${String(info.countersReady)}`);
    console.log(`[freeze-audit] scripts=${JSON.stringify(info.scripts)}`);
    console.log(`[freeze-audit] clip=${JSON.stringify(clip)}`);

    rows.push(await phase(page, 'P0-unfrozen', 'baseline: loop situs berjalan normal', clip, shotDir, async () => undefined));
    rows.push(await phase(page, 'P1-det-freeze', '__det.freeze() probe: rAF/timer ditunda, WAAPI berjalan dijeda/selesaikan, performance.now dibekukan', clip, shotDir, async () => {
      await freezeVideosOnPage(page, VIDEO_FREEZE_SEC);
      await det(page, 'freeze');
    }));
    rows.push(await phase(page, 'P2-det-unfreeze', '__det.unfreeze(): callback tertunda dihidupkan — apakah loop hidup lagi?', clip, shotDir, async () => { await det(page, 'unfreeze'); }));
    rows.push(await phase(page, 'P3-det-freeze-again', '__det.freeze() kedua kali', clip, shotDir, async () => { await det(page, 'freeze'); }));
    rows.push(await phase(page, 'P4-block-idle-rvfc', 'P3 + requestIdleCallback / requestVideoFrameCallback → no-op', clip, shotDir, async () => {
      await page.evaluate(() => {
        (window as unknown as { requestIdleCallback: unknown }).requestIdleCallback = () => 0;
        const proto = HTMLCanvasElement.prototype as unknown as { requestVideoFrameCallback?: unknown };
        if (proto.requestVideoFrameCallback) proto.requestVideoFrameCallback = () => 0;
      });
    }));
    rows.push(await phase(page, 'P5-terminate-workers', 'P4 + semua Worker di-terminate()', clip, shotDir, async () => {
      await page.evaluate(() => {
        const workers = (globalThis as unknown as { __fa: { workers: Worker[] } }).__fa.workers;
        for (const worker of workers) { try { worker.terminate(); } catch { /* sudah mati */ } }
      });
    }));
    rows.push(await phase(page, 'P6-block-raf-lookup', 'P5 + window.requestAnimationFrame/setTimeout/setInterval → no-op (jalur lookup-saat-panggil)', clip, shotDir, async () => {
      await page.evaluate(() => {
        window.requestAnimationFrame = (() => 0) as unknown as typeof window.requestAnimationFrame;
        window.setTimeout = (() => 0) as unknown as typeof window.setTimeout;
        window.setInterval = (() => 0) as unknown as typeof window.setInterval;
      });
    }));
    rows.push(await phase(page, 'P7-pause-all-animations', 'P6 + semua Web Animations dijeda + CSS animation/transition di-pause via stylesheet', clip, shotDir, async () => {
      await page.evaluate(() => {
        for (const anim of document.getAnimations()) { try { anim.pause(); } catch { /* skip */ } }
        const style = document.createElement('style');
        style.textContent = '*, *::before, *::after { animation-play-state: paused !important; transition: none !important; }';
        document.head.appendChild(style);
      });
    }));
    rows.push(await phase(page, 'P8-block-promises-media', 'P7 + onload/decode <img> dinetralkan, video pause', clip, shotDir, async () => {
      await page.evaluate(() => {
        for (const img of Array.from(document.images)) {
          img.onload = null;
          img.onerror = null;
          (img as unknown as { decode?: () => Promise<void> }).decode = () => new Promise<void>(() => undefined);
        }
        for (const video of Array.from(document.querySelectorAll('video'))) video.pause();
      });
    }));
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(outDir, 'freeze-audit.json'), `${JSON.stringify({ url, channel, generatedAt: new Date().toISOString(), note: 'inspeksi singkat — bukan probe; angka = delta penghitung per detik selama 2 dtk per fase', page: info, clip, phases: rows }, null, 2)}\n`);
  console.log(`[freeze-audit] report → ${path.join(outDir, 'freeze-audit.json')}`);
}

void main().catch((error) => {
  console.error(`[freeze-audit] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
