import assert from 'node:assert/strict';
import { buildSTDIR } from './build-stdir.js';
import { clipRevealScalar } from './clip.js';
import { compileReact } from '../compiler/react-generator.js';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import type { STDIRNode, STDIRSpec } from './types.js';

console.log('[test] Starting build-stdir.test.ts...');

const baseState = { s: 0, y: 0, v: 1 as const };

function element(partial: Partial<CompactElement> & { id: string; tag: string; rect: [number, number, number, number] }): CompactElement {
  return {
    role: 'media',
    states: [baseState],
    ...partial,
  };
}

function makeTrace(elements: CompactElement[]): ProbeOutput {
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
      elementCount: elements.length,
      rawDomNodeCount: elements.length,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Graphik',
      consentDismissed: null,
      userAgent: 'test',
    },
    legend: '',
    screenshots: [],
    elements,
  };
}

function walk(node: STDIRNode): STDIRNode[] {
  return [node, ...node.children.flatMap(walk)];
}

// ── Test 1: Atomic Compound Media — satu kotak, satu simpul kanonik ──────────
{
  const posterImg = element({
    id: 'q0.0.0',
    tag: 'img',
    rect: [100, 100, 800, 450],
    media: 1,
    mediaType: 'image',
    src: 'https://image.mux.com/abc123/thumbnail.webp?width=1200',
    states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: 1000, v: 1, lm: [0, 90] }],
  });
  const player = element({
    id: 'q0.0.1',
    tag: 'mux-player',
    rect: [100, 190, 800, 450],
    media: 1,
    shadow: 1,
    mediaType: 'video',
    src: 'https://stream.mux.com/abc123.m3u8?redundant_streams=true',
    poster: 'https://image.mux.com/abc123/thumbnail.webp?width=1200',
    style: { of: 'contain' },
    states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: 1000, v: 1 }],
  });
  const shadowVideo = element({
    id: 'q0.0.1s.0',
    tag: 'video',
    rect: [100, 190, 800, 450],
    media: 1,
    mediaType: 'video',
    src: 'https://stream.mux.com/abc123.m3u8?redundant_streams=true',
    p: 'q0.0.1',
  });
  const shadowPoster = element({
    id: 'q0.0.1s.1',
    tag: 'media-poster-image',
    rect: [100, 190, 800, 450],
    media: 1,
    shadow: 1,
    src: 'https://image.mux.com/abc123/thumbnail.webp?width=1200',
    p: 'q0.0.1',
  });
  const shadowPosterImg = element({
    id: 'q0.0.1s.1.0',
    tag: 'img',
    rect: [100, 190, 800, 450],
    media: 1,
    mediaType: 'image',
    src: 'https://image.mux.com/abc123/thumbnail.webp?width=1200',
    p: 'q0.0.1s.1',
  });
  const wrapper = element({
    id: 'q0.0',
    tag: 'div',
    role: 'container',
    rect: [100, 100, 800, 450],
    states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: 1000, v: 1 }],
  });
  // Ikon kecil yang SAH menumpuk di atas video (award badge) — tidak boleh
  // ikut terkoalesensi (IoU sejati mendekati nol).
  const badge = element({
    id: 'q0.0.2',
    tag: 'img',
    rect: [820, 500, 18, 18],
    media: 1,
    mediaType: 'image',
    src: 'https://cdn.example.com/award.png',
  });
  const trace = makeTrace([wrapper, posterImg, player, shadowVideo, shadowPoster, shadowPosterImg, badge]);
  const { spec } = buildSTDIR(trace);
  const nodes = walk(spec.root);
  const ids = new Set(nodes.map((node) => node.id));

  assert.ok(ids.has('q0.0.1'), 'mux-player representative must survive');
  assert.ok(ids.has('q0.0.2'), 'small overlapping badge must NOT be swallowed by the media cluster');
  assert.ok(!ids.has('q0.0.0'), 'fallback poster <img> at the same box must be pruned');
  assert.ok(!ids.has('q0.0.1s.0'), 'shadow <video> must be folded into the representative');
  assert.ok(!ids.has('q0.0.1s.1.0'), 'shadow poster img must be pruned');

  const media = nodes.filter((node) => node.id === 'q0.0.1')[0]!;
  assert.equal(media.children.length, 0, 'canonical media node is a leaf');
  assert.equal(media.visual?.src?.includes('stream.mux.com'), true, 'stream URL kept on the canonical node');
  assert.equal(media.visual?.poster?.includes('image.mux.com'), true, 'poster merged into the canonical node');
  assert.equal(media.visual?.mediaType, 'video');
  assert.equal(media.visual?.objectFit, 'contain', 'object-fit carried into the canonical visual');
  assert.ok(compileReact(spec).source.includes('object-contain'), 'lowering honors contain instead of forcing cover');

  // Tidak ada track yang menargetkan simpul yang dibuang.
  for (const timeline of spec.kinetics) {
    for (const track of timeline.tracks) {
      assert.ok(ids.has(track.targetId.replace(/__wrap$/, '')), `track target ${track.targetId} must resolve`);
    }
  }
  console.log('  ✓ Test 1: Atomic Compound Media coalesced 5 nodes into 1 canonical <video> (stream + poster merged)');
}

