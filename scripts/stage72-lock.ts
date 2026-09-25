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
const short = (p: string): string => sha256(p).slice(0, 16);

const HASHED = [
  'docs/STAGE72_CALIBRATION_PROTOCOL.md',
  'src/eval/metrics-v3.ts',
  'src/eval/v3-adapter.ts',
  'src/dsl/media-canonical.ts',
  'src/compiler/react-generator.ts',
  'scripts/stage72-calibrate.ts',
];

function main(): void {
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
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
    hashes: Object.fromEntries(HASHED.map((p) => [p, short(path.join(ROOT, p))])),
    promotionDecisions: {
      MEDIA_HOST_MISALIGNMENT: 'gate (unchanged; dev 3/3 + held-out 2/2, FP 0)',
      MEDIA_CONTENT_MISSING: 'gate (unchanged; dev 3/3 + held-out 2/2, FP 0)',
      MEDIA_PHASE_CONFLATION: 'diagnostic (held-out UNMEASURED: no distinct loading/ready geometry in held-out sites)',
      MEDIA_MOTION_DECOUPLING: 'diagnostic (dev-set coverage foodnia 0.214 < 0.8; retained per protocol §4.6)',
      MEDIA_FALLBACK_UNAVAILABLE: 'PROMOTED to gate (dev 2/2, held-out 2/2, FP 0/2, coverage 1.0, deterministic; severity MEDIUM -> HIGH)',
    },
    heldOut: heldOut
      ? {
          verification: 'runs/stage72/heldout/verification.json',
          sites: Object.keys(heldOut.sites),
          identityProblems: heldOut.identityProblems.length,
          recommendations: heldOut.promotionRecommendations,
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
