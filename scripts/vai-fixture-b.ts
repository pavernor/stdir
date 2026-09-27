#!/usr/bin/env node
/**
 * Fase B/C — browser fixture flow-vs-fixed (track report-quality, BUKAN held-out).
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
 *
 * Ekspektasi DIVERSIKAN per fase perbaikan (runs/vai-track/notes.md):
 *  - baseline   (sensor pra-clamp, record-r): pair1={hdr, pinnedOffset} —
 *    KEDUANYA artefak ekor overshoot (refSpan ~985px hanya dari frame
 *    y > maxScroll); pair3=+{flow, flow-copy}.
 *  - post-clamp (sensor P4, record-r-clamp): pair1={} ; pair3={flow,
 *    flow-copy} saja; hdr & pinnedOffset senyap di kedua pasangan; ekor = 0.
 *  - post-constant-transform: BELUM didefinisikan di fixture ini —
 *    pinnedOffset berada di dalam header fixed, jadi `pinned_offset_fixed=false`
 *    dapat merupakan perilaku benar (subtree fixed ditangani descendant-
 *    marking). Diskriminator q0.1.26 butuh kasus root pinned mandiri
 *    bertransformasi konstan tanpa leluhur fixed (Fase D).
 * Bukti compiler (buildSTDIR di trace sensor-R), diassert di semua fase:
 *  - q(header) → HARUS fixed (kontrol true-positive)
 *  - q(flow)   → harus non-fixed
 *  Informational (dilaporkan, tidak diassert): pinned_offset_fixed, carried.
 *
 * Usage: npx tsx scripts/vai-fixture-b.ts [--serve-port 4310] [--skip-record]
 *          [--record-dir record-r-clamp] [--phase baseline|post-clamp]
 * Fase default = otomatis dari metadata trace (scrollClamped → post-clamp).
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

const argv = process.argv.slice(2);
const argValue = (flag: string, fallback: string): string => {
  const index = argv.indexOf(flag);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};
const PORT = Number.parseInt(argValue('--serve-port', '4310'), 10);
const SKIP_RECORD = argv.includes('--skip-record');
// record-r = rekaman pra-clamp (baseline, disimpan apa adanya, ekor ditandai);
// record-r-clamp = rekaman sensor P4 (bukti utama pasca-fix).
const RECORD_DIR = path.join(OUT, argValue('--record-dir', 'record-r-clamp'));
const PHASE_ARG = argValue('--phase', 'auto');
type Phase = 'baseline' | 'post-clamp';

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

/** Rentang gulir valid dari metadata bridge (P4) — fallback hitung dari scrollSteps. */
function sensorSummary(trace: any): { clampsScroll: boolean; complete: boolean; coverage: number; lagSamples: number; maxScroll: number; maxObservedY: number; tailSamples: number; validSamples: number; frames: number } {
  const meta = trace.metadata ?? {};
  const steps: number[] = meta.scrollSteps ?? [];
  const maxScroll: number = meta.maxScroll ?? Math.max(0, (meta.totalScrollHeight ?? 0) - (meta.viewport?.[1] ?? 0));
  const maxObservedY: number = meta.maxObservedY ?? (steps.length ? Math.max(...steps) : 0);
  const tailSamples: number = meta.scrollTailSamples ?? steps.filter((y) => y > maxScroll + 0.5).length;
  return {
    clampsScroll: meta.scrollClamped === true,
    complete: meta.scrollComplete ?? maxObservedY >= maxScroll - 25,
    coverage: meta.scrollCoverage ?? (maxScroll > 0 ? Math.min(1, maxObservedY / maxScroll) : 1),
    lagSamples: meta.scrollLagSamples ?? 0,
    maxScroll,
    maxObservedY,
    tailSamples,
    validSamples: steps.length - tailSamples,
    frames: steps.length,
  };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const results: Record<string, any> = { generatedAt: new Date().toISOString(), recordDir: path.relative(ROOT, RECORD_DIR) };
  const server = await serve();
  try {
    // ── 1. Template direkam sensor v3 ──
    if (!SKIP_RECORD || !fs.existsSync(path.join(RECORD_DIR, 'trace.json'))) {
      console.log(`[fixture-b] recording r.html with v3 sensor → ${path.relative(ROOT, RECORD_DIR)} ...`);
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
    const sensor = sensorSummary(sensorRef);
    const phase: Phase = PHASE_ARG === 'baseline' || PHASE_ARG === 'post-clamp'
      ? PHASE_ARG
      : (sensor.clampsScroll ? 'post-clamp' : 'baseline');
    results.phase = phase;
    results.sensor = sensor;
    results.record = {
      frames: refMeta.frames ?? null,
      status: refMeta.status ?? null,
      elements: sensorRef.elements.length,
      viewport: sensorRef.metadata?.environment?.viewport ?? sensorRef.metadata?.viewport,
      scan: { docHeight: refMeta.scan?.docHeight ?? null, maxScroll: refMeta.scan?.maxScroll ?? null, clientHeight: refMeta.scan?.clientHeight ?? null },
    };
    console.log(`[fixture-b] phase=${phase} sensor=${JSON.stringify(sensor)}`);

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

    // ── 2b. Span viewportY reference per peran: penuh vs rentang valid ──
    // (ukuran langsung artefak ekor: span_full ≫ 0 tetapi span_valid ≈ 0).
    const viewportSpans: Record<string, { full: number; valid: number; states: number; validStates: number }> = {};
    for (const [role, id] of Object.entries(mapping)) {
      const element = sensorRef.elements.find((e: any) => e.id === id);
      if (!element?.states?.length) continue;
      const vp = (s: any): number => element.rect[1] + (s.lm?.[1] ?? 0) + (s.ax?.t?.[1] ?? 0) - s.y;
      const all = element.states.map(vp);
      const valid = element.states.filter((s: any) => s.y <= sensor.maxScroll + 0.5).map(vp);
      const span = (values: number[]): number => (values.length ? Math.round(Math.max(...values) - Math.min(...values)) : 0);
      viewportSpans[role] = { full: span(all), valid: span(valid), states: all.length, validStates: valid.length };
    }
    results.referenceViewportSpans = viewportSpans;
    console.log(`[fixture-b] reference viewportY spans (full/valid): ${JSON.stringify(viewportSpans)}`);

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
    };
    results.compiler = {
      fixedIds: [...fixedIds],
      mapping: { hdr: q('hdr'), flow: q('flow'), carried: q('carried'), pinnedOffset: q('pinnedOffset') },
      ...compilerChecks,
      informational: {
        // pinnedOffset: transform konstan DI DALAM header fixed. Guard t/ax
        // menolaknya sebagai root fixed (classification gap terkonfirmasi),
        // tetapi sebagai descendant header ia tetap dikunci secara native —
        // false di sini BUKAN bukti salah-render. Diskriminator q0.1.26 yang
        // bersih butuh root mandiri (Fase D).
        pinned_offset_fixed: fixedIds.has(q('pinnedOffset')),
        // carried (paralaks 0.7, benar-benar scroll): kontrol negatif
        // informational, di luar scope fix minimal (butuh analisis gerak ancestor).
        carried_flagged: fixedIds.has(q('carried')),
      },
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

    results.pairs = {};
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

    // ── 6. Ekspektasi berversi per fase (keduanya dievaluasi; satu menjadi gate) ──
    const pair1 = results.pairs['r-vs-c-flow'];
    const pair3 = results.pairs['r-vs-c-fixed'];
    const targetsOf = (pair: any): Set<string> => new Set(pair.anchorViolations.map((a: any) => a.target));
    const pair1Targets = targetsOf(pair1);
    const pair3Targets = targetsOf(pair3);
    const sameSet = (actual: Set<string>, expected: string[]): boolean =>
      actual.size === expected.length && expected.every((id) => actual.has(id));
    const flowCopyId = mapping['flow-copy'] ?? '(unmapped)';
    const silentInBoth = (id: string): boolean => !pair1Targets.has(id) && !pair3Targets.has(id);
    const common = {
      case3_flow_to_fixed_fires: pair3Targets.has(q('flow')),
      compiler_hdr_fixed: compilerChecks.hdr_fixed === true,
      compiler_flow_not_fixed: compilerChecks.flow_not_fixed === true,
    };
    results.expectations = {
      // Pola pra-fix (sensor overshoot): hdr & pinnedOffset menyala di kedua
      // pasangan KARENA ekor (refSpan_full ≫ 0, refSpan_valid ≈ 0).
      baseline: {
        sensor_has_tail: sensor.tailSamples > 0,
        pair1_pattern: sameSet(pair1Targets, [q('hdr'), q('pinnedOffset')]),
        pair3_pattern: sameSet(pair3Targets, [q('flow'), flowCopyId, q('hdr'), q('pinnedOffset')]),
        ...common,
      },
      // Pasca-clamp: hanya kasus 3 yang menyala, pada bagian section yang dipaksa fixed.
      postClamp: {
        sensor_clamps_scroll: sensor.clampsScroll,
        sensor_tail_zero: sensor.tailSamples === 0,
        sensor_complete: sensor.complete,
        pair1_silent: pair1Targets.size === 0,
        pair3_pattern: sameSet(pair3Targets, [q('flow'), flowCopyId]),
        hdr_silent_both: silentInBoth(q('hdr')),
        pinned_offset_silent_both: silentInBoth(q('pinnedOffset')),
        ...common,
      },
      postConstantTransform: 'belum didefinisikan: butuh kasus root pinned mandiri bertransformasi konstan tanpa leluhur fixed (Fase D); pinnedOffset di dalam header fixed bukan diskriminator bersih',
    };
    const gate = phase === 'post-clamp' ? results.expectations.postClamp : results.expectations.baseline;
    results.gate = phase;
    results.allMet = Object.values(gate).every(Boolean);
    console.log(`[fixture-b] gate=${phase} ${JSON.stringify(gate)} allMet=${results.allMet}`);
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
