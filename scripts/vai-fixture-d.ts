#!/usr/bin/env node
/**
 * Fase D — counterfactual constant-transform / nested-fixed pada rantai PRODUKSI
 * (sensor v3 → bridge → buildSTDIR → compiler → playground → probe → evaluator).
 * Track report-quality, dev saja, BUKAN held-out. Guard default TIDAK diubah:
 * setiap arm memakai opsi opt-in BuildSTDIROptions (lihat src/dsl/build-stdir.ts).
 *
 * Fixture fixtures/vai/d.html:
 *  - #pin-t : root pinned MANDIRI + transform konstan translateX(160px), tanpa
 *             leluhur fixed (pola q0.1.26 moremedia-r) — child .inner → cucu p/button.
 *  - #pin-p : root pinned mandiri TANPA transform (kontrol, pola q0.1.13).
 *  - #flow  : section flow biasa (kontrol negatif).
 *
 * Arm (semua opt-in):
 *  current              = perilaku saat ini
 *  allow                = fixedGuard allow-constant-transform            (M3)
 *  rootonly             = fixedSubtree root-only                          (M1)
 *  allow-rootonly       = M3 + M1
 *  rootonly-pretx       = M1 + M2 (tanpa menyentuh guard)
 *  allow-rootonly-pretx = M3 + M1 + measuredInset pre-transform           (M2)
 *
 * Ukuran per arm (bukan hanya fixedIds): Δrect kandidat vs referensi per peran
 * (geometri child/cucu), span viewportY kandidat (state.y) + flag p, jumlah
 * simpul subtree yang bergeser > 4 px, violation evaluator (anchor, drift,
 * collision), fidelity/EPR. `--dev moremedia-r` menjalankan arm yang sama pada
 * trace dev vai-c (subtree q0.1.13 & q0.1.26).
 *
 * Usage: npx tsx scripts/vai-fixture-d.ts [--serve-port 4311] [--skip-record]
 *          [--arms current,allow,...] [--dev moremedia-r] [--skip-fixture]
 *          [--tol 8] [--check-default <spec pra-perubahan>] [--skip-flow-pair] [--rediagnose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildSTDIR, type BuildSTDIROptions } from '../src/dsl/build-stdir.js';
import { createConfig, runProbe, closeAllBrowsers } from '../src/probe/extractor.js';
import { evaluateV3 } from '../src/eval/v3-adapter.js';
import { referenceEnvironment, candidateProbeSettings } from '../src/eval/protocol.js';
import { diagnoseAnchorFlow, diagnoseGeometry, referenceViewportSeries, GEOMETRY_DISPLACEMENT_TOL_PX } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FIXTURES = path.join(ROOT, 'fixtures', 'vai');
const OUT = path.join(ROOT, 'runs', 'vai-track');
const D_DIR = path.join(OUT, 'd');
const RECORD_DIR = path.join(OUT, 'record-d');

const argv = process.argv.slice(2);
const argValue = (flag: string, fallback: string): string => {
  const index = argv.indexOf(flag);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};
const PORT = Number.parseInt(argValue('--serve-port', '4311'), 10);
const SKIP_RECORD = argv.includes('--skip-record');
const SKIP_FIXTURE = argv.includes('--skip-fixture');
const DEV_SLUG = argv.includes('--dev') ? argValue('--dev', 'moremedia-r') : '';

const ARMS: Record<string, BuildSTDIROptions> = {
  current: {},
  allow: { fixedGuard: 'allow-constant-transform' },
  rootonly: { fixedSubtree: 'root-only' },
  'allow-rootonly': { fixedGuard: 'allow-constant-transform', fixedSubtree: 'root-only' },
  'rootonly-pretx': { fixedSubtree: 'root-only', measuredInset: 'pre-transform' },
  'allow-rootonly-pretx': { fixedGuard: 'allow-constant-transform', fixedSubtree: 'root-only', measuredInset: 'pre-transform' },
  sticky: { stickySupport: 'detect' },
};
const ARM_NAMES = argValue('--arms', Object.keys(ARMS).join(',')).split(',').map((s) => s.trim()).filter((s) => s in ARMS);

// Toleransi geometri: default 8 px = epsilon stabilitas viewport (refAnchored) dan
// GEOMETRY_DISPLACEMENT_TOL_PX; BUKAN 4 px ALIGNMENT_DRIFT lateral, bukan 3 px HCError media.
const TOL = Number.parseInt(argValue('--tol', String(GEOMETRY_DISPLACEMENT_TOL_PX)), 10);
const CHECK_DEFAULT = argv.includes('--check-default') ? argValue('--check-default', '') : '';
const SKIP_FLOW_PAIR = argv.includes('--skip-flow-pair');
// --rediagnose: hitung ulang measure()/diagnostik dari artefak arm yang sudah ada
// (spec, candidate trace, report-v3) tanpa mengulang compile/build/probe.
const REDIAGNOSE = argv.includes('--rediagnose');
const SKIP_CONTROLS = argv.includes('--skip-controls-pair');

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`static server did not start at ${url}`);
}

function serve(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', FIXTURES, '--bind', '0.0.0.0'], { cwd: ROOT, stdio: 'ignore' });
    child.on('error', reject);
    waitForServer(`http://127.0.0.1:${PORT}/d.html`).then(() => resolve(child)).catch(reject);
  });
}

function sh(command: string, args: string[], env: Record<string, string> = {}): void {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${(result.stderr || result.stdout || '').slice(-3000)}`);
  }
}

const span = (values: number[]): number => (values.length ? Math.round(Math.max(...values) - Math.min(...values)) : 0);
const refViewportY = (e: any, s: any): number => e.rect[1] + (s.lm?.[1] ?? 0) + (s.ax?.t?.[1] ?? 0) - s.y;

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
  for (const channel of ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation']) {
    for (const v of report?.[channel]?.violations ?? []) counts[v.type] = (counts[v.type] ?? 0) + 1;
  }
  return counts;
}

/** Ukur satu arm: geometri per peran + subtree + violation. */
function measure(reference: any, spec: any, candidate: any, report: any, roles: Record<string, string>, subtrees: string[], maxScroll: number) {
  const refBy = new Map<string, any>(reference.elements.map((e: any) => [e.id, e]));
  const candBy = new Map<string, any>(candidate.elements.map((e: any) => [e.id, e]));
  const specBy = walkSpec(spec);
  const roleRows: Record<string, any> = {};
  for (const [role, id] of Object.entries(roles)) {
    const r = refBy.get(id);
    const c = candBy.get(id);
    const node = specBy.get(id)?.node;
    const rValid = (r?.states ?? []).filter((s: any) => s.y <= maxScroll + 0.5);
    roleRows[role] = {
      id,
      spec: { position: node?.layout?.position ?? null, inset: node?.layout?.inset ?? null, transform: node?.visual?.transform ?? null },
      ref: { rect: r ? r.rect.map((v: number) => Math.round(v)) : null, viewportSpanValid: span(rValid.map((s: any) => refViewportY(r, s))) },
      cand: c
        ? { rect: c.rect.map((v: number) => Math.round(v)), viewportSpan: span(c.states.map((s: any) => s.y).filter((y: any) => typeof y === 'number')), pinned: c.states.some((s: any) => s.p === 1), states: c.states.length }
        : null,
      delta: r && c ? [Math.round(c.rect[0] - r.rect[0]), Math.round(c.rect[1] - r.rect[1])] : null,
    };
  }
  const subtreeRows: Record<string, any> = {};
  for (const rootId of subtrees) {
    // Simpul subtree = elemen referensi yang ADA di pohon spec arm ini (elemen
    // yang dipangkas builder dihitung terpisah, bukan sebagai "missing").
    const allIds = reference.elements.map((e: any) => e.id).filter((id: string) => id === rootId || id.startsWith(`${rootId}.`));
    const ids = allIds.filter((id: string) => specBy.has(id));
    const pruned = allIds.length - ids.length;
    let matched = 0; let displaced = 0; let missing = 0; let fixedNodes = 0;
    const worst: Array<[string, number, number]> = [];
    for (const id of ids) {
      const r = refBy.get(id); const c = candBy.get(id);
      if (specBy.get(id)?.node?.layout?.position === 'fixed') fixedNodes += 1;
      if (!c) { missing += 1; continue; }
      const dx = c.rect[0] - r.rect[0]; const dy = c.rect[1] - r.rect[1];
      if (Math.abs(dx) <= TOL && Math.abs(dy) <= TOL) matched += 1; else { displaced += 1; worst.push([id, Math.round(dx), Math.round(dy)]); }
    }
    worst.sort((a, b) => Math.abs(b[1]) + Math.abs(b[2]) - Math.abs(a[1]) - Math.abs(a[2]));
    subtreeRows[rootId] = { nodes: ids.length, pruned, fixedNodes, matched, displaced, missing, worst: worst.slice(0, 3) };
  }
  // Fase E diagnostik (modul terpisah, tidak menyentuh evaluator yang di-lock).
  const alignmentTargets = (report?.topological_evaluation?.violations ?? [])
    .filter((v: any) => v.type === 'ALIGNMENT_DRIFT' || v.type === 'ALIGNMENT_INVERSION').map((v: any) => v.target);
  const geometry = diagnoseGeometry(reference, candidate, { tolerancePx: TOL, alignmentTargets });
  const { hits: anchorFlow, coverage: anchorFlowCoverage } = diagnoseAnchorFlow(reference, candidate);
  return {
    roles: roleRows,
    subtrees: subtreeRows,
    diagnostics: {
      anchorFlow: anchorFlow.map((d) => ({ target: d.target, tag: d.tag, refSpan: d.refSpan, genSpan: d.genSpan, genOwnTy: d.genOwnTy })),
      anchorFlowCoverage,
      geometry: { tolerancePx: geometry.tolerancePx, compared: geometry.compared, matched: geometry.matched, displaced: geometry.displaced, missing: geometry.missing, overlapAlignment: geometry.overlapAlignment, netNew: geometry.netNew, roots: geometry.roots.slice(0, 8) },
    },
    evaluator: {
      verdict: report?.verdict ?? null,
      fidelity: report?.fidelity_score ?? null,
      epr: report?.topological_evaluation?.epr ?? null,
      violations: violationCounts(report),
      anchorTargets: (report?.kinematic_evaluation?.violations ?? []).filter((v: any) => v.type === 'VIEWPORT_ANCHOR_INVERSION').map((v: any) => v.target),
    },
  };
}

