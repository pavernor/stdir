import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { classifyTimeMotion, verifyBehavior, type DemoCheck } from './demo-contract.js';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRSpec, STDIRTimeTrack } from '../dsl/types.js';
import type { STDIRNode } from '../dsl/types.js';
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

// ── Stage phase-parity (STAGE77) — e2e pada fixture runtime minimal ─────────
// Kontrak: panggung = node canvasFrames; anchor direplay deterministik;
// konteks mustahil = unverified; fase salah di konteks terbangun = fail.
{
  const bandFixture = (swapCorrectly: boolean) => `<!doctype html><html><body style="margin:0">
<div style="height:500px"></div>
<div data-node="st1" data-canvas-frames="true" style="position:relative;width:400px;height:300px">
  <img data-canvas-frame="1000" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="opacity:0;position:absolute;inset:0">
  <img data-canvas-frame="2000" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="opacity:0;position:absolute;inset:0">
  <img data-canvas-frame="3000" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="opacity:0;position:absolute;inset:0">
</div>
<div style="height:3500px"></div>
<script>
  const sync = () => {
    const host = document.querySelector('[data-node="st1"]');
    if (!host) return;
    const imgs = Array.from(host.querySelectorAll('img[data-canvas-frame]'));
    const max = document.documentElement.scrollHeight - innerHeight;
    let best = 0, bd = Infinity;
    imgs.forEach((img, i) => {
      const raw = parseFloat(img.dataset.canvasFrame);
      const stop = raw > 0 && raw <= 1 ? raw * max : raw;
      const d = Math.abs(scrollY - stop);
      if (d < bd) { bd = d; best = i; }
    });
    if (${swapCorrectly ? 'true' : 'false'}) imgs.forEach((img, i) => { img.style.opacity = i === best ? '1' : '0'; });
    else imgs.forEach((img) => { img.style.opacity = img.dataset.canvasFrame === '1000' || scrollY > 2500 ? (img.dataset.canvasFrame === '3000' ? '1' : (img.dataset.canvasFrame === '1000' ? '1' : '0')) : '0'; });
  };
  addEventListener('scroll', sync, { passive: true });
  sync();
</script>
</body></html>`;

  const stageNode = (frames: number[]): STDIRNode => ({
    id: 'st1', tag: 'div', kind: 'leaf', role: 'media',
    visual: { canvasFrames: frames.map(p => ({ progress: p, src: 'x.png' })) },
    children: [],
  });
  const specStage = (nodes: STDIRNode[]): STDIRSpec => ({
    version: '2.0',
    theme: { colors: { ground: '#fff', ink: '#111', accent: '#0a0' }, typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] }, scaleRange: 1 },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: nodes },
    kinetics: [],
  } as STDIRSpec);

  const browser = await chromium.launch({ headless: true });
  try {
    const run = async (fixture: string, nodes: STDIRNode[]) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.setContent(fixture);
      const checks = await verifyBehavior(page, specStage(nodes), makeTrace({}), null);
      await page.close();
      return checks.filter(c => c.name.startsWith('stage:'));
    };
    // A. Paritas penuh, deterministik.
    const good = bandFixture(true);
    const a1 = await run(good, [stageNode([1000, 2000, 3000])]);
    const a2 = await run(good, [stageNode([1000, 2000, 3000])]);
    assert.equal(a1.length, 1, 'satu check per stage host');
    assert.equal(a1[0]!.status, 'pass', `paritas penuh: ${a1[0]!.detail}`);
    assert.ok(a1[0]!.detail.includes('anchor 3/3'), `semua anchor: ${a1[0]!.detail}`);
    assert.deepEqual(a1.map(c => [c.name, c.status]), a2.map(c => [c.name, c.status]), 'replay 2x deterministik');
    console.log('  ✓ STAGE77: phase-parity pass 3/3 anchor, deterministik 2x');

    // B. Fase salah di konteks terbangun → fail nyata.
    const b = await run(bandFixture(false), [stageNode([1000, 2000, 3000])]);
    assert.equal(b[0]!.status, 'fail', `fase salah terdeteksi: ${b[0]!.detail}`);
    assert.ok(b[0]!.detail.includes('≠ anchor'), 'alasan fase salah terukur');
    console.log('  ✓ STAGE77: fase salah di konteks terbangun = fail nyata');

    // C. Anchor di luar maxScroll → unverified (konteks mustahil).
    const c = await run(good, [stageNode([1000, 5000])]);
    assert.equal(c[0]!.status, 'unverified', `anchor mustahil: ${c[0]!.detail}`);
    assert.ok(c[0]!.detail.includes('maxScroll'), 'alasan konteks terukur');
    console.log('  ✓ STAGE77: anchor di luar maxScroll = unverified (konteks mustahil)');

    // D. Tanpa panggung → not-applicable (inventaris nihil terukur).
    const d = await run(good, [{ id: 'plain', tag: 'div', kind: 'leaf', role: 'card', children: [] }]);
    assert.equal(d[0]!.name, 'stage: inventory');
    assert.equal(d[0]!.status, 'not-applicable');
    console.log('  ✓ STAGE77: tanpa canvasFrames = not-applicable dengan bukti inventaris');
  } finally {
    await browser.close();
  }
}

