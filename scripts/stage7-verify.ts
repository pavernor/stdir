#!/usr/bin/env node
/**
 * Stage 7.1 — evidence reconciliation (replaces the 7.0 mjs script).
 *
 * Rules enforced here:
 * - artifact identity: slug/arm/commit + sha256 of reference, candidate,
 *   report and summary; a mismatched artifact FAILS the audit
 * - violation comparison is normalized per logical media (synthetic
 *   __content/__poster layers map back to their host), by type+severity+symptom
 *   location — equal counts with different targets are NOT auto-cancelled
 * - motion is differential: PASS only when every pair has BOTH reference and
 *   candidate measurements; otherwise UNMEASURED (never counted as success)
 * - semantic coverage uses the same reference primary-node set for both arms
 *
 * Usage: npx tsx scripts/stage7-verify.ts
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCanonicalMediaGraph } from '../src/dsl/media-canonical.js';
import { canonicalClassOf } from '../src/eval/v3-adapter.js';
import type { CompactElement, ProbeOutput } from '../src/probe/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(ROOT, 'runs/stage7');
const SITES = [
  { slug: 'foodnia', class: 'native-video' },
  { slug: 'moremedia-r', class: 'native-video' },
];
const ARMS = ['canonical', 'legacy'] as const;
type Arm = (typeof ARMS)[number];
type Status = 'PASS' | 'FAIL' | 'UNMEASURED';

const read = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p: string): boolean => fs.existsSync(p);
const round = (v: number | undefined | null): number | null =>
  v === undefined || v === null ? null : Math.round(v * 1000) / 1000;
const sha16 = (p: string): string => {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(p));
  return hash.digest('hex').slice(0, 16);
};

/** Synthetic canonical layers map back to their logical media host. */
const normalizeTarget = (target: string): string =>
  target.replace(/__(?:content|poster)$/, '');

function violationsOf(report: any): Array<{ channel: string; type: string; severity: string; target: string; actual: string }> {
  const out = [];
  for (const channel of ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation', 'media_evaluation']) {
    for (const violation of report[channel]?.violations ?? []) {
      out.push({
        channel,
        type: violation.type,
        severity: violation.severity,
        target: violation.target,
        actual: String(violation.actual ?? ''),
      });
    }
  }
  return out;
}

function loadArm(slug: string, arm: Arm) {
  const identityPath = path.join(OUT_DIR, `${slug}-${arm}-identity.json`);
  const reportPath = path.join(OUT_DIR, `${slug}-${arm}-report-v3.json`);
  const summaryPath = path.join(OUT_DIR, `${slug}-${arm}-summary.json`);
  if (!exists(identityPath) || !exists(reportPath) || !exists(summaryPath)) {
    return { identity: null, report: null, summary: null, identityProblems: ['missing artifact(s)'] };
  }
  const identity = read(identityPath);
  const problems: string[] = [];
  if (identity.slug !== slug) problems.push(`identity slug ${identity.slug} !== ${slug}`);
  if (identity.arm !== arm) problems.push(`identity arm ${identity.arm} !== ${arm}`);
  if (identity.summary_slug !== slug) problems.push(`summary slug ${identity.summary_slug} !== ${slug}`);
  for (const key of ['reference_trace', 'candidate_trace', 'report', 'summary'] as const) {
    const entry = identity[key];
    const abs = path.join(ROOT, entry.path);
    if (!exists(abs)) { problems.push(`${key} missing: ${entry.path}`); continue; }
    if (sha16(abs) !== entry.sha256_16) problems.push(`${key} sha mismatch for ${entry.path}`);
  }
  return { identity, report: read(reportPath), summary: read(summaryPath), identityProblems: problems };
}

function semanticCoverage(reference: ProbeOutput, candidateElements: CompactElement[]) {
  const refGraph = buildCanonicalMediaGraph(reference.elements);
  const refById = new Map(reference.elements.map((e) => [e.id, e]));
  const primary = reference.elements.filter((element) => {
    const cls = canonicalClassOf(element, refById, refGraph.droppedIds);
    return cls === 'semantic' || cls === 'media-host';
  });
  const candidateIds = new Set(candidateElements.map((e) => e.id));
  const covered = primary.filter((element) => candidateIds.has(element.id)).length;
  return {
    referencePrimary: primary.length,
    covered,
    coverage: primary.length ? Math.round((covered / primary.length) * 1000) / 1000 : 1,
  };
}

