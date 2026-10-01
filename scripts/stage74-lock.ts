/**
 * STAGE74 — protocol-lock.json baru: seluruh produsen bukti yang DIPERBAIKI.
 * SEBELUM perekaman kohor baru apa pun.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const sha256 = (p: string): string =>
  createHash('sha256').update(fs.readFileSync(path.join(ROOT, p))).digest('hex');

const FILES = [
  // evaluator (konsumen bukti) — termasuk perbaikan pvo guard
  'src/eval/vai-diagnostics.ts',
  'src/eval/vai-diagnostics.test.ts',
  'src/eval/v3-adapter.ts',
  'src/eval/metrics-v3.ts',
  'src/eval/protocol.ts',
  // probe (produsen bukti) — termasuk pvo/pvc/pfc
  'src/probe/scroll-sampler.ts',
  'src/probe/extractor.ts',
  'src/probe/types.ts',
  'src/probe/replicate.ts',
  // generator (arm) + compiler
  'src/dsl/build-stdir.ts',
  'src/compiler/tailwind-mapper.ts', // PERBAIKAN: resolveTag media+children→div
  'src/compiler/react-generator.ts',
  // bridge + sensor — PERBAIKAN: cb chain.length-2
  'stdir-v3/pipeline/legacy_bridge.py',
  'stdir-v3/extension/content/01-sensor.js',
  // dokumen protokol
  'docs/STAGE73_CONFIRMATORY_PROTOCOL.md',
  'docs/STAGE73_ANALYSIS_PLAN.md',
  'docs/MEASUREMENT_CONTRACT.md',
  // runner evaluasi + kohor
  'scripts/stage73-cohort.ts',
  'scripts/stage73-cohort-eval.ts',
  'scripts/anchor-confirm-calibration.ts',
  'scripts/stage73-ablation.ts',
  'scripts/stage73-audit.ts',
  'scripts/stage74-factorial.ts',
  'scripts/stage74-robustness.ts',
  'scripts/stage74-audit-2px.ts',
];

const commit = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const lock: Record<string, unknown> = {
  lockedAt: new Date().toISOString(),
  version: 'STAGE74',
  commit,
  purpose: 'STAGE74 confirmatory cohort v2 — protocol lock with dev fixes BEFORE new recording',
  fixes: {
    'cb-self-reference': 'chain.length-2 (bukan chain.length-1) — fixture verified',
    'drep-consistent': 'greedy semantic + x/y/w/h + kinematik nilai (selaras replicate.ts)',
    'evaluator-p0-geometry': 'layoutWidth check + diagnoseGeometry ditambahkan ke evaluator kohor',
    'resolve-tag-media-children': 'media role + children → div (bukan img void) — 35/35 elemen dipulihkan',
    'pvo-guard-universal': 'guard pvo-saja pada seluruh jalur clean (Test 10)',
  },
  priorLock: 'STAGE73: 828850f (dibekukan sebagai validasi parsial)',
  cohort: {
    design: '7 situs baru (belum ditentukan — menunggu seleksi dengan custom-media runtime-verified, kelas-C dominan, kontrol bersih relevan>0, halaman panjang dengan anchoring)',
    amendments: 'A1 custom-media + A2 kelas-C dari STAGE73 tetap berlaku; kohor baru harus mengisi celah',
  },
  config: {
    viewport: 'Xvfb 1920x1080 (Chrome-for-Testing) → ~1911x988 efektif dari trace',
    sensorVersion: 'P5+ (pos/ps/cb yang diperbaiki/sc + pvo/pvc/pfc)',
    probeFreshLoads: 3,
    probeSchedule: 'ABSOLUT t0/+60s/+120s (dari probe pertama; dicatat di probe-meta)',
    denseStepPx: 250,
    sensitivityStepPx: [250, 500],
    deltaRepThreshold: 0.04523,
    deltaRepSource: 'reference replication (greedy semantic; maks 2 attempts)',
    deltaRepDefinition: 'SELARAS replicate.ts: greedy bipartite + x/y/w/h + kinematik rentang nilai',
    settleMs: 80,
    readinessSettleMs: 250,
    anchorConfirmMinCoverage: 0.95,
    anchorConfirmMaxDeviationPx: 8,
    maxDenseSamples: 'DINAIKKAN untuk menghindari degenerasi S3 (akan ditentukan)',
  },
  files: Object.fromEntries(FILES.map((f) => [f, sha256(f)])),
};

const out = path.join(ROOT, 'runs', 'stage74', 'protocol-lock.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(lock, null, 2));
console.log(`[lock] ${FILES.length} file dibekukan → ${path.relative(ROOT, out)}`);
console.log(`[lock] commit=${commit.slice(0, 12)}`);
console.log(`[lock] STAGE74 — mendahului perekaman kohor baru pertama.`);
