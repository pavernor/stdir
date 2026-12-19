/**
 * STAGE129 — kanal tangkapan "deep WebGL" opsional (`--deep-webgl`).
 *
 * Kanal ini MEMBUKA HALAMANNYA SENDIRI di konteks probe yang sama dan memasang
 * hook level-halaman (`page.addInitScript`): halaman utama, lengan
 * reference-frames, dan lengan discovery tidak disentuh. Dengan flag mati tidak
 * ada satu baris pun di sini yang berjalan.
 *
 * Apa yang direkam (dari konteks tercipta, pasif):
 *   - GLSL penuh setiap shader + tautan program↔shader;
 *   - sampler uniform (nama lewat `getUniformLocation`, unit lewat `uniform1i`);
 *   - inventaris tekstur (ukuran, enum format, jenis sumber), lampiran FBO,
 *     ukuran byte buffer;
 *   - log pass terbatas (default 400) hanya di dalam jendela tangkapan.
 *
 * Dump piksel dilakukan di AKHIR FRAME (dari Node lewat `page.evaluate`, di
 * antara frame), BUKAN setelah draw pertama seperti referensi webgl-inspector:
 *   - setiap FBO yang menerima draw → dibaca utuh (`checkFramebufferStatus` →
 *     `readPixels` → remap float → PNG);
 *   - framebuffer bawaan tiap konteks dibaca sekali.
 *
 * Penstep frame di jendela tangkapan. TERUKUR: `pumpFrames` scheduler determinisme
 * (src/probe/determinism.ts) tidak menggerakkan rantai rAF yang terdaftar native
 * (0 frame per 5 pompa) — hanya interval timer dan rAF yang diminta di dalam mode
 * pompa. Karena itu halaman tangkapan mencegat requestAnimationFrame selama
 * jendela: rantai situs pindah ke antrean hook setelah ≤ 2 frame nyata, lalu tiap
 * frame dijalankan sinkron dari Node (satu batch callback = satu frame tercatat).
 * `pumpFrames` tetap dipanggil per frame — untuk interval timer.
 *
 * Rujukan logika in-page: `portofolio/research/webgl-inspector/hook.js` dan
 * `report_builder.py` (WeakMap id, inventaris texImage2D, peta FBO, remap float,
 * klasifikasi teknik, deteksi ping-pong).
 */
import path from 'node:path';
import fs from 'fs-extra';
import type { BrowserContext, Page } from 'playwright';
import { pumpFrames } from './determinism.js';
import { hideConsentResidue } from './consent-and-fonts.js';
import { describeHttpFailure } from './scroll-sampler.js';

export const DEEP_WEBGL_MAX_PASSES = 400;
export const DEEP_WEBGL_RESULT_FILE = 'webgl-deep.json';
export const DEEP_WEBGL_REPORT_FILE = 'WEBGL-DEEP.md';
/** Frame sintetis yang dipompa di dalam jendela tangkapan (8 × 16,67 ms). */
export const DEEP_WEBGL_FRAMES = 8;
/** Jendela nyata (ms) bila scheduler sintetis tidak aktif di halaman itu. */
export const DEEP_WEBGL_REALTIME_MS = 1200;
/** Tunggu tenang setelah `load` sebelum eksitasi pointer. */
export const DEEP_WEBGL_SETTLE_MS = 1500;
/** Anggaran total satu tangkapan (ms); lewat dari itu halaman ditutup → `null`. */
export const DEEP_WEBGL_BUDGET_MS = 120_000;

export interface DeepWebglDumpStats {
  nonZeroPct: number;
  min: number;
  max: number;
  mode: string;
}

export interface DeepWebglPass {
  i: number;
  /** Indeks frame di dalam jendela tangkapan (0 = frame pertama yang dipompa). */
  frame: number;
  fn: string;
  mode: string;
  count: number;
  instances: number | null;
  prog: number | null;
  outFbo: number | null;
  outTex: number | null;
  outWidth: number;
  outHeight: number;
  viewport: [number, number, number, number];
  /** `inferred: true` = unit sampler tidak pernah di-set lewat uniform1i; diambil dari urutan deklarasi GLSL. */
  inputs: { uniform: string; unit: number; tex: number; target: string; inferred?: boolean }[];
  /** Hanya untuk multi-draw (WEBGL_multi_draw): jumlah draw dalam satu panggilan. */
  batch?: number;
}

export interface DeepWebglProgram {
  id: number;
  /** `null` bila shader jenis itu belum pernah dilampirkan ke program. */
  vertexShaderId: number | null;
  fragmentShaderId: number | null;
  techniques: string[];
  samplers: { uniform: string; unit: number }[];
  /** Sampler deklarasi GLSL (nama + tipe), dari sumber shader. */
  declaredSamplers: { name: string; type: string }[];
  /** Nilai uniform skalar/vektor/matriks terakhir yang disetel di jendela tangkapan. */
  uniformValues?: Record<string, number | number[]>;
  uniforms: string[];
  draws: number;
  files: { vertex: string; fragment: string };
}

export interface DeepWebglShader {
  id: number;
  type: 'vertex' | 'fragment';
  bytes: number;
  file: string;
}

export interface DeepWebglTexture {
  id: number;
  target: string;
  width: number;
  height: number;
  levels: number;
  internalFormat: string;
  format: string;
  type: string;
  /**
   * `render-target` bila tekstur pernah dilampirkan sebagai color attachment FBO;
   * selain itu jenis sumber: `static-image | canvas | video | data | compressed | empty`.
   */
  kind: string;
  /** Jenis isi awal (sebelum mungkin dipromosikan jadi `render-target`). */
  initialized: string;
  /** URL sumber gambar/video, dipotong 200 karakter. */
  source?: string;
  attachedTo: number[];
  uploads: number;
  minFilter?: string;
  magFilter?: string;
  wrapS?: string;
  wrapT?: string;
  deleted?: boolean;
  dumpFile?: string;
  dumpStats?: DeepWebglDumpStats;
  /** Sub-persegi yang dibaca `[x, y, w, h]` dari origin GL (kiri-bawah) bila dump adalah potongan. */
  dumpCrop?: [number, number, number, number];
  /** Ukuran PNG (setelah downscale maks 512 px sisi panjang). */
  dumpSize?: [number, number];
}

export interface DeepWebglFbo {
  id: number;
  colorAttachmentTex: number | null;
  /** Draw yang diterima DI DALAM jendela tangkapan. */
  draws: number;
  /** Draw sepanjang umur konteks (termasuk sebelum jendela). */
  lifetimeDraws: number;
  attachments: Record<string, number | null>;
  depth?: boolean;
  deleted?: boolean;
  dumpFile?: string;
  dumpStats?: DeepWebglDumpStats;
  dumpCrop?: [number, number, number, number];
  dumpSize?: [number, number];
}

export interface DeepWebglBuffer {
  id: number;
  target: string;
  bytes: number;
  deleted?: boolean;
}

export interface DeepWebglDefaultFramebuffer {
  dumpFile?: string;
  dumpStats?: DeepWebglDumpStats;
  dumpCrop?: [number, number, number, number];
  dumpSize?: [number, number];
  readPath: 'direct' | 'blit-fbo';
  preserveDrawingBuffer: boolean;
  note?: string;
}

export interface DeepWebglContext {
  index: number;
  type: 'webgl' | 'webgl2';
  /** Atribut efektif (`getContextAttributes()`), bukan yang diminta. */
  attributes: Record<string, unknown>;
  canvas: { width: number; height: number; bufferWidth: number; bufferHeight: number };
  totals: {
    draws: number;
    triangles: number;
    lines: number;
    points: number;
    instancedDraws: number;
    maxCount: number;
    maxInstances: number;
  };
  programs: DeepWebglProgram[];
  shaders: DeepWebglShader[];
  textures: DeepWebglTexture[];
  fbos: DeepWebglFbo[];
  buffers: DeepWebglBuffer[];
  passes: DeepWebglPass[];
  /** URL frame dokumen (dipotong 200 karakter) — konteks iframe ikut tercakup. */
  frame?: string;
  offscreen?: boolean;
  lost?: boolean;
  extensions?: string[];
  depthAttachments?: number;
  dom?: {
    rect: [number, number, number, number];
    position: string;
    pointerEvents: string;
    inViewport: boolean;
    selector: string;
  } | null;
  defaultFramebuffer?: DeepWebglDefaultFramebuffer;
}

export type DeepWebglParadigm = 'fullscreen-quad-shader' | 'geometry-3d' | 'mixed' | 'none';

export interface DeepWebglPipeline {
  paradigm: DeepWebglParadigm;
  reasons: string[];
  renderTargets: { width: number; height: number; count: number; pingPong: boolean }[];
  techniques: string[];
  maxDrawCount: number;
  instanced: boolean;
}

export interface DeepWebglResult {
  version: 1;
  url: string;
  capturedAt: string;
  frameWindow: {
    requestedPasses: number;
    recordedPasses: number;
    /** Jumlah frame sintetis yang dipompa; `null` bila jendela berjalan real-time. */
    framesAdvanced: number | null;
    mode: 'synthetic-pump' | 'real-time';
    framesWithDraws: number;
  };
  contexts: DeepWebglContext[];
  pipeline: DeepWebglPipeline;
}

/* ── Bentuk hasil dari halaman (superset hasil akhir; `png` = data URL transport) ── */

/** Data URL PNG + ukuran PNG yang dibawa hasil halaman; dibuang sebelum JSON ditulis. */
interface DumpCarrier {
  png?: string;
  dumpW?: number;
  dumpH?: number;
}

interface PageDump extends DumpCarrier {
  dumpStats?: DeepWebglDumpStats;
  /** `null` = bukan potongan (dibuang saat finalisasi). */
  dumpCrop?: [number, number, number, number] | null;
  dumpFile?: string;
  dumpSize?: [number, number];
}

interface PageProgram extends Omit<DeepWebglProgram, 'techniques' | 'files' | 'declaredSamplers'> {
  declaredSamplers?: { name: string; type: string }[];
}

interface PageContext extends Omit<DeepWebglContext, 'programs' | 'shaders' | 'textures' | 'fbos' | 'defaultFramebuffer'> {
  programs: PageProgram[];
  shaders: { id: number; type: 'vertex' | 'fragment'; source: string }[];
  textures: (Omit<DeepWebglTexture, 'dumpFile' | 'dumpCrop' | 'dumpSize'> & PageDump & { colorAttached?: boolean })[];
  fbos: (Omit<DeepWebglFbo, 'dumpFile' | 'dumpCrop' | 'dumpSize'> & PageDump)[];
  defaultFramebuffer?: PageDump & { readPath: 'direct' | 'blit-fbo'; preserveDrawingBuffer: boolean; note?: string };
}

interface PageResult {
  version: number;
  maxPasses: number;
  frames: number;
  limits: { maxDumpDim: number; fboDumpsPerContext: number; textureDumpsPerContext: number; totalDumps: number };
  contexts: PageContext[];
}

export type DeepWebglWritableContext = DeepWebglContext & {
  /** Sumber shader per id (indeks = id shader) — hanya untuk penulisan berkas. */
  shaderSources: string[];
};

export type DeepWebglWritableResult = Omit<DeepWebglResult, 'contexts'> & {
  contexts: Array<
    DeepWebglWritableContext & {
      textures: (DeepWebglTexture & DumpCarrier)[];
      fbos: (DeepWebglFbo & DumpCarrier)[];
      defaultFramebuffer?: (DeepWebglDefaultFramebuffer & DumpCarrier) | undefined;
    }
  >;
};

/* ═══════════════════════════════════════════════════════════════════════════
 * Skrip in-page. String biasa: tanpa backtick/`${}` di dalam; regex memakai
 * backslash ganda karena hidup di template literal.
 * ═══════════════════════════════════════════════════════════════════════════ */
