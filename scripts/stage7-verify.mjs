#!/usr/bin/env node
/**
 * Stage 7 verification — cross-site generalization.
 *
 * Compares canonical vs legacy arms on the held-out cohort and checks the
 * pre-registered acceptance rules, then writes runs/stage7/verification.json
 * and summary.md.
 *
 * Usage: node scripts/stage7-verify.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(ROOT, 'runs/stage7');
const SITES = [
  { slug: 'foodnia', class: 'native-video', suffix: '-stage7' },
  { slug: 'moremedia-r', class: 'native-video', suffix: '-stage7' },
];

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);
const round = (v) => (v === undefined || v === null ? v : Math.round(v * 1000) / 1000);

function violationsOf(report) {
  const out = [];
  for (const channel of ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation', 'media_evaluation']) {
    for (const violation of report[channel]?.violations ?? []) {
      out.push({ channel, type: violation.type, severity: violation.severity, target: violation.target });
    }
  }
  return out;
}

function summarize(report) {
  return {
    verdict: report.verdict,
    fidelity: round(report.fidelity_score),
    dtw: round(report.kinematic_evaluation?.dtw_cost),
    epr: round(report.topological_evaluation?.epr),
    color: round(report.appearance_evaluation?.color_fidelity),
    typography: round(report.appearance_evaluation?.typography_fidelity),
    violations: violationsOf(report).length,
    violationTypes: violationsOf(report).reduce((acc, v) => {
      const key = `${v.type}/${v.severity}`;
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {}),
    missingPrimary: (report.topological_evaluation?.missing
      ? ['semantic', 'media_host', 'structural'].reduce(
          (sum, key) => sum + (report.topological_evaluation.missing[key]?.length ?? 0), 0)
      : 0),
    media: report.media_evaluation?.diagnostics
      ? {
          readiness: report.media_evaluation.diagnostics.reference_readiness,
          gateEligible: report.media_evaluation.diagnostics.gate_eligible,
          deltaMax: report.media_evaluation.diagnostics.host_content_delta_max,
          motionMax: report.media_evaluation.diagnostics.motion_coupling_max,
          motionUnmeasured: report.media_evaluation.diagnostics.motion_unmeasured_count,
          phaseConflation: report.media_evaluation.diagnostics.phase_conflation_count,
          contentMissing: report.media_evaluation.diagnostics.content_missing_count,
          posterMissing: report.media_evaluation.diagnostics.poster_missing_count,
          violations: (report.media_evaluation.violations ?? []).map((v) => `${v.type}/${v.severity}`),
        }
      : null,
  };
}

function siteSummary(slug) {
  // Stable per-site copies (runs/eval-stage7/summary*.json saling menimpa
  // karena satu direktori dipakai semua arm).
  const pick = (arm) => {
    const p = path.join(ROOT, `runs/stage7/${slug}-${arm}-summary.json`);
    if (!exists(p)) return null;
    const entry = read(p).reports.find((r) => r.slug === slug);
    if (!entry) return null;
    return {
      semanticTraced: entry.dataNodesTraced,
      semanticDom: entry.dataNodesDom,
      candidateDocHeight: entry.candidateDocHeight,
      referenceDocHeight: entry.referenceDocHeight,
      textOverflow: `${entry.textOverflowNodes}/${entry.textNodes}`,
      context: entry.contextStatus,
      errors: entry.errors,
      arm,
    };
  };
  return { canonical: pick('canonical'), legacy: pick('legacy') };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cohort = exists(path.join(OUT_DIR, 'media-cohort.json')) ? read(path.join(OUT_DIR, 'media-cohort.json')) : null;
  const sites = {};

  for (const site of SITES) {
    const canonical = read(path.join(ROOT, `runs/eval-stage7/${site.slug}/report-v3${site.suffix}.json`));
    const legacy = read(path.join(ROOT, `runs/eval-stage7/${site.slug}/report-v3${site.suffix}-legacy.json`));
    const canonicalSummary = summarize(canonical);
    const legacySummary = summarize(legacy);
    const canonicalKeys = new Set(violationsOf(canonical).map((v) => `${v.type}/${v.severity}`));
    const legacyKeys = new Set(violationsOf(legacy).map((v) => `${v.type}/${v.severity}`));
    sites[site.slug] = {
      class: site.class,
      canonical: canonicalSummary,
      legacy: legacySummary,
      newViolationTypes: [...canonicalKeys].filter((key) => !legacyKeys.has(key)),
      removedViolationTypes: [...legacyKeys].filter((key) => !canonicalKeys.has(key)),
      arms: siteSummary(site.slug),
      // copy evidence into the tracked stage7 dir
      evidence: (() => {
        const copies = {
          [`${site.slug}-canonical-report-v3.json`]: `runs/eval-stage7/${site.slug}/report-v3${site.suffix}.json`,
          [`${site.slug}-legacy-report-v3.json`]: `runs/eval-stage7/${site.slug}/report-v3${site.suffix}-legacy.json`,
          [`${site.slug}-canonical-summary.json`]: `runs/eval-stage7/summary${site.suffix}.json`,
          [`${site.slug}-legacy-summary.json`]: `runs/eval-stage7/summary${site.suffix}-legacy.json`,
        };
        for (const [target, source] of Object.entries(copies)) {
          const src = path.join(ROOT, source);
          if (exists(src)) fs.copyFileSync(src, path.join(OUT_DIR, target));
        }
        return Object.keys(copies);
      })(),
    };
  }

  const collins = exists(path.join(ROOT, 'runs/demo/wearecollins-v3/stage6-report-v3.json'))
    ? summarize(read(path.join(ROOT, 'runs/demo/wearecollins-v3/stage6-report-v3.json')))
    : null;
  const fixtureGenerator = exists(path.join(ROOT, 'runs/fixtures-generator/summary.json'))
    ? read(path.join(ROOT, 'runs/fixtures-generator/summary.json')).results.map((r) => ({ fixture: r.fixture, allPass: r.allPass }))
    : null;

  const acceptance = {
    collins_retained: Boolean(collins && collins.verdict === 'PASS' && collins.violations === 0),
    no_regression_vs_legacy: Object.values(sites).every((site) =>
      site.newViolationTypes.length === 0 && site.canonical.violations <= site.legacy.violations),
    semantic_coverage_not_lower: Object.values(sites).every((site) =>
      site.arms.canonical && site.arms.legacy && site.arms.canonical.semanticTraced >= site.arms.legacy.semanticTraced),
    overflow_not_increased: Object.values(sites).every((site) =>
      site.arms.canonical && site.arms.legacy
      && site.arms.canonical.textOverflow.split('/')[0] <= site.arms.legacy.textOverflow.split('/')[0]),
    hcerror_within_2px: Object.values(sites).every((site) => site.canonical.media
      && site.canonical.media.gateEligible === false || site.canonical.media.deltaMax <= 2),
    motion_within_noise_floor: Object.values(sites).every((site) => site.canonical.media
      && site.canonical.media.motionMax <= 2),
    no_new_compound_media_collision: Object.values(sites).every((site) =>
      (site.canonical.violationTypes['COMPOUND_MEDIA_COLLISION/HIGH'] ?? 0)
        <= (site.legacy.violationTypes['COMPOUND_MEDIA_COLLISION/HIGH'] ?? 0)),
  };
  acceptance.allPass = Object.values(acceptance).every((value) => value === true);

  const verification = {
    stage: '7 (cross-site generalization)',
    date: new Date().toISOString().slice(0, 10),
    cohort: cohort
      ? { scanned: cohort.scanned, classes: cohort.classes }
      : null,
    heldOut: sites,
    collins,
    fixtureGenerator,
    acceptance,
    bugsFoundAndFixed: [
      'Math.max(...trajectory) overflowed the stack on 1M-sample pages -> loop-based min/max in metrics-v3',
      'motion coupling compared parent-relative residuals at different depths -> absolute document-frame motion on a shared progress grid',
      'native/replaced canonical hosts emitted a separate poster <img> layer -> duplicate media node + false COMPOUND_MEDIA_COLLISION; poster is now an attribute + data-media-poster marker (evaluator accepts the marker)',
      'a cluster whose content member equals the representative reused the host id (cookie overlay) -> deterministic synthetic <host>__content layer id',
      'bridge map_style crashed on multi-value border-radius (e.g. "0px 0px 8px") -> first-component parse guard',
    ],
  };
  fs.writeFileSync(path.join(OUT_DIR, 'verification.json'), JSON.stringify(verification, null, 2));

  const lines = [
    '# Stage 7 — cross-site generalization summary',
    '',
    `Generated: ${verification.date} · cohort scanned: ${cohort?.scanned ?? 'n/a'} traces`,
    '',
    '## Acceptance (pre-registered)',
    '',
    '| Rule | Result |',
    '|---|---|',
    ...Object.entries(acceptance).filter(([key]) => key !== 'allPass').map(([key, value]) => `| ${key} | ${value ? 'PASS' : 'FAIL'} |`),
    `| **all** | **${acceptance.allPass ? 'PASS' : 'FAIL'}** |`,
    '',
    '## Held-out sites (canonical vs legacy)',
    '',
    '| Site | Class | Arm | Verdict | Fidelity | EPR | Violations | docH (ref→gen) | Semantic | Media (readiness/deltaMax/motionMax) |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const [slug, site] of Object.entries(sites)) {
    for (const arm of ['canonical', 'legacy']) {
      const s = site[arm];
      const arms = site.arms[arm];
      lines.push(`| ${slug} | ${site.class} | ${arm} | ${s.verdict} | ${s.fidelity} | ${s.epr} | ${s.violations} | ${arms?.referenceDocHeight}→${arms?.candidateDocHeight} | ${arms?.semanticTraced}/${arms?.semanticDom} | ${s.media ? `${s.media.readiness}/${s.media.deltaMax}/${s.media.motionMax}` : '—'} |`);
    }
  }
  lines.push('', '## Bugs found and fixed during Stage 7', '');
  for (const bug of verification.bugsFoundAndFixed) lines.push(`- ${bug}`);
  lines.push('');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), lines.join('\n'));

  console.log(`[stage7] allPass=${acceptance.allPass}`);
  for (const [key, value] of Object.entries(acceptance)) {
    if (key !== 'allPass') console.log(`[stage7]   ${key}: ${value}`);
  }
  if (!acceptance.allPass) process.exitCode = 1;
}

main();
