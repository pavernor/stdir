import type { BrowserContext, Page } from 'playwright';
import path from 'path';
import fs from 'fs-extra';
import type { ScrollOwner } from './scroll-owner.js';


/** Frame sintetis pompa deterministik (≈60fps). */
export const DETERMINISM_FRAME_MS = 1000 / 60;
/** Frame pompa default per stop — 4 detik jam sintetis: tween GSAP/d3
 *  (default 0,5–2 dtk) mencapai keadaan akhirnya yang deterministik. */
export const DETERMINISM_PUMP_FRAMES = 240;

/**
 * Skrip instalasi in-page (self-contained; dijalankan SEBELUM skrip situs via
 * context.addInitScript). Membungkus requestAnimationFrame, setTimeout,
 * setInterval, dan performance.now ke scheduler sintetis dengan tiga mode:
 *
 *   free  — rantai rAF/timer asli. Pembatalan id NATIVE (clearTimeout,
 *           clearInterval, cancelAnimationFrame) didelegasikan ke fungsi native
 *           (STAGE127; sebelumnya no-op → timer/rAF situs tak bisa dibatalkan).
 *           Dua residu yang BELUM setara native: `setInterval` mode free hanya
 *           menyala sekali, dan exception di dalam callback rAF/timer ditelan.
 *   pump  — maju `frames` × 16,67 ms jam sintetis: semua callback rAF dan
 *           timer yang jatuh tempo ditembakkan berurutan — tween/lerp/morph
 *           konvergen ke keadaan akhirnya secara deterministik.
 *   freeze— semua callback rAF/timer DITUNDA dan performance.now membeku:
 *           halaman statis penuh — screenshot deterministik. STAGE113: yang
 *           tertunda dihidupkan kembali oleh unfreeze() (sebelumnya dibuang →
 *           rantai rAF situs mati permanen pada freeze pertama).
 *
 * Promise/microtask/fetch TIDAK dibungkus: hydrate/render kerangka kerja
 * tetap bekerja saat beku; hanya animasi berbasis rAF/timer yang dibekukan.
 */
