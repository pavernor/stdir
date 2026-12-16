import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { classifyTimeMotion, verifyBehavior, type DemoCheck } from './demo-contract.js';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRSpec, STDIRTimeTrack } from '../dsl/types.js';
import type { STDIRNode } from '../dsl/types.js';
import type { InteractionGate, InteractionRecording } from '../probe/behavior-types.js';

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

// ── STAGE124 — initialGate.anchorId: replay memakai kontrol yang BENAR diukur ─
// Discovery mengukur initialGate pada member 0; bila opsi itu sudah aktif,
// kliknya no-op dan transitions[0].controlId berasal dari lokasi lain. Replay
// wajib memakai anchorId, bukan kontrol transisi pertama (bug: scopeRatio jatuh).
{
  const FIXTURE = `<!doctype html><html><body style="margin:0">
<div data-node="scope1" data-behavior-state="s0" style="padding:8px;height:700px">
  <button data-node="ctl1" style="display:block;height:32px">first</button>
  <div style="height:300px"></div>
  <button data-node="ctl2" style="display:block;height:32px">second</button>
  <div data-node="tgt1" style="opacity:1">panel</div>
</div>
<div style="height:1600px"></div>
<script>
  for (const id of ['ctl1', 'ctl2']) {
    document.querySelector('[data-node="' + id + '"]').addEventListener('click', () => {
      const scope = document.querySelector('[data-node="scope1"]');
      const next = scope.getAttribute('data-behavior-state') === 's0' ? 's1' : 's0';
      scope.setAttribute('data-behavior-state', next);
      document.querySelector('[data-node="tgt1"]').style.opacity = next === 's1' ? '0.4' : '1';
    });
  }
</script>
</body></html>`;

  const V = (opacity: string) => ({ style: { opacity }, attributes: {} });
  const framesOf = (a: string, b: string) => [{ t: 0, values: { tgt1: V(a) } }, { t: 120, values: { tgt1: V(b) } }];

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(FIXTURE);
    // Ukur gate persis seperti discovery: pada ctl1 (member 0), bukan ctl2.
    const measured = await page.evaluate(() => {
      const rect = document.querySelector('[data-node="ctl1"]')!.getBoundingClientRect();
      const scope = document.querySelector('[data-node="scope1"]')!.getBoundingClientRect();
      const visible = Math.max(0, Math.min(scope.bottom, window.innerHeight) - Math.max(scope.top, 0));
      return {
        scrollY: Math.round(window.scrollY),
        anchorFrac: (rect.top + rect.height / 2) / window.innerHeight,
        scopeRatio: visible / scope.height,
        controlRatio: 1,
      };
    });
    await page.close();

    const graph = (gate: InteractionGate): InteractionRecording => ({
      id: 'gAnchor', scopeId: 'scope1', initial: 's0',
      initialGate: gate,
      states: { s0: { tgt1: V('1') }, s1: { tgt1: V('0.4') } },
      // Kontrol transisi pertama BUKAN kontrol yang diukur (no-op member 0).
      transitions: [{ controlId: 'ctl2', from: 's0', to: 's1', frames: framesOf('1', '0.4') }],
    });

    const run = async (recording: InteractionRecording) => {
      const candidate = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await candidate.setContent(FIXTURE);
      const checks = (await verifyBehavior(candidate, { interactions: [recording] } as STDIRSpec, makeTrace({}), null))
        .filter(check => check.name.startsWith('interaction:'));
      await candidate.close();
      return checks;
    };

    const anchored = await run(graph({ ...measured, anchorId: 'ctl1' }));
    const initialAnchored = anchored.find(check => check.name.endsWith(':initial'))!;
    assert.equal(initialAnchored.status, 'pass', `anchorId ctl1 memulihkan konteks gate: ${JSON.stringify(initialAnchored)}`);
    assert.ok(initialAnchored.detail.includes('gate ok'), 'initial gate memakai jangkar terukur');

    const legacyAnchor = await run(graph({ ...measured }));
    const initialLegacy = legacyAnchor.find(check => check.name.endsWith(':initial'))!;
    assert.equal(initialLegacy.status, 'unverified', `tanpa anchorId, jangkar ctl2 menggeser scope: ${JSON.stringify(initialLegacy)}`);
    assert.ok(initialLegacy.detail.includes('scopeRatio'), 'alasan terukur menyebut scopeRatio, bukan fail interaksi');
    assert.ok(!legacyAnchor.some(check => check.status === 'fail'), 'gate gagal tetap UNVERIFIED (bukan fail)');
    console.log('  ✓ STAGE124 initialGate.anchorId: kontrol terukur dipakai (trace lama → fallback lama)');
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

    // E. STAGE124 — frame terakhir 30px melewati maxScroll (pembulatan tinggi
    // kontainer vs window) = posisi yang sama → pass; 400px di luar tetap mustahil.
    const endFixture = (frames: number[]) => `<!doctype html><html><body style="margin:0">
<div style="height:800px"></div>
<div data-node="st1" data-canvas-frames="true" style="position:relative;width:400px;height:300px">
${frames.map((value) => `<img data-canvas-frame="${value}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="opacity:0;position:absolute;inset:0">`).join('')}
</div>
<div style="height:7800px"></div>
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
    imgs.forEach((img, i) => { img.style.opacity = i === best ? '1' : '0'; });
  };
  addEventListener('scroll', sync, { passive: true });
  sync();