export const DEEP_WEBGL_PATCH_SCRIPT = `
(() => {
  if (globalThis.__probeDeepWebgl) return;
  // Helper nama tsx/esbuild untuk callback page.evaluate modul ini.
  globalThis.__name = globalThis.__name || ((fn) => fn);

  // Nama enum: tabel inti (nilai mode/format/tipe/attachment, tervalidasi
  // terhadap konstanta runtime Chromium) + konstanta runtime dari konstruktor
  // WebGL1/WebGL2 dan objek ekstensi → tidak ada angka tebakan.
  const CORE_ENUMS = {
    0: 'POINTS', 1: 'LINES', 2: 'LINE_LOOP', 3: 'LINE_STRIP',
    4: 'TRIANGLES', 5: 'TRIANGLE_STRIP', 6: 'TRIANGLE_FAN',
    0x1902: 'DEPTH_COMPONENT', 0x1903: 'RED', 0x1906: 'ALPHA', 0x1907: 'RGB', 0x1908: 'RGBA',
    0x1909: 'LUMINANCE', 0x190A: 'LUMINANCE_ALPHA', 0x8227: 'RG',
    0x8229: 'R8', 0x822B: 'RG8', 0x8051: 'RGB8', 0x8058: 'RGBA8', 0x8C41: 'SRGB8', 0x8C43: 'SRGB8_ALPHA8',
    0x822D: 'R16F', 0x822E: 'R32F', 0x822F: 'RG16F', 0x8230: 'RG32F',
    0x881B: 'RGB16F', 0x8815: 'RGB32F', 0x881A: 'RGBA16F', 0x8814: 'RGBA32F', 0x8C3A: 'R11F_G11F_B10F',
    0x81A5: 'DEPTH_COMPONENT16', 0x81A6: 'DEPTH_COMPONENT24', 0x8CAC: 'DEPTH_COMPONENT32F',
    0x84F9: 'DEPTH_STENCIL', 0x88F0: 'DEPTH24_STENCIL8', 0x8CAD: 'DEPTH32F_STENCIL8',
    0x9274: 'COMPRESSED_RGB8_ETC2', 0x9278: 'COMPRESSED_RGBA8_ETC2_EAC',
    0x1401: 'UNSIGNED_BYTE', 0x1403: 'UNSIGNED_SHORT', 0x1405: 'UNSIGNED_INT',
    0x1406: 'FLOAT', 0x140B: 'HALF_FLOAT',
    0x2600: 'NEAREST', 0x2601: 'LINEAR', 0x2700: 'NEAREST_MIPMAP_NEAREST', 0x2701: 'LINEAR_MIPMAP_NEAREST',
    0x2702: 'NEAREST_MIPMAP_LINEAR', 0x2703: 'LINEAR_MIPMAP_LINEAR', 0x2901: 'REPEAT', 0x812F: 'CLAMP_TO_EDGE',
    0x8370: 'MIRRORED_REPEAT',
    0x8CE0: 'COLOR_ATTACHMENT0', 0x8CE1: 'COLOR_ATTACHMENT1', 0x8CE2: 'COLOR_ATTACHMENT2', 0x8CE3: 'COLOR_ATTACHMENT3',
    0x8D00: 'DEPTH_ATTACHMENT', 0x8D20: 'STENCIL_ATTACHMENT', 0x821A: 'DEPTH_STENCIL_ATTACHMENT',
    0x8B31: 'VERTEX_SHADER', 0x8B30: 'FRAGMENT_SHADER', 0x8892: 'ARRAY_BUFFER', 0x8893: 'ELEMENT_ARRAY_BUFFER'
  };
  const ENUM_NAMES = Object.assign({}, CORE_ENUMS);
  function collectConstants(obj) {
    if (!obj) return;
    let names = [];
    try { names = Object.getOwnPropertyNames(obj); } catch (e) { return; }
    for (let i = 0; i < names.length; i += 1) {
      const key = names[i];
      // 'length' = 0 pada objek fungsi akan menimpa POINTS bila tidak dilewati.
      if (key === 'length' || key === 'name' || key === 'prototype') continue;
      let v;
      try { v = obj[key]; } catch (e) { continue; }
      if (typeof v === 'number' && !(v in ENUM_NAMES)) ENUM_NAMES[v] = key;
    }
  }
  collectConstants(globalThis.WebGLRenderingContext);
  collectConstants(globalThis.WebGL2RenderingContext);
  function collectExtension(ext) {
    let o = ext;
    for (let depth = 0; o && depth < 4 && o !== Object.prototype; depth += 1) {
      collectConstants(o);
      try { o = Object.getPrototypeOf(o); } catch (e) { break; }
    }
  }
  function enumName(v) {
    if (typeof v !== 'number') return '';
    return ENUM_NAMES[v] || ('0x' + v.toString(16));
  }
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const call = (fn, self, args) => Reflect.apply(fn, self, args);

  const S = {
    version: 1,
    capturing: false,
    maxPasses: 400,
    frame: 0,
    ticker: false,
    contexts: [],
    dumps: 0,
    limits: { maxDumpDim: 512, fboDumpsPerContext: 16, textureDumpsPerContext: 12, totalDumps: 48, maxReadPixels: 1048576, maxDefaultPixels: 4194304 }
  };
  const ctxState = new WeakMap();
  const NATIVE1 = {};
  const NATIVE2 = {};
  const SAMPLER_TARGET = {
    samplerCube: 'TEXTURE_CUBE_MAP', samplerCubeShadow: 'TEXTURE_CUBE_MAP',
    sampler3D: 'TEXTURE_3D',
    sampler2DArray: 'TEXTURE_2D_ARRAY', sampler2DArrayShadow: 'TEXTURE_2D_ARRAY'
  };

  // ── utilitas ──────────────────────────────────────────────────────────────
  function cssPath(el) {
    const parts = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      const siblings = Array.from((node.parentElement && node.parentElement.children) || []);
      parts.unshift(node.tagName.toLowerCase() + ':nth-child(' + (siblings.indexOf(node) + 1) + ')');
    }
    return parts.join(' > ');
  }
  function baseName(name) {
    const k = name.indexOf('[');
    return k >= 0 ? name.slice(0, k) : name;
  }
  const round4 = (v) => Math.round(v * 1e4) / 1e4;
  // Salin n nilai berurutan mulai indeks 'start'; satu nilai → bilangan.
  function copyVec(src, n, start) {
    const out = [];
    if (!src || typeof src.length !== 'number') return null;
    for (let i = 0; i < n && start + i < src.length; i += 1) {
      const v = src[start + i];
      if (typeof v !== 'number' || !isFinite(v)) return null;
      out.push(round4(v));
    }
    return out.length === 0 ? null : (out.length === 1 ? out[0] : out);
  }
  function parseSamplers(st, prog) {
    const types = {};
    const re = /uniform\\s+(?:(?:highp|mediump|lowp)\\s+)?(sampler\\w*)\\s+([^;]+);/g;
    const sources = [];
    if (prog.vertexShaderId !== null && st.shaders[prog.vertexShaderId]) sources.push(st.shaders[prog.vertexShaderId].source);
    if (prog.fragmentShaderId !== null && st.shaders[prog.fragmentShaderId]) sources.push(st.shaders[prog.fragmentShaderId].source);
    for (let s = 0; s < sources.length; s += 1) {
      const src = sources[s];
      if (!src) continue;
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(src))) {
        const list = m[2].split(',');
        for (let d = 0; d < list.length; d += 1) {
          const decl = list[d].trim().split('[')[0].trim();
          if (decl) types[decl] = m[1];
        }
      }
    }
    prog.samplerTypes = types;
    // Urutan deklarasi = unit default sampler yang tidak pernah di-set lewat uniform1i (GLSL ES).
    prog.samplerOrder = Object.keys(types);
  }
  function trackSamplerAssign(st, loc, unit) {
    const info = loc ? st.ulocMap.get(loc) : null;
    if (!info || !isFinite(unit)) return;
    const prog = info.prog;
    if (!prog.samplerTypes) parseSamplers(st, prog);
    if (prog.samplerTypes[info.name]) prog.samplerUnits[info.name] = unit;
  }
  function trackUniformValue(st, loc, value) {
    if (!S.capturing || !loc || value === null) return;
    const info = st.ulocMap.get(loc);
    if (!info) return;
    const prog = info.prog;
    if (!(info.name in prog.uniformValues) && Object.keys(prog.uniformValues).length >= 64) return;
    prog.uniformValues[info.name] = value;
  }
  function boundTexture(st, target) {
    const slot = st.boundTex[st.activeTexUnit];
    const id = slot ? slot[target] : null;
    return id === null || id === undefined ? null : st.textures[id];
  }
  function sourceInfo(src) {
    if (src === null || src === undefined) return null;
    if (typeof src === 'number' || ArrayBuffer.isView(src)) return { kind: 'data', width: 0, height: 0, source: '' };
    if (typeof ImageData !== 'undefined' && src instanceof ImageData) return { kind: 'data', width: src.width, height: src.height, source: '' };
    const tag = src && src.tagName ? String(src.tagName).toLowerCase()
      : (src && src.constructor && src.constructor.name ? String(src.constructor.name).toLowerCase() : typeof src);
    if (tag === 'img' || tag === 'image' || tag === 'svgimageelement') {
      return { kind: 'static-image', width: src.naturalWidth || src.width || 0, height: src.naturalHeight || src.height || 0, source: String(src.currentSrc || src.src || '').slice(0, 200) };
    }
    if (tag === 'video' || tag === 'videoframe') {
      return { kind: 'video', width: src.videoWidth || src.codedWidth || src.displayWidth || src.width || 0, height: src.videoHeight || src.codedHeight || src.displayHeight || src.height || 0, source: tag === 'video' ? String(src.currentSrc || src.src || '').slice(0, 200) : '' };
    }
    if (tag === 'canvas' || tag === 'offscreencanvas') return { kind: 'canvas', width: src.width || 0, height: src.height || 0, source: '' };
    if (tag === 'imagebitmap') return { kind: 'static-image', width: src.width || 0, height: src.height || 0, source: '' };
    return { kind: 'data', width: 0, height: 0, source: '' };
  }
  function applySource(st, rec, info, src) {
    if (!info) return;
    rec.initialized = info.kind;
    rec.kind = info.kind;
    if (info.source) rec.source = info.source;
    if (info.kind === 'static-image' || info.kind === 'canvas' || info.kind === 'video') rec.srcObj = src;
    if (info.kind === 'data' && !rec.bytes && src instanceof Uint8Array && rec.format === 'RGBA' &&
        rec.width > 0 && rec.height > 0 && rec.width <= S.limits.maxDumpDim && rec.height <= S.limits.maxDumpDim &&
        src.length === rec.width * rec.height * 4) {
      rec.bytes = src.slice(0);
    }
  }
  function handleTexImage2D(st, args) {
    if (args[0] !== st.gl.TEXTURE_2D) return;
    const rec = boundTexture(st, 'TEXTURE_2D');
    if (!rec) return;
    const level = num(args[1]);
    rec.uploads += 1;
    if (level + 1 > rec.levels) rec.levels = level + 1;
    if (level > 0) return;
    const wide = args.length >= 9;
    const info = sourceInfo(wide ? args[8] : args[5]);
    if (wide) {
      rec.internalFormat = enumName(args[2]);
      rec.width = num(args[3]);
      rec.height = num(args[4]);
      rec.format = enumName(args[6]);
      rec.type = enumName(args[7]);
      if (info && (info.kind === 'static-image' || info.kind === 'video' || info.kind === 'canvas')) {
        if (info.width) rec.width = info.width;
        if (info.height) rec.height = info.height;
      }
    } else if (args.length >= 6) {
      // (target, level, internalformat, format, type, source) — WebGL1 & bentuk pendek WebGL2.
      rec.internalFormat = enumName(args[2]);
      rec.format = enumName(args[3]);
      rec.type = enumName(args[4]);
      rec.width = info ? info.width : 0;
      rec.height = info ? info.height : 0;
    }
    applySource(st, rec, info, wide ? args[8] : args[5]);
  }
  function handleTexSubImage2D(st, args) {
    if (args[0] !== st.gl.TEXTURE_2D || num(args[1]) !== 0) return;
    const rec = boundTexture(st, 'TEXTURE_2D');
    if (!rec) return;
    rec.uploads += 1;
    const wide = args.length >= 9;
    const src = wide ? args[8] : args[6];
    const info = sourceInfo(src);
    if (!info) return;
    if (!rec.format) rec.format = enumName(wide ? args[6] : args[4]);
    if (!rec.type) rec.type = enumName(wide ? args[7] : args[5]);
    if (rec.kind === 'empty') {
      rec.initialized = info.kind;
      rec.kind = info.kind;
      if (info.source) rec.source = info.source;
    }
    if (info.kind === 'static-image' || info.kind === 'canvas' || info.kind === 'video') rec.srcObj = src;
  }
  function handleCompressedImage(st, args) {
    if (args[0] !== st.gl.TEXTURE_2D || num(args[1]) !== 0) return;
    const rec = boundTexture(st, 'TEXTURE_2D');
    if (!rec) return;
    rec.internalFormat = enumName(args[2]);
    rec.width = num(args[3]);
    rec.height = num(args[4]);
    if (rec.levels < 1) rec.levels = 1;
    rec.kind = 'compressed';
    rec.initialized = 'compressed';
    rec.uploads += 1;
  }

  // ── rekam draw ────────────────────────────────────────────────────────────
  function recordDraw(st, fnName, mode, count, instances, batch) {
    if (!batch || batch < 1) batch = 1;
    const t = st.totals;
    t.draws += batch;
    if (count > t.maxCount) t.maxCount = count;
    if (instances > t.maxInstances) t.maxInstances = instances;
    if (instances > 1) t.instancedDraws += batch;
    if (mode === 'TRIANGLES') t.triangles += Math.floor(count / 3) * instances * batch;
    else if (mode === 'TRIANGLE_STRIP' || mode === 'TRIANGLE_FAN') t.triangles += Math.max(0, count - 2) * instances * batch;
    else if (mode === 'LINES') t.lines += Math.floor(count / 2) * instances * batch;
    else if (mode === 'LINE_STRIP') t.lines += Math.max(0, count - 1) * instances * batch;
    else if (mode === 'LINE_LOOP') t.lines += count * instances * batch;
    else if (mode === 'POINTS') t.points += count * instances * batch;
    const prog = st.boundProg;
    if (prog) prog.draws += batch;
    const fboRec = st.drawFbo === null ? null : st.fbos[st.drawFbo];
    if (fboRec) fboRec.lifetimeDraws += batch;
    if (!S.capturing || st.passes.length >= S.maxPasses) return;
    if (fboRec) fboRec.draws += batch;
    let outTex = null;
    let ow = 0;
    let oh = 0;
    if (fboRec) {
      const tr = fboRec.colorAttachmentTex === null ? null : st.textures[fboRec.colorAttachmentTex];
      if (tr) { outTex = tr.id; ow = tr.width; oh = tr.height; }
    } else {
      ow = st.canvas ? st.canvas.width : 0;
      oh = st.canvas ? st.canvas.height : 0;
    }
    const inputs = [];
    if (prog) {
      if (!prog.samplerTypes) parseSamplers(st, prog);
      const order = prog.samplerOrder;
      for (let s = 0; s < order.length; s += 1) {
        const name = order[s];
        const assigned = Object.prototype.hasOwnProperty.call(prog.samplerUnits, name);
        const unit = assigned ? prog.samplerUnits[name] : s;
        const target = SAMPLER_TARGET[prog.samplerTypes[name]] || 'TEXTURE_2D';
        const slot = st.boundTex[unit];
        const texId = slot ? slot[target] : null;
        if (texId === null || texId === undefined) continue;
        const input = { uniform: name, unit: unit, tex: texId, target: target };
        // Tanpa uniform1i teramati: unit = urutan deklarasi (inferensi, bukan fakta terukur).
        if (!assigned) input.inferred = true;
        inputs.push(input);
      }
    }
    const pass = {
      i: st.passes.length, frame: S.frame, fn: fnName, mode: mode, count: count,
      instances: instances > 1 ? instances : null,
      prog: prog ? prog.id : null,
      outFbo: fboRec ? fboRec.id : null, outTex: outTex, outWidth: ow, outHeight: oh,
      viewport: st.viewport.slice(), inputs: inputs
    };
    if (batch > 1) pass.batch = batch;
    st.passes.push(pass);
  }
  function extensionDraw(st, fnName, shape, args) {
    const mode = enumName(args[0]);
    if (shape === 'arraysInst') { recordDraw(st, fnName, mode, num(args[2]), num(args[3]) || 1, 1); return; }
    if (shape === 'elementsInst') { recordDraw(st, fnName, mode, num(args[1]), num(args[4]) || 1, 1); return; }
    const arrays = shape === 'multiArrays' || shape === 'multiArraysInst';
    const insts = shape === 'multiArraysInst' || shape === 'multiElementsInst' ? args[4] : null;
    const counts = arrays ? args[2] : args[1];
    const drawCount = num(arrays ? args[3] : (shape === 'multiElements' ? args[4] : args[5]));
    if (!counts || typeof counts.length !== 'number' || drawCount <= 0) return;
    let maxCount = 0;
    let maxInst = 1;
    for (let k = 0; k < drawCount && k < counts.length; k += 1) {
      if (num(counts[k]) > maxCount) maxCount = num(counts[k]);
      if (insts && num(insts[k]) > maxInst) maxInst = num(insts[k]);
    }
    recordDraw(st, fnName, mode, maxCount, maxInst, drawCount);
  }
  // ANGLE_instanced_arrays (WebGL1) dan WEBGL_multi_draw: draw lewat objek ekstensi.
  function wrapExtensionDraws(st, ext) {
    if (!ext || typeof ext !== 'object' || st.extWrapped.has(ext)) return;
    st.extWrapped.add(ext);
    const wrap = (fnName, shape) => {
      const orig = ext[fnName];
      if (typeof orig !== 'function') return;
      const wrapped = function () {
        try { extensionDraw(st, fnName, shape, arguments); } catch (e) {}
        return Reflect.apply(orig, ext, arguments);
      };
      try { Object.defineProperty(wrapped, 'name', { value: fnName, configurable: true }); } catch (e) {}
      try { ext[fnName] = wrapped; } catch (e) {}
    };
    if (typeof ext.drawArraysInstancedANGLE === 'function') {
      wrap('drawArraysInstancedANGLE', 'arraysInst');
      wrap('drawElementsInstancedANGLE', 'elementsInst');
    }
    if (typeof ext.multiDrawArraysWEBGL === 'function') {
      wrap('multiDrawArraysWEBGL', 'multiArrays');
      wrap('multiDrawElementsWEBGL', 'multiElements');
      wrap('multiDrawArraysInstancedWEBGL', 'multiArraysInst');
      wrap('multiDrawElementsInstancedWEBGL', 'multiElementsInst');
    }
  }

  // ── patch prototipe (transparan: this/args/return value asli; tidak pernah melempar) ──
  function patch(proto, store, name, before, after) {
    if (!proto || typeof proto[name] !== 'function') return;
    const orig = proto[name];
    store[name] = orig;
    const wrapped = function () {
      const args = arguments;
      let st = null;
      try { st = ctxState.get(this) || null; } catch (e) { st = null; }
      if (st) { try { if (before) before(st, args); } catch (e) {} }
      const ret = Reflect.apply(orig, this, args);
      if (st) { try { if (after) after(st, args, ret); } catch (e) {} }
      return ret;
    };
    try { Object.defineProperty(wrapped, 'name', { value: name, configurable: true }); } catch (e) {}
    try { Object.defineProperty(wrapped, 'length', { value: orig.length, configurable: true }); } catch (e) {}
    proto[name] = wrapped;
  }
  function registerContext(canvas, gl, type, attrs) {
    if (!gl || (typeof gl !== 'object' && typeof gl !== 'function')) return;
    if (typeof type !== 'string' || ctxState.has(gl)) return;
    const lower = type.toLowerCase();
    if (lower !== 'webgl' && lower !== 'webgl2' && lower !== 'experimental-webgl') return;
    let is2 = lower === 'webgl2';
    if (!is2) {
      try { is2 = typeof WebGL2RenderingContext === 'function' && gl instanceof WebGL2RenderingContext; } catch (e) { is2 = false; }
    }
    const cw = canvas && typeof canvas.width === 'number' ? canvas.width : 0;
    const ch = canvas && typeof canvas.height === 'number' ? canvas.height : 0;
    const st = {
      gl: gl,
      native: is2 ? NATIVE2 : NATIVE1,
      index: S.contexts.length,
      type: is2 ? 'webgl2' : 'webgl',
      is2: is2,
      offscreen: !canvas || typeof canvas.getBoundingClientRect !== 'function',
      canvas: canvas || null,
      requestedAttributes: attrs && typeof attrs === 'object' ? attrs : {},
      totals: { draws: 0, triangles: 0, lines: 0, points: 0, instancedDraws: 0, maxCount: 0, maxInstances: 0 },
      shaders: [], programs: [], textures: [], fbos: [], buffers: [], passes: [],
      shaderMap: new WeakMap(), progMap: new WeakMap(), texMap: new WeakMap(),
      fboMap: new WeakMap(), bufMap: new WeakMap(), ulocMap: new WeakMap(),
      extSeen: new WeakSet(), extWrapped: new WeakSet(),
      activeTexUnit: 0, boundTex: {}, drawFbo: null, readFbo: null, boundProg: null, boundBuffers: {},
      viewport: [0, 0, cw, ch],
      depthAttachments: 0, extensions: []
    };
    ctxState.set(gl, st);
    S.contexts.push(st);
  }
  function wrapGetContext(proto) {
    if (!proto || typeof proto.getContext !== 'function') return;
    const orig = proto.getContext;
    const wrapped = function (type, attrs) {
      const ctx = Reflect.apply(orig, this, arguments);
      try { registerContext(this, ctx, type, attrs); } catch (e) {}
      return ctx;
    };
    try { Object.defineProperty(wrapped, 'name', { value: 'getContext', configurable: true }); } catch (e) {}
    proto.getContext = wrapped;
  }

  function installHooks(proto, store) {
    // shader & program
    patch(proto, store, 'createShader', null, (st, args, ret) => {
      if (!ret) return;
      const rec = { id: st.shaders.length, type: args[0] === st.gl.FRAGMENT_SHADER ? 'fragment' : 'vertex', source: '' };
      st.shaderMap.set(ret, rec);
      st.shaders.push(rec);
    });
    patch(proto, store, 'shaderSource', (st, args) => {
      const rec = st.shaderMap.get(args[0]);
      if (rec) rec.source = typeof args[1] === 'string' ? args[1] : (args[1] == null ? '' : String(args[1]));
    }, null);
    patch(proto, store, 'createProgram', null, (st, args, ret) => {
      if (!ret) return;
      const rec = { id: st.programs.length, vertexShaderId: null, fragmentShaderId: null, uniforms: [], samplerUnits: {}, samplerTypes: null, samplerOrder: [], uniformValues: {}, draws: 0, linked: false };
      st.progMap.set(ret, rec);
      st.programs.push(rec);
    });
    patch(proto, store, 'attachShader', (st, args) => {
      const pr = st.progMap.get(args[0]);
      const sh = st.shaderMap.get(args[1]);
      if (!pr || !sh) return;
      if (sh.type === 'vertex') pr.vertexShaderId = sh.id;
      else pr.fragmentShaderId = sh.id;
    }, null);
    patch(proto, store, 'linkProgram', (st, args) => {
      const pr = st.progMap.get(args[0]);
      if (pr) pr.linked = true;
    }, null);
    patch(proto, store, 'useProgram', (st, args) => {
      st.boundProg = args[0] ? (st.progMap.get(args[0]) || null) : null;
    }, null);
    patch(proto, store, 'getUniformLocation', null, (st, args, ret) => {
      const pr = st.progMap.get(args[0]);
      if (!pr) return;
      const name = baseName(args[1] == null ? '' : String(args[1]));
      if (!pr.uniforms.includes(name)) pr.uniforms.push(name);
      if (ret) st.ulocMap.set(ret, { prog: pr, name: name });
    });
    const uniformValue = (fn) => (st, args) => trackUniformValue(st, args[0], fn(st, args));
    patch(proto, store, 'uniform1i', uniformValue((st, a) => {
      trackSamplerAssign(st, a[0], typeof a[1] === 'number' ? a[1] : NaN);
      return copyVec(a, 1, 1);
    }), null);
    patch(proto, store, 'uniform1iv', uniformValue((st, a) => {
      const head = a[1] && typeof a[1].length === 'number' && a[1].length > 0 ? a[1][0] : undefined;
      trackSamplerAssign(st, a[0], typeof head === 'number' ? head : NaN);
      return copyVec(a[1], 1, 0);
    }), null);
    patch(proto, store, 'uniform1f', uniformValue((st, a) => copyVec(a, 1, 1)), null);
    patch(proto, store, 'uniform2f', uniformValue((st, a) => copyVec(a, 2, 1)), null);
    patch(proto, store, 'uniform3f', uniformValue((st, a) => copyVec(a, 3, 1)), null);
    patch(proto, store, 'uniform4f', uniformValue((st, a) => copyVec(a, 4, 1)), null);
    patch(proto, store, 'uniform1fv', uniformValue((st, a) => copyVec(a[1], 1, 0)), null);
    patch(proto, store, 'uniform2fv', uniformValue((st, a) => copyVec(a[1], 2, 0)), null);
    patch(proto, store, 'uniform3fv', uniformValue((st, a) => copyVec(a[1], 3, 0)), null);
    patch(proto, store, 'uniform4fv', uniformValue((st, a) => copyVec(a[1], 4, 0)), null);
    patch(proto, store, 'uniformMatrix4fv', uniformValue((st, a) => copyVec(a[1], 16, 0)), null);
    // buffer
    patch(proto, store, 'createBuffer', null, (st, args, ret) => {
      if (!ret) return;
      const rec = { id: st.buffers.length, target: '', bytes: 0, deleted: false };
      st.bufMap.set(ret, rec);
      st.buffers.push(rec);
    });
    patch(proto, store, 'bindBuffer', (st, args) => {
      st.boundBuffers[enumName(args[0])] = args[1] ? (st.bufMap.get(args[1]) || null) : null;
    }, null);
    patch(proto, store, 'bufferData', (st, args) => {
      const rec = st.boundBuffers[enumName(args[0])];
      if (!rec) return;
      rec.target = enumName(args[0]);
      const src = args[1];
      if (typeof src === 'number') rec.bytes = src;
      else if (src && typeof src.byteLength === 'number') rec.bytes = src.byteLength;
    }, null);
    patch(proto, store, 'deleteBuffer', (st, args) => {
      const rec = st.bufMap.get(args[0]);
      if (rec) rec.deleted = true;
    }, null);
    // tekstur
    patch(proto, store, 'createTexture', null, (st, args, ret) => {
      if (!ret) return;
      const rec = {
        id: st.textures.length, obj: ret, target: '', width: 0, height: 0, levels: 0,
        internalFormat: '', format: '', type: '', kind: 'empty', initialized: 'none', source: '',
        srcObj: null, bytes: null, attachedTo: [], colorAttached: false, uploads: 0, deleted: false,
        filterMin: '', filterMag: '', wrapS: '', wrapT: ''
      };
      st.texMap.set(ret, rec);
      st.textures.push(rec);
    });
    patch(proto, store, 'activeTexture', (st, args) => {
      if (typeof args[0] === 'number') st.activeTexUnit = args[0] - st.gl.TEXTURE0;
    }, null);
    patch(proto, store, 'bindTexture', (st, args) => {
      const target = enumName(args[0]);
      const rec = args[1] ? (st.texMap.get(args[1]) || null) : null;
      let slot = st.boundTex[st.activeTexUnit];
      if (!slot) slot = st.boundTex[st.activeTexUnit] = {};
      slot[target] = rec ? rec.id : null;
      if (rec && !rec.target) rec.target = target;
    }, null);
    const texParam = (st, args) => {
      const rec = boundTexture(st, enumName(args[0]));
      const g = st.gl;
      if (!rec) return;
      const v = enumName(args[2]);
      if (args[1] === g.TEXTURE_MIN_FILTER) rec.filterMin = v;
      else if (args[1] === g.TEXTURE_MAG_FILTER) rec.filterMag = v;
      else if (args[1] === g.TEXTURE_WRAP_S) rec.wrapS = v;
      else if (args[1] === g.TEXTURE_WRAP_T) rec.wrapT = v;
    };
    patch(proto, store, 'texParameteri', texParam, null);
    patch(proto, store, 'texParameterf', texParam, null);
    patch(proto, store, 'texStorage2D', (st, args) => {
      if (args[0] !== st.gl.TEXTURE_2D) return;
      const rec = boundTexture(st, 'TEXTURE_2D');
      if (!rec) return;
      rec.internalFormat = enumName(args[2]);
      rec.width = num(args[3]);
      rec.height = num(args[4]);
      rec.levels = num(args[1]);
      rec.uploads += 1;
    }, null);
    patch(proto, store, 'texImage2D', handleTexImage2D, null);
    patch(proto, store, 'texSubImage2D', handleTexSubImage2D, null);
    patch(proto, store, 'compressedTexImage2D', handleCompressedImage, null);
    patch(proto, store, 'deleteTexture', (st, args) => {
      const rec = st.texMap.get(args[0]);
      if (rec) rec.deleted = true;
    }, null);
    // framebuffer
    patch(proto, store, 'createFramebuffer', null, (st, args, ret) => {
      if (!ret) return;
      const rec = { id: st.fbos.length, obj: ret, attachments: {}, colorAttachmentTex: null, draws: 0, lifetimeDraws: 0, depth: false, deleted: false };
      st.fboMap.set(ret, rec);
      st.fbos.push(rec);
    });
    patch(proto, store, 'bindFramebuffer', (st, args) => {
      const g = st.gl;
      const rec = args[1] ? (st.fboMap.get(args[1]) || null) : null;
      const id = rec ? rec.id : null;
      if (args[0] === g.FRAMEBUFFER) { st.drawFbo = id; st.readFbo = id; }
      else if (st.is2 && args[0] === g.DRAW_FRAMEBUFFER) st.drawFbo = id;
      else if (st.is2 && args[0] === g.READ_FRAMEBUFFER) st.readFbo = id;
    }, null);
    const noteAttachment = (st, fboRec, att, texRec) => {
      fboRec.attachments[att] = texRec ? texRec.id : null;
      const color = att.indexOf('COLOR_ATTACHMENT') === 0;
      if (color && (att === 'COLOR_ATTACHMENT0' || fboRec.colorAttachmentTex === null)) fboRec.colorAttachmentTex = texRec ? texRec.id : null;
      if (texRec) {
        if (!texRec.attachedTo.includes(fboRec.id)) texRec.attachedTo.push(fboRec.id);
        if (color) texRec.colorAttached = true;
      }
      if (att.indexOf('DEPTH') === 0 && !fboRec.depth) {
        fboRec.depth = true;
        st.depthAttachments += 1;
      }
    };
    const currentDrawFbo = (st, args) => {
      const g = st.gl;
      if (st.is2 && args[0] === g.READ_FRAMEBUFFER) return null;
      return st.drawFbo === null ? null : st.fbos[st.drawFbo];
    };
    patch(proto, store, 'framebufferTexture2D', (st, args) => {
      const fboRec = currentDrawFbo(st, args);
      if (!fboRec) return;
      noteAttachment(st, fboRec, enumName(args[1]), args[3] ? (st.texMap.get(args[3]) || null) : null);
    }, null);
    patch(proto, store, 'framebufferRenderbuffer', (st, args) => {
      const fboRec = currentDrawFbo(st, args);
      if (fboRec) noteAttachment(st, fboRec, enumName(args[1]), null);
    }, null);
    patch(proto, store, 'deleteFramebuffer', (st, args) => {
      const rec = st.fboMap.get(args[0]);
      if (rec) rec.deleted = true;
    }, null);
    patch(proto, store, 'viewport', (st, args) => {
      st.viewport = [num(args[0]), num(args[1]), num(args[2]), num(args[3])];
    }, null);
    patch(proto, store, 'getExtension', null, (st, args, ret) => {
      const req = args[0] == null ? '' : String(args[0]);
      if (req && !st.extensions.includes(req)) st.extensions.push(req);
      if (!ret || typeof ret !== 'object') return;
      if (!st.extSeen.has(ret)) {
        st.extSeen.add(ret);
        collectExtension(ret);
      }
      wrapExtensionDraws(st, ret);
    });
    // draw
    patch(proto, store, 'drawArrays', (st, args) => recordDraw(st, 'drawArrays', enumName(args[0]), num(args[2]), 1, 1), null);
    patch(proto, store, 'drawElements', (st, args) => recordDraw(st, 'drawElements', enumName(args[0]), num(args[1]), 1, 1), null);
    patch(proto, store, 'drawArraysInstanced', (st, args) => recordDraw(st, 'drawArraysInstanced', enumName(args[0]), num(args[2]), num(args[3]) || 1, 1), null);
    patch(proto, store, 'drawElementsInstanced', (st, args) => recordDraw(st, 'drawElementsInstanced', enumName(args[0]), num(args[1]), num(args[4]) || 1, 1), null);
    patch(proto, store, 'drawRangeElements', (st, args) => recordDraw(st, 'drawRangeElements', enumName(args[0]), num(args[3]), 1, 1), null);
  }
  installHooks(globalThis.WebGLRenderingContext && WebGLRenderingContext.prototype, NATIVE1);
  installHooks(globalThis.WebGL2RenderingContext && WebGL2RenderingContext.prototype, NATIVE2);
  wrapGetContext(globalThis.HTMLCanvasElement && HTMLCanvasElement.prototype);
  wrapGetContext(globalThis.OffscreenCanvas && OffscreenCanvas.prototype);

  // ── piksel: baca, remap, statistik, PNG ───────────────────────────────────
  function drainErrors(g) {
    let n = 0;
    while (n < 32 && g.getError() !== 0) n += 1;
  }
  function fitRect(w, h, maxPixels) {
    if (w * h <= maxPixels) return { w: w, h: h, full: true };
    const scale = Math.sqrt(maxPixels / (w * h));
    return { w: Math.max(1, Math.floor(w * scale)), h: Math.max(1, Math.floor(h * scale)), full: false };
  }
  function analyzeU8(buf, w, h) {
    let minV = 255;
    let maxV = 0;
    let nonZero = 0;
    const n = w * h * 4;
    for (let i = 0; i + 2 < n; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        const v = buf[i + c];
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        if (v > 0) nonZero += 1;
      }
    }
    return { nonZeroPct: Math.round((nonZero / Math.max(1, w * h * 3)) * 10000) / 100, min: minV, max: maxV, mode: 'rgba8' };
  }
  // Port remapFloatToRgba8 (webgl-inspector): bertanda → 0,5±0,5·v/|v|max; HDR →
  // Reinhard; gelap → auto-stretch; sisanya linear. Alfa selalu 255.
  function remapFloat(fbuf, w, h) {
    const n = w * h * 4;
    let minV = Infinity;
    let maxV = -Infinity;
    let maxAbs = 0;
    let nonZero = 0;
    for (let i = 0; i < n; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        const v = fbuf[i + c];
        if (!isFinite(v)) continue;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        const av = Math.abs(v);
        if (av > maxAbs) maxAbs = av;
        if (av > 1e-5) nonZero += 1;
      }
    }
    const out = new Uint8Array(n);
    if (nonZero === 0 || maxAbs < 1e-6) {
      for (let i = 3; i < n; i += 4) out[i] = 255;
      return { rgba: out, stats: { nonZeroPct: 0, min: 0, max: 0, mode: 'empty-zero' } };
    }
    let mode = 'linear-float';
    const clamp = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255);
    if (minV < -1e-3) {
      mode = 'signed-vector';
      const denom = Math.max(maxAbs, 1e-4);
      for (let i = 0; i < n; i += 4) {
        out[i] = clamp(0.5 + 0.5 * (fbuf[i] / denom));
        out[i + 1] = clamp(0.5 + 0.5 * (fbuf[i + 1] / denom));
        out[i + 2] = clamp(0.5 + 0.5 * (fbuf[i + 2] / denom));
        out[i + 3] = 255;
      }
    } else if (maxV > 1.05) {
      mode = 'hdr-reinhard';
      for (let i = 0; i < n; i += 4) {
        out[i] = clamp(fbuf[i] / (1 + Math.max(0, fbuf[i])));
        out[i + 1] = clamp(fbuf[i + 1] / (1 + Math.max(0, fbuf[i + 1])));
        out[i + 2] = clamp(fbuf[i + 2] / (1 + Math.max(0, fbuf[i + 2])));
        out[i + 3] = 255;
      }
    } else if (maxV < 0.35) {
      mode = 'auto-stretch';
      const scale = 1 / Math.max(maxV, 1e-4);
      for (let i = 0; i < n; i += 4) {
        out[i] = clamp(fbuf[i] * scale);
        out[i + 1] = clamp(fbuf[i + 1] * scale);
        out[i + 2] = clamp(fbuf[i + 2] * scale);
        out[i + 3] = 255;
      }
    } else {
      for (let i = 0; i < n; i += 4) {
        out[i] = clamp(fbuf[i]);
        out[i + 1] = clamp(fbuf[i + 1]);
        out[i + 2] = clamp(fbuf[i + 2]);
        out[i + 3] = 255;
      }
    }
    return {
      rgba: out,
      stats: {
        nonZeroPct: Math.round((nonZero / (w * h * 3)) * 10000) / 100,
        min: Math.round(minV * 10000) / 10000,
        max: Math.round(maxV * 10000) / 10000,
        mode: mode
      }
    };
  }
  function remapUnsignedInt(buf, w, h) {
    const n = w * h * 4;
    let maxV = 0;
    let minV = Infinity;
    let nonZero = 0;
    for (let i = 0; i + 2 < n; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        const v = buf[i + c];
        if (v > maxV) maxV = v;
        if (v < minV) minV = v;
        if (v > 0) nonZero += 1;
      }
    }
    const out = new Uint8Array(n);
    const scale = maxV > 0 ? 255 / maxV : 0;
    for (let i = 0; i < n; i += 4) {
      out[i] = Math.round(buf[i] * scale);
      out[i + 1] = Math.round(buf[i + 1] * scale);
      out[i + 2] = Math.round(buf[i + 2] * scale);
      out[i + 3] = 255;
    }
    return {
      rgba: out,
      stats: {
        nonZeroPct: Math.round((nonZero / Math.max(1, w * h * 3)) * 10000) / 100,
        min: maxV > 0 ? minV : 0,
        max: maxV,
        mode: 'uint-stretch'
      }
    };
  }
  // Port encodeRgbaToPngDataUrl: tanpa dependensi; alfa dipaksa 255 karena
  // kanvas 2D membuang warna pada alfa 0 (terukur: [255,0,0,0] → [0,0,0,0]).
  // Downscale > maxDim memakai nearest (imageSmoothingEnabled = false).
  function encodeRgbaToPngDataUrl(rgba, w, h, flipY, maxDim) {
    try {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      const img = ctx.createImageData(w, h);
      const dst = img.data;
      const row = w * 4;
      if (flipY) {
        for (let y = 0; y < h; y += 1) {
          const src = (h - 1 - y) * row;
          dst.set(rgba.subarray(src, src + row), y * row);
        }
      } else {
        dst.set(rgba);
      }
      for (let i = 3; i < dst.length; i += 4) dst[i] = 255;
      ctx.putImageData(img, 0, 0);
      let out = c;
      let ow = w;
      let oh = h;
      if (w > maxDim || h > maxDim) {
        const scale = maxDim / Math.max(w, h);
        ow = Math.max(1, Math.round(w * scale));
        oh = Math.max(1, Math.round(h * scale));
        const sc = document.createElement('canvas');
        sc.width = ow;
        sc.height = oh;
        const sctx = sc.getContext('2d');
        if (!sctx) return null;
        sctx.imageSmoothingEnabled = false;
        sctx.drawImage(c, 0, 0, ow, oh);
        out = sc;
      }
      const url = out.toDataURL('image/png');
      return url && url.length > 64 ? { url: url, width: ow, height: oh } : null;
    } catch (e) {
      return null;
    }
  }
  // Sumber DOM (img/canvas/video/ImageBitmap) → PNG ≤ maxDim. Gagal (CORS-tainted,
  // bitmap sudah ditutup, video tanpa frame) → null.
  function snapshotSource(src, maxDim) {
    try {
      const w = src.naturalWidth || src.videoWidth || src.codedWidth || src.width || 0;
      const h = src.naturalHeight || src.videoHeight || src.codedHeight || src.height || 0;
      if (!w || !h) return null;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const ow = Math.max(1, Math.round(w * scale));
      const oh = Math.max(1, Math.round(h * scale));
      const c = document.createElement('canvas');
      c.width = ow;
      c.height = oh;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(src, 0, 0, ow, oh);
      const data = ctx.getImageData(0, 0, ow, oh).data;
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(data), ow, oh), 0, 0);
      const url = c.toDataURL('image/png');
      return url && url.length > 64 ? { url: url, width: ow, height: oh, stats: analyzeU8(data, ow, oh), crop: null } : null;
    } catch (e) {
      return null;
    }
  }
  function saveFramebufferBindings(st) {
    const g = st.gl;
    try {
      if (st.is2) return { read: g.getParameter(g.READ_FRAMEBUFFER_BINDING), draw: g.getParameter(g.DRAW_FRAMEBUFFER_BINDING) };
      return { read: null, draw: g.getParameter(g.FRAMEBUFFER_BINDING) };
    } catch (e) {
      return null;
    }
  }
  function restoreFramebufferBindings(st, saved) {
    if (!saved) return;
    const g = st.gl;
    const n = st.native;
    try {
      if (st.is2) {
        call(n.bindFramebuffer, g, [g.READ_FRAMEBUFFER, saved.read]);
        call(n.bindFramebuffer, g, [g.DRAW_FRAMEBUFFER, saved.draw]);
      } else {
        call(n.bindFramebuffer, g, [g.FRAMEBUFFER, saved.draw]);
      }
    } catch (e) {}
  }
  // Baca: satu readPixels per percobaan; hasil {rgba, stats} atau null. Format
  // float dicoba dulu (fallback UNSIGNED_BYTE = INVALID_OPERATION pada target
  // float — terukur di SwiftShader), format integer lewat RGBA_INTEGER.
  function readRgba(g, rw, rh, texRec) {
    const fmtName = texRec ? String(texRec.internalFormat) : '';
    const typeName = texRec ? String(texRec.type) : '';
    const isFloat = fmtName.indexOf('16F') >= 0 || fmtName.indexOf('32F') >= 0 || fmtName.indexOf('11F') >= 0 || typeName.indexOf('FLOAT') >= 0;
    const ui = /(\\d+)UI$/.exec(fmtName);
    const attempts = [];
    if (isFloat) attempts.push([g.RGBA, g.FLOAT, new Float32Array(rw * rh * 4)]);
    if (ui && g.RGBA_INTEGER !== undefined) {
      const bits = Number(ui[1]);
      const type = bits === 8 ? g.UNSIGNED_BYTE : (bits === 16 ? g.UNSIGNED_SHORT : g.UNSIGNED_INT);
      const buf = bits === 8 ? new Uint8Array(rw * rh * 4) : (bits === 16 ? new Uint16Array(rw * rh * 4) : new Uint32Array(rw * rh * 4));
      attempts.push([g.RGBA_INTEGER, type, buf]);
    }
    attempts.push([g.RGBA, g.UNSIGNED_BYTE, new Uint8Array(rw * rh * 4)]);
    for (let k = 0; k < attempts.length; k += 1) {
      const attempt = attempts[k];
      g.readPixels(0, 0, rw, rh, attempt[0], attempt[1], attempt[2]);
      if (g.getError() !== 0) continue;
      const buf = attempt[2];
      if (buf instanceof Float32Array) return remapFloat(buf, rw, rh);
      if (buf instanceof Uint8Array) return { rgba: buf, stats: analyzeU8(buf, rw, rh) };
      return remapUnsignedInt(buf, rw, rh);
    }
    return null;
  }
  // ── dump akhir-frame ──────────────────────────────────────────────────────
  function applyDump(target, d) {
    target.png = d.url;
    target.dumpStats = d.stats;
    target.dumpCrop = d.crop;
    target.dumpW = d.width;
    target.dumpH = d.height;
  }
  function dumpFbo(st, fboRec, texRec) {
    const g = st.gl;
    const n = st.native;
    const saved = saveFramebufferBindings(st);
    try {
      call(n.bindFramebuffer, g, [g.FRAMEBUFFER, fboRec.obj]);
      if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
      const rect = fitRect(texRec.width, texRec.height, S.limits.maxReadPixels);
      drainErrors(g);
      const read = readRgba(g, rect.w, rect.h, texRec);
      if (!read) return null;
      const png = encodeRgbaToPngDataUrl(read.rgba, rect.w, rect.h, true, S.limits.maxDumpDim);
      if (!png) return null;
      return { url: png.url, width: png.width, height: png.height, stats: read.stats, crop: rect.full ? null : [0, 0, rect.w, rect.h] };
    } catch (e) {
      return null;
    } finally {
      restoreFramebufferBindings(st, saved);
    }
  }
  // Fallback WebGL2 bila framebuffer bawaan tak terbaca langsung: blit ke FBO
  // sementara (tekstur RGBA8 baru), baca dari sana, lalu bersihkan.
  function blitDefaultToTempFbo(st, rw, rh) {
    const g = st.gl;
    const n = st.native;
    if (!n.blitFramebuffer || !n.texStorage2D) return null;
    const tex = call(n.createTexture, g, []);
    const fbo = call(n.createFramebuffer, g, []);
    let prevUnit = 0;
    let unit0Tex = null;
    try {
      prevUnit = g.getParameter(g.ACTIVE_TEXTURE);
      call(n.activeTexture, g, [g.TEXTURE0]);
      unit0Tex = g.getParameter(g.TEXTURE_BINDING_2D);
      call(n.bindTexture, g, [g.TEXTURE_2D, tex]);
      call(n.texStorage2D, g, [g.TEXTURE_2D, 1, g.RGBA8, rw, rh]);
      call(n.bindFramebuffer, g, [g.FRAMEBUFFER, fbo]);
      call(n.framebufferTexture2D, g, [g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0]);
      call(n.bindTexture, g, [g.TEXTURE_2D, null]);
      if (g.checkFramebufferStatus(g.DRAW_FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
      call(n.bindFramebuffer, g, [g.READ_FRAMEBUFFER, null]);
      call(n.bindFramebuffer, g, [g.DRAW_FRAMEBUFFER, fbo]);
      drainErrors(g);
      call(n.blitFramebuffer, g, [0, 0, rw, rh, 0, 0, rw, rh, g.COLOR_BUFFER_BIT, g.NEAREST]);
      if (g.getError() !== 0) return null;
      call(n.bindFramebuffer, g, [g.FRAMEBUFFER, fbo]);
      drainErrors(g);
      return readRgba(g, rw, rh, null);
    } catch (e) {
      return null;
    } finally {
      try {
        call(n.bindTexture, g, [g.TEXTURE_2D, unit0Tex]);
        call(n.activeTexture, g, [prevUnit]);
      } catch (e) {}
      try { call(n.deleteFramebuffer, g, [fbo]); } catch (e) {}
      try { call(n.deleteTexture, g, [tex]); } catch (e) {}
    }
  }
  function dumpDefaultFramebuffer(st, snap) {
    const g = st.gl;
    const n = st.native;
    const bw = snap.canvas.bufferWidth;
    const bh = snap.canvas.bufferHeight;
    if (!bw || !bh || S.dumps >= S.limits.totalDumps) return;
    const rect = fitRect(bw, bh, S.limits.maxDefaultPixels);
    const saved = saveFramebufferBindings(st);
    try {
      const record = {
        readPath: 'direct',
        preserveDrawingBuffer: !!(snap.attributes && snap.attributes.preserveDrawingBuffer)
      };
      snap.defaultFramebuffer = record;
      call(n.bindFramebuffer, g, [g.FRAMEBUFFER, null]);
      drainErrors(g);
      let read = readRgba(g, rect.w, rect.h, null);
      if (!read && st.is2) {
        restoreFramebufferBindings(st, saved);
        read = blitDefaultToTempFbo(st, rect.w, rect.h);
        record.readPath = 'blit-fbo';
      }
      if (!read) {
        record.note = record.preserveDrawingBuffer
          ? 'framebuffer bawaan tidak terbaca di antara frame'
          : 'framebuffer bawaan tidak terbaca di antara frame (preserveDrawingBuffer=false: buffer dapat dikosongkan setelah compositing)';
        return;
      }
      const png = encodeRgbaToPngDataUrl(read.rgba, rect.w, rect.h, true, S.limits.maxDumpDim);
      if (!png) return;
      S.dumps += 1;
      record.png = png.url;
      record.dumpStats = read.stats;
      if (!rect.full) record.dumpCrop = [0, 0, rect.w, rect.h];
      record.dumpW = png.width;
      record.dumpH = png.height;
    } catch (e) {
      // catatan tetap: kegagalan dump bukan kegagalan tangkapan
    } finally {
      restoreFramebufferBindings(st, saved);
    }
  }
  function readTextureViaTempFbo(st, rec) {
    const g = st.gl;
    const n = st.native;
    if (!n.createFramebuffer || rec.target !== 'TEXTURE_2D' || !rec.obj) return null;
    const saved = saveFramebufferBindings(st);
    let fbo = null;
    try {
      fbo = call(n.createFramebuffer, g, []);
      call(n.bindFramebuffer, g, [g.FRAMEBUFFER, fbo]);
      call(n.framebufferTexture2D, g, [g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, rec.obj, 0]);
      if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
      const rect = fitRect(rec.width, rec.height, S.limits.maxReadPixels);
      drainErrors(g);
      const read = readRgba(g, rect.w, rect.h, rec);
      if (!read) return null;
      const png = encodeRgbaToPngDataUrl(read.rgba, rect.w, rect.h, true, S.limits.maxDumpDim);
      if (!png) return null;
      return { url: png.url, width: png.width, height: png.height, stats: read.stats, crop: rect.full ? null : [0, 0, rect.w, rect.h] };
    } catch (e) {
      return null;
    } finally {
      if (fbo) { try { call(n.deleteFramebuffer, g, [fbo]); } catch (e) {} }
      restoreFramebufferBindings(st, saved);
    }
  }

  // ── snapshot JSON polos ───────────────────────────────────────────────────
  function snapshotTexture(rec) {
    const t = {
      id: rec.id, target: rec.target, width: rec.width, height: rec.height, levels: rec.levels,
      internalFormat: rec.internalFormat, format: rec.format, type: rec.type,
      kind: rec.colorAttached ? 'render-target' : rec.kind,
      initialized: rec.initialized,
      attachedTo: rec.attachedTo.slice(), uploads: rec.uploads,
      colorAttached: rec.colorAttached
    };
    if (rec.source) t.source = rec.source.slice(0, 200);
    if (rec.filterMin) t.minFilter = rec.filterMin;
    if (rec.filterMag) t.magFilter = rec.filterMag;
    if (rec.wrapS) t.wrapS = rec.wrapS;
    if (rec.wrapT) t.wrapT = rec.wrapT;
    if (rec.deleted) t.deleted = true;
    return t;
  }
  function snapshotContext(st) {
    const canvas = st.canvas;
    let cssW = 0;
    let cssH = 0;
    let dom = null;
    if (canvas && !st.offscreen) {
      try {
        const r = canvas.getBoundingClientRect();
        const cs = getComputedStyle(canvas);
        cssW = r.width;
        cssH = r.height;
        dom = {
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
          position: cs.position,
          pointerEvents: cs.pointerEvents,
          inViewport: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth,
          selector: cssPath(canvas)
        };
      } catch (e) {
        dom = null;
      }
    }
    let attrs = null;
    try { attrs = st.gl.getContextAttributes(); } catch (e) { attrs = null; }
    return {
      index: st.index,
      type: st.type,
      frame: '',
      attributes: attrs && typeof attrs === 'object' ? attrs : Object.assign({}, st.requestedAttributes),
      offscreen: st.offscreen,
      lost: false,
      extensions: st.extensions.slice(0, 64),
      canvas: { width: Math.round(cssW), height: Math.round(cssH), bufferWidth: canvas ? canvas.width : 0, bufferHeight: canvas ? canvas.height : 0 },
      dom: dom,
      totals: Object.assign({}, st.totals),
      depthAttachments: st.depthAttachments,
      programs: st.programs.map((pr) => {
        const out = {
          id: pr.id, vertexShaderId: pr.vertexShaderId, fragmentShaderId: pr.fragmentShaderId,
          uniforms: pr.uniforms.slice(0, 256),
          samplers: Object.keys(pr.samplerUnits).map((name) => ({ uniform: name, unit: pr.samplerUnits[name] })),
          declaredSamplers: Object.keys(pr.samplerTypes || {}).map((name) => ({ name: name, type: pr.samplerTypes[name] })),
          draws: pr.draws
        };
        if (Object.keys(pr.uniformValues).length > 0) out.uniformValues = pr.uniformValues;
        return out;
      }),
      shaders: st.shaders.map((sh) => ({ id: sh.id, type: sh.type, source: sh.source })),
      textures: st.textures.map(snapshotTexture),
      fbos: st.fbos.map((f) => {
        const out = {
          id: f.id, colorAttachmentTex: f.colorAttachmentTex, draws: f.draws, lifetimeDraws: f.lifetimeDraws,
          attachments: Object.assign({}, f.attachments)
        };
        if (f.depth) out.depth = true;
        if (f.deleted) out.deleted = true;
        return out;
      }),
      buffers: st.buffers.map((b) => (b.deleted
        ? { id: b.id, target: b.target, bytes: b.bytes, deleted: true }
        : { id: b.id, target: b.target, bytes: b.bytes })),
      passes: st.passes.map((p) => Object.assign({}, p, { viewport: p.viewport.slice(), inputs: p.inputs.map((x) => Object.assign({}, x)) }))
    };
  }
  function dumpContext(st, snap) {
    // 1) FBO yang pernah menerima draw: draw di jendela ↓, draw seumur hidup ↓, luas ↓.
    const texById = new Map();
    for (let t = 0; t < snap.textures.length; t += 1) texById.set(snap.textures[t].id, snap.textures[t]);
    const candidates = [];
    for (let f = 0; f < snap.fbos.length; f += 1) {
      const fs = snap.fbos[f];
      const texRec = fs.colorAttachmentTex === null ? null : st.textures[fs.colorAttachmentTex];
      if (fs.deleted || !texRec || texRec.width < 1 || texRec.height < 1 || fs.lifetimeDraws < 1) continue;
      candidates.push({ snap: fs, rec: st.fbos[fs.id], tex: texRec });
    }
    candidates.sort((a, b) =>
      (b.snap.draws - a.snap.draws) || (b.snap.lifetimeDraws - a.snap.lifetimeDraws) || (b.tex.width * b.tex.height - a.tex.width * a.tex.height));
    let fboDumps = 0;
    for (let c = 0; c < candidates.length; c += 1) {
      if (fboDumps >= S.limits.fboDumpsPerContext || S.dumps >= S.limits.totalDumps) break;
      const cand = candidates[c];
      const d = dumpFbo(st, cand.rec, cand.tex);
      if (!d) continue;
      fboDumps += 1;
      S.dumps += 1;
      applyDump(cand.snap, d);
      const texSnap = texById.get(cand.tex.id);
      if (texSnap && !texSnap.png) applyDump(texSnap, d);
    }
    // 2) framebuffer bawaan (sekali per konteks)
    dumpDefaultFramebuffer(st, snap);
    // 3) tekstur non-render-target: byte RGBA8 eksak, sumber DOM, atau readback FBO sementara
    let texDumps = 0;
    for (let t = 0; t < snap.textures.length; t += 1) {
      if (texDumps >= S.limits.textureDumpsPerContext || S.dumps >= S.limits.totalDumps) break;
      const texSnap = snap.textures[t];
      if (texSnap.png || texSnap.deleted || texSnap.colorAttached) continue;
      const rec = st.textures[texSnap.id];
      let d = null;
      if (rec.bytes) {
        const png = encodeRgbaToPngDataUrl(rec.bytes, rec.width, rec.height, false, S.limits.maxDumpDim);
        if (png) d = { url: png.url, width: png.width, height: png.height, stats: analyzeU8(rec.bytes, rec.width, rec.height), crop: null };
      } else if (rec.srcObj && (rec.kind === 'static-image' || rec.kind === 'canvas' || rec.kind === 'video')) {
        d = snapshotSource(rec.srcObj, S.limits.maxDumpDim);
      } else if (rec.kind === 'data' && rec.width > 0 && rec.height > 0 && rec.width * rec.height <= S.limits.maxReadPixels) {
        d = readTextureViaTempFbo(st, rec);
      }
      if (!d) continue;
      texDumps += 1;
      S.dumps += 1;
      applyDump(texSnap, d);
    }
  }

  // ── penstep frame di jendela tangkapan (halaman ini saja) ─────────────────
  // TERUKUR: __det.pump(n) tidak menjalankan rantai rAF yang terdaftar native
  // (0 frame per 5 pompa) — hanya interval timer dan rAF yang diminta DI DALAM
  // mode pompa. Karena itu jendela tangkapan mencegat requestAnimationFrame:
  // begitu dipasang, rantai situs yang terjadwal native pindah ke antrean ini
  // pada frame nyata berikutnya, lalu tiap frame dijalankan sinkron dari Node
  // (satu batch callback = satu frame tercatat). Di luar jendela: transparan.
  const prevRAF = window.requestAnimationFrame;
  const prevCAF = window.cancelAnimationFrame;
  const RAF_ID_BASE = 3221225472; // 3·2^30 — di atas basis id sintetis scheduler probe (2^31)
  let intercept = false;
  let rafQueue = [];
  let rafSeq = 1;
  window.requestAnimationFrame = function (cb) {
    if (intercept) {
      rafSeq += 1;
      const id = RAF_ID_BASE + rafSeq;
      rafQueue.push({ id: id, cb: cb });
      return id;
    }
    return Reflect.apply(prevRAF, window, [cb]);
  };
  window.cancelAnimationFrame = function (id) {
    if (typeof id === 'number' && id >= RAF_ID_BASE) {
      rafQueue = rafQueue.filter((item) => item.id !== id);
      return;
    }
    return Reflect.apply(prevCAF, window, [id]);
  };
  function releaseRaf() {
    intercept = false;
    const pending = rafQueue;
    rafQueue = [];
    for (let i = 0; i < pending.length; i += 1) {
      try { Reflect.apply(prevRAF, window, [pending[i].cb]); } catch (e) {}
    }
  }

  // ── API ───────────────────────────────────────────────────────────────────
  function tick() {
    if (!S.capturing || !S.ticker) return;
    S.frame += 1;
    requestAnimationFrame(tick);
  }
  function finishCapture() {
    S.capturing = false;
    const contexts = [];
    for (let c = 0; c < S.contexts.length; c += 1) {
      const st = S.contexts[c];
      let snap = null;
      try { snap = snapshotContext(st); } catch (e) { continue; }
      try {
        if (st.gl.isContextLost && st.gl.isContextLost()) snap.lost = true;
        else dumpContext(st, snap);
      } catch (e) {}
      contexts.push(snap);
    }
    // Antrean rAF dilepas SETELAH dump: tak ada callback yang bisa menyelinap di antara frame terakhir dan dump.
    releaseRaf();
    return {
      version: S.version,
      maxPasses: S.maxPasses,
      frames: S.frame,
      limits: {
        maxDumpDim: S.limits.maxDumpDim, fboDumpsPerContext: S.limits.fboDumpsPerContext,
        textureDumpsPerContext: S.limits.textureDumpsPerContext, totalDumps: S.limits.totalDumps
      },
      contexts: contexts
    };
  }
  globalThis.__probeDeepWebgl = {
    version: S.version,
    startCapture: function (opts) {
      opts = opts || {};
      S.maxPasses = typeof opts.maxPasses === 'number' && opts.maxPasses > 0 ? Math.floor(opts.maxPasses) : 400;
      S.capturing = true;
      S.frame = 0;
      S.dumps = 0;
      for (let c = 0; c < S.contexts.length; c += 1) {
        const st = S.contexts[c];
        st.passes = [];
        for (let f = 0; f < st.fbos.length; f += 1) st.fbos[f].draws = 0;
        for (let p = 0; p < st.programs.length; p += 1) st.programs[p].uniformValues = {};
      }
      S.ticker = opts.ticker === true;
      if (S.ticker) { try { requestAnimationFrame(tick); } catch (e) { S.ticker = false; } }
      return { contexts: S.contexts.length, maxPasses: S.maxPasses };
    },
    /**
     * Pasang intersepsi rAF dan tunggu ≤ waitMs dua frame nyata supaya rantai yang
     * terjadwal native pindah ke antrean. armed=false (rAF tak menyala) →
     * pemanggil memakai jendela real-time.
     */
    arm: function (waitMs) {
      rafQueue = [];
      intercept = true;
      return new Promise((resolve) => {
        let done = false;
        const settle = (armed) => {
          if (done) return;
          done = true;
          resolve({ armed: armed, queued: rafQueue.length });
        };
        const frame = () => Reflect.apply(prevRAF, window, [() => settle(true)]);
        try { Reflect.apply(prevRAF, window, [frame]); } catch (e) { settle(false); }
        setTimeout(() => settle(false), typeof waitMs === 'number' ? waitMs : 600);
      });
    },
    /** Jalankan count frame sinkron: satu batch callback rAF = satu frame. */
    runFrames: function (count) {
      const n = typeof count === 'number' && count > 0 ? Math.floor(count) : 1;
      const t0 = performance.now();
      for (let i = 0; i < n; i += 1) {
        const batch = rafQueue;
        rafQueue = [];
        for (let b = 0; b < batch.length; b += 1) {
          // Dipanggil seperti browser: this = undefined (global pada fungsi non-strict), bukan objek antrean.
          try { batch[b].cb.call(undefined, t0 + (S.frame + i) * 16.667); } catch (e) {}
        }
        S.frame += 1;
      }
      return { frame: S.frame, queued: rafQueue.length };
    },
    finishCapture: finishCapture,
    stats: function () {
      let passes = 0;
      for (let c = 0; c < S.contexts.length; c += 1) passes += S.contexts[c].passes.length;
      return { contexts: S.contexts.length, capturing: S.capturing, passes: passes, frame: S.frame };
    }
  };
})();
`;

