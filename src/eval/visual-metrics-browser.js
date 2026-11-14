/**
 * Browser-side visual metrics (injected into Playwright page.evaluate).
 * GPU path: WebGL abs-diff + mipmap reduction (full-res by default).
 * CPU path: legacy 360×225 loop — kept for A/B regression.
 *
 * Plain JS (not TS) so Playwright can evaluate it without a bundler.
 */

/**
 * @param {{ refSrc: string, candSrc: string, width?: number, height?: number, backend?: 'gpu' | 'cpu' }} input
 */
async function computeVisualMetricsInPage(input) {
  const loadImg = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode PNG for visual-diff'));
      img.src = src;
    });

  const [refImg, candImg] = await Promise.all([loadImg(input.refSrc), loadImg(input.candSrc)]);
  const nativeW = Math.max(1, Math.min(refImg.naturalWidth || refImg.width, candImg.naturalWidth || candImg.width));
  const nativeH = Math.max(1, Math.min(refImg.naturalHeight || refImg.height, candImg.naturalHeight || candImg.height));
  const W = Math.max(1, Math.round(input.width ?? nativeW));
  const H = Math.max(1, Math.round(input.height ?? nativeH));
  const backend = input.backend ?? 'gpu';

  if (backend === 'cpu') return cpuMetrics(refImg, candImg, W, H);

  try {
    return gpuMetrics(refImg, candImg, W, H);
  } catch {
    return cpuMetrics(refImg, candImg, W, H);
  }
}

function rasterize(img, W, H) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  return ctx.getImageData(0, 0, W, H).data;
}

function finalizeMetrics(parts) {
  const {
    rgbSimilarity,
    edgeSimilarity,
    refMeanLuma,
    candMeanLuma,
    polarityInverted,
    sectors,
  } = parts;
  const worstSector = [...sectors].sort((a, b) => a.score - b.score)[0];
  const rawCombined = 0.65 * rgbSimilarity + 0.35 * edgeSimilarity;
  const combinedScore = Number((polarityInverted ? rawCombined * 0.75 : rawCombined).toFixed(4));
  return {
    rgbSimilarity: Number(rgbSimilarity.toFixed(4)),
    edgeSimilarity: Number(edgeSimilarity.toFixed(4)),
    combinedScore,
    refMeanLuma: Number(refMeanLuma.toFixed(4)),
    candMeanLuma: Number(candMeanLuma.toFixed(4)),
    polarityInverted,
    worstSector,
    sectors,
  };
}

function cpuMetrics(refImg, candImg, W, H) {
  const ref = rasterize(refImg, W, H);
  const cand = rasterize(candImg, W, H);
  const lumaAt = (buf, x, y) => {
    const idx = (y * W + x) * 4;
    return (0.2126 * buf[idx] + 0.7152 * buf[idx + 1] + 0.0722 * buf[idx + 2]) / 255;
  };
  const gradAt = (buf, x, y) => {
    if (x < 0 || y < 0 || x + 1 >= W || y + 1 >= H) return 0;
    const l = lumaAt(buf, x, y);
    return Math.abs(l - lumaAt(buf, x + 1, y)) + Math.abs(l - lumaAt(buf, x, y + 1));
  };

  let rgbDiffSum = 0;
  let edgeDiffSum = 0;
  let refEdgeSum = 0;
  let candEdgeSum = 0;
  let edgeCount = 0;
  let refLumaSum = 0;
  let candLumaSum = 0;
  let activeRefEdges = 0;
  let matchedRefEdges = 0;
  const sectorNames = [
    ['top-left', 'top-center', 'top-right'],
    ['mid-left', 'center', 'mid-right'],
    ['bottom-left', 'bottom-center', 'bottom-right'],
  ];
  const sectorAcc = Array.from({ length: 9 }, () => ({ diff: 0, count: 0 }));

  for (let y = 0; y < H; y += 1) {
    const sy = Math.min(2, Math.floor((y / H) * 3));
    for (let x = 0; x < W; x += 1) {
      const sx = Math.min(2, Math.floor((x / W) * 3));
      const idx = (y * W + x) * 4;
      const dRgb =
        (Math.abs(ref[idx] - cand[idx]) +
          Math.abs(ref[idx + 1] - cand[idx + 1]) +
          Math.abs(ref[idx + 2] - cand[idx + 2])) /
        (3 * 255);
      rgbDiffSum += dRgb;
      refLumaSum += lumaAt(ref, x, y);
      candLumaSum += lumaAt(cand, x, y);
      const sBucket = sectorAcc[sy * 3 + sx];
      sBucket.diff += dRgb;
      sBucket.count += 1;
      if (x + 1 < W && y + 1 < H) {
        const refGrad = gradAt(ref, x, y);
        const candGrad = gradAt(cand, x, y);
        refEdgeSum += refGrad;
        candEdgeSum += candGrad;
        edgeDiffSum += Math.min(1, Math.abs(refGrad - candGrad) * 2.5);
        edgeCount += 1;
        if (refGrad > 0.08) {
          activeRefEdges += 1;
          let nearMax = candGrad;
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              const g = gradAt(cand, x + dx, y + dy);
              if (g > nearMax) nearMax = g;
            }
          }
          if (nearMax >= refGrad * 0.45) matchedRefEdges += 1;
        }
      }
    }
  }

  const totalPx = W * H;
  const rgbSimilarity = Math.max(0, Math.min(1, 1 - rgbDiffSum / totalPx));
  const rawEdgeSimilarity =
    edgeCount > 0 ? Math.max(0, Math.min(1, 1 - edgeDiffSum / edgeCount)) : 1;
  const edgeEnergyCoverage =
    refEdgeSum > 25 ? Math.min(1, (candEdgeSum + 5) / (refEdgeSum + 5)) : 1;
  const activeEdgeRecall =
    activeRefEdges >= 40 ? matchedRefEdges / activeRefEdges : 1;
  const edgeSimilarity =
    rawEdgeSimilarity * (0.3 + 0.35 * edgeEnergyCoverage + 0.35 * activeEdgeRecall);
  const refMeanLuma = refLumaSum / totalPx;
  const candMeanLuma = candLumaSum / totalPx;
  const polarityInverted =
    (refMeanLuma < 0.22 && candMeanLuma > 0.48) ||
    (refMeanLuma > 0.72 && candMeanLuma < 0.25);
  const sectors = sectorAcc.map((bucket, idx) => {
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    const score =
      bucket.count > 0
        ? Number(Math.max(0, Math.min(1, 1 - bucket.diff / bucket.count)).toFixed(4))
        : 1;
    return { sector: sectorNames[row][col], score };
  });

  return finalizeMetrics({
    rgbSimilarity,
    edgeSimilarity,
    refMeanLuma,
    candMeanLuma,
    polarityInverted,
    sectors,
  });
}