function main() {
  const sites: Record<string, any> = {};
  const allStatuses: Status[] = [];
  const identityProblems: string[] = [];

  for (const site of SITES) {
    const arms: Record<string, any> = {};
    for (const arm of ARMS) {
      const { identity, report, summary, identityProblems: problems } = loadArm(site.slug, arm);
      if (problems.length > 0) identityProblems.push(...problems.map((p) => `${site.slug}/${arm}: ${p}`));
      if (!report || !summary) { arms[arm] = null; continue; }
      const violations = violationsOf(report);
      const summaryEntry = summary.reports.find((r: any) => r.slug === site.slug) ?? null;
      const candidateTrace = read(path.join(ROOT, identity.candidate_trace.path)) as ProbeOutput;
      const reference = read(path.join(ROOT, identity.reference_trace.path)) as ProbeOutput;
      const coverage = semanticCoverage(reference, candidateTrace.elements);
      arms[arm] = {
        identity: identity ?? null,
        verdict: report.verdict,
        fidelity: round(report.fidelity_score),
        epr: round(report.topological_evaluation?.epr),
        violations: violations.length,
        violationKeys: violations.map((v) => `${v.type}/${v.severity}`).reduce((acc: Record<string, number>, key) => {
          acc[key] = (acc[key] ?? 0) + 1;
          return acc;
        }, {}),
        normalizedKeys: new Set(violations.map((v) => `${v.type}/${v.severity}/${normalizeTarget(v.target)}`)),
        collisions: violations
          .filter((v) => v.type === 'COMPOUND_MEDIA_COLLISION')
          .map((v) => ({ target: v.target, normalized: normalizeTarget(v.target), actual: v.actual })),
        media: report.media_evaluation?.diagnostics
          ? {
              readiness: report.media_evaluation.diagnostics.reference_readiness,
              gateEligible: report.media_evaluation.diagnostics.gate_eligible,
              deltaMax: report.media_evaluation.diagnostics.host_content_delta_max,
              hcCoverage: report.media_evaluation.diagnostics.hc_coverage,
              motionMax: report.media_evaluation.diagnostics.motion_coupling_max,
              motionCoverage: report.media_evaluation.diagnostics.motion_coverage,
              motionMeasured: report.media_evaluation.diagnostics.motion_pairs_measured,
              motionUnmeasured: report.media_evaluation.diagnostics.motion_pairs_unmeasured,
              mediaViolations: (report.media_evaluation.violations ?? []).map((v: any) => v.type),
            }
          : null,
        summary: summaryEntry
          ? {
              docHeight: `${summaryEntry.referenceDocHeight}->${summaryEntry.candidateDocHeight}`,
              textOverflowNodes: summaryEntry.textOverflowNodes,
              textNodes: summaryEntry.textNodes,
              context: summaryEntry.contextStatus,
            }
          : null,
        semantic: coverage,
      };
    }

    const canonical = arms.canonical;
    const legacy = arms.legacy;
    const newNormalizedTargets = canonical && legacy
      ? [...canonical.normalizedKeys].filter((key: string) => !legacy.normalizedKeys.has(key))
      : ['missing arm'];
    const collisionReconciliation = canonical && legacy
      ? canonical.collisions.map((collision: any) => ({
          target: collision.target,
          normalized: collision.normalized,
          actual: collision.actual,
          alsoInLegacy: legacy.collisions.some((other: any) => other.normalized === collision.normalized),
        }))
      : [];

    const motionStatus = (arm: any): Status => {
      if (!arm?.media) return 'UNMEASURED';
      if (arm.media.motionCoverage < 1) return 'UNMEASURED';
      return arm.media.motionMax <= 2 ? 'PASS' : 'FAIL';
    };
    const hcStatus = (arm: any): Status => {
      if (!arm?.media) return 'UNMEASURED';
      if (arm.media.hcCoverage < 1) return 'UNMEASURED';
      return arm.media.deltaMax <= 2 ? 'PASS' : 'FAIL';
    };

    sites[site.slug] = {
      class: site.class,
      arms,
      newNormalizedTargets,
      collisionReconciliation,
      checks: {
        no_regression_vs_legacy: identityProblems.length > 0
          ? 'FAIL'
          : newNormalizedTargets.length === 0 ? 'PASS' : 'FAIL',
        semantic_coverage_not_lower: canonical && legacy
          ? (canonical.semantic.coverage >= legacy.semantic.coverage ? 'PASS' : 'FAIL')
          : 'UNMEASURED',
        overflow_not_increased: canonical?.summary && legacy?.summary
          ? (canonical.summary.textOverflowNodes <= legacy.summary.textOverflowNodes ? 'PASS' : 'FAIL')
          : 'UNMEASURED',
        hcerror_within_2px: hcStatus(canonical),
        motion_differential: motionStatus(canonical),
        no_new_compound_media_collision: identityProblems.length > 0
          ? 'FAIL'
          : canonical && legacy
            ? (collisionReconciliation.every((entry: any) => entry.alsoInLegacy) ? 'PASS' : 'FAIL')
            : 'UNMEASURED',
      },
    };
    allStatuses.push(...Object.values(sites[site.slug].checks) as Status[]);
  }

  const collins = exists(path.join(ROOT, 'runs/demo/wearecollins-v3/stage6-report-v3.json'))
    ? read(path.join(ROOT, 'runs/demo/wearecollins-v3/stage6-report-v3.json'))
    : null;
  const collinsViolations = collins ? violationsOf(collins).length : null;
  const collinsStatus: Status = collins && collins.verdict === 'PASS' && collinsViolations === 0 ? 'PASS' : 'FAIL';
  allStatuses.push(collinsStatus);

  const statuses = { collins_retained: collinsStatus, ...Object.fromEntries(
    SITES.flatMap((site) => Object.entries(sites[site.slug].checks).map(
      ([rule, status]) => [`${site.slug}.${rule}`, status as Status],
    )),
  ) } as Record<string, Status>;
  const allPass = Object.values(statuses).every((status) => status === 'PASS');

  const verification = {
    stage: '7.1 (evidence reconciliation)',
    date: new Date().toISOString().slice(0, 10),
    policy: {
      statuses: 'PASS = evidence complete and within threshold; FAIL = measured violation/regression; UNMEASURED = insufficient evidence (never counted as success)',
      thresholds: {
        hcerror_px: 2,
        motion_px_per_grid_step: 2,
        motion_noise_floor_source: 'fixed threshold; replication-based motion noise floor not yet estimated',
      },
      violation_comparison: 'type + severity + normalized logical-media target (synthetic __content/__poster map to host); equal counts with different targets are NOT cancelled',
      semantic_coverage: 'same reference primary-node set for both arms (canonicalClassOf)',
      identity: 'per-site/arm identity.json with commit + sha256 of reference/candidate/report/summary; mismatch fails the audit',
    },
    identityProblems,
    statuses,
    allPass,
    sites,
    collins: collins ? { verdict: collins.verdict, violations: collinsViolations } : null,
    knownLimitations: [
      'foodnia and moremedia-r were used to fix the method; they are a development/regression set, not untouched held-out sites',
      'motion reference is now observable for lone media (sourceNodeId fallback), but candidate sampling limits coverage on foodnia (3/14 measured) -> UNMEASURED',
      'semantic coverage compares id presence over the reference primary set; candidate-only layer nodes are not counted as added coverage',
    ],
  };
  fs.writeFileSync(path.join(OUT_DIR, 'verification.json'), JSON.stringify(verification, null, 2));

  const lines = [
    '# Stage 7.1 — evidence reconciliation',
    '',
    `Generated: ${verification.date}`,
    '',
    '| Check | Status |',
    '|---|---|',
    ...Object.entries(statuses).map(([key, status]) => `| ${key} | ${status} |`),
    `| **allPass** | **${allPass ? 'PASS' : 'FAIL'}** |`,
    '',
    '## Collision reconciliation (foodnia)',
    '',
  ];
  for (const entry of sites.foodnia.collisionReconciliation) {
    lines.push(`- canonical \`${entry.target}\` (${entry.actual}) — alsoInLegacy=${entry.alsoInLegacy}`);
  }
  for (const entry of sites['moremedia-r'].collisionReconciliation) {
    lines.push(`- moremedia-r canonical \`${entry.target}\` — alsoInLegacy=${entry.alsoInLegacy}`);
  }
  lines.push('', '## Motion coverage', '');
  lines.push('| Site | Arm | measured/total | coverage | motionMax | status |');
  lines.push('|---|---|---|---|---|---|');
  for (const site of SITES) {
    for (const arm of ARMS) {
      const a = sites[site.slug].arms[arm];
      if (!a?.media) continue;
      lines.push(`| ${site.slug} | ${arm} | ${a.media.motionMeasured}/${a.media.motionMeasured + a.media.motionUnmeasured} | ${a.media.motionCoverage} | ${a.media.motionMax} | ${site === SITES[0] && arm === 'canonical' ? sites[site.slug].checks.motion_differential : ''} |`);
    }
  }
  lines.push('', '## Known limitations', '');
  for (const item of verification.knownLimitations) lines.push(`- ${item}`);
  lines.push('');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), lines.join('\n'));

  console.log(`[stage7.1] allPass=${allPass}`);
  for (const [key, status] of Object.entries(statuses)) console.log(`[stage7.1]   ${key}: ${status}`);
  if (identityProblems.length > 0) console.log('[stage7.1] identity problems:', identityProblems.join('; '));
  if (!allPass) process.exitCode = 1;
}

main();
