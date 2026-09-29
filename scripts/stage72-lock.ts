#!/usr/bin/env node
/**
 * Stage 7.2 Fase B — protocol lock generator.
 *
 * Snapshots the code, thresholds and promotion rules that the held-out phase
 * must use. Any change to the hashed files invalidates the lock and requires a
 * protocol version bump before new sites may be evaluated (protocol §5 Fase B).
 *
 * Usage: npx tsx scripts/stage72-lock.ts [--version 1]
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEDIA_ALIGNMENT_TOLERANCE_PX, MEDIA_MOTION_TOLERANCE_PX } from '../src/eval/metrics-v3.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'runs/stage72/protocol-lock.json');

const argv = process.argv.slice(2);
const versionIndex = argv.indexOf('--version');
const version = versionIndex >= 0 && argv[versionIndex + 1] ? Number.parseInt(argv[versionIndex + 1]!, 10) : 1;

const sha256 = (p: string): string => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const HASHED = [
  'docs/STAGE72_CALIBRATION_PROTOCOL.md',
  'src/eval/metrics-v3.ts',
  'src/eval/v3-adapter.ts',
  'src/eval/vai-diagnostics.ts',
  'src/eval/vai-diagnostics.test.ts',
  'src/eval/run.ts',
  'src/dsl/media-canonical.ts',
  'src/dsl/build-stdir.ts',
  'src/compiler/react-generator.ts',
  'src/probe/extractor.ts',
  'src/probe/types.ts',
  'src/probe/dom-pruner.ts',
  'stdir-v3/extension/content/01-sensor.js',
  'stdir-v3/pipeline/legacy_bridge.py',
  'scripts/stage72-calibrate.ts',
  'scripts/stage72-heldout.ts',
  'scripts/stage72-motion-mutation.ts',
  'scripts/stage72-motion-mutation.test.ts',
  'scripts/stage72-lock.ts',
  'scripts/stage72-replay-check.py',
  'scripts/stage74-dev-rerecord.sh',
  'package.json',
  'package-lock.json',
];

function main(): void {
  // Monotonic guard: jangan menimpa lock dengan versi lebih rendah tanpa --force.
  const force = argv.includes('--force');
  if (fs.existsSync(OUT) && !force) {
    const existing = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    if (typeof existing.version === 'number' && existing.version >= version) {
      console.error(`[7.2-lock] refused: existing lock v${existing.version} >= requested v${version} (use --force to override)`);
      process.exit(1);
    }
  }
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  const cftConfig = fs.existsSync(path.join(ROOT, 'stdir-v3/config/cft.yaml'))
    ? fs.readFileSync(path.join(ROOT, 'stdir-v3/config/cft.yaml'), 'utf8')
    : '';
  const chromeBin = /chrome_bin:\s*(\S+)/.exec(cftConfig)?.[1] ?? null;
  const calibrationPath = path.join(ROOT, 'runs/stage72/calibration.json');
  const calibration = fs.existsSync(calibrationPath) ? JSON.parse(fs.readFileSync(calibrationPath, 'utf8')) : null;
  const heldOutPath = path.join(ROOT, 'runs/stage72/heldout/verification.json');
  const heldOut = fs.existsSync(heldOutPath) ? JSON.parse(fs.readFileSync(heldOutPath, 'utf8')) : null;
  const lock = {
    version,
    stage: '7.2',
    frozenAt: new Date().toISOString(),
    commit,
    protocol: 'docs/STAGE72_CALIBRATION_PROTOCOL.md',
    hashes: Object.fromEntries(HASHED.map((p) => [p, sha256(path.join(ROOT, p))])),
    runtime: {
      node: process.version,
      playwright: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies?.playwright ?? null,
      chrome_bin: chromeBin,
    },
    promotionDecisions: {
      MEDIA_HOST_MISALIGNMENT: 'gate (unchanged) — per-pair gating: HIGH hanya bila readiness pasangan OBSERVED; dev gate aktif kembali setelah re-record 7.4-dev',
      MEDIA_CONTENT_MISSING: 'gate (unchanged) — per-pair gating seperti di atas',
      MEDIA_PHASE_CONFLATION: 'diagnostic (held-out UNMEASURED: no distinct loading/ready geometry in held-out sites)',
      MEDIA_MOTION_DECOUPLING: 'diagnostic (dev-set coverage foodnia 0.188 < 0.8 pada referensi re-record 7.4-dev; retained per protocol §4.6; M5a dev 2/3 — collins pair baru senyap)',
      MEDIA_FALLBACK_UNAVAILABLE: 'PROMOTION REVOKED (v3, masih berlaku): independent replay showed probe non-determinism; kembali MEDIUM diagnostic',
    },
    readinessScheme: 'per-media (vr/vn/ic dari sensor + extractor); gate per pasangan hanya bila readiness OBSERVED; trace lama tanpa field = UNMEASURED (ungated); trace tanpa environment.media = UNOBSERVED. Dev references (COLLINS/foodnia/moremedia) DIREKAM ULANG 2026-09-25 (7.4-dev, runs/demo-stage74) dengan sensor readiness: 5/5 sumber OBSERVED (collins 2, foodnia 16, moremedia-r 5 pasangan), 0 UNMEASURED.',
    heldOut: heldOut
      ? {
          verification: 'runs/stage72/heldout/verification.json',
          sites: Object.keys(heldOut.sites),
          identityProblems: heldOut.identityProblems.length,
          recommendations: heldOut.promotionRecommendations,
          finalDecisions: heldOut.finalDecisions ?? null,
          independentReplay: heldOut.independentReplay ?? null,
        }
      : null,
    thresholds: {
      hcerror_px: MEDIA_ALIGNMENT_TOLERANCE_PX,
      motion_px_per_grid_step: MEDIA_MOTION_TOLERANCE_PX,
      motion_coverage_min: 0.8,
      hc_coverage_min: 1.0,
    },
    devSetDecisions: calibration?.devVerdicts ?? null,
    devSetCoverage: calibration
      ? Object.fromEntries(calibration.sources.map((run: any) => [`${run.name}/${run.arm}`, run.coverage]))
      : null,
    rules: 'docs/STAGE72_CALIBRATION_PROTOCOL.md §3–§4',
    heldOutRequirement: 'new sites not used to fix the method; >=1 custom media and >=1 shadow DOM targeted; dev sites (COLLINS, foodnia, moremedia-r, fixtures) excluded',
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(lock, null, 2));
  console.log(`[7.2-lock] v${version} frozen at commit ${commit.slice(0, 8)} -> runs/stage72/protocol-lock.json`);
  for (const [channel, verdict] of Object.entries(lock.devSetDecisions ?? {})) {
    console.log(`[7.2-lock]   ${channel}: ${(verdict as any).decision}`);
  }
}

main();
