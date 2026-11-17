import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { classifyTimeMotion, verifyBehavior, type DemoCheck } from './demo-contract.js';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRSpec, STDIRTimeTrack } from '../dsl/types.js';
import type { InteractionRecording } from '../probe/behavior-types.js';

console.log('[test] Starting demo-contract.test.ts...');

function makeTrace(options: { observations?: unknown; sampling?: ProbeOutput['metadata']['timeSampling'] }): ProbeOutput {
  return {
    metadata: {
      url: 'https://example.com',
      slug: 'test',
      title: 'test',
      viewport: [1440, 900],
      totalScrollHeight: 2000,
      scrollSteps: [0, 1000],
      denseScanCount: 2,
      keyframeCoverage: 1,
      sampledAt: '2026-01-01T00:00:00Z',
      elementCount: 1,
      rawDomNodeCount: 1,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Graphik',
      consentDismissed: null,
      userAgent: 'test',
      ...(options.sampling ? { timeSampling: options.sampling } : {}),
    },
    legend: '',
    screenshots: [],
    elements: [],
    ...(options.observations ? { timeObservations: options.observations as never } : {}),
  } as ProbeOutput;
}

// Kanal waktu diukur (timeObservations ada) dan hasilnya nihil → not-applicable
// dengan bukti run. Paritas dengan interactionDiscovery: nihil terukur bukan
// ketiadaan bukti. (overreacted dulu incomplete hanya karena ini.)
{
  const check = classifyTimeMotion(
    makeTrace({
      observations: [],
      sampling: { windowMs: 12000, samples: 1320344, runs: 3, completedLoadRuns: 2, positions: [0, 0.25, 0.5, 0.75, 1], interactions: [] },
    }),
  );
  assert.equal(check.status, 'not-applicable', 'nihil terukur → not-applicable');
  assert.ok(check.detail.includes('2 completed load run'), `bukti run dalam detail: ${check.detail}`);
  assert.ok(check.detail.includes('12000ms'), `jendela waktu dalam detail: ${check.detail}`);
  console.log('  ✓ measured-nil time channel → not-applicable with run evidence');
}

// Trace lama TANPA timeObservations → tetap unverified (ketiadaan pengukuran
// tidak boleh diklaim sebagai bukti negatif).
{
  const check = classifyTimeMotion(makeTrace({}));
  assert.equal(check.status, 'unverified', 'tanpa timeObservations → unverified');
  console.log('  ✓ missing time observations stays unverified (no negative-evidence claim)');
}

// Sampling ada tetapi earlyExit tidak (varian lama) → fallback completedLoadRuns/runs.
{
  const check = classifyTimeMotion(
    makeTrace({
      observations: [],
      sampling: { windowMs: 8000, samples: 100, positions: [0], interactions: [], runs: 2, completedLoadRuns: 2 },
    }),
  );
  assert.equal(check.status, 'not-applicable');
  assert.ok(check.detail.includes('2 completed load run'));
  console.log('  ✓ fallback run evidence (completedLoadRuns/runs) works');
}

// ── Gate replay (R-A) — e2e pada fixture runtime minimal ────────────────────
// Kontrak: gate terukur dibangun ulang sebelum mengadili; gate tak terpenuhi
// = UNVERIFIED (bukan fail); jalur legacy (tanpa gate) tidak berubah.
{
  const FIXTURE = `<!doctype html><html><body style="margin:0">
<div style="height:1200px;background:#eee">spacer</div>
<div data-node="scope1" data-behavior-state="s0" style="padding:16px">
  <button data-node="ctl1">toggle</button>
  <div data-node="tgt1" style="opacity:1">panel</div>
</div>
<div style="height:1200px"></div>
<script>
  document.querySelector('[data-node="ctl1"]').addEventListener('click', () => {
    const scope = document.querySelector('[data-node="scope1"]');
    const next = scope.getAttribute('data-behavior-state') === 's0' ? 's1' : 's0';
    scope.setAttribute('data-behavior-state', next);
    document.querySelector('[data-node="tgt1"]').style.opacity = next === 's1' ? '0.4' : '1';
  });
</script>
</body></html>`;

  const V = (opacity: string) => ({ style: { opacity }, attributes: {} });
  const GATE = { scrollY: 810, anchorFrac: 0.47, scopeRatio: 1, controlRatio: 1 };
  const framesOf = (a: string, b: string) => [{ t: 0, values: { tgt1: V(a) } }, { t: 120, values: { tgt1: V(b) } }];

  const gated: InteractionRecording = {
    id: 'g1', scopeId: 'scope1', initial: 's0',
    initialGate: { ...GATE },
    states: { s0: { tgt1: V('1') }, s1: { tgt1: V('0.4') } },
    transitions: [
      { controlId: 'ctl1', from: 's0', to: 's1', frames: framesOf('1', '0.4'), gate: { ...GATE } },
      { controlId: 'ctl1', from: 's1', to: 's0', frames: framesOf('0.4', '1'), gate: { ...GATE } },
    ],
  };
  const legacy: InteractionRecording = {
    id: 'g3', scopeId: 'scope1', initial: 's0',
    states: { s0: { tgt1: V('1') }, s1: { tgt1: V('0.4') } },
    transitions: [
      { controlId: 'ctl1', from: 's0', to: 's1', frames: framesOf('1', '0.4') },
      { controlId: 'ctl1', from: 's1', to: 's0', frames: framesOf('0.4', '1') },
    ],
  };

  const interactionChecks = (checks: Array<{ name: string; status: string; detail: string }>) =>
    checks.filter(check => check.name.startsWith('interaction:'));

  const browser = await chromium.launch({ headless: true });
  const run = async (spec: STDIRSpec) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(FIXTURE);
    const checks = await verifyBehavior(page, spec, makeTrace({}), null);
    await page.close();
    return checks;
  };

  try {
    // Gate terpenuhi → pass dengan bukti gate; replay 2× fresh-load deterministik.
    const specGated = { interactions: [gated] } as STDIRSpec;
    const runA = interactionChecks(await run(specGated));
    const runB = interactionChecks(await run(specGated));
    assert.equal(runA.length, 3, `initial + 2 edge = 3 check (dapat ${runA.length})`);
    assert.ok(runA.every(check => check.status === 'pass'), `semua pass: ${JSON.stringify(runA)}`);
    assert.ok(runA.find(check => check.name.endsWith(':initial'))!.detail.includes('gate ok'), 'initial membawa bukti gate');
    assert.ok(runA.filter(check => /:\d+$/.test(check.name)).every(check => check.detail.includes('gate anchored')), 'edge ter-gate mengaku anchored');
    assert.deepEqual(runA.map(check => [check.name, check.status]), runB.map(check => [check.name, check.status]), 'replay 2× fresh-load deterministik');
    console.log('  ✓ gated graph: gate re-established, pass 2× deterministik');

    // Gate tak terpenuhi (kontrol hilang) → UNVERIFIED, bukan fail.
    const ghost: InteractionRecording = {
      ...gated,
      id: 'g2',
      transitions: [{ ...gated.transitions[0]!, controlId: 'ctlGhost' }],
    };
    const runC = interactionChecks(await run({ interactions: [ghost] } as STDIRSpec));
    assert.ok(runC.length >= 1, 'check tetap dipancarkan');
    assert.ok(runC.every(check => check.status === 'unverified'), `gate gagal → unverified: ${JSON.stringify(runC)}`);
    assert.ok(runC.some(check => check.detail.includes('gate initial tidak terpenuhi') && check.detail.includes('ctlGhost') === false), 'alasan gate terukur');
    assert.ok(!runC.some(check => check.status === 'fail'), 'evaluator tidak dusta: gate gagal bukan fail interaksi');
    console.log('  ✓ gate tidak terpenuhi → unverified dengan alasan terukur (bukan fail)');

    // Legacy (tanpa gate) → jalur lama persis; tanpa klaim anchored.
    const runD = interactionChecks(await run({ interactions: [legacy] } as STDIRSpec));
    assert.equal(runD.length, 3);
    assert.ok(runD.every(check => check.status === 'pass'), `legacy tetap pass: ${JSON.stringify(runD)}`);
    assert.ok(runD.every(check => !check.detail.includes('gate')), 'legacy tidak mengaku gate');
    console.log('  ✓ legacy graph (tanpa gate): perilaku lama identik (aditif)');
  } finally {
    await browser.close();
  }
}

