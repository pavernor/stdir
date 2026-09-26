#!/usr/bin/env node
/**
 * Fase B — browser fixture flow-vs-fixed (track report-quality, BUKAN held-out).
 *
 * Desain setia produksi (cermin pipeline deterministik):
 *  - fixtures/vai/r.html = TEMPLATE (tanpa data-node; id semantik biasa).
 *  - Template direkam sensor v3 asli (run_site.py + bridge) → trace q-path.
 *  - Peran semantik dipetakan ke q-path (header/section/teks unik), lalu
 *    kandidat DIHASILKAN dengan data-node = q-path reference — persis seperti
 *    generator produksi (`data-node="${node.id}"`). Tanpa ini id kandidat
 *    (elem_N / data-node bebas) tak pernah match reference dan evaluator
 *    buta (NO_DATA).
 *  - c-flow.html = template + data-node; c-fixed.html = + #flow dipaksa fixed.
 *  - Sisi reference = trace sensor (state lm/y kaya); sisi candidate = probe.
 *
 * Kasus:
 *  1. r vs c-flow   (keduanya flow)      → harus senyap (kontrol)
 *  2. header fixed di kedua arm          → harus senyap (kontrol, dari pasangan 1)
 *  3. r vs c-fixed  (flow → fixed)       → VIEWPORT_ANCHOR_INVERSION harus menyala
 * Bukti compiler (buildSTDIR di trace sensor-R):
 *  - q(header)  → HARUS fixed (kontrol true-positive)
 *  - q(flow)    → harus non-fixed
 *  - q(carried) → harus non-fixed (DISKRIMINATOR pola q0.1.1.0 moremedia-r;
 *    pra-fix diekspektasikan GAGAL = bug terdemonstrasikan, bukan lolos)
 *
 * Usage: npx tsx scripts/vai-fixture-b.ts [--serve-port 4310] [--skip-record]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createConfig, runProbe, closeAllBrowsers } from '../src/probe/extractor.js';
import { evaluateV3 } from '../src/eval/v3-adapter.js';
import { buildSTDIR } from '../src/dsl/build-stdir.js';
import { referenceEnvironment, candidateProbeSettings } from '../src/eval/protocol.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FIXTURES = path.join(ROOT, 'fixtures', 'vai');
const OUT = path.join(ROOT, 'runs', 'vai-track');
const RECORD_DIR = path.join(OUT, 'record-r');

const argv = process.argv.slice(2);
const portIndex = argv.indexOf('--serve-port');
const PORT = portIndex >= 0 ? Number.parseInt(argv[portIndex + 1] ?? '4310', 10) : 4310;
const SKIP_RECORD = argv.includes('--skip-record');

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`static server did not start at ${url}`);
}

function serve(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'python3',
      ['-m', 'http.server', String(PORT), '--directory', FIXTURES, '--bind', '0.0.0.0'],
      { cwd: ROOT, stdio: 'ignore' },
    );
    child.on('error', reject);
    waitForServer(`http://127.0.0.1:${PORT}/r.html`).then(() => resolve(child)).catch(reject);
  });
}

function sh(command: string, args: string[]): void {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${(result.stderr || result.stdout || '').slice(-2000)}`);
  }
}

function anchorOf(report: any): Array<{ target: string; severity: string }> {
  const out: Array<{ target: string; severity: string }> = [];
  for (const channel of ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation']) {
    for (const violation of report[channel]?.violations ?? []) {
      if (violation.type === 'VIEWPORT_ANCHOR_INVERSION') out.push({ target: violation.target, severity: violation.severity });
    }
  }
  return out;
}

function fixedIdsInSpec(spec: any): Set<string> {
  const ids = new Set<string>();
  const walk = (node: any): void => {
    if ((node.layout ?? {}).position === 'fixed') ids.add(node.id);
    for (const child of node.children ?? []) walk(child);
  };
  walk(spec.root);
  return ids;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const results: Record<string, any> = { generatedAt: new Date().toISOString(), pairs: {}, compiler: {} };
  const server = await serve();
  try {
    // ── 1. Template direkam sensor v3 ──
    if (!SKIP_RECORD || !fs.existsSync(path.join(RECORD_DIR, 'trace.json'))) {
      console.log('[fixture-b] recording r.html with v3 sensor...');
      sh('stdir-v3/.venv/bin/python', [
        'stdir-v3/pipeline/run_site.py', '--url', `http://127.0.0.1:${PORT}/r.html`,
        '--slug', 'vai-r', '--config', 'stdir-v3/config/cft.yaml',
        '--out', path.relative(ROOT, RECORD_DIR),
      ]);
      sh('stdir-v3/.venv/bin/python', [
        'stdir-v3/pipeline/legacy_bridge.py',
        path.join(path.relative(ROOT, RECORD_DIR), 'trace-v3.jsonl'),
        '--meta', path.join(path.relative(ROOT, RECORD_DIR), 'meta.json'),
        '-o', path.join(path.relative(ROOT, RECORD_DIR), 'trace.json'),
      ]);
    }
    const sensorRef = JSON.parse(fs.readFileSync(path.join(RECORD_DIR, 'trace.json'), 'utf8'));
    const refMeta = JSON.parse(fs.readFileSync(path.join(RECORD_DIR, 'meta.json'), 'utf8'));
    results.record = {
      frames: refMeta.frames ?? null,
      status: refMeta.status ?? null,
      elements: sensorRef.elements.length,
      viewport: sensorRef.metadata?.environment?.viewport ?? sensorRef.metadata?.viewport,
    };

    // ── 2. Peran semantik → q-path (deterministik, terdokumentasi) ──
    const byTag = (tag: string) => sensorRef.elements.filter((e: any) => e.tag === tag);
    const header = byTag('header')[0];
    const flow = byTag('section')[0];
    const carried = sensorRef.elements.find((e: any) => (e.text ?? '').includes('carried by a scroll-translated ancestor'));
    const pinnedOffset = sensorRef.elements.find((e: any) => (e.text ?? '').includes('pinned offset'));
    if (!header || !flow || !carried || !pinnedOffset) {
      throw new Error(`role mapping failed: header=${!!header} flow=${!!flow} carried=${!!carried} pinnedOffset=${!!pinnedOffset}`);
    }
    const carrier = sensorRef.elements.find((e: any) => e.id === carried.p);
    const mapping: Record<string, string> = {
      hdr: header.id,
      flow: flow.id,
      carried: carried.id,
      pinnedOffset: pinnedOffset.id,
      ...(carrier ? { carrier: carrier.id } : {}),
    };
    const flowCopy = sensorRef.elements.find((e: any) => (e.text ?? '').includes('scrolls with the document'));
    if (flowCopy) mapping['flow-copy'] = flowCopy.id;
    results.mapping = mapping;
    console.log(`[fixture-b] role mapping: ${JSON.stringify(mapping)}`);

    // ── 3. Kandidat dihasilkan dengan data-node = q-path reference ──
    const template = fs.readFileSync(path.join(FIXTURES, 'r.html'), 'utf8');
    const inject = (html: string): string => html.replace(
      /id="(hdr|flow|flow-copy|carrier|carried|pinned-offset)"/g,
      (match, id) => {
        const key = id === 'pinned-offset' ? 'pinnedOffset' : id;
        return mapping[key] ? `id="${id}" data-node="${mapping[key]}"` : match;
      },
    );
    fs.writeFileSync(path.join(FIXTURES, 'c-flow.html'), inject(template));
    fs.writeFileSync(
      path.join(FIXTURES, 'c-fixed.html'),
      inject(template).replace(
        '</head>',
        '<style>#flow{position:fixed !important;top:100px !important;left:0 !important;right:0 !important;}</style></head>',
      ),
    );

    // ── 4. Bukti compiler: buildSTDIR di trace sensor ──
    const { spec } = buildSTDIR(sensorRef);
    const fixedIds = fixedIdsInSpec(spec);
    const q = (role: string): string => mapping[role] ?? '(unmapped)';
    const compilerChecks = {
      hdr_fixed: fixedIds.has(q('hdr')),
      flow_not_fixed: !fixedIds.has(q('flow')),
      // DISKRIMINATOR pola q0.1.26 (constant translateX + stabil): pra-fix
      // diekspektasikan false (guard menolak semua t/ax) = bug
      // terdemonstrasikan; harus true pasca-fix Fase D.
      pinned_offset_fixed: fixedIds.has(q('pinnedOffset')),
    };
    const carriedFlagged = fixedIds.has(q('carried'));
    results.compiler = {
      fixedIds: [...fixedIds],
      mapping: { hdr: q('hdr'), flow: q('flow'), carried: q('carried'), pinnedOffset: q('pinnedOffset') },
      ...compilerChecks,
      carried_flagged_as_known_limitation: carriedFlagged,
      note: 'carried (paralaks 0.7, benar-benar scroll) adalah kontrol negatif informational: di luar scope fix minimal Fase D (butuh analisis gerak ancestor). pinned_offset adalah discriminator fix constant-transform.',
    };
    console.log(`[fixture-b] compiler fixed ids: ${JSON.stringify([...fixedIds])}`);

    // ── 5. Pasangan evaluator (sensor-R vs probe-C) ──
    const probeSettings = candidateProbeSettings(referenceEnvironment(sensorRef));
    const probed: Record<string, any> = {};
    for (const page of ['c-flow', 'c-fixed']) {
      probed[page] = await runProbe(createConfig({
        url: `http://127.0.0.1:${PORT}/${page}.html`,
        outDir: path.join(OUT, `probe-${page}`),
        denseScan: true,
        denseStepPx: 250,
        denseSettleMs: 60,
        captureScreenshots: false,
        maxElements: 200,
        ...probeSettings,
      }));
      console.log(`[fixture-b] probed ${page}: ${probed[page].elements.length} elements`);
    }

    for (const [name, candName] of [['r-vs-c-flow', 'c-flow'], ['r-vs-c-fixed', 'c-fixed']] as Array<[string, string]>) {
      const report = evaluateV3(sensorRef, probed[candName]);
      const anchors = anchorOf(report);
      results.pairs[name] = {
        verdict: report.verdict,
        context: report.evaluation_context?.status,
        mismatches: report.evaluation_context?.mismatches ?? [],
        anchorViolations: anchors,
      };
      console.log(`[fixture-b] ${name}: verdict=${report.verdict} context=${report.evaluation_context?.status} anchors=${JSON.stringify(anchors)}`);
    }

    const pair1 = results.pairs['r-vs-c-flow'];
    const pair3 = results.pairs['r-vs-c-fixed'];
    const targetsOf = (pair: any): Set<string> => new Set(pair.anchorViolations.map((a: any) => a.target));
    const pair1Targets = targetsOf(pair1);
    const pair3Targets = targetsOf(pair3);
    // Pola pra-fix yang diprediksi (terkunci sebagai baseline; setiap fix
    // mengubah ekspektasi ini secara eksplisit):
    // - pair1: q-hdr menyala KARENA artefak overshoot sensor (span_valid=0,
    //   span_full=985), q-pinnedOffset menyala KARENA bug (kandidat scroll,
    //   reference stabil). Keduanya diekspektasikan pra-fix.
    // - pair3: + q-flow dan q-flow-copy (bagian section yang dipaksa fixed).
    // - Pasca-fix overshoot-clamp: pair1 harus {pinnedOffset} saja.
    // - Pasca-fix constant-transform: pair1 harus {} dan compiler
    //   pinned_offset_fixed harus true.
    const sameSet = (actual: Set<string>, expected: string[]): boolean =>
      actual.size === expected.length && expected.every((id) => actual.has(id));
    const flowCopyId = mapping['flow-copy'] ?? '(unmapped)';
    results.expectations = {
      pair1_prefixed_pattern: sameSet(pair1Targets, [q('hdr'), q('pinnedOffset')]),
      pair3_prefixed_pattern: sameSet(pair3Targets, [q('flow'), flowCopyId, q('hdr'), q('pinnedOffset')]),
      case3_flow_to_fixed_fires: pair3.anchorViolations.some((a: any) => a.target === q('flow')),
      compiler_hdr_fixed: compilerChecks.hdr_fixed === true,
      compiler_flow_not_fixed: compilerChecks.flow_not_fixed === true,
      compiler_pinned_offset_fixed: compilerChecks.pinned_offset_fixed === true,
    };
    results.allMet = Object.values(results.expectations).every(Boolean);
    console.log(`[fixture-b] expectations: ${JSON.stringify(results.expectations)} allMet=${results.allMet}`);
    fs.writeFileSync(path.join(OUT, 'fixture-b.json'), JSON.stringify(results, null, 2));
    if (!results.allMet) process.exitCode = 1;
  } finally {
    server.kill('SIGTERM');
    await closeAllBrowsers().catch(() => undefined);
  }
}

void main().catch((error) => {
  console.error(`[fixture-b] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