/* ═══════════════════════════════════════════════════════════════════════════
 * Fungsi murni (unit-testable)
 * ═══════════════════════════════════════════════════════════════════════════ */

const GLSL_BUILTIN_MACROS = new Set(['GL_ES', '__VERSION__', 'GL_FRAGMENT_PRECISION_HIGH']);

function stripGlslComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);
    if (ch === '/' && next === '/') {
      while (i < source.length && source.charAt(i) !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source.charAt(i) === '*' && source.charAt(i + 1) === '/')) i += 1;
      i = Math.min(source.length, i + 2);
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Evaluasi ekspresi `#if` praprosesor GLSL (subset: defined(), bilangan, unary
 * ! - + ~, * / %, + -, << >>, relasi, == !=, & ^ |, && ||, ternary). Gagal
 * parse → `true` (longgar: kode dianggap aktif).
 */
function evaluateDirectiveExpression(expression: string, isDefined: (macro: string) => boolean): boolean {
  let text = expression.replace(
    /defined\s*\(\s*([A-Za-z_]\w*)\s*\)|defined\s+([A-Za-z_]\w*)/g,
    (_match, a: string | undefined, b: string | undefined) => (isDefined(a ?? b ?? '') ? '1' : '0'),
  );
  // Literal heksadesimal dan sufiks u/U dinormalkan lebih dulu — jika tidak, `0x10`
  // dianggap identifier `x10` dan diganti 0 (tertangkap uji: `#if 0x10 == 16`).
  text = text.replace(/\b0[xX][0-9a-fA-F]+\b/g, (literal) => String(Number.parseInt(literal, 16)));
  text = text.replace(/\b(\d+)[uU]\b/g, (_match, digits: string) => digits);
  text = text.replace(/[A-Za-z_]\w*/g, (id) => (isDefined(id) ? '1' : '0'));
  const tokens = text.match(/0[xX][0-9a-fA-F]+|\d+|&&|\|\||==|!=|<=|>=|<<|>>|[!<>&|^+\-*/%()?:~]/g) ?? [];
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const take = (): string | undefined => tokens[pos++];
  const isNumber = (t: string): boolean => /^(0[xX][0-9a-fA-F]+|\d+)$/.test(t);
  function parsePrimary(): number {
    const t = take();
    if (t === undefined) throw new Error('eof');
    if (t === '(') {
      const v = parseTernary();
      if (take() !== ')') throw new Error('paren');
      return v;
    }
    if (isNumber(t)) return Number.parseInt(t, /^0[xX]/.test(t) ? 16 : 10);
    throw new Error(`unexpected ${t}`);
  }
  function parseUnary(): number {
    const t = peek();
    if (t === '!') { take(); return parseUnary() === 0 ? 1 : 0; }
    if (t === '-') { take(); return -parseUnary(); }
    if (t === '+') { take(); return parseUnary(); }
    if (t === '~') { take(); return ~parseUnary(); }
    return parsePrimary();
  }
  function binary(next: () => number, ops: string[], apply: (op: string, a: number, b: number) => number): number {
    let v = next();
    for (;;) {
      const t = peek();
      if (t === undefined || !ops.includes(t)) return v;
      take();
      v = apply(t, v, next());
    }
  }
  const parseMul = (): number => binary(parseUnary, ['*', '/', '%'], (op, a, b) => (op === '*' ? a * b : op === '/' ? a / b : a % b));
  const parseAdd = (): number => binary(parseMul, ['+', '-'], (op, a, b) => (op === '+' ? a + b : a - b));
  const parseShift = (): number => binary(parseAdd, ['<<', '>>'], (op, a, b) => (op === '<<' ? a << b : a >> b));
  const parseRel = (): number => binary(parseShift, ['<', '>', '<=', '>='], (op, a, b) => (op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b) ? 1 : 0);
  const parseEq = (): number => binary(parseRel, ['==', '!='], (op, a, b) => (op === '==' ? a === b : a !== b) ? 1 : 0);
  const parseBitAnd = (): number => binary(parseEq, ['&'], (_op, a, b) => a & b);
  const parseBitXor = (): number => binary(parseBitAnd, ['^'], (_op, a, b) => a ^ b);
  const parseBitOr = (): number => binary(parseBitXor, ['|'], (_op, a, b) => a | b);
  const parseAnd = (): number => binary(parseBitOr, ['&&'], (_op, a, b) => (a !== 0 && b !== 0 ? 1 : 0));
  const parseOr = (): number => binary(parseAnd, ['||'], (_op, a, b) => (a !== 0 || b !== 0 ? 1 : 0));
  function parseTernary(): number {
    const c = parseOr();
    if (peek() === '?') {
      take();
      const a = parseTernary();
      if (take() !== ':') throw new Error('colon');
      const b = parseTernary();
      return c !== 0 ? a : b;
    }
    return c;
  }
  try {
    const value = parseTernary();
    if (pos !== tokens.length) throw new Error('trailing tokens'); // ekspresi tak terpenuhi → longgar (aktif)
    return value !== 0;
  } catch {
    return true;
  }
}

