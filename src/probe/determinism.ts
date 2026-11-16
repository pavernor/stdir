import type { Page } from 'playwright';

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
 *   free  — perilaku native (rantai rAF/timer asli); nol perubahan perilaku.
 *   pump  — maju `frames` × 16,67 ms jam sintetis: semua callback rAF dan
 *           timer yang jatuh tempo ditembakkan berurutan — tween/lerp/morph
 *           konvergen ke keadaan akhirnya secara deterministik.
 *   freeze— semua callback rAF/timer DIBUANG dan performance.now membeku:
 *           halaman statis penuh — screenshot deterministik.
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
  const freeze = () => {
    virtual = nativeNow();
    mode = 'freeze';
  };
  const unfreeze = () => {
    virtual = nativeNow();
    mode = 'free';
  };

  window.requestAnimationFrame = (cb) => {
    if (mode === 'freeze') return rafSeq++;
    if (mode === 'pump') {
      const id = rafSeq++;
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
    if (mode === 'freeze') return timerSeq++;
    const id = timerSeq++;
    const call = () => fn(...rest);
    if (mode === 'pump') {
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
    const id = timerSeq++;
    const call = () => fn(...rest);
    if (mode === 'freeze') return id;
    timers.set(id, { id, fn: call, due: virtual + Math.max(1, delay), interval: Math.max(1, delay) });
    if (mode === 'free') nativeST(() => fireDueTimers(), Math.max(1, delay));
    return id;
  };
  window.clearTimeout = (id) => timers.delete(id);
  window.clearInterval = (id) => timers.delete(id);
  try {
    performance.now = () => (mode === 'free' ? nativeNow() : virtual);
  } catch (e) { /* beberapa engine: biarkan native */ }

  globalThis.__det = { pump, freeze, unfreeze, now: () => (mode === 'free' ? nativeNow() : virtual) };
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