// ── Test 2: clipPath scrub kontinu + normalisasi 4-sisi ─────────────────────
{
  const heroBox = element({
    id: 'q0.1',
    tag: 'div',
    role: 'container',
    rect: [100, 400, 800, 450],
    clip: 'inset(0% 10% 15% 10% round 16px)',
    states: [
      { s: 0, y: 0, v: 1, clip: 'inset(0% 10% 15% 10% round 16px)' },
      { s: 0.25, y: 200, v: 1, clip: 'inset(0% 6% 9% 6% round 16px)' },
      { s: 0.5, y: 400, v: 1, clip: 'inset(0% 2% 3% 2% round 16px)' },
      { s: 0.75, y: 600, v: 1, clip: 'inset(0% 0% 0% 0% round 16px)' },
    ],
  });
  const triggerBox = element({
    id: 'q0.2',
    tag: 'div',
    role: 'container',
    rect: [100, 1200, 400, 300],
    clip: 'inset(100% 0% -100% 0% round 16px)',
    trans: 'clip-path 0.8s ease 0s',
    trig: {
      at: 0.3,
      durMs: 800,
      ease: 'ease',
      delayMs: 0,
      prop: 'clip-path',
      clipFrom: 'inset(100% 0% -100% 0% round 16px)',
      clipTo: 'inset(0% 0% 0% 0% round 16px)',
    },
    states: [
      { s: 0, y: 600, v: 1, clip: 'inset(100% 0% -100% 0% round 16px)' },
      { s: 0.3, y: 800, v: 1, clip: 'inset(100% 0% -100% 0% round 16px)' },
      { s: 0.32, y: 850, v: 1, clip: 'inset(0% 0% 0% 0% round 16px)' },
    ],
  });
  const trace = makeTrace([heroBox, triggerBox]);
  const { spec } = buildSTDIR(trace);

  const scrubClip = spec.kinetics
    .filter((timeline) => !timeline.isTrigger)
    .flatMap((timeline) => timeline.tracks.filter((track) => track.property === 'clipPath'));
  assert.equal(scrubClip.length, 1, 'exactly one continuous clipPath track (trigger-covered element excluded)');
  const pivots = scrubClip[0]!.pivots;
  assert.ok(pivots.length >= 2, 'clipPath track must have at least two pivots');
  for (const pivot of pivots) {
    const value = String(pivot.value);
    assert.ok(value.startsWith('inset('), `clip pivot must stay inset(): ${value}`);
    assert.equal(value.split(' round ')[0]!.replace('inset(', '').split(/\s+/).length, 4, `pivot must be 4-sided: ${value}`);
  }

  const triggerClip = spec.kinetics
    .filter((timeline) => timeline.isTrigger)
    .flatMap((timeline) => timeline.tracks.filter((track) => track.property === 'clipPath'));
  assert.equal(triggerClip.length, 1, 'triggered clip-path stays on the discrete trigger timeline');

  // Hanya kanal clipPath lega struktur insets 4-sisi yang bisa diinterpolasi GSAP.
  const kineticsSource = compileReact(spec).kineticsJson;
  assert.ok(kineticsSource.includes('"property":"clipPath"'), 'lowered kinetics must carry clipPath');
  console.log(`  ✓ Test 2: continuous clipPath track emitted with ${pivots.length} RDP-simplified 4-sided pivots; trigger channel kept discrete`);
}