/**
 * GLSL efektif: komentar dibuang dan blok `#ifdef/#ifndef/#if` yang makronya
 * tidak didefinisikan sumber itu sendiri dianggap nonaktif. Tanpa ini setiap
 * material three.js akan "memakai" dithering (chunk `dithering_fragment`
 * di-guard `#ifdef DITHERING`) meski fitur itu mati.
 */
export function effectiveGlsl(source: string): string {
  const lines = stripGlslComments(source).split('\n');
  const defined = new Set<string>(GLSL_BUILTIN_MACROS);
  for (const line of lines) {
    const define = /^\s*#\s*define\s+([A-Za-z_]\w*)/.exec(line);
    if (define?.[1]) defined.add(define[1]);
    const extension = /^\s*#\s*extension\s+([A-Za-z_]\w*)/.exec(line);
    if (extension?.[1]) defined.add(extension[1]);
  }
  const isDefined = (macro: string): boolean => defined.has(macro);
  const stack: Array<{ parentActive: boolean; taken: boolean }> = [];
  let active = true;
  const out: string[] = [];
  for (const raw of lines) {
    const directive = /^\s*#\s*(\w+)\s*(.*)$/.exec(raw);
    if (directive) {
      const name = directive[1] ?? '';
      const rest = (directive[2] ?? '').trim();
      if (name === 'ifdef' || name === 'ifndef') {
        const macro = rest.split(/\s+/)[0] ?? '';
        const condition = name === 'ifdef' ? isDefined(macro) : !isDefined(macro);
        stack.push({ parentActive: active, taken: condition });
        active = active && condition;
      } else if (name === 'if') {
        const condition = evaluateDirectiveExpression(rest, isDefined);
        stack.push({ parentActive: active, taken: condition });
        active = active && condition;
      } else if (name === 'elif') {
        const top = stack[stack.length - 1];
        if (top) {
          const condition = !top.taken && evaluateDirectiveExpression(rest, isDefined);
          top.taken = top.taken || condition;
          active = top.parentActive && condition;
        }
      } else if (name === 'else') {
        const top = stack[stack.length - 1];
        if (top) {
          active = top.parentActive && !top.taken;
          top.taken = true;
        }
      } else if (name === 'endif') {
        const top = stack.pop();
        active = top ? top.parentActive : true;
      }
      continue;
    }
    if (active) out.push(raw);
  }
  return out.join('\n');
}