export const INSTALL_DETERMINISM_SCRIPT = `
(() => {
  if (globalThis.__det) return;
  const nativeRAF = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : (() => 0);
  const nativeST = window.setTimeout.bind(window);
  const FRAME = ${DETERMINISM_FRAME_MS};
  let mode = 'free';                 // 'free' | 'pump' | 'freeze'
  let virtual = 0;
  let rafSeq = 1;
  let timerSeq = 1;
  let rafQ = [];
  const timers = new Map();
  let pausedAnims = [];
  let pausedSvgs = [];
  // STAGE113: freeze MENUNDA, tidak membuang. rAF/timer yang diminta saat beku
  // dihidupkan kembali saat unfreeze. Sebelumnya callback dibuang (return id
  // tanpa antrean) sehingga rantai requestAnimationFrame(loop) situs — render
  // WebGL, marquee, ticker GSAP — mati PERMANEN pada freeze pertama di halaman
  // utama (terukur: shopify-winter2026, keenam frame kanvas per-stop identik =
  // scene awal). Id sintetis diberi basis 2^31 agar tidak bertabrakan dengan id
  // native saat dibatalkan.
  const SYN_ID_BASE = 2147483648;
  let frozenRaf = [];
  let frozenTimers = [];
  const intervalsToArm = new Set();

  const nativePerf = performance.now.bind(performance);
  const nativeNow = () => nativePerf();

  const fireRAF = () => {
    const q = rafQ;
    rafQ = [];
    for (const item of q) {
      try { item.cb(virtual); } catch (e) { /* satu cb gagal → lanjut */ }
    }
  };
  const fireDueTimers = () => {
    for (const entry of [...timers.values()]) {
      if (entry.due > virtual) continue;
      timers.delete(entry.id);
      try { entry.fn(); } catch (e) { /* lanjut */ }
      if (entry.interval) {
        entry.due = virtual + entry.interval;
        timers.set(entry.id, entry);
      }
    }
  };

  const pump = (frames) => {
    mode = 'pump';
    for (let i = 0; i < frames; i += 1) {
      virtual += FRAME;
      fireRAF();
      fireDueTimers();
    }
    mode = 'free';
  };
  // Pompa hingga MENGOSENKAN: antrean rAF kosong 8 frame berturut — tween/
  // transisi selesai mencapai keadaan akhirnya (deterministik antar-muat),
  // bukan dibekukan di tengah transisi (kemajuan bervariasi per muat).
  const pumpUntilIdle = (maxFrames) => {
    mode = 'pump';
    let idle = 0;
    for (let i = 0; i < maxFrames && idle < 8; i += 1) {
      const before = rafQ.length;
      virtual += FRAME;
      fireRAF();
      fireDueTimers();
      idle = rafQ.length === before ? idle + 1 : 0;
    }
    mode = 'free';
  };
  const pumpUntil = (targetMs) => {
    mode = 'pump';
    let guard = 0;
    while (virtual < targetMs && guard < 2000) {
      virtual += FRAME;
      fireRAF();
      fireDueTimers();
      guard += 1;
    }
    mode = 'free';
  };
  const freeze = () => {
    virtual = nativeNow();
    mode = 'freeze';
    // STAGE94/95: distinguish finite one-shot animations (e.g. page preloaders,
    // splash fade-outs, reveal transitions) from infinite ambient loops (e.g.
    // hero flame bubbles): finish finite animations so preloaders never freeze
    // mid-screen, and pause infinite loops cleanly so frame stability hits 1.0.
    try {
      if (typeof document !== 'undefined' && typeof document.getAnimations === 'function') {
        for (const anim of document.getAnimations({ subtree: true })) {
          if (anim.playState === 'running') {
            try {
              const timing = anim.effect && typeof anim.effect.getComputedTiming === 'function'
                ? anim.effect.getComputedTiming()
                : null;
              const isInfinite = timing && timing.iterations === Infinity;
              if (isInfinite) {
                anim.pause();
                pausedAnims.push(anim);
              } else {
                anim.finish();
              }
            } catch (e) {
              try { anim.pause(); pausedAnims.push(anim); } catch (e2) { /* skip */ }
            }
          }
        }
      }
    } catch (e) { /* skip */ }
    try {
      if (typeof document !== 'undefined') {
        for (const svg of document.querySelectorAll('svg')) {
          if (typeof svg.pauseAnimations === 'function') {
            try { svg.pauseAnimations(); pausedSvgs.push(svg); } catch (e) { /* skip */ }
          }
        }
      }
    } catch (e) { /* skip */ }
  };
  const unfreeze = () => {
    for (const anim of pausedAnims) {
      try { anim.play(); } catch (e) { /* skip */ }
    }
    pausedAnims = [];
    for (const svg of pausedSvgs) {
      try { svg.unpauseAnimations(); } catch (e) { /* skip */ }
    }
    pausedSvgs = [];
    virtual = nativeNow();
    mode = 'free';
    // STAGE113: hidupkan kembali rAF/timer yang tertunda selama beku — rantai
    // animasi situs melanjutkan persis seperti tanpa pembekuan.
    const revivedRaf = frozenRaf;
    frozenRaf = [];
    for (const item of revivedRaf) {
      nativeRAF((ts) => {
        virtual = ts;
        try { item.cb(ts); } catch (e) { /* lanjut */ }
      });
    }
    const revivedTimers = frozenTimers;
    frozenTimers = [];
    for (const entry of revivedTimers) {
      const remaining = Math.max(0, entry.delay - (virtual - entry.requestedAt));
      nativeST(() => {
        virtual = nativeNow();
        try { entry.fn(); } catch (e) { /* lanjut */ }
      }, remaining);
    }
    for (const id of Array.from(intervalsToArm)) {
      intervalsToArm.delete(id);
      const entry = timers.get(id);
      if (entry) nativeST(() => fireDueTimers(), Math.max(1, entry.interval));
    }
  };

  window.requestAnimationFrame = (cb) => {
    if (mode === 'freeze') {
      const id = SYN_ID_BASE + rafSeq++;
      frozenRaf.push({ id, cb });
      return id;
    }
    if (mode === 'pump') {
      const id = SYN_ID_BASE + rafSeq++;
      rafQ.push({ id, cb });
      return id;
    }
    return nativeRAF((ts) => {
      virtual = ts;
      try { cb(ts); } catch (e) { /* lanjut */ }
    });
  };
  window.setTimeout = (fn, delay = 0, ...rest) => {
    delay = Number(delay) || 0;
    if (mode === 'freeze') {
      const id = SYN_ID_BASE + timerSeq++;
      frozenTimers.push({ id, fn: () => fn(...rest), delay, requestedAt: virtual });
      return id;
    }
    const call = () => fn(...rest);
    if (mode === 'pump') {
      const id = SYN_ID_BASE + timerSeq++;
      timers.set(id, { id, fn: call, due: virtual + Math.max(0, delay), interval: 0 });
      return id;
    }
    return nativeST(() => {
      virtual = nativeNow();
      try { call(); } catch (e) { /* lanjut */ }
    }, delay);
  };
  window.setInterval = (fn, delay = 0, ...rest) => {
    delay = Number(delay) || 0;
    const id = SYN_ID_BASE + timerSeq++;
    const call = () => fn(...rest);
    if (mode === 'freeze') {
      // Interval yang lahir saat beku: tercatat, dipasang natif saat unfreeze.
      timers.set(id, { id, fn: call, due: virtual + Math.max(1, delay), interval: Math.max(1, delay) });
      intervalsToArm.add(id);
      return id;
    }
    timers.set(id, { id, fn: call, due: virtual + Math.max(1, delay), interval: Math.max(1, delay) });
    if (mode === 'free') nativeST(() => fireDueTimers(), Math.max(1, delay));
    return id;
  };
  // Id sintetis (≥ 2^31) hanya hidup di penjadwal ini: pembatalannya menghapus
  // antrean tertunda/ pompa. Id NATIVE wajib didelegasikan ke fungsi native —
  // tanpa itu clearTimeout/cancelAnimationFrame situs tidak berfungsi pada mode
  // free (terukur: pool konteks WebGL contentarchitecture.dev memanggil
  // loseContext() pada konteks yang sedang dipakai → React crash 7/17 run;
  // 0/20 setelah pembatalan diperbaiki).
  const clearScheduled = (id) => {
    if (typeof id !== 'number' || id < SYN_ID_BASE) return false;
    frozenTimers = frozenTimers.filter((entry) => entry.id !== id);
    intervalsToArm.delete(id);
    timers.delete(id);
    return true;
  };
  const nativeCT = window.clearTimeout.bind(window);
  const nativeCI = window.clearInterval.bind(window);
  const nativeCAF = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;
  window.clearTimeout = (id) => { clearScheduled(id) || nativeCT(id); };
  window.clearInterval = (id) => { clearScheduled(id) || nativeCI(id); };
  window.cancelAnimationFrame = (id) => {
    if (typeof id === 'number' && id >= SYN_ID_BASE) {
      frozenRaf = frozenRaf.filter((item) => item.id !== id);
      rafQ = rafQ.filter((item) => item.id !== id);
      return;
    }
    if (nativeCAF) nativeCAF(id);
  };
  try {
    performance.now = () => (mode === 'free' ? nativeNow() : virtual);
  } catch (e) { /* beberapa engine: biarkan native */ }

  globalThis.__det = { pump, pumpUntil, pumpUntilIdle, freeze, unfreeze, now: () => (mode === 'free' ? nativeNow() : virtual) };
})();
`;