</script>
</body></html>`;
    const edge = await run(endFixture([4000, 8030]), [stageNode([4000, 8030])]);
    assert.equal(edge[0]!.status, 'pass', `toleransi ujung dokumen: ${edge[0]!.detail}`);
    assert.ok(edge[0]!.detail.includes('anchor 2/2'), `kedua anchor sesuai: ${edge[0]!.detail}`);
    const beyond = await run(endFixture([4000, 8400]), [stageNode([4000, 8400])]);
    assert.equal(beyond[0]!.status, 'unverified', `400px di luar max tetap konteks mustahil: ${beyond[0]!.detail}`);
    console.log('  ✓ STAGE124: anchor 30px di tepi dokumen diterima (pembulatan), 400px tetap mustahil');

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

// ── STAGE121: Transform-scroll / scrub gate settle + BFS R-A abstention ─────
{
  const SCRUB_FIXTURE = `<!doctype html><html><body style="margin:0;min-height:4000px">
<div style="position:fixed;inset:0;overflow:hidden">
  <main id="scroller" style="will-change:transform;transform:translateY(0px)">
    <div style="height:2200px"></div>
    <section data-node="scope" data-behavior-state="s0" style="padding:20px;background:#f5f5f5">
      <button data-node="ctlA" style="width:120px;height:40px">Tab A</button>
      <button data-node="ctlB" style="width:120px;height:40px">Tab B</button>
      <div data-node="panel" style="opacity:0.2">panel</div>
    </section>
    <div style="height:1200px"></div>
  </main>