/** Pecah identifier menjadi kata: snake_case, camelCase, batas digit. */
export function splitIdentifier(id: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < id.length; i += 1) {
    const ch = id.charAt(i);
    const prev = i > 0 ? id.charAt(i - 1) : '';
    let boundary = ch === '_';
    if (/\d/.test(ch) && prev !== '' && !/\d/.test(prev)) boundary = true;
    if (/\d/.test(prev) && !/\d/.test(ch)) boundary = true;
    if (/[a-z0-9]/.test(prev) && /[A-Z]/.test(ch)) boundary = true;
    if (/[A-Z]/.test(prev) && /[A-Z]/.test(ch) && /[a-z]/.test(id.charAt(i + 1))) boundary = true;
    if (boundary && current) {
      parts.push(current.toLowerCase());
      current = '';
    }
    if (ch !== '_') current += ch;
  }
  if (current) parts.push(current.toLowerCase());
  return parts;
}

interface GlslTokens {
  raw: string[];
  whole: Set<string>;
  parts: Set<string>;
  uniforms: { name: string; type: string }[];
}

/** Deklarasi `uniform` dari GLSL efektif (daftar deklarator dipisah koma ikut diurai). */
export function collectGlslUniforms(glsl: string): { name: string; type: string }[] {
  const out: { name: string; type: string }[] = [];
  const seen = new Set<string>();
  const re = /uniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;]+);/g;
  for (const match of effectiveGlsl(glsl).matchAll(re)) {
    const type = match[1] ?? '';
    for (const declarator of (match[2] ?? '').split(',')) {
      const name = declarator.trim().split('[')[0]?.trim() ?? '';
      if (name && !seen.has(name)) {
        seen.add(name);
        out.push({ name, type });
      }
    }
  }
  return out;
}

