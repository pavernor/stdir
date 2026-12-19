/**
 * STAGE129 — kanal "deep WebGL" opsional (`--deep-webgl`).
 *
 * Bagian 1: fungsi murni — GLSL efektif (komentar + `#ifdef`), klasifikasi teknik
 * (ES 1.00 & 3.00), deteksi ping-pong, paradigma pipeline, graf Mermaid.
 * Bagian 2: fixture Chromium mandiri (HTML inline, shader GLSL ES 3.00 buatan
 * sendiri — tanpa aset pihak ketiga): WebGL2 + render target (framebufferTexture2D)
 * + tekstur data (texImage2D Uint8Array) + blit dua sampler, digerakkan rAF dan
 * uniform pointer. Ditutup integrasi `runProbe` dengan flag hidup/mati.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { chromium } from 'playwright';
import {
  DEEP_WEBGL_FRAMES,
  DEEP_WEBGL_PATCH_SCRIPT,
  DEEP_WEBGL_REPORT_FILE,
  DEEP_WEBGL_RESULT_FILE,
  DEEP_WEBGL_TECHNIQUE_RULES,
  captureDeepWebgl,
  classifyPipeline,
  classifyProgramTechniques,
  collectGlslUniforms,
  detectPingPong,
  effectiveGlsl,
  mergeDeepIntoWebglIntelligence,
  renderMermaidGraph,
  splitIdentifier,
  summarizeDeepWebgl,
  type DeepWebglContext,
  type DeepWebglPass,
} from './webgl-deep.js';
import { createConfig, runProbe } from './extractor.js';
import { PROBE_INIT_SCRIPT } from './init-script.js';

let passed = 0;
function pass(name: string): void {
  passed += 1;
  console.log(`  ok  ${name}`);
}
function check(name: string, body: () => void): void {
  body();
  pass(name);
}

console.log('STAGE129 — deep WebGL channel: pure functions + self-authored Chromium fixture');

// ── Bangun data sintetis ────────────────────────────────────────────────────
function makePass(partial: Partial<DeepWebglPass> = {}): DeepWebglPass {
  return {
    i: 0,
    frame: 0,
    fn: 'drawArrays',
    mode: 'TRIANGLES',
    count: 3,
    instances: null,
    prog: 0,
    outFbo: null,
    outTex: null,
    outWidth: 640,
    outHeight: 480,
    viewport: [0, 0, 640, 480],
    inputs: [],
    ...partial,
  };
}

function makeContext(partial: Partial<DeepWebglContext> = {}): DeepWebglContext {
  const passes = partial.passes ?? [];
  return {
    index: 0,
    type: 'webgl2',
    attributes: {},
    canvas: { width: 640, height: 480, bufferWidth: 640, bufferHeight: 480 },
    totals: {
      draws: passes.length,
      triangles: passes.length,
      lines: 0,
      points: 0,
      instancedDraws: 0,
      maxCount: passes.reduce((m, p) => Math.max(m, p.count), 0),
      maxInstances: 1,
    },
    programs: [],
    shaders: [],
    textures: [],
    fbos: [],
    buffers: [],
    passes,
    ...partial,
  };
}

// ── Part 1: fungsi murni ────────────────────────────────────────────────────
{
  // Skrip in-page: sintaks valid, IIFE, penjaga idempoten, tanpa backtick/`${}` di dalam.
  check('init script: parses as a function, is an IIFE with an idempotence guard', () => {
    assert.doesNotThrow(() => new Function(DEEP_WEBGL_PATCH_SCRIPT));
    assert.match(DEEP_WEBGL_PATCH_SCRIPT.trim(), /^\(\(\) => \{\s*if \(globalThis\.__probeDeepWebgl\) return;/);
    assert.ok(DEEP_WEBGL_PATCH_SCRIPT.trimEnd().endsWith('})();'), 'IIFE ditutup');
    assert.ok(DEEP_WEBGL_PATCH_SCRIPT.includes('globalThis.__probeDeepWebgl = {'), 'API dipasang');
    for (const name of ['startCapture', 'finishCapture', 'arm', 'runFrames']) assert.ok(DEEP_WEBGL_PATCH_SCRIPT.includes(`${name}:`), `API ${name}`);
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'shaderSource', 'linkProgram', 'texImage2D', 'texSubImage2D', 'texStorage2D', 'compressedTexImage2D', 'framebufferTexture2D', 'getUniformLocation', 'uniform1i']) {
      assert.ok(DEEP_WEBGL_PATCH_SCRIPT.includes(`'${name}'`), `hook ${name}`);
    }
    // Transparansi: setiap metode dibungkus memakai Reflect.apply pada fungsi asli tepat satu kali.
    assert.ok(DEEP_WEBGL_PATCH_SCRIPT.includes('const ret = Reflect.apply(orig, this, args);'));
    assert.ok(DEEP_WEBGL_PATCH_SCRIPT.includes("installHooks(globalThis.WebGL2RenderingContext && WebGL2RenderingContext.prototype"));
    assert.ok(DEEP_WEBGL_PATCH_SCRIPT.includes('OffscreenCanvas.prototype'));
  });

  check('splitIdentifier: camelCase / snake_case / digit boundaries', () => {
    assert.deepEqual(splitIdentifier('uNormalMap'), ['u', 'normal', 'map']);
    assert.deepEqual(splitIdentifier('getIBLRadiance'), ['get', 'ibl', 'radiance']);
    assert.deepEqual(splitIdentifier('sampler2D'), ['sampler', '2', 'd']);
    assert.deepEqual(splitIdentifier('u_curl_noise'), ['u', 'curl', 'noise']);
    assert.deepEqual(splitIdentifier('SDF'), ['sdf']);
  });

  check('effectiveGlsl: komentar dibuang; blok #ifdef tanpa #define dianggap mati; #else/#endif', () => {
    const glsl = [
      'precision highp float;',
      '// bloom hanya di komentar',
      '/* gaussian blur di blok komentar */',
      'uniform float uTime;',
      '#define USE_FOG',
      '#ifdef USE_FOG',
      'float fogFactor(float d) { return d; } // aktif',
      '#else',
      'float deadFog(float d) { return d; }',
      '#endif',
      '#ifdef DITHERING',
      'vec3 dithering(vec3 c) { return c; }',
      '#endif',
      '#ifndef USE_FOG',
      'float neverUsed() { return 0.0; }',
      '#endif',
    ].join('\n');
    const effective = effectiveGlsl(glsl);
    assert.ok(!effective.includes('bloom') && !effective.includes('gaussian'), 'komentar tidak dihitung');
    assert.ok(effective.includes('fogFactor') && !effective.includes('deadFog'), '#else yang mati dibuang');
    assert.ok(!effective.includes('dithering(vec3'), '#ifdef tanpa #define dibuang');
    assert.ok(!effective.includes('neverUsed'), '#ifndef dengan makro terdefinisi dibuang');
    assert.ok(effectiveGlsl('#define DITHERING\n#ifdef DITHERING\nvec3 dithering(vec3 c) { return c; }\n#endif').includes('dithering(vec3'), '#define mengaktifkan blok');
  });

  check('effectiveGlsl: ekspresi #if (defined, aritmetika, relasi, &&/||/!, nested)', () => {
    const wrap = (expression: string): string => effectiveGlsl(`#define A\n#if ${expression}\nACTIVE\n#endif`);
    assert.ok(wrap('defined(A)').includes('ACTIVE'));
    assert.ok(!wrap('defined(B)').includes('ACTIVE'));
    assert.ok(wrap('defined(A) && defined(B) || 1').includes('ACTIVE'));
    assert.ok(!wrap('defined(A) && defined(B)').includes('ACTIVE'));
    assert.ok(wrap('!defined(B)').includes('ACTIVE'));
    assert.ok(wrap('1 + 1 == 2').includes('ACTIVE'));
    assert.ok(!wrap('2 * 3 > 7').includes('ACTIVE'));
    assert.ok(wrap('0x10 == 16').includes('ACTIVE'));
    assert.ok(wrap('ekspresi aneh ??').includes('ACTIVE'), 'ekspresi tak terurai → dianggap aktif (longgar)');
    const nested = effectiveGlsl('#define OUTER\n#ifdef OUTER\n#ifdef INNER\nA\n#else\nB\n#endif\n#ifdef OUTER\nC\n#endif\n#endif\nD');
    assert.ok(nested.includes('B') && nested.includes('C') && nested.includes('D') && !nested.includes('\nA\n'), 'nested #ifdef/#else');
    // Guard three.js: chunk dithering hanya aktif bila DITHERING didefinisikan sumber itu sendiri.
    const threeLike = '#define STANDARD\n#ifdef DITHERING\ngl_FragColor.rgb = dithering( gl_FragColor.rgb );\n#endif\n#if defined( TONE_MAPPING )\nx = toneMapping(x);\n#endif';
    assert.ok(!effectiveGlsl(threeLike).includes('dithering(') && !effectiveGlsl(threeLike).includes('toneMapping('));
  });

  check('collectGlslUniforms: daftar deklarator koma, larik, dan presisi', () => {
    const uniforms = collectGlslUniforms('#version 300 es\nuniform highp sampler2D uTex, uTex2[4];\nuniform lowp float uFade;\nuniform mat4 uModel; // x\nvoid main(){}');
    assert.deepEqual(uniforms, [
      { name: 'uTex', type: 'sampler2D' },
      { name: 'uTex2', type: 'sampler2D' },
      { name: 'uFade', type: 'float' },
      { name: 'uModel', type: 'mat4' },
    ]);
  });

  const techniqueCases: Array<[string, string, string[]]> = [
    ['GLSL ES 1.00: bayer/dither → ordered-dither',
      'precision mediump float; uniform vec2 uResolution;\nfloat bayer2(vec2 a){ a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }\nvoid main(){ gl_FragColor = vec4(bayer2(gl_FragCoord.xy)); }',
      ['ordered-dither']],
    ['GLSL ES 3.00: fbm/noise → fbm-noise',
      '#version 300 es\nprecision highp float; out vec4 o; uniform sampler2D uNoise;\nfloat fbm(vec2 p){ return texture(uNoise, p).r; }\nvoid main(){ o = vec4(fbm(vec2(0.5))); }',
      ['fbm-noise']],
    ['fluid: advect + velocity + pressure → fluid-sim',
      'uniform sampler2D uVelocity; uniform sampler2D uPressure; uniform float uDissipation;\nvoid main(){ vec2 v = texture2D(uVelocity, vec2(0.0)).xy; gl_FragColor = texture2D(uPressure, v) * uDissipation; }',
      ['fluid-sim']],
    ['velocity sendiri (motion blur) BUKAN fluid-sim',
      'uniform sampler2D uVelocity; void main(){ gl_FragColor = texture2D(uVelocity, vec2(0.0)); }',
      []],
    ['fresnel + rim → fresnel-rim; "primitive" tidak memicu',
      'varying vec3 vNormal; uniform vec3 uRimColor;\nvoid main(){ float fresnel = pow(1.0 - abs(vNormal.z), 3.0); vec3 primitive = vec3(fresnel) * uRimColor; gl_FragColor = vec4(primitive, 1.0); }',
      ['fresnel-rim']],
    ['pbr metallic-roughness → pbr-metallic-roughness',
      'uniform float roughness; uniform float metalness; uniform sampler2D normalMap;\nvoid main(){ float a = roughness * metalness; gl_FragColor = vec4(a); }',
      ['pbr-metallic-roughness', 'normal-mapping']],
    ['vNormalMapUv + normalMatrix sendiri BUKAN normal-mapping',
      'in vec2 vNormalMapUv; uniform mat3 normalMatrix; uniform sampler2D map;\nvoid main(){ vec3 n = normalMatrix * vec3(0.0, 0.0, 1.0); gl_FragColor = vec4(n, vNormalMapUv.x); }',
      []],
    ['samplerCube envMap → environment-ibl; getAmbientLightIrradiance sendiri tidak',
      '#version 300 es\nuniform samplerCube envMap; uniform float uEnvMapIntensity;\nout vec4 o;\nvec3 getAmbientLightIrradiance(vec3 c){ return c; }\nvoid main(){ o = vec4(texture(envMap, vec3(0.0)).rgb * uEnvMapIntensity * getAmbientLightIrradiance(vec3(1.0)), 1.0); }',
      ['environment-ibl']],
    ['bloom + gaussian blur → blur-bloom',
      'uniform sampler2D tDiffuse; varying vec2 vUv;\nvoid main(){ vec3 c = vec3(0.0); c += texture2D(tDiffuse, vUv + vec2(0.01, 0.0)).rgb * 0.5; gl_FragColor = vec4(c); float bloomStrength = 1.0; }',
      ['blur-bloom']],
    ['GLSL ES 3.00 gl_InstanceID → instancing',
      '#version 300 es\nin vec2 p; out vec2 v; void main(){ vec2 off = vec2(float(gl_InstanceID) * 0.1, 0.0); v = p; gl_Position = vec4(p + off, 0.0, 1.0); }',
      ['instancing']],
    ['WebGL1 instanceMatrix (three.js InstancedMesh) → instancing',
      'attribute vec3 position; attribute mat4 instanceMatrix; void main(){ gl_Position = projectionMatrix * instanceMatrix * vec4(position, 1.0); }',
      ['instancing']],
    ['raymarch + sdBox → sdf-raymarch',
      'float sdBox(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.0)); }\nfloat map(vec3 p){ return sdBox(p, vec3(1.0)); }\nvoid main(){ float t = 0.0; for(int i = 0; i < 64; i++){ t += map(vec3(t)); } gl_FragColor = vec4(t); }',
      ['sdf-raymarch']],
    ['halftone/pixelation',
      'uniform float uPixelSize; varying vec2 vUv;\nvoid main(){ vec2 g = floor(vUv / uPixelSize); float halftone = step(0.5, fract(g.x)); gl_FragColor = vec4(halftone); }',
      ['halftone-pixelation']],
    ['komentar // bloom tidak dihitung', 'void main(){ gl_FragColor = vec4(1.0); } // bloom blur', []],
  ];
  for (const [label, glsl, expected] of techniqueCases) {
    check(`classifyProgramTechniques: ${label}`, () => {
      assert.deepEqual(classifyProgramTechniques(glsl), expected);
    });
  }

  check('classifyProgramTechniques: kosong → []; urutan mengikuti tabel aturan; id aturan unik', () => {
    assert.deepEqual(classifyProgramTechniques(''), []);
    const ids = DEEP_WEBGL_TECHNIQUE_RULES.map((rule) => rule.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const required of ['ordered-dither', 'fbm-noise', 'fluid-sim', 'fresnel-rim', 'pbr-metallic-roughness', 'normal-mapping', 'environment-ibl', 'blur-bloom', 'instancing', 'sdf-raymarch', 'halftone-pixelation']) {
      assert.ok(ids.includes(required), `aturan ${required}`);
    }
    const all = classifyProgramTechniques('float bayer(vec2 p){ return 0.0; } float fbm(vec2 p){ return 0.0; } uniform float roughness;');
    assert.deepEqual(all, ['ordered-dither', 'fbm-noise', 'pbr-metallic-roughness']);
  });

  check('detectPingPong: dua tekstur bergantian masukan↔keluaran = ping-pong; rantai satu arah bukan', () => {
    const to = (tex: number): Partial<DeepWebglPass> => ({ outFbo: tex, outTex: tex, outWidth: 256, outHeight: 256 });
    const read = (...tex: number[]): DeepWebglPass['inputs'] => tex.map((t) => ({ uniform: `u${t}`, unit: 0, tex: t, target: 'TEXTURE_2D' }));
    const pingPong = [
      makePass({ ...to(1), inputs: read(2) }),
      makePass({ ...to(2), inputs: read(1) }),
    ];
    assert.deepEqual(detectPingPong(pingPong), [{ width: 256, height: 256, count: 2, pingPong: true }]);
    const chain = [makePass({ ...to(1), inputs: read(0) }), makePass({ ...to(2), inputs: read(1) })];
    assert.deepEqual(detectPingPong(chain), [{ width: 256, height: 256, count: 2, pingPong: false }]);
    // Satu arah saja (satu frame tertangkap) belum cukup bukti mutual.
    assert.equal(detectPingPong([makePass({ ...to(1), inputs: read(2) })])[0]!.pingPong, false);
  });

  check('detectPingPong: draw ke layar diabaikan; kelompok diurutkan luas ↓; tanpa FBO→tex memakai id FBO', () => {
    const small: Partial<DeepWebglPass> = { outFbo: 7, outTex: null, outWidth: 64, outHeight: 64 };
    const big: Partial<DeepWebglPass> = { outFbo: 0, outTex: 3, outWidth: 1024, outHeight: 512 };
    const groups = detectPingPong([makePass(small), makePass(small), makePass(big), makePass()]);
    assert.deepEqual(groups, [
      { width: 1024, height: 512, count: 1, pingPong: false },
      { width: 64, height: 64, count: 1, pingPong: false },
    ]);
    assert.deepEqual(detectPingPong([]), []);
  });

  check('classifyPipeline: quad saja → fullscreen-quad-shader', () => {
    const pipeline = classifyPipeline({ contexts: [makeContext({ passes: [makePass({ count: 3 }), makePass({ count: 6, mode: 'TRIANGLE_STRIP' })] })] });
    assert.equal(pipeline.paradigm, 'fullscreen-quad-shader');
    assert.equal(pipeline.maxDrawCount, 6);
    assert.equal(pipeline.instanced, false);
    assert.ok(pipeline.reasons.some((r) => r.includes('no depth attachment')), pipeline.reasons.join(' | '));
  });

  check('classifyPipeline: >6 vertex / LINES / instancing → geometry-3d', () => {
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ count: 36 })] })] }).paradigm, 'geometry-3d');
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ mode: 'LINES', count: 4 })] })] }).paradigm, 'geometry-3d');
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ instances: 64 })] })] }).paradigm, 'geometry-3d');
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ instances: 64 })] })] }).instanced, true);
  });

  check('classifyPipeline: campuran quad+geometri, atau quad+depth → mixed', () => {
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ count: 3 }), makePass({ count: 3600 })] })] }).paradigm, 'mixed');
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ count: 3 })], depthAttachments: 2 })] }).paradigm, 'mixed');
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [makePass({ mode: 'POINTS', count: 4 })] })] }).paradigm, 'mixed');
  });

  check('classifyPipeline: tanpa konteks / tanpa draw → none; tanpa pass di jendela → totals pasif', () => {
    assert.equal(classifyPipeline({ contexts: [] }).paradigm, 'none');
    assert.equal(classifyPipeline({ contexts: [makeContext()] }).paradigm, 'none');
    const idle = makeContext({
      passes: [],
      totals: { draws: 120, triangles: 120, lines: 0, points: 0, instancedDraws: 0, maxCount: 4, maxInstances: 1 },
    });
    const idlePipeline = classifyPipeline({ contexts: [idle] });
    assert.equal(idlePipeline.paradigm, 'fullscreen-quad-shader');
    assert.ok(idlePipeline.reasons.some((r) => r.includes('passive totals')), idlePipeline.reasons.join(' | '));
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [], totals: { ...idle.totals, maxCount: 9000 } })] }).paradigm, 'geometry-3d');
    assert.equal(classifyPipeline({ contexts: [makeContext({ passes: [], totals: { ...idle.totals, maxCount: 4 }, depthAttachments: 1 })] }).paradigm, 'mixed');
  });

  check('classifyPipeline: teknik = gabungan program; renderTargets dari seluruh pass', () => {
    const ctx = makeContext({
      passes: [makePass({ outFbo: 0, outTex: 1, outWidth: 256, outHeight: 256, inputs: [{ uniform: 'u', unit: 0, tex: 2, target: 'TEXTURE_2D' }] }), makePass({ outFbo: 1, outTex: 2, outWidth: 256, outHeight: 256, inputs: [{ uniform: 'u', unit: 0, tex: 1, target: 'TEXTURE_2D' }] })],
      programs: [{ id: 0, vertexShaderId: null, fragmentShaderId: null, techniques: ['fluid-sim'], samplers: [], declaredSamplers: [], uniforms: [], draws: 2, files: { vertex: '', fragment: '' } }],
    });
    const pipeline = classifyPipeline({ contexts: [ctx, makeContext({ passes: [makePass({ count: 30 })], programs: [{ ...ctx.programs[0]!, techniques: ['sdf-raymarch'] }] })] });
    assert.deepEqual(pipeline.techniques, ['fluid-sim', 'sdf-raymarch']);
    assert.deepEqual(pipeline.renderTargets, [{ width: 256, height: 256, count: 2, pingPong: true }]);
    assert.equal(pipeline.paradigm, 'mixed');
  });

  check('renderMermaidGraph: flowchart satu frame representatif; edge berlabel sampler; simpul layar', () => {
    const texture = (id: number, kind: string): DeepWebglContext['textures'][number] => ({ id, target: 'TEXTURE_2D', width: id === 1 ? 128 : 8, height: id === 1 ? 96 : 8, levels: 1, internalFormat: id === 1 ? 'RGBA8' : 'RGBA', format: 'RGBA', type: 'UNSIGNED_BYTE', kind, initialized: 'none', attachedTo: id === 1 ? [0] : [], uploads: 1 });
    const program = (id: number, techniques: string[]): DeepWebglContext['programs'][number] => ({ id, vertexShaderId: null, fragmentShaderId: null, techniques, samplers: [], declaredSamplers: [], uniforms: [], draws: 1, files: { vertex: '', fragment: '' } });
    const ctx = makeContext({
      textures: [texture(0, 'data'), texture(1, 'render-target')],
      programs: [program(0, ['fluid-sim']), program(1, [])],
      passes: [
        makePass({ i: 0, frame: 0, prog: 0, outFbo: 0, outTex: 1, outWidth: 128, outHeight: 96, inputs: [{ uniform: 'uData', unit: 0, tex: 0, target: 'TEXTURE_2D' }] }),
        makePass({ i: 1, frame: 0, prog: 1, inputs: [{ uniform: 'uScene', unit: 0, tex: 1, target: 'TEXTURE_2D' }] }),
        makePass({ i: 2, frame: 1, prog: 0, outFbo: 0, outTex: 1, outWidth: 128, outHeight: 96, inputs: [{ uniform: 'uData', unit: 0, tex: 0, target: 'TEXTURE_2D' }] }),
        makePass({ i: 3, frame: 1, prog: 1, inputs: [{ uniform: 'uScene', unit: 0, tex: 1, target: 'TEXTURE_2D' }] }),
      ],
    });
    const graph = renderMermaidGraph({ contexts: [ctx] });
    const lines = graph.split('\n');
    assert.equal(lines[0], 'flowchart LR');
    assert.ok(graph.includes('g0_P2["#2 fluid-sim (TRIANGLES 3)"]'), 'pass frame terakhir (seri → terakhir) memakai teknik program');
    assert.ok(graph.includes('g0_T0["T0 8x8 RGBA"]') && graph.includes('g0_T0 -->|"uData"| g0_P2'), 'edge tekstur → pass berlabel uniform');
    assert.ok(graph.includes('g0_P2 -->|"FBO 0"| g0_T1') && graph.includes('g0_T1["T1 128x96 RGBA8"]'), 'edge pass → tekstur keluaran berlabel FBO');
    assert.ok(graph.includes('g0_SCREEN["Screen 640x480"]') && graph.includes('g0_P3 --> g0_SCREEN'), 'pass ke framebuffer bawaan → simpul layar');
    assert.ok(!graph.includes('g0_P0') && !graph.includes('g0_P1'), 'hanya satu frame yang digambar');
    assert.equal(renderMermaidGraph({ contexts: [makeContext()] }), '');
  });

  check('renderMermaidGraph: anggaran maxNodes memotong dan melaporkan sisa', () => {
    const passes = Array.from({ length: 60 }, (_, k) => makePass({ i: k, prog: k }));
    const graph = renderMermaidGraph({ contexts: [makeContext({ passes })] }, 20);
    const nodeLines = graph.split('\n').filter((line) => /^\s+g0_/.test(line) && line.includes('['));
    assert.ok(nodeLines.length <= 20, `${nodeLines.length} simpul ≤ 20`);
    assert.ok(graph.includes('more pass(es) not shown'), 'simpul sisa dilaporkan');
  });

  check('summarizeDeepWebgl: ringkasan level atas', () => {
    const ctx = makeContext({ passes: [makePass({ count: 5 })], programs: [{ id: 0, vertexShaderId: null, fragmentShaderId: null, techniques: [], samplers: [], declaredSamplers: [], uniforms: [], draws: 1, files: { vertex: '', fragment: '' } }] });
    const summary = summarizeDeepWebgl({ version: 1, url: 'https://example.test/', capturedAt: '', frameWindow: { requestedPasses: 400, recordedPasses: 1, framesAdvanced: 1, mode: 'synthetic-pump', framesWithDraws: 1 }, contexts: [ctx], pipeline: classifyPipeline({ contexts: [ctx] }) });
    assert.deepEqual(summary, { paradigm: 'fullscreen-quad-shader', contexts: 1, programs: 1, maxDrawCount: 5, report: DEEP_WEBGL_REPORT_FILE });
  });
}

