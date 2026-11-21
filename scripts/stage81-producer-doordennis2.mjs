#!/usr/bin/env node
/** STAGE81 producer v2 (doordennis, kanal band + seleksi census-distinct §2.6):
 *  Membaca trace capture rapat (canvasFrames + census per stop) → memilih
 *  ≥3 anchor yang BERMAKNA BERBEDA secara census (greedy farthest-point
 *  terhadap toleransi §3: jarak ternormalisasi ≥ 0,50; stop se-fase = abstain
 *  jujur sesuai STAGE81 §2.6) → menerbitkan IR `scene-ir/0.1` anchors ber-`frame`
 *  dengan 0 putaran fit manual.
 *
 *  Pemakaian: node scripts/stage81-producer-doordennis2.mjs [trace.json]
 *  Output: playground-r3f/public/scene-ir-doordennis-band.json
 *          playground-r3f/public/frames/doordennis/anchor_*.png
 */
import fs from 'fs-extra';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_TRACE = path.resolve('runs/stage81-doordennis/probe-band-dense/trace.json');
const TRACE = path.resolve(process.argv[2] ?? DEFAULT_TRACE);
const PROBE_DIR = path.dirname(TRACE);
const PUBLIC = path.resolve('playground-r3f/public');
const IR_PATH = path.join(PUBLIC, 'scene-ir-doordennis-band.json');

// Toleransi beku §3 sebagai satuan normalisasi jarak antar-fase.
const TOL = { ratio: 0.05, luminance: 8, centroid: 0.08 };
// Ambang keterpisahan minimal antar-anchor terpilih (0,50 × pita toleransi §3:
// Δlum ≥ 4 ATAU Δratio ≥ 0,025 ATAU Δcentroid ≥ 0,04). Stop di bawah ini = se-fase (abstain).
const MIN_DISTINCT_NORM = 0.5;
const MAX_ANCHORS = 4;

const censusDist = (a, b) => {
  if (!a || !b) return 0;
  const dLum = Math.abs(a.luminance - b.luminance) / TOL.luminance;
  const dRatio = Math.abs(a.ratio - b.ratio) / TOL.ratio;
  const dCx = a.centroidX !== null && b.centroidX !== null ? Math.abs(a.centroidX - b.centroidX) / TOL.centroid : 0;
  const dCy = a.centroidY !== null && b.centroidY !== null ? Math.abs(a.centroidY - b.centroidY) / TOL.centroid : 0;
  return Math.max(dLum, dRatio, dCx, dCy);
};