// ── Test 3: clipRevealScalar pada bentuk tutup/buka ─────────────────────────
{
  assert.equal(clipRevealScalar('inset(0% 0% 0% 0% round 16px)'), 1, 'fully open inset reveals 1');
  assert.equal(clipRevealScalar('inset(100% 0% -100% 0% round 16px)'), 0, 'off-box mask reveals 0');
  const half = clipRevealScalar('inset(0% 10% 15% 10% round 16px)')!;
  assert.ok(half > 0.6 && half < 0.7, `cropped box reveals ~0.68, got ${half}`);
  // Computed style browser bisa mengembalikan shorthand 1..3 sisi.
  assert.equal(clipRevealScalar('inset(0% 10% 15%)'), half, 'shorthand 3-side inset parses as the 4-side equivalent');
  assert.equal(clipRevealScalar('inset(0%)'), 1, 'shorthand 1-side open inset reveals 1');
  assert.equal(clipRevealScalar('url(#clip0)'), null, 'non-inset clip has no reveal scalar');
  console.log('  ✓ Test 3: clipRevealScalar measures 2D visible area and rejects non-inset clips');
}

// ── Test 4: rail #5 — target kinetics hanya host kanonik, bukan id terbuang ─
{
  const poster = element({
    id: 'q0.1.0.0.1.0.1.0.0.0',
    tag: 'img',
    rect: [344.97, 903.01, 1206.07, 678.41],
    src: 'https://image.mux.com/ABC123/thumbnail.webp',
    media: 1,
    mediaType: 'image',
    states: [{ s: 0, y: 0, v: 1 }],
  });
  const host = element({
    id: 'q0.1.0.0.1.0.1.0.0.0#1',
    tag: 'mux-player',
    rect: [333.5, 987.1, 1229, 691.31],
    src: 'https://stream.mux.com/ABC123.m3u8',
    poster: 'https://image.mux.com/ABC123/thumbnail.webp',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
    states: [
      { s: 0, y: 0, v: 1, ax: { t: [0, 0, 0] } },
      { s: 0.5, y: 1000, v: 1, ax: { t: [0, 120, 0] } },
    ],
  });
  const content = element({
    id: 'q0.1.0.0.1.0.1.0.0.0s.1.0',
    tag: 'mux-video',
    rect: [333.5, 987.1, 1229, 691.31],
    src: 'https://stream.mux.com/ABC123.m3u8',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
    states: [
      { s: 0, y: 0, v: 1, ax: { t: [0, 0, 0] } },
      { s: 0.5, y: 1000, v: 1, ax: { t: [0, 80, 0] } },
    ],
  });
  const { spec } = buildSTDIR(makeTrace([poster, host, content]));
  const dropped = new Set(['q0.1.0.0.1.0.1.0.0.0', 'q0.1.0.0.1.0.1.0.0.0s.1.0']);
  const targets = spec.kinetics.flatMap((timeline) =>
    timeline.tracks.map((track) => track.targetId.replace(/__wrap$/, '')));
  const treeIds = new Set<string>();
  const walk = (node: STDIRNode): void => {
    treeIds.add(node.id);
    for (const child of node.children) walk(child);
  };
  walk(spec.root);
  for (const target of targets) {
    assert.ok(!dropped.has(target), `kinetics target ${target} must not point at a canonicalized-away node`);
    assert.ok(treeIds.has(target), `kinetics target ${target} must resolve in the spec tree`);
  }
  assert.ok(targets.includes('q0.1.0.0.1.0.1.0.0.0#1'), 'host motion is the canonical media target');
  console.log('  ✓ Test 4: kinetics target the canonical host only; no dropped-id leaks');
}


