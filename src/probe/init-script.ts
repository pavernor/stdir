/**
 * Init script tunggal probe (STAGE127) — dipasang lewat `context.addInitScript`
 * SEBELUM skrip situs, di setiap halaman konteks (halaman utama dan semua lengan).
 *
 * Urutan bagian tidak saling bergantung, kecuali: perekam integritas lebih dulu
 * (listener murni), lalu patch canvas/worker (observasi), lalu scheduler
 * determinisme (membungkus rAF/timer). Baris pertama adalah helper nama tsx/esbuild
 * (`__name`) yang juga dipakai fungsi `page.evaluate` milik probe.
 */
import { INSTALL_DETERMINISM_SCRIPT } from './determinism.js';
import { INSTALL_PAGE_INTEGRITY_SCRIPT } from './page-integrity.js';

const NAME_HELPER = 'globalThis.__name = globalThis.__name || ((fn) => fn);';

/**
 * Patch `HTMLCanvasElement.prototype.getContext`:
 *  - konteks WebGL dipaksa `preserveDrawingBuffer: true` agar kanvas bisa dibaca
 *    setelah compositing (tangkapan canvas/poster);
 *  - setiap konteks yang tercipta dicatat di `__probeCanvasContexts` (WeakMap
 *    canvas → jenis). Deteksi paradigma render MEMBACA registri ini — tidak
 *    memanggil `getContext` pada canvas aplikasi: panggilan itu MEMBUAT konteks
 *    dengan atribut probe pada canvas yang belum diinisialisasi, dan renderer
 *    situs kemudian mewarisi atribut yang salah (terukur: 15 konteks dibuat dalam
 *    satu loop 70 ms di contentarchitecture.dev; total 30 vs 15).
 */
export const CANVAS_CONTEXT_PATCH_SCRIPT = `
(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  const known = (globalThis.__probeCanvasContexts = new WeakMap());
  const activity = (globalThis.__probeCanvasActivity = new WeakMap());
  const ensureActivity = (canvas) => {
    let rec = activity.get(canvas);
    if (!rec) {
      rec = { draws: 0, shaders: 0, programs: 0, offscreen: false };
      activity.set(canvas, rec);
    }
    return rec;
  };
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    const isGl = type === "webgl" || type === "webgl2" || type === "experimental-webgl";
    if (isGl) {
      attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });
    }
    const ctx = orig.call(this, type, attrs);
    if (ctx) {
      known.set(this, type === "experimental-webgl" ? "webgl" : type);
      if (isGl && !ctx.__probeGlWrapped) {
        const rec = ensureActivity(this);
        const wrap = (name, key) => {
          if (typeof ctx[name] === "function") {
            const fn = ctx[name];
            ctx[name] = function (...a) {
              rec[key] += 1;
              return fn.apply(this, a);
            };
          }
        };
        wrap("drawArrays", "draws");
        wrap("drawElements", "draws");
        wrap("drawArraysInstanced", "draws");
        wrap("drawElementsInstanced", "draws");
        wrap("shaderSource", "shaders");
        wrap("linkProgram", "programs");
        try {
          Object.defineProperty(ctx, "__probeGlWrapped", { value: true, enumerable: false });
        } catch {
          ctx.__probeGlWrapped = true;
        }
      }
    }
    return ctx;
  };
})();
`;

/**
 * STAGE114A: deteksi render WebGL via Web Worker (OffscreenCanvas) — bukti untuk
 * klasifikasi `worker-canvas` pada lengan referensi. Murni observasi.
 */
export const WORKER_CANVAS_PATCH_SCRIPT = `
(() => {
  const S = (globalThis.__probeWorkerCanvas = { workers: 0, offscreenTransfers: 0 });
  const OrigWorker = window.Worker;
  if (OrigWorker) {
    window.Worker = function (u, o) { S.workers += 1; return new OrigWorker(u, o); };
    window.Worker.prototype = OrigWorker.prototype;
  }
  if (HTMLCanvasElement.prototype.transferControlToOffscreen) {
    const orig = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = function (...a) {
      S.offscreenTransfers += 1;
      const activity = globalThis.__probeCanvasActivity;
      if (activity) {
        let rec = activity.get(this);
        if (!rec) {
          rec = { draws: 0, shaders: 0, programs: 0, offscreen: true };
          activity.set(this, rec);
        } else {
          rec.offscreen = true;
        }
      }
      return orig.apply(this, a);
    };
  }
})();
`;

export const PROBE_INIT_SCRIPT = [
  NAME_HELPER,
  INSTALL_PAGE_INTEGRITY_SCRIPT,
  CANVAS_CONTEXT_PATCH_SCRIPT,
  WORKER_CANVAS_PATCH_SCRIPT,
  INSTALL_DETERMINISM_SCRIPT,
].join('\n');