// ── Time-arm replay (R-C) — e2e pada fixture runtime minimal ────────────────
// Kontrak: konteks pemicu dibangun ulang dari spec (rumus sama dengan
// runtime); konteks mustahil = unverified; konteks terbangun tapi mati = fail.
{
  const FIXTURE = `<!doctype html><html><body style="margin:0">
<div style="height:2000px;background:#eee">spacer</div>
<div data-node="tt1" style="opacity:0.2">timed1</div>
<div data-node="tt2" style="opacity:0.2">timed2</div>
<div style="height:800px"></div>
<script>
  window.__stdirRuntime = { timeTracks: {
    'tt1/opacity': { installed: true, played: false, complete: false },
    'tt2/opacity': { installed: true, played: false, complete: false },
    'tt3/opacity': { installed: true, played: false, complete: false },
  } };
  addEventListener('scroll', () => {
    const st = window.__stdirRuntime.timeTracks['tt1/opacity'];
    const el = document.querySelector('[data-node="tt1"]');
    if (!st.played && el.getBoundingClientRect().top < innerHeight * 0.92) {
      st.played = true;
      setTimeout(() => { st.complete = true; }, 300);
    }
  }, { passive: true });
</script>
</body></html>`;

  const track = (targetId: string, kind: 'load' | 'scroll'): STDIRTimeTrack => ({
    targetId, property: 'opacity', from: 0, to: 1, durationMs: 300, delayMs: 0,
    ...(kind === 'load' ? { trigger: { kind: 'load' as const } } : { trigger: { kind: 'scroll' as const, progress: 0.5 } }),
  });
  const specTime = { timeTracks: [track('tt1', 'scroll'), track('tt2', 'scroll'), track('tt3', 'load'), track('tt4', 'scroll')] } as unknown as STDIRSpec;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(FIXTURE);
    const checks = await verifyBehavior(page, specTime, makeTrace({}), null);
    const time = Object.fromEntries(checks.filter(c => c.name.startsWith('time:')).map(c => [c.name, c])) as Record<string, DemoCheck>;
    assert.equal(time['time:tt1/opacity']!.status, 'pass', `replay memainkan track: ${time['time:tt1/opacity']!.detail}`);
    assert.ok(time['time:tt1/opacity']!.detail.includes('replayed@'), 'bukti replay dalam detail');
    assert.equal(time['time:tt2/opacity']!.status, 'fail', 'konteks terbangun tapi trigger mati = fail nyata');
    assert.ok(time['time:tt2/opacity']!.detail.includes('trigger mati'), 'alasan nyata dalam detail');
    assert.equal(time['time:tt3/opacity']!.status, 'unverified', 'track load tidak termainkan = unverified (konteks muat)');
    assert.equal(time['time:tt4/opacity']!.status, 'unverified', 'target hilang = unverified');
    console.log('  ✓ time-arm replay: pass via replay / fail nyata / unverified konteks-muat / unverified target-hilang');
    await page.close();
  } finally {
    await browser.close();
  }
}

console.log('[test] All demo-contract tests passed successfully!\n');
