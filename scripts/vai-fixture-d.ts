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
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSTDIR, type BuildSTDIROptions } from '../src/dsl/build-stdir.js';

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
};
const ARM_NAMES = argValue('--arms', Object.keys(ARMS).join(',')).split(',').map((s) => s.trim()).filter((s) => s in ARMS);

const TOL = 4; // px — toleransi geometri (setara ambang stabil Δviewport ≤ 8 / 2)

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
    const ids = reference.elements.map((e: any) => e.id).filter((id: string) => id === rootId || id.startsWith(`${rootId}.`));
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
    subtreeRows[rootId] = { nodes: ids.length, fixedNodes, matched, displaced, missing, worst: worst.slice(0, 3) };
  }
  return {
    roles: roleRows,
    subtrees: subtreeRows,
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
  const { spec } = buildSTDIR(reference, { slugDir, ...options });
  fs.mkdirSync(path.join(refDir, slug), { recursive: true });
  const specPath = path.join(refDir, slug, `stdir${suffix}.json`);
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
    console.log(`[fixture-d]   ${arm}: pinT Δ=${JSON.stringify(m.roles.pinT.delta)} span=${m.roles.pinT.cand?.viewportSpan} pinned=${m.roles.pinT.cand?.pinned} | pinTCopy Δ=${JSON.stringify(m.roles.pinTCopy.delta)} | pinP Δ=${JSON.stringify(m.roles.pinP.delta)} pinPCopy Δ=${JSON.stringify(m.roles.pinPCopy.delta)} | subtree T ${m.subtrees[roles.pinT].displaced}/${m.subtrees[roles.pinT].nodes} displaced, P ${m.subtrees[roles.pinP].displaced}/${m.subtrees[roles.pinP].nodes} | fidelity=${m.evaluator.fidelity} epr=${m.evaluator.epr} violations=${JSON.stringify(m.evaluator.violations)}`);
  }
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
    console.log(`[fixture-d]   ${arm}: ${subtrees.map((s) => `${s} ${m.subtrees[s].displaced}/${m.subtrees[s].nodes} displaced (fixed ${m.subtrees[s].fixedNodes})`).join(' | ')} | q0.1.26 Δ=${JSON.stringify(m.roles['q0.1.26']?.delta)} span=${m.roles['q0.1.26']?.cand?.viewportSpan} pinned=${m.roles['q0.1.26']?.cand?.pinned} | fidelity=${m.evaluator.fidelity} epr=${m.evaluator.epr} violations=${JSON.stringify(m.evaluator.violations)}`);
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(D_DIR, { recursive: true });
  const results: Record<string, any> = { generatedAt: new Date().toISOString(), arms: ARM_NAMES, tolerancePx: TOL };
  if (!SKIP_FIXTURE) await fixture(results);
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