// ── Test 5: viewport-anchor Fase D — M1+M2 PROMOSI default (lock v10) ─────
// Subtree pinned: root ber-transform KONSTAN (pola q0.1.26) di bawah body,
// child + cucu statis (lm slope 1,0). Held-out vai-hold (mux-home +
// written-in-the-stars) memenuhi §4 → root-only + pre-transform menjadi
// default; guard strict TIDAK dipromosikan; per-element/post-transform hanya
// via opt-out eksplisit.
{
  const pinnedStates = (withTransform: boolean) => Array.from({ length: 60 }, (_, i) => {
    const y = i * 25;
    return {
      s: y / 2000, y, v: 1 as const, lm: [0, y] as [number, number],
      ...(withTransform ? { t: 'matrix(1, 0, 0, 1, 50, 0)', ax: { t: [50, 0, 0] as [number, number, number] } } : {}),
    };
  });
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const root = element({ id: 'q0.1.5', tag: 'div', role: 'container', rect: [100, 200, 400, 100], p: 'q0.1', states: pinnedStates(true) });
  const child = element({ id: 'q0.1.5.0', tag: 'div', role: 'container', rect: [120, 220, 300, 50], p: 'q0.1.5', states: pinnedStates(false) });
  const grandchild = element({ id: 'q0.1.5.0.0', tag: 'p', role: 'typography', rect: [120, 220, 200, 20], p: 'q0.1.5.0', text: 'pinned copy', states: pinnedStates(false) });
  const trace = makeTrace([body, root, child, grandchild]);
  const byId = (spec: STDIRSpec) => new Map(walk(spec.root).map((node) => [node.id, node]));

  // Default (M1+M2): root ditolak guard strict (t/ax) → absolute dengan inset
  // pre-transform (rect − translasi awal); child = root fixed terluar; cucu
  // absolute di dalam child (root-only, tidak menumpuk di containing block).
  const current = byId(buildSTDIR(trace).spec);
  assert.equal(current.get('q0.1.5')?.layout?.position, 'absolute', 'default: root ber-transform konstan bukan fixed (guard strict)');
  assert.equal(current.get('q0.1.5')?.layout?.inset, 'left-[50px] top-[200px]', 'default: inset root = rect − translasi awal (pre-transform)');
  assert.equal(current.get('q0.1.5')?.visual?.transform, 'translate3d(50px, 0px, 0px)', 'default: transform konstan diemisikan (sekali)');
  assert.equal(current.get('q0.1.5.0')?.layout?.position, 'fixed', 'default: child = root fixed terluar');
  assert.equal(current.get('q0.1.5.0.0')?.layout?.position, 'absolute', 'default: cucu absolute di dalam root (root-only)');
  assert.equal(current.get('q0.1.5.0')?.layout?.inset, 'left-[20px] top-[20px]', 'default: inset child relatif root');
  assert.deepEqual(buildSTDIR(trace, { fixedGuard: 'strict', fixedSubtree: 'root-only', measuredInset: 'pre-transform' }).spec.root, buildSTDIR(trace).spec.root, 'opsi default eksplisit == tanpa opsi');

  // Opt-out perilaku lama (terkunci di sini agar regresi ke per-element
  // bersarang langsung ketahuan): inset pasca-transform + fixed per-elemen.
  const legacy = byId(buildSTDIR(trace, { fixedGuard: 'strict', fixedSubtree: 'per-element', measuredInset: 'post-transform' }).spec);
  assert.equal(legacy.get('q0.1.5')?.layout?.inset, 'left-[100px] top-[200px]', 'legacy: inset root = rect pasca-transform');
  assert.equal(legacy.get('q0.1.5.0')?.layout?.position, 'fixed', 'legacy: child menjadi fixed root sendiri');
  assert.equal(legacy.get('q0.1.5.0.0')?.layout?.position, 'fixed', 'legacy: cucu menjadi fixed root sendiri');
  assert.equal(legacy.get('q0.1.5.0.0')?.layout?.inset, 'left-[0px] top-[0px]', 'legacy: inset cucu relatif-parent (menumpuk di containing block)');

  // allow-constant-transform (tetap opt-in): root ikut fixed; di atas default
  // root-only, child/cucu tetap absolute — geometri lain tak berubah.
  const allow = byId(buildSTDIR(trace, { fixedGuard: 'allow-constant-transform' }).spec);
  assert.equal(allow.get('q0.1.5')?.layout?.position, 'fixed', 'allow: root ber-transform konstan menjadi fixed');
  assert.equal(allow.get('q0.1.5')?.layout?.inset, 'left-[50px] top-[200px]', 'allow: inset pre-transform');
  assert.equal(allow.get('q0.1.5.0')?.layout?.position, 'absolute', 'allow: child absolute (root-only default)');

  // root-only: hanya root terluar yang fixed; keturunan absolute di dalamnya.
  const rootOnly = byId(buildSTDIR(trace, { fixedGuard: 'allow-constant-transform', fixedSubtree: 'root-only' }).spec);
  assert.equal(rootOnly.get('q0.1.5')?.layout?.position, 'fixed', 'root-only: root fixed');
  assert.equal(rootOnly.get('q0.1.5.0')?.layout?.position, 'absolute', 'root-only: child absolute di dalam root');
  assert.equal(rootOnly.get('q0.1.5.0.0')?.layout?.position, 'absolute', 'root-only: cucu absolute di dalam root');
  assert.equal(rootOnly.get('q0.1.5.0')?.layout?.inset, 'left-[20px] top-[20px]', 'root-only: inset child relatif root');
  const rootOnlyStrict = byId(buildSTDIR(trace, { fixedSubtree: 'root-only' }).spec);
  assert.equal(rootOnlyStrict.get('q0.1.5')?.layout?.position, 'absolute', 'root-only strict: root tetap ditolak guard');
  assert.equal(rootOnlyStrict.get('q0.1.5.0')?.layout?.position, 'fixed', 'root-only strict: child = root fixed terluar');
  assert.equal(rootOnlyStrict.get('q0.1.5.0.0')?.layout?.position, 'absolute', 'root-only strict: cucu absolute');
  const wrapTracks = buildSTDIR(trace, { fixedSubtree: 'root-only' }).spec.kinetics.flatMap((tl) => tl.tracks.map((t) => t.targetId));
  assert.ok(wrapTracks.includes('q0.1.5__wrap'), 'root-only strict: root non-fixed tetap membawa track wrapper (simulasi pin)');
  assert.ok(!wrapTracks.includes('q0.1.5.0.0__wrap'), 'root-only strict: cucu di subtree fixed tidak membawa track wrapper');

  // pre-transform: inset terukur dikurangi translasi matriks awal elemen sendiri.
  const preTx = byId(buildSTDIR(trace, { fixedSubtree: 'root-only', measuredInset: 'pre-transform' }).spec);
  assert.equal(preTx.get('q0.1.5')?.layout?.inset, 'left-[50px] top-[200px]', 'pre-transform: inset root = rect − translasi awal');
  assert.equal(preTx.get('q0.1.5')?.visual?.transform, 'translate3d(50px, 0px, 0px)', 'pre-transform: transform konstan tetap diemisikan (sekali)');
  assert.equal(preTx.get('q0.1.5.0')?.layout?.inset, 'left-[20px] top-[20px]', 'pre-transform: child tanpa transform tidak berubah');
  // Catatan: ini mengunci perilaku default (M1+M2) pada subtree SINTETIS.
  // Identitas default pada data nyata pasca-promosi = old rootonly-pretx:
  // moremedia-r vai-c diverifikasi harness (`--check-default` kini EXPECTED
  // DIFFER vs spec pra-promosi; held-out vai-hold §4 di heldout-vai-hold.md).
  console.log('  ✓ Test 5: Fase D M1+M2 promoted default + legacy opt-out locked (synthetic pinned subtree)');
}