export async function pumpFrames(page: Page, frames: number): Promise<void> {
  await page
    .evaluate((n) => (globalThis as unknown as { __det: { pump(f: number): void } }).__det.pump(n), frames)
    .catch(() => undefined);
}



export async function freezePage(page: Page): Promise<void> {
  await page
    .evaluate(() => (globalThis as unknown as { __det: { freeze(): void } }).__det.freeze())
    .catch(() => undefined);
}

export async function unfreezePage(page: Page): Promise<void> {
  await page
    .evaluate(() => (globalThis as unknown as { __det: { unfreeze(): void } }).__det.unfreeze())
    .catch(() => undefined);
}

/** Jadwal jam sintetis per stop — sama untuk lengan referensi dan band capture
 *  (fase slideshow/timer situs = f(jam sintetis) → deterministik antar-lengan). */
export const syntheticTargetMs = (progress: number): number => 3000 + Math.round(progress * 4000);

export async function pumpUntilSynthetic(page: Page, targetMs: number): Promise<void> {
  await page
    .evaluate((t) => (globalThis as unknown as { __det: { pumpUntil(t: number): void } }).__det.pumpUntil(t), targetMs)
    .catch(() => undefined);
}

export async function pumpUntilIdle(page: Page, maxFrames: number): Promise<void> {
  await page
    .evaluate((n) => (globalThis as unknown as { __det: { pumpUntilIdle(n: number): void } }).__det.pumpUntilIdle(n), maxFrames)
    .catch(() => undefined);
}


export const VIDEO_FREEZE_SEC = 0.5;

/** Bekukan semua video: pause + seek ke waktu tetap (kontrak videoFreeze). */
export async function freezeVideosOnPage(page: Page, seekSec: number): Promise<void> {
  await page
    .evaluate(async (seek: number) => {
      for (const v of Array.from(document.querySelectorAll('video'))) {
        try {
          v.pause();
          if (v.readyState < 1) {
            await new Promise<void>((resolve) => {
              const done = () => resolve();
              v.addEventListener('loadeddata', done, { once: true });
              setTimeout(done, 1500);
            });
          }
          if (Math.abs(v.currentTime - seek) > 0.05) {
            await new Promise<void>((resolve) => {
              const done = () => resolve();
              v.addEventListener('seeked', done, { once: true });
              try {
                v.currentTime = seek;
              } catch {
                done();
              }
              setTimeout(done, 1500);
            });
          }
          v.pause();
        } catch {
          /* satu video gagal → lanjut */
        }
      }
    }, seekSec)
    .catch(() => undefined);
}