function glslTokens(glsl: string): GlslTokens {
  const effective = effectiveGlsl(glsl);
  const raw = effective.match(/[A-Za-z_]\w*/g) ?? [];
  const whole = new Set<string>();
  const parts = new Set<string>();
  const partCache = new Map<string, string[]>();
  for (const id of raw) {
    whole.add(id.toLowerCase());
    let pieces = partCache.get(id);
    if (!pieces) {
      pieces = splitIdentifier(id);
      partCache.set(id, pieces);
    }
    for (const piece of pieces) parts.add(piece);
  }
  return { raw, whole, parts, uniforms: collectGlslUniforms(effective) };
}

const hasAny = (t: GlslTokens, ...words: string[]): boolean => words.some((w) => t.parts.has(w));
const hasSubstr = (t: GlslTokens, fragment: string): boolean => {
  for (const whole of t.whole) if (whole.includes(fragment)) return true;
  return false;
};
/** Satu identifier yang mengandung kata `a` DAN salah satu kata `bs` (mis. `uNormalMap`). */
const combo = (t: GlslTokens, a: string, bs: string[]): boolean =>
  t.raw.some((id) => {
    if (/^v[A-Z]\w*Uv$/.test(id)) return false; // plumbing varying `vNormalMapUv` (three.js), bukan bukti pemakaian
    const pieces = splitIdentifier(id);
    return pieces.includes(a) && bs.some((b) => pieces.includes(b));
  });

const FLUID_STRONG = ['advect', 'vorticity', 'divergence', 'dissipation', 'splat', 'viscosity', 'stagnation'];
const FLUID_CONTEXT = ['velocity', 'pressure', 'density', 'fluid', 'curl', 'buoyancy', 'dye', 'ink'];

export interface DeepWebglTechniqueRule {
  id: string;
  /** Sinonim kata kunci yang diwakili (dokumentasi). */
  synonyms: string;
  test: (t: GlslTokens) => boolean;
}

export const DEEP_WEBGL_TECHNIQUE_RULES: readonly DeepWebglTechniqueRule[] = [
  { id: 'ordered-dither', synonyms: 'ordered bayer/dither', test: (t) => hasSubstr(t, 'bayer') || hasSubstr(t, 'dither') },
  {
    id: 'fbm-noise',
    synonyms: 'fbm/noise',
    test: (t) =>
      ['fbm', 'noise', 'simplex', 'perlin', 'worley', 'turbulence'].some((s) => hasSubstr(t, s)) ||
      hasAny(t, 'snoise', 'cnoise', 'ridged', 'octave', 'octaves', 'cellular'),
  },
  {
    id: 'fluid-sim',
    synonyms: 'fluid/advect/curl/vorticity/splat',
    test: (t) =>
      FLUID_STRONG.some((s) => hasSubstr(t, s)) || FLUID_CONTEXT.filter((s) => hasSubstr(t, s)).length >= 2,
  },
  { id: 'fresnel-rim', synonyms: 'fresnel/rim', test: (t) => hasSubstr(t, 'fresnel') || hasAny(t, 'rim', 'rimlight', 'rimlighting') },
  {
    id: 'pbr-metallic-roughness',
    synonyms: 'pbr/metallic-roughness',
    test: (t) => ['roughness', 'metalness', 'metallic'].some((s) => hasSubstr(t, s)) || hasAny(t, 'brdf', 'ggx', 'physicalmaterial'),
  },
  {
    id: 'normal-mapping',
    synonyms: 'normal mapping',
    test: (t) =>
      hasSubstr(t, 'perturbnormal') ||
      hasAny(t, 'tbn', 'bitangent', 'binormal', 'normalmap', 'bumpmap', 'normaltex', 'normaltexture') ||
      combo(t, 'normal', ['map', 'tex', 'texture']) ||
      t.uniforms.some((u) => /bump/i.test(u.name)),
  },
  {
    id: 'environment-ibl',
    synonyms: 'environment/ibl',
    test: (t) =>
      ['envmap', 'cubemap', 'samplercube', 'pmrem', 'cubetexture'].some((s) => hasSubstr(t, s)) ||
      hasAny(t, 'ibl') ||
      combo(t, 'env', ['map', 'tex', 'texture']) ||
      combo(t, 'cube', ['sampler', 'texture', 'map', 'tex', 'env']) ||
      t.uniforms.some((u) => u.type.toLowerCase() === 'samplercube'),
  },
  {
    id: 'blur-bloom',
    synonyms: 'blur/bloom/convolution',
    test: (t) =>
      ['bloom', 'blur', 'gaussian', 'convolution', 'downsample', 'upsample'].some((s) => hasSubstr(t, s)) ||
      hasAny(t, 'tdiffuse', 'inputbuffer', 'kawase'),
  },
  {
    id: 'instancing',
    synonyms: 'instancing',
    test: (t) =>
      ['gl_instanceid', 'instancematrix', 'instancecolor'].some((s) => hasSubstr(t, s)) ||
      (hasAny(t, 'instance') &&
        hasAny(t, 'id', 'matrix', 'offset', 'color', 'data', 'scale', 'pos', 'position', 'attr', 'attribute', 'transform', 'buffer', 'index', 'idx')),
  },
  {
    id: 'sdf-raymarch',
    synonyms: 'sdf/raymarch',
    test: (t) =>
      hasSubstr(t, 'raymarch') ||
      hasSubstr(t, 'distancefunction') ||
      hasAny(
        t,
        'sdf', 'march', 'smin', 'raymarching', 'marching',
        'sdbox', 'sdsphere', 'sdtorus', 'sdcapsule', 'sdcylinder', 'sdroundbox', 'sdcross', 'sdhexagon',
      ) ||
      t.raw.some((id) => /^sd[A-Z]/.test(id)),
  },
  {
    id: 'halftone-pixelation',
    synonyms: 'halftone/pixelation',
    test: (t) => ['halftone', 'pixelat', 'pixelsize', 'posterize', 'quantiz', 'crosshatch', 'screendoor'].some((s) => hasSubstr(t, s)),
  },
  // Di luar daftar minimum: grain/hash adalah teknik visual tersendiri dan
  // sengaja TAK digabung ke fbm-noise (hash ≠ noise berkorelasi).
  { id: 'hash-grain', synonyms: 'hash/random/grain', test: (t) => ['hash', 'random', 'grain'].some((s) => hasSubstr(t, s)) || hasAny(t, 'rnd', 'xorshift') },
];

/** Teknik yang dipakai sebuah shader GLSL (ES 1.00 maupun 3.00) dari kata kunci kode aktif. */
export function classifyProgramTechniques(glsl: string): string[] {
  if (!glsl) return [];
  const tokens = glslTokens(glsl);
  return DEEP_WEBGL_TECHNIQUE_RULES.filter((rule) => rule.test(tokens)).map((rule) => rule.id);
}

type PassLike = Pick<DeepWebglPass, 'outFbo' | 'outTex' | 'outWidth' | 'outHeight' | 'inputs'>;

/**
 * Kelompok render-target menurut resolusi keluaran. Ping-pong = dua tekstur
 * berukuran sama yang bergantian sebagai masukan DAN keluaran (A dibaca saat B
 * ditulis, dan B dibaca saat A ditulis) — bukti mutual, bukan sekadar rantai
 * multi-pass satu arah.
 */
export function detectPingPong(
  passes: readonly PassLike[],
): { width: number; height: number; count: number; pingPong: boolean }[] {
  interface Group {
    width: number;
    height: number;
    outs: Set<number | string>;
    /** tekstur → set output yang sedang ditulis saat tekstur itu dibaca */
    reads: Map<number | string, Set<number | string>>;
  }
  const groups = new Map<string, Group>();
  for (const pass of passes) {
    if (pass.outFbo === null || !(pass.outWidth > 0 && pass.outHeight > 0)) continue;
    const key = `${pass.outWidth}x${pass.outHeight}`;
    let group = groups.get(key);
    if (!group) {
      group = { width: pass.outWidth, height: pass.outHeight, outs: new Set(), reads: new Map() };
      groups.set(key, group);
    }
    const out = pass.outTex ?? `fbo:${pass.outFbo}`;
    group.outs.add(out);
    for (const input of pass.inputs) {
      let written = group.reads.get(input.tex);
      if (!written) {
        written = new Set<number | string>();
        group.reads.set(input.tex, written);
      }
      written.add(out);
    }
  }
  const out: { width: number; height: number; count: number; pingPong: boolean }[] = [];
  for (const group of groups.values()) {
    let pingPong = false;
    for (const [a, writes] of group.reads) {
      for (const b of writes) {
        if (b === a) continue;
        if (group.reads.get(b)?.has(a)) {
          pingPong = true;
          break;
        }
      }
      if (pingPong) break;
    }
    out.push({ width: group.width, height: group.height, count: group.outs.size, pingPong });
  }
  return out.sort((a, b) => b.width * b.height - a.width * a.height || a.width - b.width);
}

type PipelineInput = Pick<DeepWebglResult, 'contexts'>;

const QUAD_MAX_VERTICES = 6;

/**
 * `fullscreen-quad-shader` = semua draw triangle ≤ 6 vertex, tanpa instancing,
 * tanpa LINES, dan tanpa lampiran depth di FBO mana pun; `geometry-3d` = ada
 * draw > 6 vertex, LINES, atau instancing; `mixed` = keduanya / bukti depth
 * dengan draw quad saja / hanya POINTS; `none` = tak ada konteks atau draw.
 * Bila tidak ada pass di jendela (renderer berbasis event), klasifikasi
 * memakai totals pasif dan alasannya ditandai.
 */
export function classifyPipeline(result: PipelineInput): DeepWebglPipeline {
  const reasons: string[] = [];
  const techniques = new Set<string>();
  let maxDrawCount = 0;
  let instanced = false;
  let quadPasses = 0;
  let quadMaxCount = 0;
  let heavyPasses = 0;
  let linePasses = 0;
  let pointPasses = 0;
  let passCount = 0;
  let totalDraws = 0;
  let depthAttachments = 0;
  let contextCount = 0;
  for (const ctx of result.contexts) {
    contextCount += 1;
    for (const program of ctx.programs) {
      for (const technique of program.techniques) techniques.add(technique);
    }
    maxDrawCount = Math.max(maxDrawCount, ctx.totals.maxCount);
    if (ctx.totals.maxInstances > 1 || ctx.totals.instancedDraws > 0) instanced = true;
    totalDraws += ctx.totals.draws;
    depthAttachments += ctx.depthAttachments ?? 0;
    for (const pass of ctx.passes) {
      passCount += 1;
      maxDrawCount = Math.max(maxDrawCount, pass.count);
      const instances = pass.instances ?? 1;
      if (instances > 1) instanced = true;
      if (pass.mode === 'LINES' || pass.mode === 'LINE_LOOP' || pass.mode === 'LINE_STRIP') linePasses += 1;
      else if (pass.mode === 'POINTS') pointPasses += 1;
      else if (pass.count > QUAD_MAX_VERTICES || instances > 1) heavyPasses += 1;
      else {
        quadPasses += 1;
        quadMaxCount = Math.max(quadMaxCount, pass.count);
      }
    }
  }
  const finish = (paradigm: DeepWebglParadigm): DeepWebglPipeline => ({
    paradigm,
    reasons,
    renderTargets: detectPingPong(result.contexts.flatMap((ctx) => ctx.passes)),
    techniques: [...techniques],
    maxDrawCount,
    instanced,
  });
  const contextNote = `${contextCount} context(s), ${totalDraws} draw(s) in total`;
  if (contextCount === 0) {
    reasons.push('no WebGL context was created on the page');
    return finish('none');
  }
  if (passCount === 0) {
    if (totalDraws === 0) {
      reasons.push(`${contextNote}: no draw call was ever issued`);
      return finish('none');
    }
    reasons.push(`no draw call recorded inside the capture window; classified from passive totals (${contextNote})`);
    if (instanced || maxDrawCount > QUAD_MAX_VERTICES) {
      reasons.push(`max vertex count ${maxDrawCount} > ${QUAD_MAX_VERTICES}${instanced ? ', instanced draws present' : ''}`);
      return finish('geometry-3d');
    }
    if (depthAttachments > 0) {
      reasons.push(`depth attachment on ${depthAttachments} framebuffer(s)`);
      return finish('mixed');
    }
    reasons.push(`max vertex count ${maxDrawCount} ≤ ${QUAD_MAX_VERTICES}, no depth attachment`);
    return finish('fullscreen-quad-shader');
  }
  if (quadPasses > 0) reasons.push(`all ${quadPasses} small-triangle draw(s) use ≤ ${QUAD_MAX_VERTICES} vertices (max ${quadMaxCount})`);
  if (heavyPasses > 0) reasons.push(`${heavyPasses} draw(s) exceed ${QUAD_MAX_VERTICES} vertices or are instanced (max ${maxDrawCount})`);
  if (linePasses > 0) reasons.push(`${linePasses} line draw(s)`);
  if (pointPasses > 0) reasons.push(`${pointPasses} point draw(s)`);
  if (instanced) reasons.push('instanced draws present');
  if (depthAttachments > 0) reasons.push(`depth attachment on ${depthAttachments} framebuffer(s)`);
  else reasons.push('no depth attachment on any framebuffer');
  const geometry = heavyPasses > 0 || linePasses > 0 || instanced;
  if (geometry && quadPasses > 0) return finish('mixed');
  if (geometry) return finish('geometry-3d');
  if (depthAttachments > 0 || (pointPasses > 0 && quadPasses === 0)) return finish('mixed');
  return finish('fullscreen-quad-shader');
}

/** Frame dengan pass terbanyak per konteks (seri → frame terakhir) = graf satu frame yang representatif. */
function representativePasses(contexts: readonly DeepWebglContext[]): Array<{ ctx: DeepWebglContext; passes: DeepWebglPass[] }> {
  const out: Array<{ ctx: DeepWebglContext; passes: DeepWebglPass[] }> = [];
  for (const ctx of contexts) {
    if (ctx.passes.length === 0) continue;
    const byFrame = new Map<number, DeepWebglPass[]>();
    for (const pass of ctx.passes) {
      const list = byFrame.get(pass.frame);
      if (list) list.push(pass);
      else byFrame.set(pass.frame, [pass]);
    }
    let best: DeepWebglPass[] = [];
    for (const list of byFrame.values()) if (list.length >= best.length) best = list;
    out.push({ ctx, passes: best });
  }
  return out;
}