// ── Test 6: sticky Fase G (default detect; dipromosikan lock v11) ──────────
// Trajektori flow → kunci-viewport (190 px, ~73% rentang) → lepas, pola
// wits q0.1.4.1.3. Emisi: position:sticky + top kunci + mt-/ml- kompensasi
// ke posisi dokumen; tanpa track scrub __wrap (gerak CSS-driven).
// Terkunci-penuh tanpa lepas = domain fixed (preseden sticky atas fixed).
{
  const flowLockRelease = () => Array.from({ length: 60 }, (_, i) => {
    const y = i * 25;
    const lmY = i < 12 ? 0 : i <= 55 ? y - 310 : 1065;
    return { s: y / 2000, y, v: 1 as const, lm: [0, lmY] as [number, number] };
  });
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const sticky = element({ id: 'q0.1.7', tag: 'section', role: 'container', rect: [120, 500, 400, 300], p: 'q0.1', states: flowLockRelease() });
  const nested = element({ id: 'q0.1.7.0', tag: 'p', role: 'typography', rect: [130, 520, 200, 30], p: 'q0.1.7', text: 'rides along', states: flowLockRelease() });
  const trace = makeTrace([body, sticky, nested]);
  const byId = (spec: STDIRSpec) => new Map(walk(spec.root).map((node) => [node.id, node]));

  // Opt-out eksplisit: heuristik fixed ikut menyala pada trajektori berkunci
  // (over-deteksi yang didokumentasikan di bedah q0.1.4) → pin permanen.
  const off = byId(buildSTDIR(trace, { stickySupport: 'off' }).spec);
  assert.equal(off.get('q0.1.7')?.layout?.position, 'fixed', 'sticky off: fixed permanen (salah di zona lepas)');

  // Default = detect (promosi lock v11).
  const specDefault = buildSTDIR(trace).spec;
  assert.equal(byId(specDefault).get('q0.1.7')?.layout?.position, 'sticky', 'default: sticky terdeteksi');

  // Detect: sticky + top kunci + kompensasi dokumen.
  const spec = buildSTDIR(trace, { stickySupport: 'detect' }).spec;
  const det = byId(spec);
  assert.equal(det.get('q0.1.7')?.layout?.position, 'sticky', 'detect: position sticky');
  assert.equal(det.get('q0.1.7')?.layout?.inset, 'left-[0px] top-[190px]', 'detect: inset = level kunci');
  assert.equal(det.get('q0.1.7')?.sizing?.offsetY, '500px', 'detect: mt kompensasi ke posisi dokumen');
  assert.equal(det.get('q0.1.7')?.sizing?.offsetX, '120px', 'detect: ml kompensasi ke posisi dokumen');
  const wrapTargets = spec.kinetics.flatMap((tl) => tl.tracks.map((t) => t.targetId));
  assert.ok(!wrapTargets.includes('q0.1.7__wrap'), 'detect: tanpa track scrub __wrap (CSS-driven)');
  assert.equal(det.get('q0.1.7.0')?.layout?.position, 'absolute', 'detect: keturunan sticky tetap absolute (mewarisi kekakuan leluhur)');

  // Terkunci penuh (tanpa fase flow/lepas) bukan sticky — tetap fixed.
  const alwaysLocked = () => Array.from({ length: 60 }, (_, i) => {
    const y = i * 25;
    return { s: y / 2000, y, v: 1 as const, lm: [0, y] as [number, number] };
  });
  const fixedEl = element({ id: 'q0.1.8', tag: 'div', role: 'container', rect: [0, 0, 400, 50], p: 'q0.1', states: alwaysLocked() });
  const detFixed = byId(buildSTDIR(makeTrace([body, fixedEl]), { stickySupport: 'detect' }).spec);
  assert.equal(detFixed.get('q0.1.8')?.layout?.position, 'fixed', 'detect: terkunci-penuh tetap fixed, bukan sticky');

  // Ber-transform (sintetis q0.1.20 moremedia: widget fixed + animasi keluar)
  // bukan sticky walau trajektorinya mengunci-melepas.
  const xformed = element({ id: 'q0.1.9', tag: 'div', role: 'container', rect: [120, 500, 400, 300], p: 'q0.1', states: flowLockRelease().map((s) => ({ ...s, t: 'matrix(1, 0, 0, 1, 0, -10)', ax: { t: [0, -10, 0] as [number, number, number] } })) });
  const detX = byId(buildSTDIR(makeTrace([body, xformed]), { stickySupport: 'detect' }).spec);
  assert.notEqual(detX.get('q0.1.9')?.layout?.position, 'sticky', 'detect: ber-transform tidak sticky');

  // Saudara sebaris (flex-row: pita-y sama, x beda) bukan sticky — anak
  // sticky akan menjadi flex-item dan terlempar (q0.1.20 moremedia +136 px).
  const rowA = element({ id: 'q0.1.10', tag: 'div', role: 'container', rect: [120, 500, 100, 30], p: 'q0.1', states: flowLockRelease() });
  const rowB = element({ id: 'q0.1.11', tag: 'div', role: 'container', rect: [300, 505, 100, 30], p: 'q0.1', states: flowLockRelease() });
  const detRow = byId(buildSTDIR(makeTrace([body, rowA, rowB]), { stickySupport: 'detect' }).spec);
  assert.notEqual(detRow.get('q0.1.10')?.layout?.position, 'sticky', 'detect: saudara sebaris tidak sticky');
  assert.notEqual(detRow.get('q0.1.11')?.layout?.position, 'sticky', 'detect: saudara sebaris tidak sticky');
  console.log('  ✓ Test 6: Fase G sticky promoted default + exclusions locked (synthetic flow-lock-release)');
}