/** Jalankan satu arm lewat rantai produksi: spec → compiler → eval (playground build + probe). */
function runArm(slug: string, refDir: string, evalOut: string, suffix: string, reference: any, slugDir: string, options: BuildSTDIROptions) {
  fs.mkdirSync(path.join(refDir, slug), { recursive: true });
  const specPath = path.join(refDir, slug, `stdir${suffix}.json`);
  if (REDIAGNOSE) {
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
    const candidate = JSON.parse(fs.readFileSync(path.join(evalOut, slug, `candidate${suffix}`, 'trace.json'), 'utf8'));
    const report = JSON.parse(fs.readFileSync(path.join(evalOut, slug, `report-v3${suffix}.json`), 'utf8'));
    return { spec, candidate, report };
  }
  // buildSTDIR MEMUTASI input (pruneElements splice pada trace.elements) —
  // setiap arm membangun dari klon agar arm tidak saling mewarisi pemangkasan.
  const { spec } = buildSTDIR(structuredClone(reference), { slugDir, ...options });
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const outDir = path.join('src', 'generated', `${slug}${suffix}`);
  sh('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.relative(ROOT, specPath), '--out', outDir]);
  sh('npx', ['tsx', 'src/eval/run.ts', '--variants', slug, '--ref-dir', path.relative(ROOT, refDir), '--suffix', suffix],
    { EVAL_ARM: 'canonical', EVAL_OUT_DIR: path.relative(ROOT, evalOut), NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=8192' });
  const candidate = JSON.parse(fs.readFileSync(path.join(evalOut, slug, `candidate${suffix}`, 'trace.json'), 'utf8'));
  const report = JSON.parse(fs.readFileSync(path.join(evalOut, slug, `report-v3${suffix}.json`), 'utf8'));
  return { spec, candidate, report };
}

async function fixture(results: Record<string, any>): Promise<void> {
  const server = await serve();
  try {
    if (!SKIP_RECORD || !fs.existsSync(path.join(RECORD_DIR, 'trace.json'))) {
      console.log(`[fixture-d] recording d.html with v3 sensor → ${path.relative(ROOT, RECORD_DIR)} ...`);
      sh('stdir-v3/.venv/bin/python', ['stdir-v3/pipeline/run_site.py', '--url', `http://127.0.0.1:${PORT}/d.html`, '--slug', 'vai-d', '--config', 'stdir-v3/config/cft.yaml', '--out', path.relative(ROOT, RECORD_DIR)]);
      sh('stdir-v3/.venv/bin/python', ['stdir-v3/pipeline/legacy_bridge.py', path.join(path.relative(ROOT, RECORD_DIR), 'trace-v3.jsonl'), '--meta', path.join(path.relative(ROOT, RECORD_DIR), 'meta.json'), '-o', path.join(path.relative(ROOT, RECORD_DIR), 'trace.json')]);
    }
  } finally {
    server.kill('SIGTERM');
  }
  const reference = JSON.parse(fs.readFileSync(path.join(RECORD_DIR, 'trace.json'), 'utf8'));
  const meta = reference.metadata ?? {};
  const maxScroll: number = meta.maxScroll ?? Math.max(0, (meta.totalScrollHeight ?? 0) - (meta.viewport?.[1] ?? 0));
  results.fixture = { sensor: { frames: meta.denseScanCount, maxScroll, tailSamples: meta.scrollTailSamples ?? null, scrollClamped: meta.scrollClamped === true, complete: meta.scrollComplete ?? null } };

  // Peran → q-path (teks unik; leluhur via rantai p)
  const byText = (needle: string) => reference.elements.find((e: any) => (e.text ?? '').includes(needle));
  const byId = new Map<string, any>(reference.elements.map((e: any) => [e.id, e]));
  const pinTCopy = byText('Standalone pinned root with a constant transform');
  const pinPCopy = byText('Standalone pinned root without any transform');
  const pinTBtn = byText('Pinned T button');
  const pinPBtn = byText('Pinned P button');
  const flowCopy = byText('scrolls with the document');
  if (!pinTCopy || !pinPCopy || !pinTBtn || !pinPBtn || !flowCopy) throw new Error('role mapping failed (teks unik tidak ditemukan)');
  const roles: Record<string, string> = {
    pinT: byId.get(pinTCopy.p)?.p, pinTInner: pinTCopy.p, pinTCopy: pinTCopy.id, pinTBtn: pinTBtn.id,
    pinP: byId.get(pinPCopy.p)?.p, pinPInner: pinPCopy.p, pinPCopy: pinPCopy.id, pinPBtn: pinPBtn.id,
    flowCopy: flowCopy.id,
  };
  results.fixture.mapping = roles;
  console.log(`[fixture-d] sensor=${JSON.stringify(results.fixture.sensor)} roles=${JSON.stringify(roles)}`);
  // Referensi untuk eval runner: <refDir>/<slug>/trace.json
  const refDir = D_DIR; const slug = 'vai-d';
  fs.mkdirSync(path.join(refDir, slug), { recursive: true });
  fs.copyFileSync(path.join(RECORD_DIR, 'trace.json'), path.join(refDir, slug, 'trace.json'));
  results.fixture.arms = {};
  for (const arm of ARM_NAMES) {
    console.log(`[fixture-d] arm ${arm} ${JSON.stringify(ARMS[arm])} ...`);
    const { spec, candidate, report } = runArm(slug, refDir, path.join(D_DIR, 'eval'), `-${arm}`, reference, RECORD_DIR, ARMS[arm]);
    const m = measure(reference, spec, candidate, report, roles, [roles.pinT, roles.pinP], maxScroll);
    results.fixture.arms[arm] = { options: ARMS[arm], ...m };
    console.log(`[fixture-d]   ${arm}: pinT Δ=${JSON.stringify(m.roles.pinT.delta)} span=${m.roles.pinT.cand?.viewportSpan} pinned=${m.roles.pinT.cand?.pinned} | pinTCopy Δ=${JSON.stringify(m.roles.pinTCopy.delta)} | pinP Δ=${JSON.stringify(m.roles.pinP.delta)} pinPCopy Δ=${JSON.stringify(m.roles.pinPCopy.delta)} | subtree T ${m.subtrees[roles.pinT].displaced}/${m.subtrees[roles.pinT].nodes} displaced, P ${m.subtrees[roles.pinP].displaced}/${m.subtrees[roles.pinP].nodes} | fidelity=${m.evaluator.fidelity} epr=${m.evaluator.epr} violations=${JSON.stringify(m.evaluator.violations)} | diag: geometry ${m.diagnostics.geometry.displaced}/${m.diagnostics.geometry.compared} (roots ${m.diagnostics.geometry.roots.map((r: any) => `${r.id}:${r.displaced}`).join(',')}) anchorFlow ${m.diagnostics.anchorFlow.length}`);
  }
  if (!SKIP_FLOW_PAIR) await flowPair(reference, roles, results);
}

/**
 * Pasangan natural-flow (celah detector q0.1.26): kandidat = d.html dengan root
 * pinned DIPAKSA static (scroll ikut dokumen), di-probe langsung (bukan
 * dikompilasi) dengan data-node = q-path referensi. Evaluator terkunci harus
 * diam (kedua cabang tak meliputi), diagnostik VIEWPORT_ANCHOR_FLOW harus
 * menyala pada pin-t & pin-p — bukan pada flow.
 */
async function flowPair(reference: any, roles: Record<string, string>, results: Record<string, any>): Promise<void> {
  const template = fs.readFileSync(path.join(FIXTURES, 'd.html'), 'utf8');
  const idToRole: Record<string, string> = { 'pin-t': 'pinT', 'pin-t-inner': 'pinTInner', 'pin-t-copy': 'pinTCopy', 'pin-t-btn': 'pinTBtn', 'pin-p': 'pinP', 'pin-p-inner': 'pinPInner', 'pin-p-copy': 'pinPCopy', 'pin-p-btn': 'pinPBtn', 'flow-copy': 'flowCopy' };
  const injected = template
    .replace(/id="(pin-t|pin-t-inner|pin-t-copy|pin-t-btn|pin-p|pin-p-inner|pin-p-copy|pin-p-btn|flow-copy)"/g, (match, id) => (roles[idToRole[id]!] ? `id="${id}" data-node="${roles[idToRole[id]!]}"` : match))
    .replace('</head>', '<style>#pin-t,#pin-p{position:static !important;transform:none !important;}</style></head>');
  fs.writeFileSync(path.join(FIXTURES, 'd-c-flow.html'), injected);
  const server = await serve();
  try {
    const probeSettings = candidateProbeSettings(referenceEnvironment(reference));
    const candidate = await runProbe(createConfig({
      url: `http://127.0.0.1:${PORT}/d-c-flow.html`, outDir: path.join(D_DIR, 'probe-d-c-flow'),
      denseScan: true, denseStepPx: 250, denseSettleMs: 60, captureScreenshots: false, maxElements: 200, ...probeSettings,
    }));
    const report = evaluateV3(structuredClone(reference), candidate);
    const anchorInversion = (report.kinematic_evaluation?.violations ?? []).filter((v: any) => v.type === 'VIEWPORT_ANCHOR_INVERSION').map((v: any) => v.target);
    const { hits: flow, coverage: flowCoverage } = diagnoseAnchorFlow(reference, candidate);
    results.fixture.flowPair = {
      candidate: 'fixtures/vai/d-c-flow.html (pin-t & pin-p dipaksa static)',
      evaluator: { verdict: report.verdict, anchorInversionTargets: anchorInversion, violations: violationCounts(report) },
      diagnostic: { anchorFlow: flow.map((d) => ({ target: d.target, tag: d.tag, refSpan: d.refSpan, genSpan: d.genSpan, genOwnTy: d.genOwnTy })), anchorFlowCoverage: flowCoverage },
      expectations: {
        evaluator_silent_on_pins: !anchorInversion.includes(roles.pinT) && !anchorInversion.includes(roles.pinP),
        diagnostic_fires_pinT: flow.some((d) => d.target === roles.pinT),
        diagnostic_fires_pinP: flow.some((d) => d.target === roles.pinP),
        diagnostic_silent_flowCopy: !flow.some((d) => d.target === roles.flowCopy),
      },
    };
    console.log(`[fixture-d] flow pair: evaluator anchor=${JSON.stringify(anchorInversion)} | diagnostic anchorFlow=${JSON.stringify(results.fixture.flowPair.diagnostic.anchorFlow)} | expectations=${JSON.stringify(results.fixture.flowPair.expectations)}`);
  } finally {
    server.kill('SIGTERM');
    await closeAllBrowsers().catch(() => undefined);
  }
}

/**
 * Kontrak A §5 — pasangan KONTROL anchoring-vs-animasi. Kriteria validator:
 * kontrol harus "terukur dan benar" — senyap karena BUKTI-KURANG TIDAK
 * dihitung lulus.
 *
 * Referensi: d-anchor-controls.html (direkam sensor v3; sensor P5 merekam cb
 * untuk kontrol fixed-di-dalam-leluhur-ber-transform). Kandidat rusak:
 * halaman yang sama dengan anchor fade/slide dilepas (di-probe langsung,
 * pola flowPair). Spec-level: default vs arm sensor-anchored.
 *
 * Ekspektasi per kontrol:
 *  - fade/slide (rusak): RELEVAN (dari referensi) + TERUKUR + HIT;
 *  - parentT/parallax/flowCopy: TIDAK-RELEVAN yang DITENTUKAN (bukan BUKTI-KURANG);
 *  - default: fade fixed; slide TIDAK fixed (celah guard strict, terdokumentasi);
 *    parallax & parentT tidak fixed;
 *  - arm sensor-anchored: fade DAN slide fixed; parallax & parentT tetap tidak.
 */
async function controlsPair(results: Record<string, any>): Promise<void> {
  const recordDir = path.join(OUT, 'record-anchor-ctl');
  const server = await serve();
  try {
    if (!SKIP_RECORD || !fs.existsSync(path.join(recordDir, 'trace.json'))) {
      console.log(`[fixture-d] recording d-anchor-controls.html → ${path.relative(ROOT, recordDir)} ...`);
      sh('stdir-v3/.venv/bin/python', ['stdir-v3/pipeline/run_site.py', '--url', `http://127.0.0.1:${PORT}/d-anchor-controls.html`, '--slug', 'vai-anchor-ctl', '--config', 'stdir-v3/config/cft.yaml', '--out', path.relative(ROOT, recordDir)]);
      sh('stdir-v3/.venv/bin/python', ['stdir-v3/pipeline/legacy_bridge.py', path.join(path.relative(ROOT, recordDir), 'trace-v3.jsonl'), '--meta', path.join(path.relative(ROOT, recordDir), 'meta.json'), '-o', path.join(path.relative(ROOT, recordDir), 'trace.json')]);
    }
  } finally {
    server.kill('SIGTERM');
  }
  const reference = JSON.parse(fs.readFileSync(path.join(recordDir, 'trace.json'), 'utf8'));
  const maxScroll: number = reference.metadata?.maxScroll ?? Math.max(0, (reference.metadata?.totalScrollHeight ?? 0) - (reference.metadata?.viewport?.[1] ?? 900));
  const refBy = new Map<string, any>(reference.elements.map((e: any) => [e.id, e]));
  const relevanceOf = (id: string): string => {
    const el = refBy.get(id);
    if (!el) return 'missing-from-reference';
    const series: number[] = [];
    const { scrollFraction } = (() => { const r = referenceViewportSeries(el, maxScroll); series.push(...r.series); return r; })();
    if (series.length < 4 || scrollFraction < 0.3) return 'relevance-undetermined';
    const s = series.length ? Math.max(...series) - Math.min(...series) : 0;
    return s <= 8 ? 'relevant' : 'not-relevant';
  };
  const CTLS: Record<string, string> = { fade: 'q0.1.0', slide: 'q0.1.1', parentT: 'q0.1.2.0', parallax: 'q0.1.3', flowCopy: 'q0.1.5.1' };

  let broken: any;
  const server2 = await serve();
  try {
    const probeSettings = candidateProbeSettings(referenceEnvironment(reference));
    broken = await runProbe(createConfig({
      url: `http://127.0.0.1:${PORT}/d-anchor-controls-broken.html`, outDir: path.join(D_DIR, 'probe-anchor-ctl-broken'),
      denseScan: true, denseStepPx: 250, denseSettleMs: 60, captureScreenshots: false, maxElements: 200, ...probeSettings,
    }));
  } finally {
    server2.kill('SIGTERM');
    await closeAllBrowsers().catch(() => undefined);
  }
  const brokenReport = evaluateV3(structuredClone(reference), broken);
  const brokenDiag = diagnoseAnchorFlow(reference, broken);
  const hitIds = new Set<string>(brokenDiag.hits.map((d: any) => d.target));
  const expectations: Record<string, boolean> = {};
  const tiers: Record<string, string> = {};
  for (const [name, id] of Object.entries(CTLS)) {
    const rel = relevanceOf(id);
    tiers[name] = rel;
    if (name === 'fade' || name === 'slide') expectations[`${name}_relevant_measured_hit`] = rel === 'relevant' && hitIds.has(id);
    else expectations[`${name}_determined_not_relevant`] = rel === 'not-relevant';
  }

  const specPosOf = (options: BuildSTDIROptions): Map<string, string> => {
    const { spec } = buildSTDIR(structuredClone(reference), { slugDir: recordDir, ...options });
    const pos = new Map<string, string>();
    const rec = (n: any) => {
      if (n?.id && n.layout?.position) pos.set(String(n.id).replace(/#.*$/, ''), n.layout.position);
      for (const c of n.children ?? []) rec(c);
    };
    rec(spec.root);
    return pos;
  };
  const defPos = specPosOf({});
  const armPos = specPosOf({ fixedGuard: 'sensor-anchored' });
  expectations.default_fade_fixed = defPos.get(CTLS.fade!) === 'fixed';
  expectations.default_slide_gap_not_fixed = defPos.get(CTLS.slide!) !== 'fixed';
  expectations.default_parallax_not_fixed = defPos.get(CTLS.parallax!) !== 'fixed';
  expectations.default_parentT_not_viewport_fixed = defPos.get(CTLS.parentT!) !== 'fixed';
  expectations.arm_fade_fixed = armPos.get(CTLS.fade!) === 'fixed';
  expectations.arm_slide_fixed = armPos.get(CTLS.slide!) === 'fixed';
  expectations.arm_parallax_not_fixed = armPos.get(CTLS.parallax!) !== 'fixed';
  expectations.arm_parentT_not_viewport_fixed = armPos.get(CTLS.parentT!) !== 'fixed';

  const parentEl = refBy.get(CTLS.parentT);
  results.fixture = results.fixture ?? {};
  results.fixture.controlsPair = {
    reference: 'fixtures/vai/d-anchor-controls.html',
    broken: 'fixtures/vai/d-anchor-controls-broken.html (#ctl-fade,#ctl-slide dipaksa static)',
    sensor: { maxScroll, elements: reference.elements.length, containingBlockOnParentT: parentEl?.cb ?? null },
    brokenPair: { verdict: brokenReport.verdict, hits: [...hitIds], coverage: brokenDiag.coverage, referenceTiers: tiers, expectations },
    specPositions: {
      default: Object.fromEntries(Object.entries(CTLS).map(([n, id]) => [n, defPos.get(id) ?? 'static'])),
      'sensor-anchored': Object.fromEntries(Object.entries(CTLS).map(([n, id]) => [n, armPos.get(id) ?? 'static'])),
    },
  };
  console.log(`[fixture-d] controls pair: verdict(broken)=${brokenReport.verdict} hits=[${[...hitIds].sort().join(',')}] tiers=${JSON.stringify(tiers)}`);
  console.log(`[fixture-d] controls spec: default=${JSON.stringify(results.fixture.controlsPair.specPositions.default)} arm=${JSON.stringify(results.fixture.controlsPair.specPositions['sensor-anchored'])} cb(parentT)=${parentEl?.cb ?? null}`);
  console.log(`[fixture-d] controls expectations: ${JSON.stringify(expectations)}`);
}

async function dev(slug: string, results: Record<string, any>): Promise<void> {
  const refDir = path.join(ROOT, 'runs', 'demo-vai-c');
  const reference = JSON.parse(fs.readFileSync(path.join(refDir, slug, 'trace.json'), 'utf8'));
  const meta = reference.metadata ?? {};
  const maxScroll: number = meta.maxScroll ?? Math.max(0, (meta.totalScrollHeight ?? 0) - (meta.viewport?.[1] ?? 0));
  const roles: Record<string, string> = slug === 'moremedia-r'
    ? { 'q0.1.26': 'q0.1.26', 'q0.1.26.0': 'q0.1.26.0', 'q0.1.26.0.1.0': 'q0.1.26.0.1.0', 'q0.1.13': 'q0.1.13', 'q0.1.13.0': 'q0.1.13.0', 'q0.1.13.0.1.0.0': 'q0.1.13.0.1.0.0' }
    : {};
  const subtrees = slug === 'moremedia-r' ? ['q0.1.13', 'q0.1.26'] : [];
  results.dev = results.dev ?? {};
  results.dev[slug] = { stage: 'vai-c', maxScroll, arms: {} };
  if (CHECK_DEFAULT) {
    // Identitas default pada data NYATA: bangun tanpa opsi dari klon dan
    // bandingkan root+kinetics dengan spec yang dibangun SEBELUM opsi Fase D
    // ada (mis. runs/demo-vai-c/moremedia-r/stdir.json dari rerecord vai-c).
    // Test 5 build-stdir hanya mengunci subtree sintetis; ini pelengkapnya.
    const canonical = (spec: any): string => JSON.stringify({ root: spec.root, kinetics: spec.kinetics });
    const before = JSON.parse(fs.readFileSync(CHECK_DEFAULT, 'utf8'));
    const now = buildSTDIR(structuredClone(reference), { slugDir: path.join(refDir, slug) }).spec;
    const identical = canonical(before) === canonical(now);
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
    results.dev[slug].defaultIdentity = { specPath: path.relative(ROOT, CHECK_DEFAULT), identical, sha256Before: sha(canonical(before)), sha256Now: sha(canonical(now)) };
    console.log(`[fixture-d] default identity vs ${path.relative(ROOT, CHECK_DEFAULT)}: ${identical ? 'IDENTICAL' : 'DIFFERENT'} (root+kinetics)`);
  }
  // Arm dev ditulis ke ref-dir terpisah agar stdir.json vai-c (default) tidak tersentuh.
  const devRefDir = path.join(D_DIR, 'dev-ref');
  fs.mkdirSync(path.join(devRefDir, slug), { recursive: true });
  fs.copyFileSync(path.join(refDir, slug, 'trace.json'), path.join(devRefDir, slug, 'trace.json'));
  if (fs.existsSync(path.join(refDir, slug, 'assets'))) fs.cpSync(path.join(refDir, slug, 'assets'), path.join(devRefDir, slug, 'assets'), { recursive: true });
  for (const arm of ARM_NAMES) {
    console.log(`[fixture-d] dev ${slug} arm ${arm} ...`);
    const { spec, candidate, report } = runArm(slug, devRefDir, path.join(D_DIR, 'eval-dev'), `-vai-c-${arm}`, reference, path.join(refDir, slug), ARMS[arm]);
    const m = measure(reference, spec, candidate, report, roles, subtrees, maxScroll);
    results.dev[slug].arms[arm] = { options: ARMS[arm], ...m };
    console.log(`[fixture-d]   ${arm}: ${subtrees.map((s) => `${s} ${m.subtrees[s].displaced}/${m.subtrees[s].nodes} displaced (fixed ${m.subtrees[s].fixedNodes}, pruned ${m.subtrees[s].pruned})`).join(' | ')} | q0.1.26 Δ=${JSON.stringify(m.roles['q0.1.26']?.delta)} span=${m.roles['q0.1.26']?.cand?.viewportSpan} pinned=${m.roles['q0.1.26']?.cand?.pinned} | fidelity=${m.evaluator.fidelity} epr=${m.evaluator.epr} violations=${JSON.stringify(m.evaluator.violations)} | diag: geometry ${m.diagnostics.geometry.displaced}/${m.diagnostics.geometry.compared} netNew ${m.diagnostics.geometry.netNew} (top roots ${m.diagnostics.geometry.roots.slice(0, 3).map((r: any) => `${r.id}:${r.displaced}`).join(',')}) anchorFlow ${m.diagnostics.anchorFlow.length}`);
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(D_DIR, { recursive: true });
  const results: Record<string, any> = { generatedAt: new Date().toISOString(), arms: ARM_NAMES, tolerancePx: TOL };
  if (!SKIP_FIXTURE) await fixture(results);
  if (!SKIP_CONTROLS) await controlsPair(results);
  if (DEV_SLUG) await dev(DEV_SLUG, results);
  const outPath = path.join(OUT, 'fixture-d.json');
  const previous = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : {};
  const fixtureMerged = results.fixture
    ? { ...(previous.fixture ?? {}), ...results.fixture, arms: { ...(previous.fixture?.arms ?? {}), ...(results.fixture.arms ?? {}) } }
    : previous.fixture;
  const devMerged: Record<string, any> = { ...(previous.dev ?? {}) };
  for (const [slug, entry] of Object.entries(results.dev ?? {})) {
    devMerged[slug] = { ...(devMerged[slug] ?? {}), ...(entry as any), arms: { ...(devMerged[slug]?.arms ?? {}), ...((entry as any).arms ?? {}) } };
  }
  const armsAll = [...new Set([...(previous.arms ?? []), ...ARM_NAMES])];
  fs.writeFileSync(outPath, JSON.stringify({ ...previous, ...results, arms: armsAll, fixture: fixtureMerged, dev: devMerged }, null, 2));
  console.log(`[fixture-d] wrote ${path.relative(ROOT, outPath)}`);
}

void main().catch((error) => {
  console.error(`[fixture-d] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
