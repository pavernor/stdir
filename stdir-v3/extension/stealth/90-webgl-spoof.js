// Fase 2 — spoof identitas GPU WebGL di level JS (docs/02 §2).
// MAIN world + document_start: sebelum skrip anti-bot halaman berjalan.
// BATAS: getParameter palsu tidak mengubah rasterizer (llvmpipe) —
// fingerprint render-level tetap beda; lihat docs/02 §4 untuk eskalasi.
(() => {
  if (window.__STDIR_GPU_SPOOF__) return; // idempoten

  // Konstanta sengaja baked-in (harus aktif sebelum pesan pertama memungkinkan).
  const VENDOR = 'Google Inc. (NVIDIA)';
  const RENDERER =
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11 vs_5_0 ps_5_0, D3D11)';

  const UNMASKED_VENDOR = 0x9245;   // WEBGL_debug_renderer_info
  const UNMASKED_RENDERER = 0x9246;
  const GL_VENDOR = 0x1f00;
  const GL_RENDERER = 0x1f01;

  const patch = (proto) => {
    if (!proto || proto.__stdir_patched) return;
    const orig = proto.getParameter;
    proto.getParameter = function (p) {
      if (p === UNMASKED_VENDOR) return VENDOR;
      if (p === UNMASKED_RENDERER) return RENDERER;
      if (p === GL_VENDOR) return 'Google Inc. (NVIDIA)';
      if (p === GL_RENDERER) return RENDERER;
      return orig.call(this, p);
    };
    proto.__stdir_patched = true;
  };

  patch(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
  patch(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);

  window.__STDIR_GPU_SPOOF__ = { VENDOR, RENDERER };
})();