// ── Part 2: fixture Chromium ────────────────────────────────────────────────
// Fixture buatan sendiri (tanpa aset pihak ketiga): canvas WebGL2; program A
// menggambar segitiga ke render target 128×96 (framebufferTexture2D) sambil
// menyampling tekstur data 8×8 (texImage2D + Uint8Array); program B blit ke layar
// membaca dua sampler; rAF loop + uniform pointer dari pointermove.
const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>ST-DIR deep WebGL fixture</title>
<style>
  html, body { margin: 0; background: #101418; }
  #stage { position: relative; width: 320px; height: 240px; }
  canvas { display: block; width: 320px; height: 240px; }
</style>
</head>
<body>
<div id="stage"><canvas id="gl" width="256" height="192"></canvas></div>
<script>
(() => {
  const canvas = document.getElementById('gl');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) { document.body.dataset.noWebgl = '1'; return; }
  const VS_SCENE = '#version 300 es\\nin vec2 aPos;\\nin vec2 aUv;\\nout vec2 vUv;\\nuniform vec2 uPointer;\\nvoid main() { vUv = aUv; gl_Position = vec4(aPos + uPointer * 0.25, 0.0, 1.0); }';
  const FS_SCENE = '#version 300 es\\nprecision highp float;\\nin vec2 vUv;\\nout vec4 outColor;\\nuniform sampler2D uData;\\nvoid main() { outColor = texture(uData, vUv) * vec4(1.0, vUv.y, 0.5, 1.0); }';
  const VS_BLIT = '#version 300 es\\nin vec2 aPos;\\nout vec2 vUv;\\nvoid main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';
  const FS_BLIT = '#version 300 es\\nprecision highp float;\\nin vec2 vUv;\\nout vec4 outColor;\\nuniform sampler2D uScene;\\nuniform sampler2D uData;\\nuniform float uFade;\\nvoid main() { vec3 scene = texture(uScene, vUv).rgb; vec3 data = texture(uData, vUv * 3.0).rgb; outColor = vec4(mix(scene, data, 0.25) * uFade, 1.0); }';
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const link = (vertexSource, fragmentSource) => {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    return program;
  };
  const sceneProgram = link(VS_SCENE, FS_SCENE);
  const blitProgram = link(VS_BLIT, FS_BLIT);
  const sceneDataLoc = gl.getUniformLocation(sceneProgram, 'uData');
  const scenePointerLoc = gl.getUniformLocation(sceneProgram, 'uPointer');
  const blitSceneLoc = gl.getUniformLocation(blitProgram, 'uScene');
  const blitDataLoc = gl.getUniformLocation(blitProgram, 'uData');
  const blitFadeLoc = gl.getUniformLocation(blitProgram, 'uFade');

  const quad = (program, positions, uvs) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const pos = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    if (uvs) {
      const uv = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uv);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uvs), gl.STATIC_DRAW);
      const aUv = gl.getAttribLocation(program, 'aUv');
      gl.enableVertexAttribArray(aUv);
      gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(null);
    return vao;
  };
  const sceneVao = quad(sceneProgram, [-0.8, -0.8, 0.8, -0.8, 0.0, 0.8], [0, 0, 1, 0, 0.5, 1]);
  const blitVao = quad(blitProgram, [-1, -1, 3, -1, -1, 3]);

  const pixels = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const i = (y * 8 + x) * 4;
      pixels[i] = x * 32;
      pixels[i + 1] = y * 32;
      pixels[i + 2] = ((x + y) % 2) * 255;
      pixels[i + 3] = 255;
    }
  }
  const dataTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, dataTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const rtTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, rtTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 128, 96, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rtTexture, 0);

  const pointer = { x: 0, y: 0 };
  window.addEventListener('pointermove', (event) => {
    const r = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = 1 - ((event.clientY - r.top) / r.height) * 2;
  });
  let frames = 0;
  // ?static : loop berhenti setelah 30 frame — dipakai kaki integrasi runProbe agar
  // settle kanvas probe cepat; jendela tangkapan lalu tanpa draw → klasifikasi totals pasif.
  const maxFrames = new URLSearchParams(location.search).has('static') ? 30 : 0;
  function frame() {
    frames += 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, 128, 96);
    gl.clearColor(0.02, 0.03, 0.05, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(sceneProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, dataTexture);
    // uData sengaja TANPA uniform1i: unit default = urutan deklarasi (0) → input pass ditandai inferred.
    gl.uniform2f(scenePointerLoc, pointer.x, pointer.y);
    gl.bindVertexArray(sceneVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(blitProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rtTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, dataTexture);
    gl.uniform1i(blitSceneLoc, 0);
    gl.uniform1i(blitDataLoc, 1);
    gl.uniform1f(blitFadeLoc, 0.8 + 0.2 * Math.sin(frames * 0.1));
    gl.bindVertexArray(blitVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (maxFrames && frames >= maxFrames) return;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
</script>
</body>
</html>`;

const BLANK_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>tanpa WebGL</title></head>
<body style="margin:0;background:#f4f1ec"><h1 style="font:32px sans-serif;padding:24px">Tanpa WebGL</h1></body></html>`;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VIEWPORT = { width: 640, height: 480 };

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  if (pathname === '/fixture') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_HTML);
  } else if (pathname === '/blank') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(BLANK_HTML);
  } else {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const addr = server.address();
assert.ok(addr && typeof addr === 'object');
const baseUrl = `http://127.0.0.1:${addr.port}`;
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-webgl-deep-'));

const browser = await chromium.launch({ headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist'] });
try {
  const probeContext = await browser.newContext();
  const glAvailable = await probeContext
    .newPage()
    .then((page) => page.evaluate(() => typeof WebGL2RenderingContext === 'function' && !!document.createElement('canvas').getContext('webgl2')))
    .catch(() => false);
  await probeContext.close();

  if (!glAvailable) {
    console.log('  (WebGL2 tidak tersedia di lingkungan ini — fixture Chromium deep WebGL dilewati)');
  } else {
    // 1) Jalur produksi: init script konteks (scheduler determinisme probe) + hook level-halaman.
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      context.setDefaultTimeout(15000);
      await context.addInitScript({ content: PROBE_INIT_SCRIPT });
      const outDir = path.join(tmpRoot, 'capture-pump');
      const result = await captureDeepWebgl({ context, url: `${baseUrl}/fixture`, outDir, viewport: VIEWPORT });
      assert.ok(result, 'captureDeepWebgl mengembalikan hasil');
      assert.equal(result.version, 1);
      assert.equal(result.url, `${baseUrl}/fixture`);
      assert.deepEqual(result.frameWindow, {
        requestedPasses: 400,
        recordedPasses: DEEP_WEBGL_FRAMES * 2,
        framesAdvanced: DEEP_WEBGL_FRAMES,
        mode: 'synthetic-pump',
        framesWithDraws: DEEP_WEBGL_FRAMES,
      });
      assert.equal(context.pages().length, 0, 'halaman tangkapan ditutup');

      assert.equal(result.contexts.length, 1, 'tepat 1 konteks');
      const ctx = result.contexts[0]!;
      assert.equal(ctx.type, 'webgl2');
      assert.equal(ctx.index, 0);
      assert.equal(ctx.frame, `${baseUrl}/fixture`);
      assert.deepEqual(ctx.canvas, { width: 320, height: 240, bufferWidth: 256, bufferHeight: 192 });
      assert.equal(ctx.attributes.preserveDrawingBuffer, true, 'init script probe memaksa preserveDrawingBuffer pada halaman tangkapan');

      // Program + GLSL penuh
      assert.equal(ctx.programs.length, 2, '2 program');
      assert.equal(ctx.shaders.length, 4, '4 shader');
      for (const program of ctx.programs) {
        assert.ok(program.vertexShaderId !== null && program.fragmentShaderId !== null, 'tautan program↔shader');
        for (const kind of ['vertex', 'fragment'] as const) {
          assert.match(program.files[kind], new RegExp(`^assets/webgl/shaders/gl0_prog${program.id}_${kind}\\.glsl$`), 'path POSIX relatif outDir');
          const file = path.join(outDir, ...program.files[kind].split('/'));
          assert.ok(await fs.pathExists(file), `${program.files[kind]} tertulis`);
          const source = await fs.readFile(file, 'utf8');
          assert.ok(source.startsWith('#version 300 es') && source.length > 60, 'GLSL ES 3.00 lengkap');
        }
      }
      for (const shader of ctx.shaders) {
        assert.ok(shader.bytes > 60, 'ukuran byte shader');
        assert.ok(ctx.programs.some((program) => program.files[shader.type] === shader.file), 'shader dipetakan ke berkas program');
      }
      assert.deepEqual(ctx.programs[0]!.samplers, [], 'program A tidak pernah memanggil uniform1i → tak ada penugasan teramati');
      assert.deepEqual(ctx.programs[1]!.samplers, [
        { uniform: 'uScene', unit: 0 },
        { uniform: 'uData', unit: 1 },
      ]);
      assert.deepEqual(ctx.programs[0]!.declaredSamplers, [{ name: 'uData', type: 'sampler2D' }]);
      assert.deepEqual(ctx.programs[1]!.uniforms, ['uScene', 'uData', 'uFade']);
      const pointer = ctx.programs[0]!.uniformValues?.uPointer;
      assert.ok(Array.isArray(pointer) && pointer.length === 2, 'uniform pointer terrekam');
      const [px, py] = pointer as number[];
      assert.ok(Math.abs((px ?? 9) - 0.36) < 0.02 && Math.abs((py ?? 9) + 0.24) < 0.02, `eksitasi pointer deterministik mencapai uniform: ${JSON.stringify(pointer)}`);

      // Render target + tekstur data
      const renderTarget = ctx.textures.find((tex) => tex.kind === 'render-target');
      assert.ok(renderTarget, 'tekstur render-target terklasifikasi');
      assert.equal(renderTarget.width, 128);
      assert.equal(renderTarget.height, 96);
      assert.equal(renderTarget.internalFormat, 'RGBA8');
      assert.equal(renderTarget.initialized, 'none');
      assert.deepEqual(renderTarget.attachedTo, [0]);
      const data = ctx.textures.find((tex) => tex.kind === 'data');
      assert.ok(data, 'tekstur data terklasifikasi');
      assert.equal(data.width, 8);
      assert.equal(data.height, 8);
      assert.equal(data.type, 'UNSIGNED_BYTE');
      assert.equal(data.minFilter, 'NEAREST');
      assert.equal(ctx.fbos.length, 1);
      assert.equal(ctx.fbos[0]!.colorAttachmentTex, renderTarget.id);
      assert.deepEqual(ctx.fbos[0]!.attachments, { COLOR_ATTACHMENT0: renderTarget.id });
      assert.deepEqual(
        ctx.buffers.map((buffer) => buffer.bytes),
        [24, 24, 24],
        '3 ARRAY_BUFFER @ 6 float',
      );
      assert.ok(ctx.buffers.every((buffer) => buffer.target === 'ARRAY_BUFFER'));
      assert.deepEqual(result.pipeline.renderTargets, [{ width: 128, height: 96, count: 1, pingPong: false }]);

      // Pass log: 2 draw per frame × N frame, mode/count benar, masukan sampler benar
      assert.equal(ctx.passes.length, DEEP_WEBGL_FRAMES * 2);
      assert.deepEqual(ctx.passes.map((p) => p.frame), Array.from({ length: DEEP_WEBGL_FRAMES }, (_v, k) => [k, k]).flat());
      for (const p of ctx.passes) {
        assert.equal(p.fn, 'drawArrays');
        assert.equal(p.mode, 'TRIANGLES');
        assert.equal(p.count, 3);
        assert.equal(p.instances, null);
      }
      const [p0, p1] = ctx.passes;
      assert.equal(p0!.outFbo, 0);
      assert.equal(p0!.outTex, renderTarget.id);
      assert.deepEqual([p0!.outWidth, p0!.outHeight], [128, 96]);
      assert.deepEqual(p0!.viewport, [0, 0, 128, 96]);
      // Sampler tanpa uniform1i: unit = urutan deklarasi (0), ditandai inferred — bukan fakta terukur.
      assert.deepEqual(p0!.inputs, [{ uniform: 'uData', unit: 0, tex: data.id, target: 'TEXTURE_2D', inferred: true }]);
      assert.equal(p1!.outFbo, null, 'blit ke framebuffer bawaan');
      assert.equal(p1!.outTex, null);
      assert.deepEqual(p1!.inputs.map((input) => [input.uniform, input.unit, input.tex]), [
        ['uScene', 0, renderTarget.id],
        ['uData', 1, data.id],
      ]);
      assert.ok(p1!.inputs.every((input) => input.inferred === undefined), 'penugasan uniform1i eksplisit tidak ditandai inferred');
      assert.equal(ctx.fbos[0]!.draws, DEEP_WEBGL_FRAMES, 'draw FBO di dalam jendela = 1 per frame');
      assert.ok(ctx.fbos[0]!.lifetimeDraws > ctx.fbos[0]!.draws, 'draw sepanjang umur > draw di jendela (render sebelum tangkapan)');
      assert.ok(ctx.totals.draws > ctx.passes.length, 'totals pasif menghitung draw sebelum jendela');

      // Dump PNG akhir-frame: FBO, framebuffer bawaan, tekstur data — valid & tak kosong
      assert.match(ctx.fbos[0]!.dumpFile!, /^assets\/webgl\/textures\/gl0_fbo0_tex\d+_128x96_rgba8\.png$/);
      assert.equal(renderTarget.dumpFile, ctx.fbos[0]!.dumpFile, 'dump FBO juga dipetakan ke tekstur keluarannya');
      assert.match(ctx.defaultFramebuffer?.dumpFile ?? '', /gl0_fbo-screen_tex-screen_256x192_rgba8\.png$/);
      assert.match(data.dumpFile ?? '', /gl0_fbo-none_tex\d+_8x8_rgba8\.png$/);
      for (const dumpFile of [ctx.fbos[0]!.dumpFile!, ctx.defaultFramebuffer?.dumpFile!, data.dumpFile!]) {
        assert.ok(dumpFile, 'jalur dump terisi');
        const png = await fs.readFile(path.join(outDir, ...dumpFile.split('/')));
        assert.ok(png.length > 64, `${dumpFile} tak kosong`);
        assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE), `${dumpFile} PNG valid`);
      }
      assert.ok(ctx.fbos[0]!.dumpStats!.nonZeroPct > 50, `dump FBO berisi: ${JSON.stringify(ctx.fbos[0]!.dumpStats)}`);
      assert.equal(ctx.fbos[0]!.dumpStats!.mode, 'rgba8');
      assert.deepEqual(ctx.fbos[0]!.dumpSize, [128, 96]);
      assert.equal(ctx.defaultFramebuffer?.readPath, 'direct');
      assert.deepEqual(ctx.defaultFramebuffer?.dumpSize, [256, 192]);
      assert.deepEqual(data.dumpStats, { nonZeroPct: 75, min: 0, max: 255, mode: 'rgba8' });

      // Berkas keluaran + bentuk JSON
      const jsonText = await fs.readFile(path.join(outDir, DEEP_WEBGL_RESULT_FILE), 'utf8');
      const parsed = JSON.parse(jsonText);
      assert.equal(parsed.version, 1);
      assert.deepEqual(Object.keys(parsed).sort(), ['capturedAt', 'contexts', 'frameWindow', 'pipeline', 'url', 'version']);
      assert.equal(parsed.contexts.length, 1);
      assert.deepEqual(Object.keys(parsed.contexts[0]).sort(), [
        'attributes', 'buffers', 'canvas', 'defaultFramebuffer', 'depthAttachments', 'dom', 'extensions', 'fbos', 'frame', 'index',
        'passes', 'programs', 'shaders', 'textures', 'totals', 'type',
      ]);
      assert.ok(!jsonText.includes('"png"') && !jsonText.includes('shaderSources') && !jsonText.includes('data:image/png'), 'data URL/sumber shader tidak bocor ke JSON');
      const markdown = await fs.readFile(path.join(outDir, DEEP_WEBGL_REPORT_FILE), 'utf8');
      assert.ok(markdown.includes('```mermaid') && markdown.includes('flowchart LR') && markdown.includes('| FBO0→T'), 'laporan memuat graf + tabel pass');
      assert.ok(markdown.includes('uData*=T') && markdown.includes('inferred from declaration order'), 'masukan ber-unit inferensi ditandai * dengan catatan kaki');
      assert.ok(markdown.includes('**fullscreen-quad-shader**'), 'laporan menyebut paradigma');

      assert.equal(result.pipeline.paradigm, 'fullscreen-quad-shader');
      assert.equal(classifyPipeline(result).paradigm, 'fullscreen-quad-shader', 'classifyPipeline(result) untuk fixture ini');
      assert.ok(result.pipeline.reasons.some((reason) => reason.includes('≤ 6 vertices')), result.pipeline.reasons.join(' | '));
      pass('fixture WebGL2 (jalur sintetis): 1 konteks, 2 program + 4 berkas GLSL, render target 128×96, tekstur data, 16 pass, 3 dump PNG, webgl-deep.json, paradigm fullscreen-quad-shader');
      await context.close();
    }

    // 2) Tanpa scheduler probe: penstep frame tetap sintetis; dengan `realtime` → jendela nyata.
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      context.setDefaultTimeout(15000);
      const stepped = await captureDeepWebgl({ context, url: `${baseUrl}/fixture`, outDir: path.join(tmpRoot, 'capture-no-scheduler'), viewport: VIEWPORT, dismissCookies: true });
      assert.ok(stepped);
      assert.equal(stepped.frameWindow.mode, 'synthetic-pump');
      assert.equal(stepped.frameWindow.framesAdvanced, DEEP_WEBGL_FRAMES);
      assert.equal(stepped.contexts[0]!.attributes.preserveDrawingBuffer, false, 'tanpa init script probe: atribut konteks halaman apa adanya');
      assert.equal(stepped.pipeline.paradigm, 'fullscreen-quad-shader');
      assert.deepEqual([...new Set(stepped.contexts[0]!.passes.map((p) => p.frame))], Array.from({ length: DEEP_WEBGL_FRAMES }, (_v, k) => k));

      const realtime = await captureDeepWebgl({ context, url: `${baseUrl}/fixture`, outDir: path.join(tmpRoot, 'capture-realtime'), viewport: VIEWPORT, realtime: true });
      assert.ok(realtime);
      assert.equal(realtime.frameWindow.mode, 'real-time');
      assert.equal(realtime.frameWindow.framesAdvanced, null);
      assert.ok(realtime.frameWindow.recordedPasses >= 2 && realtime.frameWindow.recordedPasses % 2 === 0, `${realtime.frameWindow.recordedPasses} pass real-time`);
      assert.equal(realtime.pipeline.paradigm, 'fullscreen-quad-shader');
      assert.equal(context.pages().length, 0);
      pass('tanpa scheduler probe: penstep frame tetap sinkron (8 frame); mode real-time → framesAdvanced null');
      await context.close();
    }

    // 3) Hasil nihil = pengukuran (halaman tanpa WebGL) — berkas tetap ditulis, paradigma none.
    let blankResult: ReturnType<typeof summarizeDeepWebgl> | null = null;
    let fixtureResultForMerge: { pipeline: { paradigm: string } } | null = null;
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      context.setDefaultTimeout(15000);
      const blankDir = path.join(tmpRoot, 'capture-blank');
      const blank = await captureDeepWebgl({ context, url: `${baseUrl}/blank`, outDir: blankDir, viewport: VIEWPORT });
      assert.ok(blank, 'halaman tanpa WebGL bukan kegagalan');
      assert.equal(blank.contexts.length, 0);
      assert.equal(blank.pipeline.paradigm, 'none');
      assert.ok(await fs.pathExists(path.join(blankDir, DEEP_WEBGL_RESULT_FILE)) && await fs.pathExists(path.join(blankDir, DEEP_WEBGL_REPORT_FILE)));
      assert.ok(!(await fs.pathExists(path.join(blankDir, 'assets'))), 'tanpa dump → tidak ada direktori aset');
      blankResult = summarizeDeepWebgl(blank);
      assert.deepEqual(blankResult, { paradigm: 'none', contexts: 0, programs: 0, maxDrawCount: 0, report: DEEP_WEBGL_REPORT_FILE });

      // 4) Kegagalan tidak pernah melempar: halaman galat & koneksi ditolak → null tanpa berkas.
      const failDir = path.join(tmpRoot, 'capture-fail');
      const missing = await captureDeepWebgl({ context, url: `${baseUrl}/missing`, outDir: failDir, viewport: VIEWPORT });
      assert.equal(missing, null, 'halaman 404 → null');
      const closed = http.createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', () => resolve()));
      const closedAddr = closed.address();
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      const closedPort = closedAddr && typeof closedAddr === 'object' ? closedAddr.port : 1;
      const refused = await captureDeepWebgl({ context, url: `http://127.0.0.1:${closedPort}/`, outDir: failDir, viewport: VIEWPORT, timeoutMs: 5000 });
      assert.equal(refused, null, 'koneksi ditolak → null');
      assert.ok(!(await fs.pathExists(path.join(failDir, DEEP_WEBGL_RESULT_FILE))), 'kegagalan tidak menulis berkas hasil');
      assert.equal(context.pages().length, 0, 'halaman kegagalan pun ditutup');

      // 5) mergeDeepIntoWebglIntelligence: tidak membuat berkas; menyisipkan bila sudah ada.
      const mergeDir = path.join(tmpRoot, 'merge');
      assert.equal(await mergeDeepIntoWebglIntelligence(mergeDir, blank), false);
      assert.ok(!(await fs.pathExists(path.join(mergeDir, 'webgl-intelligence.json'))), 'tidak membuat webgl-intelligence.json baru');
      const intelligencePath = path.join(mergeDir, 'webgl-intelligence.json');
      await fs.outputJson(intelligencePath, { renderingParadigm: 'dom', detectedLibraries: [], canvases: [], domProxies: [], discoveredAssetUrls: [], shaders: [] }, { spaces: 2 });
      const mergeSource = await captureDeepWebgl({ context, url: `${baseUrl}/fixture`, outDir: path.join(tmpRoot, 'capture-merge'), viewport: VIEWPORT });
      assert.ok(mergeSource);
      assert.equal(await mergeDeepIntoWebglIntelligence(mergeDir, mergeSource), true);
      const merged = await fs.readJson(intelligencePath);
      assert.deepEqual(merged.deep, { paradigm: 'fullscreen-quad-shader', report: DEEP_WEBGL_REPORT_FILE });
      assert.equal(merged.renderingParadigm, 'dom', 'field lama dipertahankan');
      fixtureResultForMerge = mergeSource;
      pass('hasil nihil (0 konteks) = pengukuran dengan berkas; 404/koneksi ditolak → null tanpa berkas; merge webgl-intelligence.json');
      await context.close();
    }

    // 6) Integrasi runProbe: flag mati = tidak ada jejak; flag hidup = ringkasan level atas + berkas.
    {
      assert.ok(blankResult && fixtureResultForMerge);
      const fast = (url: string, name: string, deepWebgl: boolean) =>
        createConfig({
          url,
          outDir: path.join(tmpRoot, name),
          steps: [0, 0.5, 1],
          viewport: VIEWPORT,
          settleMs: 80,
          warmupMs: 120,
          denseSettleMs: 10,
          denseStepPx: 100,
          mediaTimeoutMs: 1500,
          captureScreenshots: false,
          dismissCookies: false,
          deepWebgl,
        });
      // `?static`: loop berhenti setelah 30 frame → tak ada draw di jendela tangkapan;
      // paradigma lalu berasal dari totals pasif (max vertex 3 ≤ 6).
      const off = await runProbe(fast(`${baseUrl}/fixture?static`, 'probe-off', false));
      assert.equal(off.webglDeep, undefined, 'flag mati: tanpa webglDeep');
      assert.ok(!(await fs.pathExists(path.join(off.outDir, DEEP_WEBGL_RESULT_FILE))) && !(await fs.pathExists(path.join(off.outDir, DEEP_WEBGL_REPORT_FILE))), 'flag mati: tanpa berkas kanal');
      assert.ok(!(await fs.pathExists(path.join(off.outDir, 'assets', 'webgl'))), 'flag mati: tanpa assets/webgl');
      const traceOff = await fs.readJson(off.tracePath);
      assert.ok(!('webglDeep' in traceOff) && !('webglDeep' in traceOff.metadata));
      assert.deepEqual(Object.keys(traceOff), ['metadata', 'legend', 'elements', 'screenshots'], 'flag mati: kunci trace.json seperti sediakala');

      const on = await runProbe(fast(`${baseUrl}/fixture?static`, 'probe-on', true));
      assert.deepEqual(on.webglDeep, { paradigm: 'fullscreen-quad-shader', contexts: 1, programs: 2, maxDrawCount: 3, report: DEEP_WEBGL_REPORT_FILE });
      const deep = await fs.readJson(path.join(on.outDir, DEEP_WEBGL_RESULT_FILE));
      assert.equal(deep.frameWindow.recordedPasses, 0, 'loop sudah berhenti: tanpa pass di jendela');
      assert.ok(deep.pipeline.reasons.some((reason: string) => reason.includes('passive totals')), `klasifikasi dari totals pasif: ${deep.pipeline.reasons.join(' | ')}`);
      assert.ok(deep.contexts[0].totals.draws >= 60, `totals pasif menghitung draw sebelum jendela: ${deep.contexts[0].totals.draws}`);
      const traceOn = await fs.readJson(on.tracePath);
      assert.deepEqual(traceOn.webglDeep, on.webglDeep, 'ringkasan level atas ikut ke trace.json');
      assert.ok(!('webglDeep' in traceOn.metadata), 'BUKAN di metadata (tidak diserialisasi ke prompt LLM)');
      assert.deepEqual(Object.keys(traceOn), ['metadata', 'legend', 'elements', 'webglDeep', 'screenshots']);
      assert.ok(await fs.pathExists(path.join(on.outDir, DEEP_WEBGL_RESULT_FILE)) && await fs.pathExists(path.join(on.outDir, DEEP_WEBGL_REPORT_FILE)));
      assert.ok(on.contract?.valid, `kontrak trace tetap valid dengan field tambahan: ${JSON.stringify(on.contract?.errors)}`);
      const intelligencePath = path.join(on.outDir, 'webgl-intelligence.json');
      assert.ok(await fs.pathExists(intelligencePath), 'fixture ber-kanvas menulis webgl-intelligence.json');
      assert.deepEqual((await fs.readJson(intelligencePath)).deep, { paradigm: 'fullscreen-quad-shader', report: DEEP_WEBGL_REPORT_FILE });
      // Halaman utama tidak terganggu kanal: elemen terukur identik dengan run flag mati.
      assert.deepEqual(traceOn.elements, traceOff.elements, 'kanal deep tidak mengubah elemen halaman utama');
      assert.deepEqual(traceOn.legend, traceOff.legend);
      assert.deepEqual(Object.keys(traceOn.metadata).sort(), Object.keys(traceOff.metadata).sort(), 'kunci metadata tidak berubah');
      pass('integrasi runProbe: flag mati tanpa jejak; flag hidup → webglDeep level atas + deep di webgl-intelligence.json; halaman utama identik');
    }
  }
} finally {
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.remove(tmpRoot);
}

console.log(`\nPASS: ${passed} deep WebGL pure-function & Chromium fixture checks (STAGE129)`);