// ── STAGE113: kontrak pin — terkunci (sendiri / lewat leluhur fixed) + tinggi + paritas antar stop ──
{
  // Impor lewat namespace: pada baseline (fungsi belum ada) kegagalan terjadi di level
  // asersi, bukan SyntaxError impor.
  const mod = (await import('./demo-contract.js')) as unknown as Record<string, unknown>;
  const evaluatePinContract = mod.evaluatePinContract as
    | ((trace: ProbeOutput, nodes: Record<string, { height: number; position: string; lockedAncestor: string | null } | undefined>, stops?: Array<{ progress: number; boxes: Record<string, [number, number, number, number] | null> }>) => DemoCheck)
    | undefined;
  assert.equal(typeof evaluatePinContract, 'function', 'evaluatePinContract harus diekspor demo-contract (kontrak pin dapat diuji terpisah dari demo-run)');
  const pinnedStates = [{ s: 0, y: 0, v: 1 as const, p: 1 as const }, { s: 0.5, y: 0, v: 1 as const, p: 1 as const }, { s: 1, y: 0, v: 1 as const, p: 1 as const }];
  const el = (id: string, tag: string, height: number, extra: Record<string, unknown> = {}) =>
    ({ id, tag, role: 'container', rect: [0, 0, 1440, height], states: pinnedStates, ...extra }) as unknown as ProbeOutput['elements'][number];
  const boxes = (navY: number) => ({
    nav: [0, navY, 1440, 50] as [number, number, number, number],
    card: [550, 218, 340, 464] as [number, number, number, number],
    svgInCard: [550, 218, 340, 464] as [number, number, number, number],
  });
  const trace = makeTrace({}) as ProbeOutput;
  trace.elements = [el('nav', 'div', 50), el('card', 'div', 464), el('card', 'svg', 464, { id: 'svgInCard', p: 'card' })];
  (trace.metadata as unknown as { settledGeometry: unknown }).settledGeometry = [
    { progress: 0, scrollY: 0, boxes: { nav: { rendered: boxes(0).nav }, card: { rendered: boxes(0).card }, svgInCard: { rendered: boxes(0).svgInCard } } },
    { progress: 0.5, scrollY: 13307, boxes: { nav: { rendered: boxes(0).nav }, card: { rendered: boxes(0).card }, svgInCard: { rendered: boxes(0).svgInCard } } },
    { progress: 1, scrollY: 26615, boxes: { nav: { rendered: boxes(0).nav }, card: { rendered: boxes(0).card }, svgInCard: { rendered: boxes(0).svgInCard } } },
  ];
  const stops = (navYAt: Record<number, number>) => [0, 0.5, 1].map((progress) => ({ progress, boxes: boxes(navYAt[progress] ?? 0) }));
  const fixedNodes = {
    nav: { height: 50, position: 'fixed', lockedAncestor: null },
    card: { height: 464, position: 'fixed', lockedAncestor: null },
    // svg `position:fixed` di sumber dirender absolut di dalam kartu fixed — padanan layout
    // yang setara (shopify-winter2026 elem_26): pin di halaman ada lewat induknya.
    svgInCard: { height: 464, position: 'absolute', lockedAncestor: 'card' },
  };

  const native = evaluatePinContract!(trace, fixedNodes, stops({}));
  assert.equal(native.status, 'pass', `native fixed (sendiri / lewat leluhur) bukan mismatch: ${native.detail}`);
  assert.match(native.detail, /locked-via-fixed-ancestor=1/);
  assert.match(native.detail, /max drift 0px/);

  const sticky = evaluatePinContract!(trace, { ...fixedNodes, nav: { height: 50, position: 'sticky', lockedAncestor: null } }, stops({}));
  assert.equal(sticky.status, 'pass', `sticky = terkunci: ${sticky.detail}`);

  // Pin in-flow yang rusak (tanpa kunci sendiri maupun leluhur) tetap GAGAL.
  const inFlow = evaluatePinContract!(trace, { ...fixedNodes, svgInCard: { height: 464, position: 'static', lockedAncestor: null } }, stops({}));
  assert.equal(inFlow.status, 'fail');
  assert.match(inFlow.detail, /svgInCard: rendered in flow/);

  // Leluhur ber-transform: `fixed` menurut computed style tetapi IKUT TERGULIR (RAW
  // shopify-winter2026: nav y = −scrollY) — hanya paritas posisi antar stop yang menangkap.
  const scrolled = evaluatePinContract!(trace, fixedNodes, stops({ 0.5: -13307, 1: -26615 }));
  assert.equal(scrolled.status, 'fail');
  assert.match(scrolled.detail, /nav@0\.5: viewport box/);
  assert.doesNotMatch(scrolled.detail, /svgInCard@/, 'kartu + svg tetap di posisi (bukan sumber gagal)');

  // Tinggi meregang (fixed men-stretch) tetap gagal.
  const stretched = evaluatePinContract!(trace, { ...fixedNodes, nav: { height: 900, position: 'fixed', lockedAncestor: null } }, stops({}));
  assert.equal(stretched.status, 'fail');
  assert.match(stretched.detail, /nav: height 900px vs measured 50px/);

  // Simpul yang hilang dari halaman → gagal.
  const missing = evaluatePinContract!(trace, { ...fixedNodes, card: undefined, svgInCard: undefined }, stops({}));
  assert.equal(missing.status, 'fail');
  assert.match(missing.detail, /card: missing rendered node/);

  // Tanpa elemen ber-pin → tidak berlaku.
  const none = makeTrace({}) as ProbeOutput;
  none.elements = [el('nav', 'div', 50, { states: [{ s: 0, y: 0, v: 1 as const }, { s: 1, y: -900, v: 1 as const }] })];
  assert.equal(evaluatePinContract!(none, {}, []).status, 'not-applicable');
  console.log('  ✓ STAGE113: kontrak pin — native fixed lewat leluhur PASS; in-flow / tergulir / stretch / hilang FAIL');
}

console.log('[test] All demo-contract tests passed successfully!\n');
