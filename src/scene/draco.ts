import fs from 'node:fs';
import path from 'node:path';
import fsExtra from 'fs-extra';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_CHUNK_JSON = 0x4e4f534a; // 'JSON'
const DRACO_EXT = 'KHR_draco_mesh_compression';

export const DRACO_DECODER_FILES = [
  'draco_decoder.wasm',
  'draco_wasm_wrapper.js',
  'draco_decoder.js',
] as const;

/**
 * Pure-Node inspection of a binary `.glb` header (JSON chunk 0) to detect
 * whether the asset requires or uses `KHR_draco_mesh_compression`.
 * Returns `false` safely for non-GLB, truncated, or uncompressed assets.
 */
export function glbUsesDraco(glbPathOrBuffer: string | Buffer): boolean {
  let buf: Buffer;
  if (typeof glbPathOrBuffer === 'string') {
    if (!fs.existsSync(glbPathOrBuffer)) return false;
    // Read header + chunk 0 prefix first; if JSON chunk is larger, read full chunk.
    const fd = fs.openSync(glbPathOrBuffer, 'r');
    try {
      const head = Buffer.alloc(20);
      const n = fs.readSync(fd, head, 0, 20, 0);
      if (n < 20) return false;
      if (head.readUInt32LE(0) !== GLB_MAGIC) return false;
      const chunkLen = head.readUInt32LE(12);
      const chunkType = head.readUInt32LE(16);
      if (chunkType !== GLB_CHUNK_JSON || chunkLen === 0 || chunkLen > 32 * 1024 * 1024) {
        return false;
      }
      const jsonBuf = Buffer.alloc(chunkLen);
      const readJson = fs.readSync(fd, jsonBuf, 0, chunkLen, 20);
      if (readJson < chunkLen) return false;
      buf = jsonBuf;
    } finally {
      fs.closeSync(fd);
    }
    return parseGltfJsonForDraco(buf);
  }

  buf = glbPathOrBuffer;
  if (buf.length < 20) return false;
  if (buf.readUInt32LE(0) !== GLB_MAGIC) return false;
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== GLB_CHUNK_JSON || chunkLen === 0 || 20 + chunkLen > buf.length) {
    return false;
  }
  return parseGltfJsonForDraco(buf.subarray(20, 20 + chunkLen));
}

function parseGltfJsonForDraco(jsonBuf: Buffer): boolean {
  try {
    const parsed = JSON.parse(jsonBuf.toString('utf8')) as {
      extensionsUsed?: unknown;
      extensionsRequired?: unknown;
    };
    const used = Array.isArray(parsed.extensionsUsed) ? parsed.extensionsUsed : [];
    const req = Array.isArray(parsed.extensionsRequired) ? parsed.extensionsRequired : [];
    return used.includes(DRACO_EXT) || req.includes(DRACO_EXT);
  } catch {
    return false;
  }
}

/**
 * Resolve a local `three` installation directory containing `build/three.module.js`
 * (zero network / CDN dependency).
 */
export function resolveLocalThreeDir(explicitDir?: string): string | null {
  const candidates = [
    explicitDir ? path.resolve(explicitDir) : null,
    path.resolve('playground-r3f/node_modules/three'),
    path.resolve('playground/node_modules/three'),
    path.resolve('node_modules/three'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'build', 'three.module.js'))) {
      return dir;
    }
  }
  return null;
}

/**
 * Resolve the local offline Draco glTF decoder directory (`draco_decoder.wasm`,
 * `draco_wasm_wrapper.js`, `draco_decoder.js`) from local `three` packages.
 */
export function resolveLocalDracoDecoderDir(threeDir?: string): string | null {
  const candidates = [
    threeDir ? path.resolve(threeDir) : null,
    path.resolve('playground-r3f/node_modules/three'),
    path.resolve('playground/node_modules/three'),
    path.resolve('node_modules/three'),
  ].filter((p): p is string => Boolean(p));

  for (const base of candidates) {
    for (const rel of [
      path.join('examples', 'jsm', 'libs', 'draco', 'gltf'),
      path.join('examples', 'jsm', 'libs', 'draco'),
    ]) {
      const dir = path.join(base, rel);
      if (DRACO_DECODER_FILES.every((f) => fs.existsSync(path.join(dir, f)))) {
        return dir;
      }
    }
  }
  return null;
}

/**
 * Bundle offline Draco decoder binaries into `destDir` (e.g. `assets/scene/draco/`).
 * Prefers an existing `sourceDracoDir` (from a self-contained Scene IR dir) if valid,
 * otherwise copies directly from local Three.js packages.
 */
export async function copyLocalDracoDecoders(
  destDir: string,
  options: { threeDir?: string; sourceDracoDir?: string } = {},
): Promise<string[]> {
  let srcDir: string | null = null;
  if (
    options.sourceDracoDir &&
    DRACO_DECODER_FILES.every((f) => fs.existsSync(path.join(options.sourceDracoDir!, f)))
  ) {
    srcDir = options.sourceDracoDir;
  } else {
    srcDir = resolveLocalDracoDecoderDir(options.threeDir);
  }
  if (!srcDir) {
    throw new Error(
      'Offline Draco decoder binaries not found in local three packages (examples/jsm/libs/draco/gltf)',
    );
  }
  await fsExtra.ensureDir(destDir);
  const copied: string[] = [];
  for (const file of DRACO_DECODER_FILES) {
    await fsExtra.copyFile(path.join(srcDir, file), path.join(destDir, file));
    copied.push(file);
  }
  return copied;
}
