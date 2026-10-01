/**
 * STAGE73 — protocol-lock.json: membekukan seluruh jalur produksi bukti
 * SEBELUM perekaman konfirmatori pertama (putusan validator).
 * Pemakaian: npx tsx scripts/stage73-lock.ts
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
  // evaluator (konsumen bukti)
  'src/eval/vai-diagnostics.ts',
  'src/eval/vai-diagnostics.test.ts',
  'src/eval/v3-adapter.ts',
  'src/eval/metrics-v3.ts',
  // probe (produsen bukti)
  'src/probe/scroll-sampler.ts',
  'src/probe/extractor.ts',
  'src/probe/types.ts',
  // generator (arm)
  'src/dsl/build-stdir.ts',
  // bridge + sensor
  'stdir-v3/pipeline/legacy_bridge.py',
  'stdir-v3/extension/content/01-sensor.js',
  // dokumen protokol
  'docs/STAGE73_CONFIRMATORY_PROTOCOL.md',
  'docs/STAGE73_ANALYSIS_PLAN.md',
  'docs/STAGE73_COHORT_CANDIDATES.md',
  'docs/MEASUREMENT_CONTRACT.md',
  // runner evaluasi
  'scripts/anchor-confirm-calibration.ts',
  'scripts/stage73-ablation.ts',
  'scripts/stage73-audit.ts',
];

const commit = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const lock: Record<string, unknown> = {
  lockedAt: new Date().toISOString(),
  commit,
  purpose: 'STAGE73 confirmatory cohort — protocol lock BEFORE first recording',
  cohort: {
    primary: ['S1:locomotive.ca/en', 'S2:cuberto.com', 'S3:pudding.cool/2026/07/essential-words',
      'S4:lume.land', 'S5:howvideo.works', 'S6:overreacted.io', 'S7:brittanychiang.com'],
    backups: ['B1:waaark.com', 'B2:pudding.cool/2026/05/kpop-generations (keluarga-situs S3)', 'B3:lusion.co'],
    amendments: {
      A1: 'custom-media: tidak ditemukan kandidat yang memenuhi dalam penelusuran terdokumentasi (11 runtime + 5 fetch) — amandemen prospektif STAGE73',
      A2: 'kelas C (containing-block transform): tidak dijamin; jika tidak ditemukan → "tidak diuji pada kohor ini"',
    },
  },
  config: {
    viewport: [1440, 900],
    sensorVersion: 'P5 (pos/ps/cb/sc + pvo/pvc/pfc)',
    probeFreshLoads: 3,
    probeSchedule: 't0 / t0+60s / t0+120s',
    denseStepPx: 250,
    sensitivitySites: ['S1:locomotive.ca/en', 'S3:pudding.cool/2026/07/essential-words'],
    sensitivityStepPx: [250, 500],
    deltaRepThreshold: 0.04523,
    deltaRepSource: 'reference replication (max 2 attempts)',
    settleMs: 80,
    readinessSettleMs: 250,
    anchorConfirmMinCoverage: 0.95,
    anchorConfirmMaxDeviationPx: 8,
  },
  files: Object.fromEntries(FILES.map((f) => [f, sha256(f)])),
};

const out = path.join(ROOT, 'runs', 'stage73', 'protocol-lock.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(lock, null, 2));
console.log(`[lock] ${FILES.length} file dibekukan → ${path.relative(ROOT, out)}`);
console.log(`[lock] commit=${commit.slice(0, 12)}`);
console.log(`[lock] URUTAN: lock INI mendahului perekaman konfirmatori pertama.`);