const mermaidText = (text: string): string =>
  text
    .replace(/\\/g, '/')
    .replace(/"/g, "'")
    .replace(/[[\](){}<>|]/g, (c) => {
      const map: Record<string, string> = { '[': '(', ']': ')', '(': '(', ')': ')', '{': '(', '}': ')', '<': '‹', '>': '›', '|': '/' };
      return map[c] ?? ' ';
    });

/**
 * Graf render Mermaid (flowchart LR) dari SATU frame representatif per konteks:
 * tekstur → pass (label uniform sampler) → tekstur keluaran / layar. Anggaran
 * `maxNodes` simpul; sisanya dipotong dengan satu simpul "… N more passes".
 */
export function renderMermaidGraph(result: PipelineInput & { contexts: readonly DeepWebglContext[] }, maxNodes = 40): string {
  const selected = representativePasses(result.contexts);
  if (selected.length === 0) return '';
  const lines: string[] = ['flowchart LR'];
  const declared = new Set<string>();
  const declare = (id: string, label: string): void => {
    if (declared.has(id)) return;
    declared.add(id);
    lines.push(`    ${id}["${mermaidText(label)}"]`);
  };
  const edges = new Set<string>();
  const edge = (from: string, label: string | null, to: string): void => {
    const key = `${from}\u0000${label ?? ''}\u0000${to}`;
    if (edges.has(key)) return;
    edges.add(key);
    lines.push(label ? `    ${from} -->|"${mermaidText(label)}"| ${to}` : `    ${from} --> ${to}`);
  };
  const textureLabel = (ctx: DeepWebglContext, texId: number): string => {
    const tex = ctx.textures.find((t) => t.id === texId);
    return tex ? `T${texId} ${tex.width}x${tex.height} ${tex.internalFormat}` : `T${texId}`;
  };
  const screenLabel = (ctx: DeepWebglContext): string => `Screen ${ctx.canvas.bufferWidth}x${ctx.canvas.bufferHeight}`;
  const nodesFor = (ctx: DeepWebglContext, pass: DeepWebglPass): number => {
    let n = 1;
    for (const input of pass.inputs) n += ctx.textures.some((t) => t.id === input.tex) ? 1 : 0;
    return n + (pass.outTex === null ? 1 : 1);
  };
  let nodeBudget = Math.max(4, maxNodes - 1);
  let truncated = 0;
  for (const { ctx, passes } of selected) {
    const prefix = `g${ctx.index}_`;
    for (const pass of passes) {
      const cost = nodesFor(ctx, pass);
      if (cost > nodeBudget) {
        truncated += 1;
        continue;
      }
      nodeBudget -= cost;
      const techniques = ctx.programs.find((p) => p.id === pass.prog)?.techniques ?? [];
      const title = techniques.length > 0 ? techniques.join('+') : `P${pass.prog ?? '?'}`;
      const passId = `${prefix}P${pass.i}`;
      declare(passId, `#${pass.i} ${title} (${pass.mode} ${pass.count}${(pass.instances ?? 1) > 1 ? ` x${pass.instances}` : ''})`);
      for (const input of pass.inputs) {
        const texId = `${prefix}T${input.tex}`;
        declare(texId, textureLabel(ctx, input.tex));
        edge(texId, input.uniform, passId);
      }
      if (pass.outTex !== null) {
        const texId = `${prefix}T${pass.outTex}`;
        declare(texId, textureLabel(ctx, pass.outTex));
        edge(passId, pass.outFbo === null ? null : `FBO ${pass.outFbo}`, texId);
      } else {
        declare(`${prefix}SCREEN`, screenLabel(ctx));
        edge(passId, pass.outFbo === null ? null : `FBO ${pass.outFbo}`, `${prefix}SCREEN`);
      }
    }
  }
  if (truncated > 0) lines.push(`    MORE["… ${truncated} more pass(es) not shown"]`);
  return lines.join('\n');
}

/** Laporan Markdown ringkas: tabel ringkasan + graf render. */
export function renderDeepWebglMarkdown(result: DeepWebglWritableResult | DeepWebglResult): string {
  const md: string[] = [];
  const fw = result.frameWindow;
  const pipeline = result.pipeline;
  md.push(`# WEBGL-DEEP — \`${result.url}\``, '');
  md.push(`- Captured: \`${result.capturedAt}\``);
  md.push(
    `- Frame window: requested ${fw.requestedPasses} passes, recorded ${fw.recordedPasses}; ` +
      (fw.framesAdvanced === null
        ? `real-time window, frame count not controlled`
        : `${fw.framesAdvanced} frame(s) stepped synchronously (rAF batches + scheduler timer pump)`) +
      `; frames with draws: ${fw.framesWithDraws}`,
  );
  md.push(`- Paradigm: **${pipeline.paradigm}**`);
  for (const reason of pipeline.reasons) md.push(`  - ${reason}`);
  md.push(`- Techniques: ${pipeline.techniques.length > 0 ? pipeline.techniques.join(', ') : '—'}`, '');
  md.push('## Contexts', '');
  md.push('| # | type | canvas CSS | buffer | draws | tris | lines | pts | inst | programs | shaders | textures | FBOs | buffers | lost |');
  md.push('|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const ctx of result.contexts) {
    md.push(
      `| ${ctx.index} | ${ctx.type}${ctx.offscreen ? ' (offscreen)' : ''} | ${ctx.canvas.width}x${ctx.canvas.height} | ${ctx.canvas.bufferWidth}x${ctx.canvas.bufferHeight} | ` +
        `${ctx.totals.draws} | ${ctx.totals.triangles} | ${ctx.totals.lines} | ${ctx.totals.points} | ${ctx.totals.instancedDraws} | ` +
        `${ctx.programs.length} | ${ctx.shaders.length} | ${ctx.textures.length} | ${ctx.fbos.length} | ${ctx.buffers.length} | ${ctx.lost ? 'yes' : 'no'} |`,
    );
  }
  if (result.contexts.length === 0) md.push('| — | — | — | — | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |');
  md.push('');
  md.push('## Programs & techniques', '');
  md.push('| ctx | prog | techniques | samplers (uniform→unit) | draws | vertex | fragment |');
  md.push('|---|---|---|---|---:|---|---|');
  let programRows = 0;
  for (const ctx of result.contexts) {
    for (const prog of ctx.programs) {
      programRows += 1;
      md.push(
        `| ${ctx.index} | P${prog.id} | ${prog.techniques.length > 0 ? prog.techniques.join(', ') : '—'} | ` +
          `${prog.samplers.length > 0 ? prog.samplers.map((s) => `${s.uniform}→${s.unit}`).join(', ') : '—'} | ${prog.draws} | ` +
          `${prog.files.vertex ? `\`${prog.files.vertex}\`` : '—'} | ${prog.files.fragment ? `\`${prog.files.fragment}\`` : '—'} |`,
      );
    }
  }
  if (programRows === 0) md.push('| — | — | — | — | 0 | — | — |');
  md.push('');
  md.push('## Textures', '');
  md.push('| ctx | tex | size | internalFormat | format | type | kind | source | attachedTo | dump |');
  md.push('|---|---|---|---|---|---|---|---|---|---|');
  let textureRows = 0;
  for (const ctx of result.contexts) {
    for (const tex of ctx.textures) {
      textureRows += 1;
      md.push(
        `| ${ctx.index} | T${tex.id} | ${tex.width}x${tex.height} | ${tex.internalFormat || '—'} | ${tex.format || '—'} | ${tex.type || '—'} | ` +
          `${tex.kind}${tex.deleted ? ' (deleted)' : ''} | ${tex.source ? `\`${tex.source.slice(0, 80)}\`` : '—'} | ` +
          `${tex.attachedTo.length > 0 ? tex.attachedTo.map((f) => `FBO${f}`).join(', ') : '—'} | ${tex.dumpFile ? `\`${tex.dumpFile}\`` : '—'} |`,
      );
    }
  }
  if (textureRows === 0) md.push('| — | — | — | — | — | — | — | — | — | — |');
  md.push('');
  if (pipeline.renderTargets.length > 0) {
    md.push('## Render-target groups', '', '| size | outputs | ping-pong |', '|---|---:|---|');
    for (const group of pipeline.renderTargets) md.push(`| ${group.width}x${group.height} | ${group.count} | ${group.pingPong ? 'yes' : 'no'} |`);
    md.push('');
  }
  md.push('## Framebuffers', '');
  md.push('| ctx | fbo | color texture | draws (window) | draws (lifetime) | depth | dump |');
  md.push('|---|---|---|---:|---:|---|---|');
  let fboRows = 0;
  for (const ctx of result.contexts) {
    for (const fbo of ctx.fbos) {
      fboRows += 1;
      md.push(
        `| ${ctx.index} | FBO${fbo.id} | ${fbo.colorAttachmentTex === null ? '—' : `T${fbo.colorAttachmentTex}`} | ${fbo.draws} | ${fbo.lifetimeDraws} | ` +
          `${fbo.depth ? 'yes' : 'no'} | ${fbo.dumpFile ? `\`${fbo.dumpFile}\`` : '—'} |`,
      );
    }
  }
  if (fboRows === 0) md.push('| — | — | — | 0 | 0 | — | — |');
  md.push('');
  const dumps: string[] = [];
  for (const ctx of result.contexts) {
    const row = (file: string, what: string, stats: DeepWebglDumpStats, size: [number, number] | undefined, crop: [number, number, number, number] | undefined): void => {
      dumps.push(
        `| \`${file}\` | ${what} | ${size ? `${size[0]}x${size[1]}` : '—'}${crop ? ` (crop ${crop[2]}x${crop[3]} from GL origin)` : ''} | ` +
          `${stats.mode} | ${stats.min}..${stats.max} | ${stats.nonZeroPct}% |`,
      );
    };
    for (const fbo of ctx.fbos) if (fbo.dumpFile && fbo.dumpStats) row(fbo.dumpFile, `ctx ${ctx.index} FBO${fbo.id}`, fbo.dumpStats, fbo.dumpSize, fbo.dumpCrop);
    if (ctx.defaultFramebuffer?.dumpFile && ctx.defaultFramebuffer.dumpStats) {
      row(ctx.defaultFramebuffer.dumpFile, `ctx ${ctx.index} default framebuffer (${ctx.defaultFramebuffer.readPath})`, ctx.defaultFramebuffer.dumpStats, ctx.defaultFramebuffer.dumpSize, ctx.defaultFramebuffer.dumpCrop);
    }
    for (const tex of ctx.textures) {
      if (tex.dumpFile && tex.dumpStats && !ctx.fbos.some((fbo) => fbo.dumpFile === tex.dumpFile)) {
        row(tex.dumpFile, `ctx ${ctx.index} T${tex.id} (${tex.kind})`, tex.dumpStats, tex.dumpSize, tex.dumpCrop);
      }
    }
  }
  md.push('## Pixel dumps (end of frame)', '');
  if (dumps.length === 0) md.push('_No dump was produced (no drawn framebuffer, incomplete framebuffer, or unreadable format)._', '');
  else {
    md.push('| file | what | PNG | remap | range | non-zero |', '|---|---|---|---|---|---:|');
    md.push(...dumps, '');
  }
  const selected = representativePasses(result.contexts);
  md.push('## Passes (representative frame)', '');
  if (selected.length === 0) md.push('_No draw call recorded inside the capture window._', '');
  else {
    md.push('| ctx | # | frame | fn | mode | count | inst | prog | out | inputs |', '|---|---|---:|---|---|---:|---:|---|---|---|');
    let shown = 0;
    let inferredNote = false;
    for (const { ctx, passes } of selected) {
      for (const pass of passes) {
        if (shown >= 60) break;
        shown += 1;
        const out = pass.outTex === null ? 'screen' : `FBO${pass.outFbo}→T${pass.outTex}`;
        const inputs = pass.inputs.length > 0 ? pass.inputs.map((i) => `${i.uniform}${i.inferred ? '*' : ''}=T${i.tex}`).join(', ') : '—';
        md.push(`| ${ctx.index} | ${pass.i} | ${pass.frame} | ${pass.fn} | ${pass.mode} | ${pass.count} | ${pass.instances ?? 1} | ${pass.prog === null ? '—' : `P${pass.prog}`} | ${out} | ${inputs} |`);
        if (pass.inputs.some((i) => i.inferred)) inferredNote = true;
      }
    }
    md.push('');
    if (inferredNote) md.push('_`*` = sampler unit inferred from declaration order (no `uniform1i` was observed for it)._', '');
  }
  const graph = renderMermaidGraph(result);
  if (graph) md.push('## Render graph (representative frame)', '', '```mermaid', graph, '```', '');
  md.push('## Limits', '');
  md.push(`- Pass log is capped at ${fw.requestedPasses}; pixel dumps at 512 px on the long side (nearest), ≤ 16 FBO + 12 texture dumps per context, ≤ 48 in total.`);
  md.push('- Alpha is forced opaque in every dump (a 2D canvas drops RGB where A = 0); float targets are remapped (`signed-vector` / `hdr-reinhard` / `auto-stretch` / `linear-float`), integer targets are stretched (`uint-stretch`).');
  md.push('- WebGL inside Web Workers is not hooked; draws issued through transform feedback or compute-like tricks are counted only as draw calls.');
  md.push('');
  return md.join('\n');
}

/* ═══════════════════════════════════════════════════════════════════════════
 * Finalisasi + penulisan (Node)
 * ═══════════════════════════════════════════════════════════════════════════ */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface HarvestPart {
  frameUrl: string;
  raw: PageResult;
}

interface DeepWebglPageApi {
  arm(waitMs: number): Promise<{ armed: boolean; queued: number }>;
  startCapture(opts: { maxPasses: number; ticker: boolean }): unknown;
  runFrames(count: number): { frame: number; queued: number };
  finishCapture(): unknown;
}

interface DeterminismPageApi {
  pump(frames: number): void;
  freeze(): void;
}

function isPageResult(value: unknown): value is PageResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { version?: unknown; contexts?: unknown };
  return candidate.version === 1 && Array.isArray(candidate.contexts);
}

function decodePngDataUrl(url: string | undefined): Buffer | null {
  if (!url || !url.startsWith('data:image/png;base64,')) return null;
  const buffer = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
  return buffer.length > 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE) ? buffer : null;
}

/** Nama berkas dump + metadata ukuran/potongan dari pembawa data URL halaman (dipanggil hanya bila `png` ada). */
function adoptDump(record: PageDump, base: string): void {
  const stats = record.dumpStats;
  if (!record.png || !stats) return;
  const mode = stats.mode.replace(/[^a-z0-9-]/gi, '') || 'rgba8';
  record.dumpFile = `${base}_${mode}.png`;
  if (typeof record.dumpW === 'number' && typeof record.dumpH === 'number') record.dumpSize = [record.dumpW, record.dumpH];
  if (record.dumpCrop) record.dumpCrop = [...record.dumpCrop] as [number, number, number, number];
  else delete record.dumpCrop;
}

function stripDumpCarrier(record: DumpCarrier): void {
  delete record.png;
  delete record.dumpW;
  delete record.dumpH;
}

/**
 * Hasil halaman → hasil akhir: indeks konteks global (lintas frame), teknik per
 * program, berkas shader, nama berkas dump, dan klasifikasi pipeline.
 */