export interface BandCaptureTarget {
  kind: 'svg' | 'video';
  rect: [number, number, number, number];
}

export interface BandStop {
  /** Progres fraksi stop referensi (untuk penamaan berkas). */
  progress: number;
  /** Offset piksel kanonik §12 — lompatan tunggal dari muat bersih. */
  offsetY: number;
}

/**
 * Multi-fase band per halaman SEGAR per stop: muat bersih → lompat tunggal
 * ke offset §12 → pompa 240 frame (tween/lerp/morph konvergen) → bekukan
 * video (pause+seek 0,5) → beku halaman → screenshot komposit band.
 *
 * Paritas jalur dengan lengan referensi: keadaan band di stop N = keadaan
 * pada jalur muat-bersih→lompat-tunggal yang sama — path-dependence d3/
 * scroll-jack tak lagi menciptakan delta (pudding 0,50/0,75; cuberto).
 */
export async function captureBandFrames(
  context: BrowserContext,
  options: { url?: string; timeoutMs?: number },
  target: BandCaptureTarget,
  stops: BandStop[],
  mediaDir: string,
  safeKey: string,
  owner: ScrollOwner,
  videoSeekSec: number,
): Promise<Array<{ progress: number; path: string; size: number }>> {
  const frames: Array<{ progress: number; path: string; size: number }> = [];
  const tagSelector = target.kind === 'video' ? 'video' : 'svg';
  for (const stop of stops) {
    const p2 = await context.newPage();
    let stepPath = '';
    try {
      await p2.goto(options.url ?? '', { waitUntil: 'domcontentloaded', timeout: options.timeoutMs ?? 60000 });
      await p2.waitForLoadState('load').catch(() => undefined);
      await p2.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
      await p2.waitForTimeout(1200);
      // Tandai target by rect pada scroll 0 (posisi dokumen terukur s=0).
      const marked = await p2
        .evaluate(
          ({ x, y, w, h, tg }) => {
            const list = Array.from(document.querySelectorAll<HTMLElement>(tg));
            let best: HTMLElement | null = null;
            let bestD = Infinity;
            for (const el of list) {
              const r = el.getBoundingClientRect();
              const d =
                Math.abs(r.x - x) + Math.abs(r.y - y) + Math.abs(r.width - w) + Math.abs(r.height - h);
              if (d < bestD) {
                bestD = d;
                best = el;
              }
            }
            if (!best || bestD > 60) return false;
            best.setAttribute('data-band-capture', '1');
            return true;
          },
          { x: target.rect[0], y: target.rect[1], w: target.rect[2], h: target.rect[3], tg: tagSelector },
        )
        .catch(() => false);
      if (!marked) continue;
      // Lompat tunggal ke offset §12 px (jalur = lengan referensi).
      await p2.evaluate((y) => window.scrollTo({ left: 0, top: y, behavior: 'instant' as ScrollBehavior }), stop.offsetY);
      // Pompa hingga MENGOSENKAN: morph d3/transisi selesai mencapai
      // keadaan akhirnya sebelum pembekuan (varian muat tak lagi memengaruhi
      // bingkai — d3/transisi berbasis rAF berjalan pada frame pompa).
      await pumpUntilIdle(p2, 360);
      await freezePage(p2);
      const box = await p2
        .evaluate(() => {
          const el = document.querySelector('[data-band-capture="1"]');
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { x: b.x, y: b.y, width: b.width, height: b.height };
        })
        .catch(() => null);
      if (!box || box.width < 40 || box.height < 40) continue;
      if (box.x + box.width > 1444 || box.y + box.height > 904) continue;
      stepPath = path.join(mediaDir, `${target.kind}-band-${safeKey}-s${String(Math.round(stop.progress * 100)).padStart(3, '0')}.png`);
      await p2.screenshot({ path: stepPath, clip: { x: Math.max(0, Math.round(box.x)), y: Math.max(0, Math.round(box.y)), width: Math.round(box.width), height: Math.round(box.height) } }).catch(() => undefined);
      const st = await fs.stat(stepPath).catch(() => null);
      if (st && st.size > 2_000) {
        // Stop kanonik §12: piksel scroll aktual.
        frames.push({ progress: stop.offsetY, path: `assets/media/${path.basename(stepPath)}`, size: st.size });
      }
    } catch {
      /* satu stop gagal → lanjut ke stop berikutnya */
    }
    await p2.close().catch(() => undefined);
  }
  return frames;
}