</div>
<script>
  // Simulates GSAP ScrollTrigger scrub:0.8 on a fixed Lenis-style transform scroller:
  // window.scrollY jumps instantaneously, while scroller translateY lerps over ~420ms.
  const scroller = document.getElementById('scroller');
  let curY = 0;
  function tick() {
    const target = window.scrollY;
    const diff = target - curY;
    if (Math.abs(diff) > 0.3) {
      curY += diff * 0.22;
      scroller.style.transform = 'translateY(' + (-curY).toFixed(2) + 'px)';
    } else if (curY !== target) {
      curY = target;
      scroller.style.transform = 'translateY(' + (-curY).toFixed(2) + 'px)';
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  const scope = document.querySelector('[data-node="scope"]');
  const panel = document.querySelector('[data-node="panel"]');
  document.querySelector('[data-node="ctlB"]').addEventListener('click', () => {
    panel.style.opacity = '1';
    scope.setAttribute('data-behavior-state', 's1');
  });
  document.querySelector('[data-node="ctlA"]').addEventListener('click', () => {
    panel.style.opacity = '0.2';
    scope.setAttribute('data-behavior-state', 's0');
  });
</script>
</body></html>`;

  const s0 = { panel: { style: { opacity: '0.2' }, attributes: {} } };
  const s1 = { panel: { style: { opacity: '1' }, attributes: {} } };
  const scrubGate = { scrollY: 1800, anchorFrac: 0.5, scopeRatio: 1, controlRatio: 1 };
  const scrubGraph: InteractionRecording = {
    id: 'scrub-0',
    scopeId: 'scope',
    initial: 's0',
    initialGate: scrubGate,
    states: { s0, s1 },
    transitions: [
      { controlId: 'ctlB', from: 's0', to: 's1', frames: [{ t: 0, values: s0 }, { t: 40, values: s1 }], gate: scrubGate },
      { controlId: 'ctlA', from: 's1', to: 's0', frames: [{ t: 0, values: s1 }, { t: 40, values: s0 }], gate: scrubGate },
    ],
  };

  // Graph whose BFS navigation edge (s0 -> s1) has an unachievable gate,
  // while s1 -> s2 is the remaining edge: R-A must mark edges unverified
  // WITHOUT emitting a contradictory `interaction:...:nav` fail!
  const impossibleGate = { scrollY: 99999, anchorFrac: 0.01, scopeRatio: 1, controlRatio: 1 };
  const bfsAbstainGraph: InteractionRecording = {
    id: 'bfs-ra',
    scopeId: 'scope',
    initial: 's0',
    states: { s0, s1, s2: s0 },
    transitions: [
      { controlId: 'ctlB', from: 's0', to: 's1', frames: [{ t: 0, values: s0 }, { t: 40, values: s1 }], gate: impossibleGate },
      { controlId: 'ctlA', from: 's1', to: 's2', frames: [{ t: 0, values: s1 }, { t: 40, values: s0 }], gate: scrubGate },
    ],
  };

  const browser = await chromium.launch({ headless: true });
  try {
    const pageA = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await pageA.setContent(SCRUB_FIXTURE);
    const checksA = (await verifyBehavior(pageA, { interactions: [scrubGraph] } as STDIRSpec, makeTrace({}), null))
      .filter(c => c.name.startsWith('interaction:'));
    await pageA.close();
    assert.equal(checksA.length, 3, `initial + 2 gated scrub edges = 3 checks (got ${checksA.length})`);
    assert.ok(checksA.every(c => c.status === 'pass'), `transform-scroll scrub graph must PASS without relaxing GATE_FRAC_TOL: ${JSON.stringify(checksA)}`);
    console.log('  ✓ STAGE121: transform-scroll / scrub gated replay waits for rect.top settle and PASSES');

    const pageB = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await pageB.setContent(SCRUB_FIXTURE);
    const checksB = (await verifyBehavior(pageB, { interactions: [bfsAbstainGraph] } as STDIRSpec, makeTrace({}), null))
      .filter(c => c.name.startsWith('interaction:'));
    await pageB.close();
    assert.ok(!checksB.some(c => c.name.endsWith(':nav') && c.status === 'fail'), `R-A BFS gate abstention must NOT emit spurious nav fail: ${JSON.stringify(checksB)}`);
    assert.ok(checksB.some(c => c.name === 'interaction:bfs-ra:1' && c.status === 'unverified'), `dependent edge must be honestly unverified: ${JSON.stringify(checksB)}`);
    console.log('  ✓ STAGE121: BFS unachievable nav gate abstains cleanly (unverified, zero spurious nav fail)');
  } finally {
    await browser.close();
  }
}

// ── STAGE126 — paritas lengan: hitungan murni + check evaluator ────────────────
// Kontrak: pose diam s=0 halaman utama = kotak elemen yang sama di lengan
// referensi (asal screenshot hakim visual). Selisih = dua lengan mengukur dunia
// berbeda (keadaan scroll riwayat-dependent) dan layout akan lolos terhadap
// dunia basi itu. Bukan render kandidat. Trace tanpa bukti = not-applicable.
{
  const { computeArmParity, describeArmParity } = await import('../probe/arm-parity.js');
  const main: Array<{ id: string; tag?: string; rect: [number, number, number, number] }> = [
    { id: 'elem_1', tag: 'div', rect: [636, -36, 860, 756] },
    { id: 'elem_2', tag: 'span', rect: [40, 100, 120, 30] },
    { id: 'elem_3', tag: 'i', rect: [0, 0, 10, 10] },
  ];
  const same = computeArmParity(main, {
    elem_1: { x: 636, y: -36, w: 860, h: 756 },
    elem_2: { x: 40.4, y: 100, w: 120, h: 30 },
    elem_3: { x: 0, y: 0.2, w: 10, h: 10 },
  });
  assert.equal(same.compared, 3);
  assert.equal(same.unmatched, 0);
  assert.equal(same.differ, 0, 'sub-px round-off bukan selisih');
  const stale = computeArmParity(main, {
    elem_1: { x: 290, y: -36, w: 860, h: 756 },
    elem_2: { x: 40, y: 100, w: 120, h: 30 },
  });
  assert.equal(stale.compared, 2);
  assert.equal(stale.unmatched, 1, 'elemen tanpa pasangan dihitung, bukan dianggap sama');
  assert.equal(stale.differ, 1);
  assert.equal(stale.byAxis.x, 1);
  assert.deepEqual(stale.top[0]?.delta, [-346, 0, 0, 0], 'hero switchblade: 636 (halaman utama) vs 290 (lengan)');
  assert.match(describeArmParity(stale), /1\/2 elemen terlihat di s=0 berselisih >2px dengan lengan referensi \(2 dibandingkan; 1 tanpa pasangan;/);


  const excluded = computeArmParity(main, { elem_1: { x: 290, y: -36, w: 860, h: 756 }, elem_2: { x: 40, y: 100, w: 120, h: 30 } }, 2, undefined, new Set(['elem_1']));
  assert.equal(excluded.excluded, 1);
  assert.equal(excluded.differ, 0, 'elemen yang dikecualikan tidak dihitung berselisih');
  // maks |Δ| hanya yang diadili: pill di luar viewport tidak menuliskan 500px ke sinyal kontrak.
  const offScreenMax = computeArmParity(
    [{ id: 'elem_9', tag: 'span', rect: [978, 1492, 57, 28] }, { id: 'elem_2', tag: 'span', rect: [40, 100, 120, 30] }],
    { elem_9: { x: 463, y: 1492, w: 57, h: 28 }, elem_2: { x: 40, y: 100, w: 120, h: 30 } },
    2,
    { width: 1440, height: 900 },
  );
  assert.equal(offScreenMax.differ, 0);
  assert.equal(offScreenMax.differOffScreen, 1);
  assert.equal(offScreenMax.maxAbs.x, 0, 'selisih di luar viewport bukan maks |Δ| yang diadili');

  // Check evaluator mengadili dua lengan, bukan render kandidat. Hero basi gagal;
  // gelembung yang tumbuh, cangkang dokumen, overlay gelisah, dan label kursor tidak.
  const { evaluateArmParity } = await import('./demo-contract.js');
  const { classifyArmParityExclusions } = await import('../probe/arm-parity.js');
  const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
  const rendered = (x: number, y: number, w: number, h: number): [number, number, number, number] => [x, y, w, h];
  const traceOf = (partial: {
    parityBoxes?: Record<string, { x: number; y: number; w: number; h: number }>;
    settled?: Record<string, [number, number, number, number]>;
    elements?: ProbeOutput['elements'];
    observations?: ProbeOutput['timeObservations'];
  }): ProbeOutput =>
    ({
      metadata: {
        viewport: [1440, 900],
        expandedLayout: partial.parityBoxes
          ? [{ progress: 0, scrollY: 0, boxes: {}, parityBoxes: partial.parityBoxes }]
          : [],
        settledGeometry: partial.settled
          ? [{
              progress: 0,
              scrollY: 0,
              boxes: Object.fromEntries(Object.entries(partial.settled).map(([id, rect]) => [id, { layout: rect, rendered: rect }])),
            }]
          : [],
      },
      elements: partial.elements ?? [],
      ...(partial.observations ? { timeObservations: partial.observations } : {}),
    }) as unknown as ProbeOutput;

  const heroElements = [
    { id: 'elem_1', tag: 'div', rect: rendered(636, -36, 860, 756) },
    { id: 'elem_2', tag: 'span', rect: rendered(40, 100, 120, 30) },
    { id: 'elem_9', tag: 'span', rect: rendered(978, 1492, 57, 28) },
  ] as unknown as ProbeOutput['elements'];
  const armZero = {
    elem_1: box(290, -36, 860, 756),
    elem_2: box(40, 100, 120, 30),
    elem_9: box(463, 1492, 57, 28),
  };
  const failing = evaluateArmParity(traceOf({
    parityBoxes: armZero,
    settled: { elem_1: rendered(636, -36, 860, 756), elem_2: rendered(40, 100, 120, 30), elem_9: rendered(978, 1492, 57, 28) },
    elements: heroElements,
  }));
  assert.equal(failing.status, 'fail', 'hero halaman utama 636 vs lengan 290 = dunia basi');
  assert.equal(failing.name, 'probe: arm-parity');
  assert.match(failing.detail, /elem_1<div> Δ\[-346,0,0,0\]/);
  assert.doesNotMatch(failing.detail, /elem_9/, 'pill di bawah lipatan tidak diadili');

  const passing = evaluateArmParity(traceOf({
    parityBoxes: { elem_1: box(290, -36, 860, 756), elem_2: box(40, 100, 120, 30) },
    settled: { elem_1: rendered(290, -36, 860, 756), elem_2: rendered(40, 100, 120, 30) },
    elements: heroElements.slice(0, 2),
  }));
  assert.equal(passing.status, 'pass', passing.detail);

  // Gelembung (skala isotropik) + body (tinggi dokumen) tidak menggagalkan; huruf yang bergeser tetap gagal.
  const mixed = evaluateArmParity(traceOf({
    parityBoxes: {
      elem_1: box(290, -36, 860, 756),
      elem_35: box(964, 173, 20, 20),
      elem_0: box(0, 0, 1440, 8693),
    },
    settled: {
      elem_1: rendered(636, -36, 860, 756),
      elem_35: rendered(902, 383, 143, 143),
      elem_0: rendered(0, 0, 1440, 8679),
    },
    elements: [
      { id: 'elem_1', tag: 'div', rect: rendered(636, -36, 860, 756) },
      { id: 'elem_35', tag: 'div', rect: rendered(902, 383, 143, 143) },
      { id: 'elem_0', tag: 'body', rect: rendered(0, 0, 1440, 8679) },
    ] as unknown as ProbeOutput['elements'],
  }));
  assert.equal(mixed.status, 'fail', 'hero tetap diadili saat gelembung dan body dikecualikan');
  assert.match(mixed.detail, /1 skala ambien/);
  assert.match(mixed.detail, /1 tinggi dokumen/);
  assert.match(mixed.detail, /elem_1<div>/);
  assert.doesNotMatch(mixed.detail, /elem_35|elem_0/);

  const onlyAmbient = evaluateArmParity(traceOf({
    parityBoxes: { elem_35: box(964, 173, 20, 20), elem_0: box(0, 0, 1440, 8693) },
    settled: { elem_35: rendered(902, 383, 143, 143), elem_0: rendered(0, 0, 1440, 8679) },
    elements: [
      { id: 'elem_35', tag: 'div', rect: rendered(902, 383, 143, 143) },
      { id: 'elem_0', tag: 'body', rect: rendered(0, 0, 1440, 8679) },
    ] as unknown as ProbeOutput['elements'],
  }));
  assert.equal(onlyAmbient.status, 'pass', `skala + cangkang saja bukan dunia basi: ${onlyAmbient.detail}`);

  const restless = evaluateArmParity(traceOf({
    parityBoxes: { elem_6: box(-464, -629, 3115, 1927), elem_2: box(40, 100, 120, 30) },
    settled: { elem_6: rendered(-682, -668, 3115, 1927), elem_2: rendered(40, 100, 120, 30) },
    elements: [
      { id: 'elem_6', tag: 'i', rect: rendered(-682, -668, 3115, 1927) },
      { id: 'elem_2', tag: 'span', rect: rendered(40, 100, 120, 30) },
    ] as unknown as ProbeOutput['elements'],
    observations: [{ targetId: 'elem_6', trigger: { kind: 'load' }, samples: [{ t: 0, opacity: 1, x: -343, y: -154 }, { t: 100, opacity: 1, x: 374, y: 193 }] }],
  }));
  assert.equal(restless.status, 'pass', `overlay yang bergerak di jendela load tidak diadili: ${restless.detail}`);
  assert.match(restless.detail, /1 gelisah saat diam/);

  const pointer = evaluateArmParity(traceOf({
    parityBoxes: { elem_60: box(1165, 365, 40, 23), elem_1: box(290, -36, 860, 756) },
    settled: { elem_60: rendered(4596, 1551, 40, 23), elem_1: rendered(636, -36, 860, 756) },
    elements: [
      { id: 'elem_60', tag: 'b', rect: rendered(4596, 1551, 40, 23), style: { pe: 'none' } },
      { id: 'elem_1', tag: 'div', rect: rendered(636, -36, 860, 756) },
    ] as unknown as ProbeOutput['elements'],
  }));
  assert.equal(pointer.status, 'fail', 'label kursor dikecualikan, hero besar yang bergeser tetap gagal');
  assert.match(pointer.detail, /1 dekorasi penunjuk/);
  assert.match(pointer.detail, /elem_1<div>/);
  const pointerOnly = classifyArmParityExclusions({
    elements: [{ id: 'elem_60', style: { pe: 'none' } }, { id: 'elem_1' }],
    main: [
      { id: 'elem_60', rect: rendered(4596, 1551, 40, 23) },
      { id: 'elem_1', rect: rendered(636, -36, 860, 756) },
    ],
    armBoxes: { elem_60: box(1165, 365, 40, 23), elem_1: box(290, -36, 860, 756) },
    viewport: { width: 1440, height: 900 },
  });
  assert.equal(pointerOnly.ids.has('elem_60'), true);
  assert.equal(pointerOnly.ids.has('elem_1'), false, 'hero 860px bukan dekorasi penunjuk meski bergeser 346px');

  assert.equal(evaluateArmParity(traceOf({ elements: heroElements })).status, 'not-applicable', 'trace lama tanpa kotak paritas → bukan unverified');
  assert.equal(
    evaluateArmParity(traceOf({ parityBoxes: armZero, elements: [] })).status,
    'unverified',
    'kotak lengan tanpa satu pun elemen berpasangan → tidak dapat diadili',
  );

  // STAGE128G: mergeLazyZeroParityBoxes menjaga otoritas clean-load di atas lipatan
  // sambil menyinkronkan elemen lazy-mounted & off-screen; pengikut kursor fixed ≤180px
  // juga dikecualikan sebagai dekorasi penunjuk.
  const { mergeLazyZeroParityBoxes } = await import('../probe/arm-parity.js');
  const mergedZero = mergeLazyZeroParityBoxes(
    {
      hero: box(290, 80, 600, 300),        // on-screen clean load (WAJIB bertahan!)
      lazySvg: box(40, 2200, 0, 0),        // belum terlayar pada clean load
      footer: box(0, 13215, 1440, 900),    // off-screen bergeser -1649px sebelum hidrasi
      offToOnBug: box(0, 1400, 200, 100),  // guard: gagal balik menarik elemen ke viewport
    },
    {
      hero: box(636, 80, 600, 300),        // versi basi pasca-scroll (HARUS diabaikan!)
      lazySvg: box(40, 2200, 180, 80),     // terlayar setelah hidrasi
      lazyCard: box(80, 5832, 363, 25),    // baru di-mount saat scroll (unmatched sebelumnya)
      footer: box(0, 14864, 1440, 900),    // tersinkronisasi ke posisi pasca-hidrasi
      offToOnBug: box(0, 100, 200, 100),   // masuk viewport secara tak sah → tolak timpa
    },
    { width: 1440, height: 900 },
  );
  assert.equal(mergedZero.hero!.x, 290, 'kotak on-screen s=0 tetap otoritas clean-load (deteksi hero basi utuh)');
  assert.deepEqual(mergedZero.lazySvg, box(40, 2200, 180, 80), 'elemen w=0/h=0 di clean-load terisi dari hydrated');
  assert.deepEqual(mergedZero.lazyCard, box(80, 5832, 363, 25), 'elemen lazy-mounted yang sebelumnya unmatched kini hadir');
  assert.equal(mergedZero.footer!.y, 14864, 'elemen off-screen tersinkronisasi dari 13215 ke 14864 (drift -1649px hilang)');
  assert.equal(mergedZero.offToOnBug!.y, 1400, 'elemen off-screen tidak ditimpa jika kotak hydrated mendadak masuk viewport');

  const fixedCursorExcl = classifyArmParityExclusions({
    elements: [
      { id: 'cursor_135', style: { pe: 'none', pos: 'fixed' } },
      { id: 'nonfixed_135', style: { pe: 'none', pos: 'absolute' } },
      { id: 'big_fixed_220', style: { pe: 'none', pos: 'fixed' } },
    ],
    main: [
      { id: 'cursor_135', rect: rendered(-67.5, -67.5, 135, 135) },
      { id: 'nonfixed_135', rect: rendered(-67.5, -67.5, 135, 135) },
      { id: 'big_fixed_220', rect: rendered(-110, -110, 220, 220) },
    ],
    armBoxes: {
      cursor_135: box(652.5, 382.5, 135, 135),
      nonfixed_135: box(652.5, 382.5, 135, 135),
      big_fixed_220: box(610, 340, 220, 220),
    },
    viewport: { width: 1440, height: 900 },
  });
  assert.equal(fixedCursorExcl.ids.has('cursor_135'), true, 'pengikut kursor fixed 135×135 pe:none dikecualikan');
  assert.equal(fixedCursorExcl.ids.has('nonfixed_135'), false, 'elemen non-fixed >96px tidak dikecualikan');
  assert.equal(fixedCursorExcl.ids.has('big_fixed_220'), false, 'elemen fixed >180px tidak dikecualikan');

  const lazyTrace = traceOf({
    parityBoxes: { elem_1: box(290, -36, 860, 756) },
    settled: { elem_1: rendered(290, -36, 860, 756) },
    elements: heroElements.slice(0, 1),
  });
  lazyTrace.metadata.expandedLayout![0]!.lazyHeightParity = {
    scrollRangeBefore: 14115,
    scrollRangeAfter: 15764,
    expectRange: 15764,
    cleanMatched: 251,
    hydratedMatched: 430,
  };
  const lazyEval = evaluateArmParity(lazyTrace);
  assert.equal(lazyEval.status, 'pass');
  assert.match(lazyEval.detail, /\[lazy-sync: range 14115→15764px, matched 251→430\]/);

  console.log('  ✓ STAGE126+128G arm-parity: hitungan murni, lazy-mount zero-sync, pengecualian (skala, cangkang, gelisah, penunjuk/kursor fixed)');
}

console.log('[test] All demo-contract tests passed successfully!\n');