// ── Test 7: anti-ganda Fase H — ax konstan → statis saja, tanpa scrub ──────
// q0.1.13.3.1 wits: translasi konstan -152 terpasang dua kali (statis
// visual.transform + track scrub translateY konstan yang sama → terukur
// -304). Track gerak scrub yang konstan di-skip (tercakup statis);
// yang bervariasi tetap ada.
{
  const constAx = () => Array.from({ length: 60 }, (_, i) => {
    const y = i * 25;
    return { s: y / 2000, y, v: 1 as const, lm: [0, y] as [number, number], ax: { t: [0, -152, 0] as [number, number, number], s: [0.9, 0.9, 1] as [number, number, number] } };
  });
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const fixed = element({ id: 'q0.1.9', tag: 'div', role: 'container', rect: [100, 200, 400, 100], p: 'q0.1', states: constAx() });
  const spec = buildSTDIR(makeTrace([body, fixed])).spec;
  const byId = (s: STDIRSpec) => new Map(walk(s.root).map((node) => [node.id, node]));
  assert.ok((byId(spec).get('q0.1.9')?.visual as any)?.transform?.includes('-152'), 'konstan: statis visual.transform dipertahankan');
  const motionTracks = spec.kinetics.flatMap((tl) => tl.tracks)
    .filter((t) => t.targetId === 'q0.1.9' && ['translateX', 'translateY', 'translateZ', 'scaleX', 'scaleY', 'scaleZ', 'rotateX', 'rotateY', 'rotateZ', 'skewX', 'skewY'].includes(t.property));
  assert.equal(motionTracks.length, 0, `konstan: tanpa track scrub gerak (dapat ${motionTracks.map((t) => t.property).join(',')})`);

  // Kontrol bervariasi: scrub dipertahankan.
  const varyingAx = () => Array.from({ length: 60 }, (_, i) => {
    const y = i * 25;
    return { s: y / 2000, y, v: 1 as const, lm: [0, y] as [number, number], ax: { t: [0, -y / 10, 0] as [number, number, number] } };
  });
  const moving = element({ id: 'q0.1.10', tag: 'div', role: 'container', rect: [100, 200, 400, 100], p: 'q0.1', states: varyingAx() });
  const spec2 = buildSTDIR(makeTrace([body, moving])).spec;
  const kept = spec2.kinetics.flatMap((tl) => tl.tracks).filter((t) => t.targetId === 'q0.1.10' && t.property === 'translateY');
  assert.ok(kept.length > 0, 'bervariasi: track scrub translateY dipertahankan');
  console.log('  ✓ Test 7: Fase H anti-ganda — ax konstan hanya statis, ax bervariasi tetap scrub');
}

