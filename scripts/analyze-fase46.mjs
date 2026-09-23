#!/usr/bin/env node
/**
 * Fase 4.6 analysis (review items 1-3): turns evaluation summaries into the
 * measured tables used by the manuscript.
 *
 * Sections:
 *   A. Typographic capture ablation: det vs det2 and llm vs llm2 on the refreshed
 *      cohort (letter-spacing / text-transform / case-folded GBP pairing).
 *   B. Direct-to-JSX vision baseline vs the pipeline arms on the paired subset.
 *   C. Responsive width sweep: RCIw + per-breakpoint horizontal spill for every arm.
 *
 * Usage: node scripts/analyze-fase46.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const EVAL_V2 = 'runs/eval-v2';
const EVAL_DIRECT = 'runs/eval-direct';
const EVAL_GENERIC = 'runs/eval-generic';
const EVAL_SAMEVISIT = 'runs/eval-samevisit';
const BENCH2 = 'runs/bench2';
const SUBSET = JSON.parse(fs.readFileSync('runs/eval/ablation-arms.json', 'utf8')).variants;

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const summary = (dir, suffix) => readJson(path.join(dir, `summary-93${suffix}.json`))?.reports ?? null;

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const median = (values) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const fmt = (value, digits = 3) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'n/a');

const overflow = (reports) => {
  const nodes = reports.reduce((sum, report) => sum + (report.textNodes ?? 0), 0);
  const bad = reports.reduce((sum, report) => sum + (report.textOverflowNodes ?? 0), 0);
  return nodes ? bad / nodes : 0;
};
const docErr = (reports) => {
  const errors = reports.map((report) => Math.abs((report.candidateDocHeight ?? 0) - (report.referenceDocHeight ?? 0)));
  const relative = reports
    .filter((report) => (report.referenceDocHeight ?? 0) > 0)
    .map((report) => Math.abs((report.candidateDocHeight ?? 0) - (report.referenceDocHeight ?? 0)) / report.referenceDocHeight);
  return { mean: mean(errors), median: median(errors), max: Math.max(0, ...errors), relMean: mean(relative), relMedian: median(relative) };
};
const spill = (reports, width) => {
  const nodes = reports.reduce((sum, report) => sum + (report.overflowByWidth?.[width]?.nodes ?? 0), 0);
  const bad = reports.reduce((sum, report) => sum + (report.overflowByWidth?.[width]?.bad ?? 0), 0);
  return nodes ? bad / nodes : null;
};

const armRow = (label, reports) => {
  if (!reports || reports.length === 0) return null;
  const eligible = reports.filter((report) => (report.gbpSamples ?? 0) > 0 && typeof report.gbp === 'number');
  const em = reports.filter((report) => (report.gbpEmSamples ?? 0) > 0 && typeof report.gbpEm === 'number');
  const kvf = reports.filter((report) => typeof report.kvf === 'number');
  const err = docErr(reports);
  return {
    label,
    n: reports.length,
    gbp: mean(eligible.map((report) => report.gbp)),
    gbpMedian: median(eligible.map((report) => report.gbp)),
    gbpKeys: eligible.reduce((sum, report) => sum + (report.gbpSamples ?? 0), 0),
    gbpCov: mean(eligible.map((report) => report.gbpCoverage ?? 0)),
    gbpEm: mean(em.map((report) => report.gbpEm)),
    gbpEmMedian: median(em.map((report) => report.gbpEm)),
    gbpEmKeys: em.reduce((sum, report) => sum + (report.gbpEmSamples ?? 0), 0),
    kvf: mean(kvf.map((report) => report.kvf)),
    overflow: overflow(reports),
    spill390: spill(reports, '390'),
    spill768: spill(reports, '768'),
    spill1024: spill(reports, '1024'),
    rciw: mean(reports.filter((report) => typeof report.rciWidths === 'number').map((report) => report.rciWidths)),
    docErr: err.mean,
    docErrRel: err.relMean,
    kvfRaw: reports.filter((report) => typeof report.kvfRaw === 'number').length > 0
      ? mean(reports.filter((report) => typeof report.kvfRaw === 'number').map((report) => report.kvfRaw))
      : null,
    ktfRaw: reports.filter((report) => typeof report.ktfWinRaw === 'number').length > 0
      ? mean(reports.filter((report) => typeof report.ktfWinRaw === 'number').map((report) => report.ktfWinRaw))
      : null,
  };
};

const table = (rows, columns) => {
  if (rows.length === 0) return '(no data yet)';
  const header = columns.map((column) => column.title);
  const body = rows.map((row) => columns.map((column) => column.value(row)));
  const widths = header.map((title, index) => Math.max(title.length, ...body.map((cellsWith) => String(cellsWith[index]).length)));
  const line = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join(' | ');
  return [line(header), widths.map((width) => '-'.repeat(width)).join('-|-'), ...body.map(line)].join('\n');
};

const paired = (before, after, pick) => {
  const beforeById = new Map((before ?? []).map((report) => [report.slug, report]));
  const pairs = (after ?? [])
    .map((report) => ({ slug: report.slug, before: beforeById.get(report.slug), after: report }))
    .filter((pair) => pair.before && typeof pick(pair.before) === 'number' && typeof pick(pair.after) === 'number');
  const deltas = pairs.map((pair) => pick(pair.after) - pick(pair.before));
  return {
    n: pairs.length,
    deltaMean: mean(deltas),
    deltaMedian: median(deltas),
    wins: deltas.filter((delta) => delta > 0.01).length,
    ties: deltas.filter((delta) => Math.abs(delta) <= 0.01).length,
    losses: deltas.filter((delta) => delta < -0.01).length,
    best: pairs
      .map((pair) => ({ slug: pair.slug, delta: pick(pair.after) - pick(pair.before) }))
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 3),
  };
};

// --- tracking prevalence in the refreshed cohort ------------------------------
function trackingStats() {
  const sites = [];
  if (!fs.existsSync(BENCH2)) return sites;
  for (const entry of fs.readdirSync(BENCH2, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const trace = readJson(path.join(BENCH2, entry.name, 'trace.json'));
    if (!trace) continue;
    const styled = trace.elements.filter((element) => element.style);
    const withLs = styled.filter((element) => element.style.ls !== undefined).length;
    const withTt = styled.filter((element) => element.style.tt).length;
    sites.push({ slug: entry.name, elements: trace.elements.length, lsShare: styled.length ? withLs / styled.length : 0, ttShare: styled.length ? withTt / styled.length : 0 });
  }
  return sites;
}

const lines = ['# Fase 4.6 — measured analysis', '', `generated: ${new Date().toISOString()}`, ''];

// --- A. tracking ablation -----------------------------------------------------
const det = summary(EVAL_V2, '-det');
const det2 = summary(EVAL_V2, '-det2');
const llm = summary(EVAL_V2, '-llm');
const llm2 = summary(EVAL_V2, '-llm2');
const tracking = trackingStats();
const trackedSites = new Set(tracking.filter((site) => site.lsShare > 0).map((site) => site.slug));
const det2Tracked = (det2 ?? []).filter((report) => trackedSites.has(report.slug));
const det2Untracked = (det2 ?? []).filter((report) => !trackedSites.has(report.slug));

lines.push('## A. Typographic capture ablation (letter-spacing / text-transform)', '');
const trackingRows = [det, det2, llm, llm2].map((reports, index) => armRow(['det (Fase 4.5 traces)', 'det2 (Fase 4.6 traces)', 'llm (Fase 4.5 traces)', 'llm2 (Fase 4.6 traces)'][index], reports)).filter(Boolean);
lines.push(table(trackingRows, [
  { title: 'arm', value: (row) => row.label },
  { title: 'n', value: (row) => row.n },
  { title: 'GBP', value: (row) => fmt(row.gbp) },
  { title: 'GBPmed', value: (row) => fmt(row.gbpMedian) },
  { title: 'keys', value: (row) => row.gbpKeys },
  { title: 'cov', value: (row) => fmt(row.gbpCov) },
  { title: 'GBPem', value: (row) => fmt(row.gbpEm) },
  { title: 'em med', value: (row) => fmt(row.gbpEmMedian) },
  { title: 'em keys', value: (row) => row.gbpEmKeys },
  { title: 'KVF', value: (row) => fmt(row.kvf) },
  { title: 'overflow', value: (row) => `${(row.overflow * 100).toFixed(2)}%` },
  { title: 'spill390', value: (row) => (row.spill390 === null ? 'n/a' : `${(row.spill390 * 100).toFixed(1)}%`) },
  { title: 'docH err', value: (row) => `${Math.round(row.docErr)}px` },
]));

if (det2Tracked.length > 0) {
  const rows = [armRow('det2 · tracking>0', det2Tracked), armRow('det2 · tracking=0', det2Untracked)].filter(Boolean);
  lines.push('', 'Sites with captured letter-spacing (refreshed cohort):', '', table(rows, [
    { title: 'subset', value: (row) => row.label },
    { title: 'n', value: (row) => row.n },
    { title: 'GBP', value: (row) => fmt(row.gbp) },
    { title: 'GBPem', value: (row) => fmt(row.gbpEm) },
    { title: 'overflow', value: (row) => `${(row.overflow * 100).toFixed(2)}%` },
  ]));
}
const pairDet = paired(det, det2, (report) => report.gbpEm);
const pairLlm = paired(llm, llm2, (report) => report.gbpEm);
lines.push(
  '',
  `det → det2 GBPem: n=${pairDet.n} Δmean=${fmt(pairDet.deltaMean)} Δmedian=${fmt(pairDet.deltaMedian)} wins/ties/losses=${pairDet.wins}/${pairDet.ties}/${pairDet.losses}`,
  `  best: ${pairDet.best.map((entry) => `${entry.slug} ${entry.delta >= 0 ? '+' : ''}${entry.delta.toFixed(3)}`).join(', ')}`,
  `llm → llm2 GBPem: n=${pairLlm.n} Δmean=${fmt(pairLlm.deltaMean)} Δmedian=${fmt(pairLlm.deltaMedian)} wins/ties/losses=${pairLlm.wins}/${pairLlm.ties}/${pairLlm.losses}`,
  `  best: ${pairLlm.best.map((entry) => `${entry.slug} ${entry.delta >= 0 ? '+' : ''}${entry.delta.toFixed(3)}`).join(', ')}`,
);
const trackedCount = tracking.filter((site) => site.lsShare > 0).length;
const ttCount = tracking.filter((site) => site.ttShare > 0).length;
lines.push(
  '',
  `Cohort tracking prevalence (bench2 traces, ${tracking.length} sites): ` +
    `${trackedCount} sites (${((trackedCount / Math.max(1, tracking.length)) * 100).toFixed(1)}%) carry letter-spacing; ` +
    `${ttCount} sites carry text-transform.`,
);

lines.push('', '## B. Direct-to-JSX vision baseline vs pipeline (16-site paired subset)', '');
const directArms = [
  ['-direct-qwen', 'direct · qwen3.8-flash'],
  ['-direct-ds', 'direct · deepseek-v4.1-flash'],
];
const directRows = [];
for (const [suffix, label] of directArms) {
  const reports = summary(EVAL_DIRECT, suffix);
  const subset = (reports ?? []).filter((report) => SUBSET.includes(report.slug));
  const row = armRow(label, subset);
  if (row) directRows.push({ ...row, label: `${label} (N=${subset.length})` });
}
for (const [reports, label] of [[det, 'pipeline det'], [llm, 'pipeline llm']]) {
  const subset = (reports ?? []).filter((report) => SUBSET.includes(report.slug));
  const row = armRow(label, subset);
  if (row) directRows.push(row);
}
lines.push(table(directRows, [
  { title: 'arm', value: (row) => row.label },
  { title: 'n', value: (row) => row.n },
  { title: 'KVF', value: (row) => fmt(row.kvf) },
  { title: 'KVF raw', value: (row) => (row.kvfRaw === null ? '-' : fmt(row.kvfRaw)) },
  { title: 'KTF raw', value: (row) => (row.ktfRaw === null ? '-' : fmt(row.ktfRaw)) },
  { title: 'GBP', value: (row) => fmt(row.gbp) },
  { title: 'GBPem', value: (row) => fmt(row.gbpEm) },
  { title: 'overflow', value: (row) => `${(row.overflow * 100).toFixed(1)}%` },
  { title: 'spill390', value: (row) => (row.spill390 === null ? 'n/a' : `${(row.spill390 * 100).toFixed(1)}%`) },
  { title: 'docH err mean', value: (row) => `${Math.round(row.docErr)}px` },
  { title: 'docH rel', value: (row) => `${(row.docErrRel * 100).toFixed(1)}%` },
]));

// --- B2. generic-census comparison (same overflow definition for all arms) ----
const genericDet = summary(EVAL_GENERIC, '-det');
const genericLlm = summary(EVAL_GENERIC, '-llm');
const genericRows = [];
for (const [reports, label] of [[genericDet, 'pipeline det'], [genericLlm, 'pipeline llm']]) {
  const subset = (reports ?? []).filter((report) => SUBSET.includes(report.slug));
  const row = armRow(`${label} · generic census`, subset);
  if (row) genericRows.push(row);
}
for (const [suffix, label] of directArms) {
  const subset = (summary(EVAL_DIRECT, suffix) ?? []).filter((report) => SUBSET.includes(report.slug));
  const row = armRow(`${label} · generic census`, subset);
  if (row) genericRows.push(row);
}
if (genericRows.length > 0) {
  lines.push('', 'Overflow/spill under one census definition (generic element census for every arm):', '');
  lines.push(table(genericRows, [
    { title: 'arm', value: (row) => row.label },
    { title: 'n', value: (row) => row.n },
    { title: 'KVF', value: (row) => fmt(row.kvf) },
    { title: 'GBPem', value: (row) => fmt(row.gbpEm) },
    { title: 'overflow', value: (row) => `${(row.overflow * 100).toFixed(1)}%` },
    { title: 'spill390', value: (row) => (row.spill390 === null ? 'n/a' : `${(row.spill390 * 100).toFixed(1)}%`) },
    { title: 'spill768', value: (row) => (row.spill768 === null ? 'n/a' : `${(row.spill768 * 100).toFixed(1)}%`) },
    { title: 'docH err mean', value: (row) => `${Math.round(row.docErr)}px` },
  ]));
}

// --- D. same-visit control (refreshed traces vs same-day references) ---------
const sameDet2 = summary(EVAL_SAMEVISIT, '-det2');
const sameLlm2 = summary(EVAL_SAMEVISIT, '-llm2');
const subsetRows = (reports, label) => {
  const subset = (reports ?? []).filter((report) => SUBSET.includes(report.slug));
  const row = armRow(label, subset);
  return row;
};
const sameRows = [subsetRows(sameDet2, 'det2 · same-visit refs'), subsetRows(sameLlm2, 'llm2 · same-visit refs'), subsetRows(det2, 'det2 · legacy refs'), subsetRows(llm2, 'llm2 · legacy refs')].filter(Boolean);
lines.push('', '## D. Same-visit control (16-site subset): probe-visit drift check', '');
lines.push('The main tables use the Fase 4.5 reference traces (an earlier site visit). The refreshed probe captured different scroll keyframes for the same pages, which moves pin distances and therefore docH/KVF independent of the tracking change. This control re-evaluates the refreshed arms against same-visit references.', '');
lines.push(table(sameRows, [
  { title: 'arm', value: (row) => row.label },
  { title: 'n', value: (row) => row.n },
  { title: 'KVF', value: (row) => fmt(row.kvf) },
  { title: 'GBP', value: (row) => fmt(row.gbp) },
  { title: 'GBPem', value: (row) => fmt(row.gbpEm) },
  { title: 'docH err', value: (row) => `${Math.round(row.docErr)}px` },
  { title: 'overflow', value: (row) => `${(row.overflow * 100).toFixed(1)}%` },
]));

// --- C. width sweep (all arms, instrumented census) ---------------------------
lines.push('', '## C. Responsive width sweep (RCIw; horizontal spill at 390/768/1024px)', '');
const widthRows = [det, det2, llm, llm2].map((reports, index) => armRow(['det', 'det2', 'llm', 'llm2'][index], reports)).filter(Boolean);
lines.push(table(widthRows, [
  { title: 'arm', value: (row) => row.label },
  { title: 'RCIw', value: (row) => fmt(row.rciw) },
  { title: 'spill390', value: (row) => (row.spill390 === null ? 'n/a' : `${(row.spill390 * 100).toFixed(1)}%`) },
  { title: 'spill768', value: (row) => (row.spill768 === null ? 'n/a' : `${(row.spill768 * 100).toFixed(1)}%`) },
  { title: 'spill1024', value: (row) => (row.spill1024 === null ? 'n/a' : `${(row.spill1024 * 100).toFixed(1)}%`) },
]));

lines.push('');
const outFile = path.join(EVAL_V2, 'fase46-report.md');
fs.mkdirSync(EVAL_V2, { recursive: true });
fs.writeFileSync(outFile, lines.join('\n'));
console.log(lines.join('\n'));
console.log(`\n[analyze] wrote ${outFile}`);