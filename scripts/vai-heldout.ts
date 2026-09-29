#!/usr/bin/env node
/**
 * Viewport-anchor held-out (stage vai-hold, lock v9).
 * Situs: mux-home + written-in-the-stars, direkam ulang sensor P4
 * (runs/site-vai-hold) + bridge -> runs/demo-vai-hold. BUKAN dev.
 *
 * Arm (opt-in, default tak diubah): current | allow (M3 kontrol) |
 * rootonly (M1) | rootonly-pretx (M1+M2 kandidat promosi).
 * Pinned roots = auto-deteksi dari spec arm current
 * (layout.position == 'fixed'), bukan hardcoded moremedia-r.
 *
 * Kriteria §4 per situs: sensitivitas fix geometri, 0 FP anchor-flow,
 * determinisme (spec sha 2x build identik), non-regresi fidelity/EPR.
 *
 * Usage: npx tsx scripts/vai-heldout.ts [--slugs mux-home,written-in-the-stars]
 *          [--arms current,allow,rootonly,rootonly-pretx] [--skip-build]
 *          (--skip-build = ukur ulang dari artefak yang sudah ada)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildSTDIR, type BuildSTDIROptions } from '../src/dsl/build-stdir.js';
import { diagnoseAnchorFlow, diagnoseGeometry, GEOMETRY_DISPLACEMENT_TOL_PX } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEMO = path.join(ROOT, 'runs', 'demo-vai-hold');
const OUT = path.join(ROOT, 'runs', 'vai-track');
const HOLD_DIR = path.join(OUT, 'hold');

const argv = process.argv.slice(2);
const argValue = (flag: string, fallback: string): string => {
  const i = argv.indexOf(flag);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
};
const SLUGS = argValue('--slugs', 'mux-home,written-in-the-stars').split(',').map((s) => s.trim()).filter(Boolean);
const ARMS: Record<string, BuildSTDIROptions> = {
  current: {},
  allow: { fixedGuard: 'allow-constant-transform' },
  rootonly: { fixedSubtree: 'root-only' },
  'rootonly-pretx': { fixedSubtree: 'root-only', measuredInset: 'pre-transform' },
  sticky: { stickySupport: 'detect' },
  // Kontrak A — arm eksperimen anchoring-vs-animasi (MEASUREMENT_CONTRACT §5):
  // fakta sensor pos='fixed' + transform diizinkan; sisanya default (root-only,
  // pretx, sticky detect). Tidak dipromosikan tanpa perbandingan berlabel.
  sensor: { fixedGuard: 'sensor-anchored' },
};
const ARM_NAMES = argValue('--arms', Object.keys(ARMS).join(',')).split(',').map((s) => s.trim()).filter((s) => s in ARMS);
const SKIP_BUILD = argv.includes('--skip-build');
const TOL = GEOMETRY_DISPLACEMENT_TOL_PX;

function sh(command: string, args: string[], env: Record<string, string> = {}): void {
  const r = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${(r.stderr || r.stdout || '').slice(-3000)}`);
}

function walkSpec(spec: any): Map<string, { node: any; parent: string | null }> {
  const out = new Map<string, { node: any; parent: string | null }>();
  const walk = (node: any, parent: string | null): void => {
    out.set(node.id, { node, parent });
    for (const child of node.children ?? []) walk(child, node.id);
  };
  walk(spec.root, null);
  return out;
}

function violationCounts(report: any): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const ch of ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation'])
    for (const v of report?.[ch]?.violations ?? []) counts[v.type] = (counts[v.type] ?? 0) + 1;
  return counts;
}

function fixedRootsOf(spec: any): string[] {
  const by = walkSpec(spec);
  const roots: string[] = [];
  for (const [id, { node, parent }] of by) {
    if (node?.layout?.position !== 'fixed') continue;
    let a = parent;
    let nested = false;
    while (a) {
      if (by.get(a)?.node?.layout?.position === 'fixed') { nested = true; break; }
      a = by.get(a)?.parent ?? null;
    }
    if (!nested) roots.push(id);
  }
  return roots;
}

function measure(reference: any, spec: any, candidate: any, report: any, roots: string[]) {
  const refBy = new Map<string, any>(reference.elements.map((e: any) => [e.id, e]));
  const candBy = new Map<string, any>(candidate.elements.map((e: any) => [e.id, e]));
  const specBy = walkSpec(spec);
  const subtrees: Record<string, any> = {};
  for (const rootId of roots) {
    const allIds = reference.elements.map((e: any) => e.id).filter((id: string) => id === rootId || id.startsWith(`${rootId}.`));
    const ids = allIds.filter((id: string) => specBy.has(id));
    let matched = 0; let displaced = 0; let missing = 0;
    const worst: Array<[string, number, number]> = [];
    for (const id of ids) {
      const r = refBy.get(id); const c = candBy.get(id);
      if (!c) { missing += 1; continue; }
      const dx = c.rect[0] - r.rect[0]; const dy = c.rect[1] - r.rect[1];
      if (Math.abs(dx) <= TOL && Math.abs(dy) <= TOL) matched += 1;
      else { displaced += 1; worst.push([id, Math.round(dx), Math.round(dy)]); }
    }
    worst.sort((a, b) => Math.abs(b[1]) + Math.abs(b[2]) - Math.abs(a[1]) - Math.abs(a[2]));
    subtrees[rootId] = { nodes: ids.length, pruned: allIds.length - ids.length, matched, displaced, missing, worst: worst.slice(0, 3) };
  }
  const alignmentTargets = (report?.topological_evaluation?.violations ?? [])
    .filter((v: any) => v.type === 'ALIGNMENT_DRIFT' || v.type === 'ALIGNMENT_INVERSION').map((v: any) => v.target);
  const geometry = diagnoseGeometry(reference, candidate, { tolerancePx: TOL, alignmentTargets });
  const { hits: anchorFlow, coverage: anchorFlowCoverage } = diagnoseAnchorFlow(reference, candidate);
  return {
    fixedRoots: roots,
    subtrees,
    diagnostics: {
      anchorFlow: anchorFlow.map((d) => ({ target: d.target, tag: d.tag, refSpan: d.refSpan, genSpan: d.genSpan, genOwnTy: d.genOwnTy })),
      anchorFlowCoverage,
      geometry: { compared: geometry.compared, displaced: geometry.displaced, netNew: geometry.netNew, overlapAlignment: geometry.overlapAlignment, roots: geometry.roots.slice(0, 5) },
    },
    evaluator: {
      verdict: report?.verdict ?? null,
      fidelity: report?.fidelity_score ?? null,
      epr: report?.topological_evaluation?.epr ?? null,
      violations: violationCounts(report),
    },
  };
}

function runArm(slug: string, reference: any, suffix: string, options: BuildSTDIROptions) {
  fs.mkdirSync(path.join(HOLD_DIR, slug), { recursive: true });
  const specPath = path.join(HOLD_DIR, slug, `stdir${suffix}.json`);
  const evalOut = path.join(HOLD_DIR, 'eval');
  if (SKIP_BUILD) {
    return {
      spec: JSON.parse(fs.readFileSync(specPath, 'utf8')),
      candidate: JSON.parse(fs.readFileSync(path.join(evalOut, slug, `candidate${suffix}`, 'trace.json'), 'utf8')),
      report: JSON.parse(fs.readFileSync(path.join(evalOut, slug, `report-v3${suffix}.json`), 'utf8')),
    };
  }
  const { spec } = buildSTDIR(structuredClone(reference), { slugDir: path.join(DEMO, slug), ...options });
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const outDir = path.join('src', 'generated', `${slug}${suffix}`);
  sh('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.relative(ROOT, specPath), '--out', outDir]);
  sh('npx', ['tsx', 'src/eval/run.ts', '--variants', slug, '--ref-dir', path.relative(ROOT, HOLD_DIR), '--suffix', suffix],
    { EVAL_ARM: 'canonical', EVAL_OUT_DIR: path.relative(ROOT, evalOut), NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=8192' });
  return {
    spec,
    candidate: JSON.parse(fs.readFileSync(path.join(evalOut, slug, `candidate${suffix}`, 'trace.json'), 'utf8')),
    report: JSON.parse(fs.readFileSync(path.join(evalOut, slug, `report-v3${suffix}.json`), 'utf8')),
  };
}

async function main(): Promise<void> {
  fs.mkdirSync(HOLD_DIR, { recursive: true });
  const prevPath = path.join(OUT, 'heldout-vai-hold.json');
  const prev = fs.existsSync(prevPath) ? JSON.parse(fs.readFileSync(prevPath, 'utf8')) : {};
  const results: Record<string, any> = { generatedAt: new Date().toISOString(), stage: 'vai-hold', lock: 10, arms: [...new Set([...(prev.arms ?? []), ...ARM_NAMES])], tolerancePx: TOL, sites: { ...(prev.sites ?? {}) } };
  for (const slug of SLUGS) {
    const reference = JSON.parse(fs.readFileSync(path.join(DEMO, slug, 'trace.json'), 'utf8'));
    const meta = reference.metadata ?? {};
    fs.mkdirSync(path.join(HOLD_DIR, slug), { recursive: true });
    fs.copyFileSync(path.join(DEMO, slug, 'trace.json'), path.join(HOLD_DIR, slug, 'trace.json'));
    const prevSite = (results.sites as Record<string, any>)[slug] ?? {};
    const site: Record<string, any> = { sensor: { maxScroll: meta.maxScroll ?? null, tail: meta.scrollTailSamples ?? null, complete: meta.scrollComplete ?? null, elements: reference.elements.length }, arms: { ...(prevSite.arms ?? {}) } };
    // Determinisme: build spec rootonly-pretx 2x, bandingkan sha root+kinetics.
    const sha = (o: any): string => createHash('sha256').update(JSON.stringify(o)).digest('hex');
    const s1 = buildSTDIR(structuredClone(reference), { slugDir: path.join(DEMO, slug), ...ARMS['rootonly-pretx'] }).spec;
    const s2 = buildSTDIR(structuredClone(reference), { slugDir: path.join(DEMO, slug), ...ARMS['rootonly-pretx'] }).spec;
    const det = sha({ root: s1.root, kinetics: s1.kinetics }) === sha({ root: s2.root, kinetics: s2.kinetics });
    site.determinism = { rootonly_pretx_spec_identical_2x: det };
    console.log(`[heldout] ${slug}: determinism rootonly-pretx 2x = ${det ? 'IDENTICAL' : 'DIFFER'}`);
    let roots: string[] = [];
    for (const arm of ARM_NAMES) {
      console.log(`[heldout] ${slug} arm ${arm} ...`);
      const { spec, candidate, report } = runArm(slug, reference, `-hold-${arm}`, ARMS[arm]!);
      if (arm === 'current') roots = fixedRootsOf(spec);
      if (roots.length === 0) {
        // Validasi parsial (--arms tanpa current): pakai spec current tersimpan.
        const curPath = path.join(HOLD_DIR, slug, 'stdir-hold-current.json');
        if (fs.existsSync(curPath)) roots = fixedRootsOf(JSON.parse(fs.readFileSync(curPath, 'utf8')));
      }
      const m = measure(reference, spec, candidate, report, roots);
      site.arms[arm] = { options: ARMS[arm], ...m };
      console.log(`[heldout]   ${arm}: roots=${roots.length} displaced geometry=${m.diagnostics.geometry.displaced}/${m.diagnostics.geometry.compared} netNew=${m.diagnostics.geometry.netNew} anchorFlow=${m.diagnostics.anchorFlow.length} fidelity=${m.evaluator.fidelity} epr=${m.evaluator.epr} violations=${JSON.stringify(m.evaluator.violations)}`);
    }
    results.sites[slug] = site;
  }
  fs.writeFileSync(path.join(OUT, 'heldout-vai-hold.json'), JSON.stringify(results, null, 2));
  console.log(`[heldout] wrote runs/vai-track/heldout-vai-hold.json`);
}

void main().catch((e) => { console.error(`[heldout] fatal: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); process.exitCode = 1; });