function gpuMetrics(refImg, candImg, W, H) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const gl = canvas.getContext('webgl', {
    antialias: false,
    preserveDrawingBuffer: true,
    premultipliedAlpha: false,
  });
  if (!gl) throw new Error('WebGL unavailable');

  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(log || 'shader compile failed');
    }
    return sh;
  };

  const programOf = (vsSrc, fsSrc) => {
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'program link failed');
    }
    return prog;
  };

  const vs = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const texFromImage = (img) => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Upload at exact compare size.
    const scratch = document.createElement('canvas');
    scratch.width = W;
    scratch.height = H;
    scratch.getContext('2d').drawImage(img, 0, 0, W, H);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
    return tex;
  };

  const refTex = texFromImage(refImg);
  const candTex = texFromImage(candImg);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const drawQuad = (prog, bindExtras) => {
    gl.useProgram(prog);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, refTex);
    gl.uniform1i(gl.getUniformLocation(prog, 'uRef'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, candTex);
    gl.uniform1i(gl.getUniformLocation(prog, 'uCand'), 1);
    if (bindExtras) bindExtras(prog);
    gl.viewport(0, 0, W, H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  // Pass A: RGB abs-diff in RGB, ref luma in A — then CPU-read once (full buffer)
  // for sectors + means. One readPixels replaces nested JS image decode loops
  // over ImageData from 2D canvas; arithmetic stays identical to CPU path.
  // A pure mipmap reduce would drop sector/edge-recall fidelity; we keep one
  // readback of the diff+luma fields and do the same reductions as CPU.
  const diffProg = programOf(
    vs,
    `
    precision mediump float;
    uniform sampler2D uRef;
    uniform sampler2D uCand;
    varying vec2 vUv;
    void main() {
      vec4 r = texture2D(uRef, vUv);
      vec4 c = texture2D(uCand, vUv);
      vec3 d = abs(r.rgb - c.rgb);
      float rl = dot(r.rgb, vec3(0.2126, 0.7152, 0.0722));
      float cl = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      // Pack: R=mean-channel-abs (0..1), G=refLuma, B=candLuma, A=1
      float mae = (d.r + d.g + d.b) / 3.0;
      gl_FragColor = vec4(mae, rl, cl, 1.0);
    }
  `,
  );

  const fbo = gl.createFramebuffer();
  const outTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, outTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
  drawQuad(diffProg);
  const diffPixels = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, diffPixels);

  // Pass B: edge fields — R=refGrad, G=candGrad, B=min(1,|ref-cand|*2.5), A=match flag
  const edgeProg = programOf(
    vs,
    `
    precision mediump float;
    uniform sampler2D uRef;
    uniform sampler2D uCand;
    uniform vec2 uTexel;
    varying vec2 vUv;

    float luma(sampler2D t, vec2 uv) {
      vec3 c = texture2D(t, uv).rgb;
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }
    float grad(sampler2D t, vec2 uv) {
      float l = luma(t, uv);
      float lx = luma(t, uv + vec2(uTexel.x, 0.0));
      float ly = luma(t, uv + vec2(0.0, uTexel.y));
      return abs(l - lx) + abs(l - ly);
    }
    void main() {
      if (vUv.x > 1.0 - uTexel.x || vUv.y > 1.0 - uTexel.y) {
        gl_FragColor = vec4(0.0);
        return;
      }
      float rg = grad(uRef, vUv);
      float cg = grad(uCand, vUv);
      float ed = min(1.0, abs(rg - cg) * 2.5);
      float nearMax = cg;
      for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
          float g = grad(uCand, vUv + vec2(float(dx), float(dy)) * uTexel);
          nearMax = max(nearMax, g);
        }
      }
      float matched = (rg > 0.08 && nearMax >= rg * 0.45) ? 1.0 : 0.0;
      float active = rg > 0.08 ? 1.0 : 0.0;
      // A: 0 none, 0.5 active-unmatched, 1.0 active-matched
      gl_FragColor = vec4(rg, cg, ed, (active + matched) / 2.0);
    }
  `,
  );

  const edgeTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, edgeTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, edgeTex, 0);
  drawQuad(edgeProg, (prog) => {
    gl.uniform2f(gl.getUniformLocation(prog, 'uTexel'), 1 / W, 1 / H);
  });
  const edgePixels = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, edgePixels);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  // WebGL readPixels origin is bottom-left — flip Y to match CPU top-left loops.
  const flipY = (buf) => {
    const row = W * 4;
    const out = new Uint8Array(buf.length);
    for (let y = 0; y < H; y += 1) {
      const src = (H - 1 - y) * row;
      out.set(buf.subarray(src, src + row), y * row);
    }
    return out;
  };
  const diff = flipY(diffPixels);
  const edge = flipY(edgePixels);

  let rgbDiffSum = 0;
  let refLumaSum = 0;
  let candLumaSum = 0;
  let edgeDiffSum = 0;
  let refEdgeSum = 0;
  let candEdgeSum = 0;
  let edgeCount = 0;
  let activeRefEdges = 0;
  let matchedRefEdges = 0;
  const sectorNames = [
    ['top-left', 'top-center', 'top-right'],
    ['mid-left', 'center', 'mid-right'],
    ['bottom-left', 'bottom-center', 'bottom-right'],
  ];
  const sectorAcc = Array.from({ length: 9 }, () => ({ diff: 0, count: 0 }));

  for (let y = 0; y < H; y += 1) {
    const sy = Math.min(2, Math.floor((y / H) * 3));
    for (let x = 0; x < W; x += 1) {
      const sx = Math.min(2, Math.floor((x / W) * 3));
      const idx = (y * W + x) * 4;
      const dRgb = diff[idx] / 255;
      const rl = diff[idx + 1] / 255;
      const cl = diff[idx + 2] / 255;
      rgbDiffSum += dRgb;
      refLumaSum += rl;
      candLumaSum += cl;
      const sBucket = sectorAcc[sy * 3 + sx];
      sBucket.diff += dRgb;
      sBucket.count += 1;

      if (x + 1 < W && y + 1 < H) {
        const rg = edge[idx] / 255;
        const cg = edge[idx + 1] / 255;
        const ed = edge[idx + 2] / 255;
        const a = edge[idx + 3] / 255;
        refEdgeSum += rg;
        candEdgeSum += cg;
        edgeDiffSum += ed;
        edgeCount += 1;
        // a: 0 none, 0.5 active only, 1.0 active+matched
        if (a >= 0.25) {
          activeRefEdges += 1;
          if (a >= 0.75) matchedRefEdges += 1;
        }
      }
    }
  }

  const totalPx = W * H;
  const rgbSimilarity = Math.max(0, Math.min(1, 1 - rgbDiffSum / totalPx));
  const rawEdgeSimilarity =
    edgeCount > 0 ? Math.max(0, Math.min(1, 1 - edgeDiffSum / edgeCount)) : 1;
  const edgeEnergyCoverage =
    refEdgeSum > 25 ? Math.min(1, (candEdgeSum + 5) / (refEdgeSum + 5)) : 1;
  const activeEdgeRecall =
    activeRefEdges >= 40 ? matchedRefEdges / activeRefEdges : 1;
  const edgeSimilarity =
    rawEdgeSimilarity * (0.3 + 0.35 * edgeEnergyCoverage + 0.35 * activeEdgeRecall);
  const refMeanLuma = refLumaSum / totalPx;
  const candMeanLuma = candLumaSum / totalPx;
  const polarityInverted =
    (refMeanLuma < 0.22 && candMeanLuma > 0.48) ||
    (refMeanLuma > 0.72 && candMeanLuma < 0.25);
  const sectors = sectorAcc.map((bucket, idx) => {
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    const score =
      bucket.count > 0
        ? Number(Math.max(0, Math.min(1, 1 - bucket.diff / bucket.count)).toFixed(4))
        : 1;
    return { sector: sectorNames[row][col], score };
  });

  return finalizeMetrics({
    rgbSimilarity,
    edgeSimilarity,
    refMeanLuma,
    candMeanLuma,
    polarityInverted,
    sectors,
  });
}

globalThis.__ST_COMPUTE_VISUAL_METRICS__ = computeVisualMetricsInPage;
