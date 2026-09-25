#!/usr/bin/env node
/**
 * Stage 6 verification — lifecycle diagnostics: baseline fires, canonical is
 * silent, on real COLLINS geometry.
 *
 * "before" is built from the frozen reference itself: each canonical media
 * host is re-placed at the loading-phase (poster) geometry while the content
 * stays at the ready geometry — exactly the historical phase-conflation
 * symptom. "after" uses the real Stage-5 candidate trace.
 *
 * Usage: npx tsx scripts/stage6-verification.ts
 */
import fs from 'fs-extra';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMediaChannelInput } from '../src/eval/v3-adapter.js';
import { evaluateMediaChannel } from '../src/eval/metrics-v3.js';
import { buildCanonicalMediaGraph } from '../src/dsl/media-canonical.js';
import type { ProbeOutput, CompactElement } from '../src/probe/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REFERENCE = path.join(ROOT, 'runs/demo/wearecollins-v3/trace.json');
const CANDIDATE = path.join(ROOT, 'runs/eval-v3/wearecollins-v3/candidate/trace.json');
const REPORT = path.join(ROOT, 'runs/eval-v3/wearecollins-v3/report-v3.json');
const OUT = path.join(ROOT, 'runs/demo/wearecollins-v3/stage6-verification.json');

async function main(): Promise<void> {
  const reference = (await fs.readJson(REFERENCE)) as ProbeOutput;
  const candidate = (await fs.readJson(CANDIDATE)) as ProbeOutput;

  // before: the same reference, with every canonical media host frozen at its
  // loading-phase geometry (the 84px/11px conflation).
  const graph = buildCanonicalMediaGraph(reference.elements);
  const beforeElements: CompactElement[] = reference.elements.map((element) => ({ ...element }));
  const moved: Array<{ hostId: string; from: number[]; to: number[] }> = [];
  for (const media of graph.media) {
    if (!media.lifecycle || !media.poster) continue;
    const host = beforeElements.find((element) => element.id === media.hostId);
    if (!host) continue;
    // Replay ini merepresentasikan pipeline kanonik dengan host yang beku di
    // fase loading — tandai marker kanonik agar mode teramati (Tahap 6.1).
    host.mh = 1;
    const content = beforeElements.find((element) => element.id === media.content?.nodeId);
    if (content) content.mc = 1;
    const poster = beforeElements.find((element) => element.id === media.poster.nodeId);
    if (poster) poster.mp = 1;
    moved.push({ hostId: media.hostId, from: [...host.rect], to: [...media.poster.rect] });
    host.rect = [...media.poster.rect] as [number, number, number, number];
  }

  const before = evaluateMediaChannel(buildMediaChannelInput(reference, beforeElements));
  const after = evaluateMediaChannel(buildMediaChannelInput(reference, candidate.elements));
  // legacy: render lama (host = media) tanpa layer dan TANPA marker kanonik —
  // tidak boleh dihukum; poster di sana adalah atribut host, bukan layer id.
  const legacyIds = new Set(
    graph.media.flatMap((media) => [media.content?.nodeId, media.poster?.nodeId]).filter(Boolean) as string[],
  );
  const legacyElements: CompactElement[] = candidate.elements
    .filter((element) => !legacyIds.has(element.id))
    .map((element) => {
      const clone: CompactElement = { ...element };
      delete clone.mh;
      delete clone.mp;
      delete clone.mc;
      delete clone.mf;
      return clone;
    });
  const legacy = evaluateMediaChannel(buildMediaChannelInput(reference, legacyElements));
  const report = (await fs.pathExists(REPORT)) ? await fs.readJson(REPORT) : null;

  const verification = {
    stage: '6 (lifecycle diagnostics)',
    date: new Date().toISOString().slice(0, 10),
    channel: 'media_evaluation (Tahap 6) — differential against the reference arm',
    before: {
      description: 'reference geometry with hosts frozen at the loading phase (phase conflation replay)',
      moved,
      diagnostics: before.diagnostics,
      violations: before.violations.map((violation) => ({ type: violation.type, severity: violation.severity, target: violation.target })),
    },
    after: {
      description: 'real Stage-5 canonical candidate trace',
      diagnostics: after.diagnostics,
      violations: after.violations.map((violation) => ({ type: violation.type, severity: violation.severity, target: violation.target })),
    },
    pipeline_report: report
      ? {
          verdict: report.verdict,
          violations_total: ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation', 'media_evaluation']
            .flatMap((channel) => report[channel]?.violations ?? []).length,
          media_evaluation: report.media_evaluation ?? null,
        }
      : null,
    legacy: {
      description: 'candidate without content/poster layers (legacy host=media rendering)',
      diagnostics: legacy.diagnostics,
      violations: legacy.violations.map((violation) => ({ type: violation.type, severity: violation.severity, target: violation.target })),
    },
    criteria: {
      baseline_fires: before.violations.some((violation) => violation.type === 'MEDIA_HOST_MISALIGNMENT')
        && before.violations.some((violation) => violation.type === 'MEDIA_PHASE_CONFLATION'),
      canonical_silent: after.violations.length === 0
        && after.diagnostics.host_content_delta_max === 0
        && after.diagnostics.phase_conflation_count === 0,
      legacy_not_penalized: legacy.violations.length === 0,
      no_false_positive_without_media: 'covered by metrics-v3 Test 27E (media-free traces produce no media violations)',
    },
    artifacts: {
      report: 'runs/demo/wearecollins-v3/stage6-report-v3.json',
      summary: 'runs/demo/wearecollins-v3/stage6-summary.json',
      proof: 'runs/demo/wearecollins-v3/stage6-proof/',
      tests: 'metrics-v3.test.ts Test 27 A–H',
      policy: 'MEDIA_HOST_MISALIGNMENT & MEDIA_CONTENT_MISSING = HIGH (memblokir PASS bila readiness teramati); COMPOUND_MEDIA_COLLISION sudah HIGH; kanal lain MEDIUM diagnostik',
    },
  };
  await fs.writeJson(OUT, verification, { spaces: 2 });
  console.log(`[stage6] before violations: ${verification.before.violations.map((v) => `${v.type}/${v.severity}`).join(', ') || 'none'}`);
  console.log(`[stage6] after  violations: ${verification.after.violations.map((v) => `${v.type}/${v.severity}`).join(', ') || 'none'}; deltaMax=${after.diagnostics.host_content_delta_max}`);
  console.log(`[stage6] legacy violations: ${verification.legacy.violations.map((v) => v.type).join(', ') || 'none'}`);
  console.log(`[stage6] criteria: baseline_fires=${verification.criteria.baseline_fires} canonical_silent=${verification.criteria.canonical_silent} legacy_not_penalized=${verification.criteria.legacy_not_penalized}`);
  if (!verification.criteria.baseline_fires || !verification.criteria.canonical_silent || !verification.criteria.legacy_not_penalized) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(`[stage6] fatal: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