async function main() {
  const trace = await fs.readJson(TRACE);
  const md = trace.metadata ?? {};
  const viewport = md.viewport ?? [960, 600];
  const maxScroll = md.maxScroll ?? Math.max(1, (md.totalScrollHeight ?? viewport[1] + 1) - viewport[1]);
  const elements = trace.elements ?? [];
  let stage = null;
  for (const element of elements) {
    const frames = element.canvasFrames ?? [];
    if (frames.length > (stage?.frames.length ?? 0)) stage = { id: element.id, tag: element.tag, frames };
  }
  if (!stage || stage.frames.length < 3) {
    console.error(`[producer2] GATE GAGAL: canvasFrames < 3 (${stage?.frames.length ?? 0}) — diagnosa capture, jangan lanjut fit`);
    process.exit(1);
  }
  console.log(`[producer2] trace=${path.relative(process.cwd(), TRACE)} stage=${stage.id} frames=${stage.frames.length} maxScroll=${maxScroll}`);

  // 1. Muat buffer & dedup identik-konten (hash).
  const candidates = [];
  const hashes = new Set();
  let dupHash = 0;
  for (const frame of stage.frames) {
    const srcAbs = path.resolve(PROBE_DIR, frame.path);
    const buffer = await fs.readFile(srcAbs).catch(() => null);
    if (!buffer) { console.log(`[producer2] lewati file hilang: ${frame.path}`); continue; }
    const hash = frame.hash ?? crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    if (hashes.has(hash)) { dupHash += 1; continue; }
    hashes.add(hash);
    const s = typeof frame.s === 'number'
      ? Number(Math.min(1, Math.max(0, frame.s)).toFixed(4))
      : Number(Math.min(1, Math.max(0, frame.progress / maxScroll)).toFixed(4));
    candidates.push({ s, progress: frame.progress, path: frame.path, hash, buffer, census: frame.census ?? null });
  }
  console.log(`[producer2] kandidat hash unik: ${candidates.length}/${stage.frames.length} (duplikat hash dilewati: ${dupHash})`);

  // 2. Seleksi greedy farthest-point berbasis jarak census (§2.6 — abstain jujur pada stop se-fase).
  const hasCensus = candidates.every((c) => c.census && typeof c.census.luminance === 'number');
  if (!hasCensus) {
    console.error('[producer2] GATE GAGAL: census per frame tidak tersedia pada trace — tidak bisa menjamin §2.6');
    process.exit(1);
  }
  const chosen = [candidates[0]];
  while (chosen.length < Math.min(MAX_ANCHORS, candidates.length)) {
    let best = null;
    let bestDist = -1;
    for (const candidate of candidates) {
      if (chosen.includes(candidate)) continue;
      const dist = Math.min(...chosen.map((c) => censusDist(c.census, candidate.census)));
      if (dist > bestDist) { bestDist = dist; best = candidate; }
    }
    if (!best || bestDist < MIN_DISTINCT_NORM) break;
    chosen.push(best);
  }
  chosen.sort((a, b) => a.s - b.s);

  let minPairwiseNormDist = Infinity;
  for (let i = 0; i < chosen.length; i += 1) {
    for (let j = i + 1; j < chosen.length; j += 1) {
      minPairwiseNormDist = Math.min(minPairwiseNormDist, censusDist(chosen[i].census, chosen[j].census));
    }
  }
  minPairwiseNormDist = Number((minPairwiseNormDist === Infinity ? 0 : minPairwiseNormDist).toFixed(3));
  const abstainedStops = stage.frames.length - chosen.length;

  console.log(`[producer2] anchor census-distinct terpilih: ${chosen.length} (abstain se-fase/duplikat: ${abstainedStops}, minPairwiseNormDist=${minPairwiseNormDist})`);
  for (const [i, item] of chosen.entries()) {
    console.log(`  [${i}] s=${item.s} lum=${item.census.luminance} ratio=${item.census.ratio} cx=${item.census.centroidX} cy=${item.census.centroidY} (${item.path})`);
  }
  if (chosen.length < 3) {
    console.error(`[producer2] GATE GAGAL (§2.6): hanya ${chosen.length} anchor bermakna berbeda (<3) — abstain jujur`);
    process.exit(1);
  }

  // 3. Tulis frame terpilih bersih (hapus file anchor lama) & terbitkan IR.
  const framesDir = path.join(PUBLIC, 'frames', 'doordennis');
  await fs.emptyDir(framesDir);
  const anchors = [];
  for (const [index, item] of chosen.entries()) {
    const name = `anchor_${String(index).padStart(2, '0')}.png`;
    await fs.writeFile(path.join(framesDir, name), item.buffer);
    anchors.push({ s: item.s, tau: 0, frame: `frames/doordennis/${name}` });
  }

  const ir = {
    version: 'scene-ir/0.1',
    stage: { id: 'scene-root', kind: 'webgl', model: 'models/doordennis/model.glb' },
    drivers: { scroll: 'document', clock: 'unused', arming: 'none' },
    camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 40 },
    background: '#0a0a0a',
    anchors,
    modelsInventory: ['models/doordennis/model.glb'],
    reference: {
      dir: path.relative(process.cwd(), PROBE_DIR),
      timeline: path.relative(process.cwd(), TRACE),
      selection: {
        method: 'greedy-farthest-census',
        minDistinctNorm: MIN_DISTINCT_NORM,
        inputStops: stage.frames.length,
        uniqueHashes: candidates.length,
        distinctAnchors: chosen.length,
        abstainedStops,
        minPairwiseNormDist,
      },
      note: 'frame = canvasFrames capture rapat + seleksi census-distinct (§2.6); stop se-fase di-abstain otomatis',
    },
    fit: {
      rounds: 0,
      tolerance: 'structural (STAGE79 §3) + phase-parity (STAGE77)',
      source: 'doordennis.nl probe-band-dense 2026-11-21',
      provenance: 'jadwal & frame otomatis dari canvasFrames capture rapat dengan seleksi jarak census §2.6 — 0 putaran fit manual',
    },
  };
  await fs.writeJson(IR_PATH, ir, { spaces: 2 });
  console.log(`[producer2] IR tertulis: ${IR_PATH} (${anchors.length} anchor census-distinct)`);
}

main().catch((error) => { console.error('[producer2] fatal:', String(error).slice(0, 300)); process.exitCode = 1; });