// ── Test 8: depth-1 ber-transform tanpa clamp/anchor (bedah shelf mux) ─────
// Inset cabang depth-1 adalah kotak PRA-transform (M2). Clamp `docH − h`
// dan right-anchor untuk pasca-transform: kolom 2728 px terpangkas 557 px,
// strip 19880 px terlempar ke luar layar. Elemen ber-transform memakai
// inset mentah; tanpa transform berperilaku lama (terkunci di sini).
{
  const st = (t?: string, ax?: [number, number, number]) => (t
    ? { s: 0, y: 0, v: 1 as const, t, ax: ax ? { t: ax } : undefined }
    : { s: 0, y: 0, v: 1 as const });
  const moved = element({ id: 'q0.9', tag: 'div', role: 'container', rect: [705, 1900, 429, 300], states: [st('matrix(1, 0, 0, 1, 0, -318)', [0, -318, 0]), st()] });
  const plain = element({ id: 'q0.8', tag: 'div', role: 'container', rect: [705, 1900, 429, 300], states: [st(), st()] });
  const byId = (spec: STDIRSpec) => new Map(walk(spec.root).map((node) => [node.id, node]));
  const det = byId(buildSTDIR(makeTrace([moved, plain])).spec);
  assert.equal(det.get('q0.9')?.layout?.inset, 'top-[2218px] left-[705px]', 'depth-1 ber-transform: inset mentah pra-transform tanpa clamp');
  assert.equal(det.get('q0.8')?.layout?.inset, 'top-[1700px] left-[705px]', 'depth-1 tanpa transform: clamp lama dipertahankan');
  console.log('  ✓ Test 8: depth-1 ber-transform tanpa clamp/right-anchor; tanpa transform tidak berubah');
}

console.log('[test] All build-stdir tests passed successfully!\n');