function finalizeDeepWebgl(parts: HarvestPart[], meta: { url: string; frameWindow: DeepWebglResult['frameWindow'] }): DeepWebglWritableResult {
  const contexts: DeepWebglWritableResult['contexts'] = [];
  let recordedPasses = 0;
  const framesWithDraws = new Set<string>();
  for (const part of parts) {
    for (const page of part.raw.contexts) {
      if (!page || !Array.isArray(page.programs) || !Array.isArray(page.passes) || !Array.isArray(page.shaders)) continue;
      const index = contexts.length;
      const shaderById = new Map(page.shaders.map((shader) => [shader.id, shader] as const));
      const shaderFiles = new Map<number, string>();
      const programs: DeepWebglProgram[] = page.programs.map((prog) => {
        const vertex = prog.vertexShaderId === null ? undefined : shaderById.get(prog.vertexShaderId);
        const fragment = prog.fragmentShaderId === null ? undefined : shaderById.get(prog.fragmentShaderId);
        const files = {
          vertex: vertex ? `assets/webgl/shaders/gl${index}_prog${prog.id}_vertex.glsl` : '',
          fragment: fragment ? `assets/webgl/shaders/gl${index}_prog${prog.id}_fragment.glsl` : '',
        };
        if (vertex && !shaderFiles.has(vertex.id)) shaderFiles.set(vertex.id, files.vertex);
        if (fragment && !shaderFiles.has(fragment.id)) shaderFiles.set(fragment.id, files.fragment);
        const techniques = new Set<string>();
        for (const id of classifyProgramTechniques(vertex?.source ?? '')) techniques.add(id);
        for (const id of classifyProgramTechniques(fragment?.source ?? '')) techniques.add(id);
        if (page.passes.some((pass) => pass.prog === prog.id && (pass.instances ?? 1) > 1)) techniques.add('instancing');
        return { ...prog, declaredSamplers: prog.declaredSamplers ?? [], techniques: [...techniques], files };
      });
      const shaders: DeepWebglShader[] = page.shaders.map((shader) => ({
        id: shader.id,
        type: shader.type,
        bytes: Buffer.byteLength(shader.source, 'utf8'),
        // Shader yatim (tak pernah dilampirkan ke program) tetap ditulis, dengan nama sendiri.
        file: shaderFiles.get(shader.id) ?? `assets/webgl/shaders/gl${index}_shader${shader.id}_${shader.type}.glsl`,
      }));
      const fbos: DeepWebglWritableResult['contexts'][number]['fbos'] = page.fbos.map((fbo) => {
        const snap = { ...fbo };
        const tex = fbo.colorAttachmentTex === null ? undefined : page.textures.find((t) => t.id === fbo.colorAttachmentTex);
        if (tex) adoptDump(snap, `assets/webgl/textures/gl${index}_fbo${fbo.id}_tex${tex.id}_${tex.width}x${tex.height}`);
        // adoptDump menjamin dumpCrop tidak null (dihapus bila bukan potongan).
        return snap as DeepWebglFbo & DumpCarrier;
      });
      const textures: DeepWebglWritableResult['contexts'][number]['textures'] = page.textures.map((tex) => {
        const { colorAttached: _colorAttached, dumpCrop: rawCrop, ...rest } = tex;
        const snap: DeepWebglWritableResult['contexts'][number]['textures'][number] = {
          ...rest,
          kind: tex.colorAttached ? 'render-target' : tex.kind,
        };
        if (rawCrop) snap.dumpCrop = rawCrop;
        if (snap.png) {
          const owner = fbos.find((fbo) => fbo.dumpFile && fbo.colorAttachmentTex === tex.id);
          if (owner?.dumpFile) {
            snap.dumpFile = owner.dumpFile;
            if (owner.dumpSize) snap.dumpSize = [...owner.dumpSize] as [number, number];
            if (owner.dumpCrop) snap.dumpCrop = [...owner.dumpCrop] as [number, number, number, number];
          } else {
            adoptDump(snap as PageDump, `assets/webgl/textures/gl${index}_fbo-none_tex${tex.id}_${tex.width}x${tex.height}`);
          }
        }
        return snap;
      });
      let defaultFramebuffer: DeepWebglWritableResult['contexts'][number]['defaultFramebuffer'];
      if (page.defaultFramebuffer) {
        const snap: PageDump = { ...page.defaultFramebuffer };
        adoptDump(snap, `assets/webgl/textures/gl${index}_fbo-screen_tex-screen_${page.canvas.bufferWidth}x${page.canvas.bufferHeight}`);
        defaultFramebuffer = snap as DeepWebglDefaultFramebuffer & DumpCarrier;
      }
      contexts.push({
        index,
        type: page.type,
        frame: part.frameUrl,
        attributes: page.attributes && typeof page.attributes === 'object' ? page.attributes : {},
        canvas: page.canvas,
        totals: page.totals,
        programs,
        shaders,
        textures,
        fbos,
        buffers: Array.isArray(page.buffers) ? page.buffers : [],
        passes: page.passes,
        ...(page.offscreen ? { offscreen: true } : {}),
        ...(page.lost ? { lost: true } : {}),
        extensions: Array.isArray(page.extensions) ? page.extensions.slice(0, 64) : [],
        depthAttachments: typeof page.depthAttachments === 'number' ? page.depthAttachments : 0,
        dom: page.dom ?? null,
        ...(defaultFramebuffer ? { defaultFramebuffer } : {}),
        shaderSources: page.shaders.map((shader) => shader.source),
      });
      recordedPasses += page.passes.length;
      for (const pass of page.passes) framesWithDraws.add(String(pass.frame));
    }
  }
  const result: DeepWebglWritableResult = {
    version: 1,
    url: meta.url,
    capturedAt: new Date().toISOString(),
    frameWindow: { ...meta.frameWindow, recordedPasses, framesWithDraws: framesWithDraws.size },
    contexts,
    pipeline: { paradigm: 'none', reasons: [], renderTargets: [], techniques: [], maxDrawCount: 0, instanced: false },
  };
  result.pipeline = classifyPipeline(result);
  return result;
}

/**
 * Menulis `webgl-deep.json`, shader ke `assets/webgl/shaders/`, dump PNG ke
 * `assets/webgl/textures/`, dan `WEBGL-DEEP.md`. Path di JSON relatif terhadap
 * `outDir` dengan pemisah POSIX. Mengembalikan hasil bersih tanpa data URL.
 */
export async function writeDeepWebglOutputs(result: DeepWebglWritableResult, outDir: string): Promise<DeepWebglResult> {
  const resolve = (relative: string): string => path.join(outDir, ...relative.split('/'));
  const written = new Set<string>();
  const writeDump = async (record: PageDump & { dumpFile?: string }): Promise<void> => {
    if (!record.png || !record.dumpFile || written.has(record.dumpFile)) return;
    written.add(record.dumpFile);
    const buffer = decodePngDataUrl(record.png);
    if (!buffer) {
      // PNG tak valid: jangan tinggalkan statistik yatim tanpa berkas.
      delete record.dumpFile;
      if ('dumpStats' in record) delete record.dumpStats;
      if ('dumpSize' in record) delete record.dumpSize;
      if ('dumpCrop' in record) delete record.dumpCrop;
      return;
    }
    await fs.outputFile(resolve(record.dumpFile), buffer);
  };
  for (const ctx of result.contexts) {
    await Promise.all(ctx.shaders.map((shader) => (shader.file ? fs.outputFile(resolve(shader.file), ctx.shaderSources[shader.id] ?? '') : undefined)));
    for (const tex of ctx.textures) await writeDump(tex);
    for (const fbo of ctx.fbos) await writeDump(fbo);
    const defaultFramebuffer = ctx.defaultFramebuffer;
    if (defaultFramebuffer) await writeDump(defaultFramebuffer);
  }
  const clean = structuredClone(result);
  for (const ctx of clean.contexts) {
    delete (ctx as Partial<DeepWebglWritableContext>).shaderSources;
    for (const tex of ctx.textures) stripDumpCarrier(tex);
    for (const fbo of ctx.fbos) stripDumpCarrier(fbo);
    if (ctx.defaultFramebuffer) stripDumpCarrier(ctx.defaultFramebuffer);
    for (const tex of ctx.textures) if (!tex.dumpFile) delete tex.dumpFile;
    for (const fbo of ctx.fbos) if (!fbo.dumpFile) delete fbo.dumpFile;
    if (ctx.defaultFramebuffer && !ctx.defaultFramebuffer.dumpFile) delete ctx.defaultFramebuffer.dumpFile;
  }
  // outputJson: outDir belum tentu ada bila kanal dipakai di luar runProbe (tertangkap uji: halaman tanpa WebGL).
  await fs.outputJson(path.join(outDir, DEEP_WEBGL_RESULT_FILE), clean, { spaces: 2 });
  await fs.outputFile(path.join(outDir, DEEP_WEBGL_REPORT_FILE), renderDeepWebglMarkdown(clean));
  return clean as unknown as DeepWebglResult;
}

/** Ringkasan untuk `ProbeOutput.webglDeep` (level atas, BUKAN `metadata` → tidak masuk prompt LLM). */
export function summarizeDeepWebgl(result: DeepWebglResult): { paradigm: string; contexts: number; programs: number; maxDrawCount: number; report: string } {
  return {
    paradigm: result.pipeline.paradigm,
    contexts: result.contexts.length,
    programs: result.contexts.reduce((n, ctx) => n + ctx.programs.length, 0),
    maxDrawCount: result.pipeline.maxDrawCount,
    report: DEEP_WEBGL_REPORT_FILE,
  };
}

/** Sisipkan `deep` ke `webgl-intelligence.json` yang sudah ada; tidak membuat berkas baru. */
export async function mergeDeepIntoWebglIntelligence(outDir: string, result: DeepWebglResult): Promise<boolean> {
  const file = path.join(outDir, 'webgl-intelligence.json');
  const existing = await fs.readJson(file).catch(() => null);
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false;
  await fs.writeJson(file, {
    ...(existing as Record<string, unknown>),
    deep: { paradigm: result.pipeline.paradigm, report: DEEP_WEBGL_REPORT_FILE },
  }, { spaces: 2 });
  return true;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * Driver tangkapan
 * ═══════════════════════════════════════════════════════════════════════════ */

export interface DeepWebglCaptureArgs {
  context: BrowserContext;
  url: string;
  outDir: string;
  viewport: { width: number; height: number };
  maxPasses?: number;
  timeoutMs?: number;
  settleMs?: number;
  /** Diagnostik/uji: pakai jendela real-time (tanpa penstep frame sinkron). */
  realtime?: boolean;
  /**
   * Sembunyikan residu overlay consent di halaman tangkapan (tanpa klik — sama
   * dengan perlakuan `hideConsentResidue` pada halaman utama) supaya pointer
   * mencapai kanvas. Default false = halaman dibiarkan apa adanya.
   */
  dismissCookies?: boolean;
}

interface CanvasTarget {
  x: number;
  y: number;
  w: number;
  h: number;
}

async function visibleCanvasRects(page: Page): Promise<CanvasTarget[]> {
  return page
    .evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const out: Array<{ x: number; y: number; w: number; h: number; area: number }> = [];
      for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
        const style = getComputedStyle(canvas);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const r = canvas.getBoundingClientRect();
        const x = Math.max(0, r.left);
        const y = Math.max(0, r.top);
        const w = Math.min(vw, r.right) - x;
        const h = Math.min(vh, r.bottom) - y;
        if (w >= 8 && h >= 8) out.push({ x, y, w, h, area: w * h });
      }
      return out.sort((a, b) => b.area - a.area);
    })
    .catch(() => [] as CanvasTarget[]);
}

/** Zig-zag deterministik: 4 baris per kanvas terlihat (arah berselang-seling), `steps` langkah per baris. */
async function zigzagPointerExcitation(page: Page, targets: CanvasTarget[], viewport: { width: number; height: number }): Promise<void> {
  const list = targets.length > 0
    ? targets.slice(0, 4)
    : [{ x: viewport.width * 0.1, y: viewport.height * 0.1, w: viewport.width * 0.8, h: viewport.height * 0.8 }];
  const rows = 4;
  for (const target of list) {
    const inset = Math.min(2, target.w / 2, target.h / 2);
    for (let row = 0; row < rows; row += 1) {
      const yy = target.y + (target.h * (row + 0.5)) / rows;
      const left = target.x + inset;
      const right = target.x + target.w - inset;
      const forward = row % 2 === 0;
      await page.mouse.move(forward ? left : right, yy, { steps: 1 }).catch(() => undefined);
      await page.mouse.move(forward ? right : left, yy, { steps: 8 }).catch(() => undefined);
    }
  }
}

/** Dua titik di dalam jendela tangkapan agar renderer berbasis event ikut menggambar. */
function windowSweep(targets: CanvasTarget[], viewport: { width: number; height: number }): () => { x: number; y: number } | null {
  const target = targets[0] ?? { x: viewport.width * 0.2, y: viewport.height * 0.2, w: viewport.width * 0.6, h: viewport.height * 0.6 };
  const points = [
    { x: target.x + target.w * 0.5, y: target.y + target.h * 0.3 },
    { x: target.x + target.w * 0.68, y: target.y + target.h * 0.62 },
  ];
  let next = 0;
  return () => points[next++] ?? null;
}

/**
 * Kanal deep WebGL. Tidak pernah melempar ke pemanggil: gagal → `null` + satu
 * baris di stderr. Halaman sendiri ditutup selalu.
 */
export async function captureDeepWebgl(args: DeepWebglCaptureArgs): Promise<DeepWebglResult | null> {
  let page: Page | null = null;
  let budget: NodeJS.Timeout | null = null;
  try {
    const maxPasses = args.maxPasses && args.maxPasses > 0 ? Math.floor(args.maxPasses) : DEEP_WEBGL_MAX_PASSES;
    page = await args.context.newPage();
    // Anggaran: halaman macet (evaluate tak kembali) → tutup halaman; semua
    // evaluate yang tertunda menolak → cabang catch → null. Probe tetap jalan.
    budget = setTimeout(() => void page?.close().catch(() => undefined), DEEP_WEBGL_BUDGET_MS);
    await page.addInitScript({ content: DEEP_WEBGL_PATCH_SCRIPT });
    const navigation = await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: args.timeoutMs ?? 45000 });
    const failure = describeHttpFailure(navigation?.status());
    if (failure) {
      process.stderr.write(`[probe] deep-webgl: ${args.url} answered ${failure} — capture skipped\n`);
      return null;
    }
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
    await page.waitForTimeout(args.settleMs ?? DEEP_WEBGL_SETTLE_MS);
    // Overlay consent bisa menelan pointermove yang ditujukan ke kanvas.
    if (args.dismissCookies) await hideConsentResidue(page).catch(() => 0);

    const targets = await visibleCanvasRects(page);
    await zigzagPointerExcitation(page, targets, args.viewport);

    // Intersepsi rAF: rantai situs yang terjadwal native pindah ke antrean hook
    // setelah ≤ 2 frame nyata. Gagal (rAF tak menyala) → jendela real-time.
    let armed = false;
    if (!args.realtime) {
      for (const frame of page.frames()) {
        const status = await frame
          .evaluate(() => (globalThis as unknown as { __probeDeepWebgl?: DeepWebglPageApi }).__probeDeepWebgl?.arm(600))
          .catch(() => undefined);
        if (frame === page.mainFrame() && status && typeof status === 'object' && status.armed === true) armed = true;
      }
    }
    // `pumpFrames` scheduler determinisme hanya menggerakkan interval timer dan
    // rAF yang diminta di dalam mode pompa (terukur) — dipakai untuk timer, bukan frame.
    const scheduler = await page
      .evaluate(() => {
        const det = (globalThis as unknown as { __det?: Partial<DeterminismPageApi> }).__det;
        return !!det && typeof det.pump === 'function' && typeof det.freeze === 'function';
      })
      .catch(() => false);
    const startOptions = { maxPasses, ticker: !armed };
    for (const frame of page.frames()) {
      await frame
        .evaluate((options) => {
          const api = (globalThis as unknown as { __probeDeepWebgl?: DeepWebglPageApi }).__probeDeepWebgl;
          if (api) api.startCapture(options);
        }, startOptions)
        .catch(() => undefined);
    }

    let framesAdvanced: number | null = null;
    const sweep = windowSweep(targets, args.viewport);
    const sweepPoint = async (): Promise<void> => {
      const point = sweep();
      if (point) await page?.mouse.move(point.x, point.y, { steps: 4 }).catch(() => undefined);
    };
    if (armed) {
      for (let k = 0; k < DEEP_WEBGL_FRAMES; k += 1) {
        if (k === 2 || k === 5) await sweepPoint();
        for (const frame of page.frames()) {
          if (scheduler) {
            if (frame === page.mainFrame()) await pumpFrames(page, 1);
            else {
              await frame
                .evaluate(() => {
                  const det = (globalThis as unknown as { __det?: Partial<DeterminismPageApi> }).__det;
                  if (det && typeof det.pump === 'function') det.pump(1);
                })
                .catch(() => undefined);
            }
          }
          await frame
            .evaluate(() => (globalThis as unknown as { __probeDeepWebgl?: DeepWebglPageApi }).__probeDeepWebgl?.runFrames(1))
            .catch(() => undefined);
        }
      }
      framesAdvanced = DEEP_WEBGL_FRAMES;
    } else {
      const slice = Math.round(DEEP_WEBGL_REALTIME_MS * 0.3);
      await page.waitForTimeout(slice);
      await sweepPoint();
      await page.waitForTimeout(slice);
      await sweepPoint();
      await page.waitForTimeout(Math.max(0, DEEP_WEBGL_REALTIME_MS - 2 * slice));
    }
    // Bekukan (timer/animasi CSS) supaya tak ada yang menyelinap masuk sebelum dump akhir-frame.
    if (scheduler) {
      for (const frame of page.frames()) {
        await frame
          .evaluate(() => {
            const det = (globalThis as unknown as { __det?: Partial<DeterminismPageApi> }).__det;
            if (det && typeof det.freeze === 'function') det.freeze();
          })
          .catch(() => undefined);
      }
    }

    const parts: HarvestPart[] = [];
    for (const frame of page.frames()) {
      const raw = await frame
        .evaluate(() => {
          const api = (globalThis as unknown as { __probeDeepWebgl?: DeepWebglPageApi }).__probeDeepWebgl;
          return api ? api.finishCapture() : null;
        })
        .catch(() => null);
      if (isPageResult(raw)) parts.push({ frameUrl: frame.url().slice(0, 200), raw });
    }
    const result = finalizeDeepWebgl(parts, {
      url: args.url,
      frameWindow: {
        requestedPasses: maxPasses,
        recordedPasses: 0,
        framesAdvanced,
        mode: armed ? 'synthetic-pump' : 'real-time',
        framesWithDraws: 0,
      },
    });
    return await writeDeepWebglOutputs(result, args.outDir);
  } catch (error) {
    const message = error instanceof Error ? (error.message ?? String(error)).split('\n')[0] ?? String(error) : String(error);
    process.stderr.write(`[probe] deep-webgl: capture failed (${message})\n`);
    return null;
  } finally {
    if (budget) clearTimeout(budget);
    await page?.close().catch(() => undefined);
  }
}
