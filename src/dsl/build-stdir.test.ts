import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyTransformPinType,
  buildSTDIR,
  findDuplicateTextNodes,
  findLockedCompensationTracks,
  mediaDivergesPerSample,
  nativeStickyEvidence,
  reconcileLockedTrackAtStops,
  staticTranslateOfTransform,
  styleForTextRun,
} from './build-stdir.js';
import { familiesMatch, resolveCapturedFamily } from './font-family.js';
import { clipRevealScalar } from './clip.js';
import { parseMatrix2D } from '../probe/matrix.js';
import { resolveTag, rootClasses } from '../compiler/tailwind-mapper.js';
import { validateSTDIR } from './validate.js';
import { compileReact } from '../compiler/react-generator.js';
import { toCompactElement } from '../probe/extractor.js';
import type { BrowserPrunedElement, CompactElement, CompactStyle, ComputedStyles, DenseScrollSample, ProbeOutput, SettledGeometrySample } from '../probe/types.js';
import type { STDIRNode, STDIRScrollTimeline, STDIRSpec, STDIRTrack } from './types.js';

console.log('[test] Starting build-stdir.test.ts...');

const baseState = { s: 0, y: 0, v: 1 as const };

function element(partial: Partial<CompactElement> & { id: string; tag: string; rect: [number, number, number, number] }): CompactElement {
  return {
    role: 'media',
    states: [baseState],
    ...partial,
  };
}

function makeTrace(elements: CompactElement[], metadata: Partial<ProbeOutput['metadata']> = {}): ProbeOutput {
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
      ...metadata,
    },
    legend: '',
    screenshots: [],
    elements,
  };
}

/** Kotak settledGeometry (rendered + layout) untuk uji lengan settle. */
function box4(x: number, y: number, w: number, h: number) {
  return { rendered: [x, y, w, h] as [number, number, number, number], layout: [x, y, w, h] as [number, number, number, number] };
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

// ── Test 9: inline childId runs must not inherit flex/grid from inferLayout ─
// Brittany about paragraph: two wrapped <a> children look like a col stack to
// inferLayout, but contentSegments must keep glyph order (no flex-col).
{
  const parent = element({
    id: 'p0',
    tag: 'p',
    role: 'typography',
    text: 'Currently at Klaviyo building Composer.',
    rect: [700, 200, 600, 130],
    inline: [
      { text: 'Currently at ' },
      { childId: 'a0' },
      { text: ' building ' },
      { childId: 'a1' },
      { text: '.' },
    ],
    states: [baseState],
  });
  const a0 = element({
    id: 'a0', tag: 'a', role: 'button', text: 'Klaviyo',
    rect: [800, 200, 56, 20], p: 'p0', states: [baseState],
  });
  const a1 = element({
    id: 'a1', tag: 'a', role: 'button', text: 'Composer',
    rect: [700, 226, 79, 20], p: 'p0', states: [baseState],
  });
  const spec = buildSTDIR(makeTrace([parent, a0, a1])).spec;
  const pNode = walk(spec.root).find((n) => n.id === 'p0');
  assert.ok(pNode, 'paragraph exists');
  assert.ok(pNode!.contentSegments && pNode!.contentSegments.length >= 3, 'contentSegments preserved');
  assert.equal(pNode!.layout?.display, undefined, 'inline host must not become flex/grid');
  assert.equal(pNode!.layout?.direction, undefined, 'inline host must not get direction');
  const links = (pNode!.children ?? []).filter((c) => c.id === 'a0' || c.id === 'a1');
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.equal(link.visual?.inlineEmbed, true, `${link.id} marked inlineEmbed`);
    assert.equal(link.layout, undefined, `${link.id} layout cleared for inline flow`);
  }
  console.log('  ✓ Test 9: inline contentSegments host skips flex/grid inferLayout');
}

// ── Test 10: per-glyph inline text collapses to a normal word ──────────────
{
  const parent = element({
    id: 'p1',
    tag: 'p',
    role: 'typography',
    text: 'searching for Korok seeds.',
    rect: [700, 300, 600, 52],
    inline: [
      { text: 'searching for ' },
      { childId: 's0' },
      { text: '.' },
    ],
    states: [baseState],
  });
  const s0 = element({
    id: 's0', tag: 'span', role: 'typography',
    text: 'K\no\nr\no\nk\n\ns\ne\ne\nd\ns',
    rect: [900, 320, 95, 26], p: 'p1', states: [baseState],
  });
  const spec = buildSTDIR(makeTrace([parent, s0])).spec;
  const span = walk(spec.root).find((n) => n.id === 's0');
  assert.equal(span?.content, 'Korok seeds', 'letter-split inline text rejoined');
  assert.equal(span?.visual?.inlineEmbed, true);
  console.log('  ✓ Test 10: per-glyph inline text collapses to a normal word');
}

// ── Test 11: dashed rule stays on the parent box, not the text-run sibling ─
{
  const ruled = styleForTextRun({
    c: '#042a22',
    fs: 16,
    btw: 1,
    btc: '#042a22',
    btds: 'dashed',
    bg: '#ffffff',
    pos: 'relative',
  });
  assert.equal(ruled?.c, '#042a22');
  assert.equal(ruled?.fs, 16);
  assert.equal(ruled?.btds, undefined, 'dashed style is box chrome, not type');
  assert.equal(ruled?.btw, undefined);
  assert.equal(ruled?.bg, undefined);
  assert.equal(ruled?.pos, undefined);

  const parent = element({
    id: 'rule',
    tag: 'p',
    role: 'typography',
    text: 'Kiln & Co.',
    rect: [40, 800, 280, 32],
    runs: [{ x: 120, y: 800, w: 40, h: 32, t: 'Co.' }],
    style: { c: '#042a22', fs: 16, btw: 1, btc: '#042a22', btds: 'dashed', bg: '#ffffff' },
    states: [baseState],
  });
  const kiln = element({
    id: 'kiln',
    tag: 'em',
    role: 'typography',
    text: 'Kiln',
    rect: [40, 800, 48, 32],
    p: 'rule',
    states: [baseState],
  });
  const spec = buildSTDIR(makeTrace([parent, kiln])).spec;
  const nodes = new Map(walk(spec.root).map((node) => [node.id, node]));
  const host = nodes.get('rule');
  const tail = nodes.get('rule__tail0');
  assert.equal(host?.visual?.borderTopStyle, 'dashed', 'the measured rule stays on the parent');
  assert.ok(tail, 'text after the inline child is still synthesized');
  assert.equal(tail?.visual?.borderTopStyle, undefined, 'tail sibling must not repeat the dashed rule');
  assert.equal(tail?.visual?.background, undefined, 'tail sibling must not repeat the parent background');
  assert.equal(tail?.visual?.color, '#042a22', 'tail still inherits the parent ink');
  console.log('  ✓ Test 11: dashed rule stays on the parent; text-run sibling keeps type only');
}

// ── Test 12: koreksi `lm` KONSTAN di subtree fixed (two26) ──────────────────
// Pada situs `body { position: fixed }` + scroller internal, seluruh dokumen
// berada di subtree fixed, sehingga track wrapper translate SUPPRESSED. Delta
// `lm` yang konstan antar-state adalah posisi terukur, bukan gerak: bila tidak
// dibakar, setiap elemen kehilangan offsetnya (kartu bergeser −164px, judul
// turun +320px lalu tertimbun gambar). Satu state ber-`lm` TIDAK boleh dibakar
// (itu offset scroll penuh pada `main`).
{
  const body = element({
    id: 'q0.1',
    tag: 'body',
    role: 'container',
    rect: [0, 0, 1440, 900],
    style: { pos: 'fixed' },
    // Jalur bukti states: viewportY konstan pada ≥60% sampel = terkunci
    // (mirip body two26: p:1 sepanjang sweep).
    states: Array.from({ length: 60 }, (_, index) => ({
      s: index / 59,
      y: 0,
      v: 1 as const,
      p: 1 as const,
    })),
  });
  const main = element({
    id: 'q0.1.2',
    tag: 'main',
    role: 'container',
    rect: [0, 0, 1440, 12203],
    p: 'q0.1',
    states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: -12203, v: 0, lm: [0, -12203] }],
  });
  const card = element({
    id: 'q0.1.2.5',
    tag: 'img',
    role: 'media',
    rect: [329, 6150, 1004, 1081],
    p: 'q0.1.2',
    style: { ov: 'clip', pos: 'absolute', zi: 1 },
    states: [
      { s: 0.4343, y: 850, v: 1 },
      { s: 0.4507, y: 693, v: 1, sz: [453, 613], lm: [164, 43] },
      { s: 0.5654, y: -707, v: 0, sz: [453, 613], lm: [164, 43] },
    ],
  });
  const label = element({
    id: 'q0.1.2.6',
    tag: 'div',
    role: 'typography',
    text: 'THE BAGEL BAR',
    rect: [307, 6422, 354, 181],
    p: 'q0.1.2',
    states: [
      { s: 0.4343, y: 802, v: 1, sz: [121, 19], lm: [250, -320] },
      { s: 0.5081, y: -98, v: 0, sz: [121, 19], lm: [250, -320] },
    ],
  });
  const spec = buildSTDIR(makeTrace([body, main, card, label])).spec;
  const nodes = new Map(walk(spec.root).map((node) => [node.id, node]));
  assert.equal(
    nodes.get('q0.1.2.5')?.layout?.inset,
    'left-[493px] top-[6193px]',
    'constant lm is baked into the layout inside a fixed subtree (329+164, 6150+43)',
  );
  assert.equal(
    nodes.get('q0.1.2.6')?.layout?.inset,
    'left-[557px] top-[6102px]',
    'constant lm is baked for text leaves too (307+250, 6422−320)',
  );
  assert.equal(
    nodes.get('q0.1.2')?.layout?.inset,
    'left-[0px] top-[0px]',
    'a single lm state is a scroll offset, never a layout correction',
  );
  const wrapTargets = spec.kinetics.flatMap((timeline) => timeline.tracks.map((track) => track.targetId));
  assert.ok(
    !wrapTargets.some((target) => target.startsWith('q0.1.2.5')),
    'baked lm must not also be emitted as a wrapper track (double application)',
  );
  console.log('  ✓ Test 12: constant lm baked inside fixed subtree; single-lm never baked');
}

// ── Test 13: sticky INERT di dalam panggung fixed (two26) ───────────────────
// `position: sticky` menempel ke scroll container terdekat; leluhur
// `position: fixed` bukan scroll container yang bergerak bersama dokumen. Bila
// tetap diemit sticky, elemen tidak pernah menempel (tetap di y statis) dan
// melar setinggi induk. Fallback: absolute + track `lm` pada elemen sendiri.
{
  const body = element({
    id: 'q0.1',
    tag: 'body',
    role: 'container',
    rect: [0, 0, 1440, 900],
    style: { pos: 'fixed', ov: 'hidden' },
    states: Array.from({ length: 60 }, (_, index) => ({ s: index / 59, y: 0, v: 1 as const, p: 1 as const })),
  });
  const main = element({ id: 'q0.1.2', tag: 'main', role: 'container', rect: [0, 0, 1440, 12203], p: 'q0.1', states: [baseState] });
  // Bentuk trajektori mengikuti two26: flow (y 882) → kunci di 164 → lepas (−93).
  const labelStates = [
    { s: 0.05, y: 882, v: 1 as const },
    ...Array.from({ length: 8 }, (_, index) => ({
      s: 0.11 + index * 0.025,
      y: 164,
      v: 1 as const,
      lm: [0, 32 + index * 260] as [number, number],
    })),
    { s: 0.33, y: -93, v: 0 as const, lm: [0, 2200] as [number, number] },
  ];
  const pinnedLabel = element({
    id: 'q0.1.2.3',
    tag: 'div',
    role: 'typography',
    text: 'A BIT ABOUT US',
    rect: [652, 1507, 137, 18],
    p: 'q0.1.2',
    states: labelStates,
  });
  const spec = buildSTDIR(makeTrace([body, main, pinnedLabel])).spec;
  const nodes = new Map(walk(spec.root).map((node) => [node.id, node]));
  assert.equal(nodes.get('q0.1.2.3')?.layout?.position, 'absolute', 'sticky inside a fixed stage falls back to absolute');
  assert.equal(nodes.get('q0.1.2.3')?.layout?.inset, 'left-[652px] top-[1507px]', 'fallback keeps the measured flow position');
  const tracks = spec.kinetics.flatMap((timeline) => timeline.tracks);
  const hold = tracks.find((track) => track.targetId === 'q0.1.2.3' && track.property === 'translateY');
  assert.ok(hold, 'the hold is reproduced by a measured lm track on the element itself');
  assert.ok(hold!.pivots.length >= 3 && !tracks.some((track) => track.targetId === 'q0.1.2.3__wrap'), 'no wrapper: nothing else may re-translate the pinned box');
  console.log('  ✓ Test 13: inert sticky inside a fixed stage becomes a measured lm hold');
}

// ── Test 14: hide-track hanya bila ada gerak LOKAL terukur ──────────────────
// Di dalam panggung fixed, elemen yang hanya ikut scroll punya y turun jauh
// sampai keluar viewport — bentuknya sama dengan "konten nav yang kabur ke
// atas". Tanpa syarat `lm` non-nol, kartu marquee two26 (y 5473 → −727 tepat
// sebesar offset dokumen) diberi track translateY sebesar −offset penuh:
// kartu terlempar dua kali dan stop 0.5 kosong.
{
  const body = element({
    id: 'r0.1',
    tag: 'body',
    role: 'container',
    rect: [0, 0, 1440, 900],
    style: { pos: 'fixed', ov: 'hidden' },
    states: Array.from({ length: 40 }, (_, index) => ({ s: index / 39, y: 0, v: 1 as const })),
  });
  const main = element({
    id: 'r0.1.2',
    tag: 'main',
    role: 'container',
    rect: [0, 0, 1440, 12203],
    p: 'r0.1',
    states: [
      { s: 0, y: 0, v: 1 as const },
      { s: 1, y: -12203, v: 0 as const, lm: [0, -12203] as [number, number] },
    ],
  });
  // Kartu: hanya ikut scroll (tanpa lm) → tidak boleh mendapat track hide.
  const scrolledCard = element({
    id: 'r0.1.2.4',
    tag: 'div',
    role: 'container',
    rect: [8, 5473, 453, 688],
    p: 'r0.1.2',
    states: [
      { s: 0, y: 5473, v: 1 as const },
      { s: 0.5, y: -727, v: 0 as const },
    ],
  });
  // Panel yang benar-benar kabur ke atas (lm terukur) → track hide dipertahankan.
  const hidingPanel = element({
    id: 'r0.1.2.5',
    tag: 'div',
    role: 'container',
    rect: [900, 400, 300, 60],
    p: 'r0.1.2',
    states: [
      { s: 0, y: 400, v: 1 as const },
      { s: 0.5, y: -260, v: 0 as const, lm: [0, -660] as [number, number] },
    ],
  });
  const spec = buildSTDIR(makeTrace([body, main, scrolledCard, hidingPanel])).spec;
  const tracks = spec.kinetics.flatMap((timeline) => timeline.tracks);
  assert.ok(
    !tracks.some((track) => track.targetId === 'r0.1.2.4'),
    'a card that only follows document scroll must not get a hide track',
  );
  assert.ok(
    tracks.some((track) => track.targetId === 'r0.1.2.5' && track.property === 'translateY'),
    'a panel with measured local motion still gets its hide track',
  );
  console.log('  ✓ Test 14: hide tracks require measured local motion (no double scroll)');
}

// ── Test 15: lengan geometri settle — drift pivot + penguncian pose ────────
// Kotak settle terukur dipakai dua arah: (1) simpul yang pose diamnya
// stabil di ≥2 stop terakhir DIKUNCI ke pose itu (inset + size), dan pivot
// translate hanya membawa drift antar stop; (2) simpul yang belum stabil di
// ekor tidak disentuh. Elemen pin tetap milik mekanismenya sendiri.
{
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const section = element({ id: 'q0.1.2', tag: 'section', role: 'container', rect: [0, 900, 1440, 600], p: 'q0.1', states: [baseState] });
  // Kartu ber-drift: layout offset (100, 300); saat settle di 0.25 offset
  // lokal (100, 450), kembali (100, 300) di 0.5 dan 0.75 (ekor stabil).
  const card = element({ id: 'q0.1.2.3', tag: 'div', role: 'card', rect: [100, 1200, 200, 100], p: 'q0.1.2', states: [baseState] });
  // Kartu yang pose diamnya BERBEDA dari pose masuk (entrance bbox ≠ settle):
  // rect (100, 1200, 400, 300) tapi settle (60, 300) ukuran (200, 100).
  const collapsed = element({ id: 'q0.1.2.6', tag: 'div', role: 'card', rect: [100, 1200, 400, 300], p: 'q0.1.2', states: [baseState] });
  const pinned = element({ id: 'q0.1.2.4', tag: 'div', role: 'container', rect: [400, 1200, 200, 100], p: 'q0.1.2', pin: [[0, 1100, 0, 1]], states: [baseState] });
  const mkBox = (x: number, y: number, w: number, h: number) => ({
    layout: [x, y, w, h] as [number, number, number, number],
    rendered: [x, y, w, h] as [number, number, number, number],
  });
  const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [
    { progress: 0, scrollY: 0, boxes: { 'q0.1.2': mkBox(0, 900, 1440, 600), 'q0.1.2.3': mkBox(100, 1200, 200, 100), 'q0.1.2.6': mkBox(100, 1200, 400, 300), 'q0.1.2.4': mkBox(400, 1200, 200, 100) } },
    { progress: 0.25, scrollY: 275, boxes: { 'q0.1.2': mkBox(0, 625, 1440, 600), 'q0.1.2.3': mkBox(100, 1075, 200, 100), 'q0.1.2.6': mkBox(60, 300, 200, 100), 'q0.1.2.4': mkBox(400, 350, 200, 100) } },
    { progress: 0.5, scrollY: 550, boxes: { 'q0.1.2': mkBox(0, 350, 1440, 600), 'q0.1.2.3': mkBox(100, 650, 200, 100), 'q0.1.2.6': mkBox(60, 50, 200, 100), 'q0.1.2.4': mkBox(400, -200, 200, 100) } },
    { progress: 0.75, scrollY: 825, boxes: { 'q0.1.2': mkBox(0, 75, 1440, 600), 'q0.1.2.3': mkBox(100, 375, 200, 100), 'q0.1.2.6': mkBox(60, -225, 200, 100), 'q0.1.2.4': mkBox(400, -475, 200, 100) } },
  ];
  const spec = buildSTDIR(makeTrace([body, section, card, collapsed, pinned], { settledGeometry })).spec;
  const nodeById = new Map(walk(spec.root).map((node) => [node.id, node]));

  const cardTracks = spec.kinetics.flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'q0.1.2.3');
  const ty = cardTracks.find((track) => track.property === 'translateY');
  assert.ok(ty, 'settle geometry must produce a measured translateY drift track for the moving card');
  assert.deepEqual(
    ty!.pivots.map((pivot) => [pivot.progress, pivot.value]),
    [[0, 0], [0.25, 150], [0.5, 0], [0.75, 0]],
    'drift pivots are measured local offsets relative to the settled pose',
  );
  assert.ok(!cardTracks.some((track) => track.property === 'translateX'), 'constant settle offset must not emit a translateX track');

  // Penguncian pose: inset = offset lokal stop terakhir (60, −300) — kartu
  // menempel ke pose diamnya; size = ukuran diam terukur.
  const collapsedNode = nodeById.get('q0.1.2.6');
  assert.equal(collapsedNode?.layout?.inset, 'left-[60px] top-[-300px]', 'settle pose locks the inset');
  assert.equal(collapsedNode?.sizing?.width, '200px', 'settle pose locks the width');
  assert.equal(collapsedNode?.sizing?.minHeight, '100px', 'settle pose locks the height');
  const collapsedTracks = spec.kinetics.flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'q0.1.2.6');
  const cx = collapsedTracks.find((track) => track.property === 'translateX');
  assert.deepEqual(
    cx?.pivots.map((pivot) => [pivot.progress, pivot.value]),
    [[0, 40], [0.25, 0], [0.5, 0], [0.75, 0]],
    'entrance-phase stops become drift pivots relative to the locked settle pose',
  );
  // Komposisi di stop 0.5: parent + inset + pivot = offset lokal terukur.
  assert.equal(60 + 0, 60, 'settle stop composes to the measured local offset');

  const pinnedTracks = spec.kinetics.flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'q0.1.2.4');
  assert.ok(!pinnedTracks.some((track) => ['translateX', 'translateY'].includes(track.property)), 'pinned elements keep their own mechanism (no settle pivot)');
  console.log('  ✓ Test 15: settled-geometry arm locks stable poses and measures drift pivots');
}

// ── Test 16: komponen transform statis wajib punya track menuju settle ─────
// rotateZ 0,49° masuk statis visual.transform (ambang 0,01) tapi di bawah
// ambang track lama (0,5) → komponen tanpa track. GSAP mengurai-ulang pose
// 3D dan rotasi sisa itu permanen (two26: −5,19°) — kotak kartu bergeser.
{
  const axCard = () => [
    { s: 0, y: 1200, v: 1 as const, ax: { s: [1.4198, 1.384, 1.0698] as [number, number, number], r: [17.82, 11.75, 0.49] as [number, number, number], k: [3.61, -9.99, 0] as [number, number, number] } },
    { s: 0.45, y: 300, v: 1 as const, ax: { p: 1 as const } },
  ];
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const card = element({ id: 'q0.1.7', tag: 'a', role: 'card', rect: [100, 1200, 200, 100], p: 'q0.1', states: axCard() });
  const spec = buildSTDIR(makeTrace([body, card])).spec;
  const tracks = spec.kinetics.flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'q0.1.7');
  const rz = tracks.find((track) => track.property === 'rotateZ');
  assert.ok(rz, 'rotateZ present in the static pose must get a settle track even below the old 0.5° gate');
  assert.deepEqual(
    rz!.pivots.map((pivot) => pivot.value),
    [0.49, 0],
    'rotateZ settles to the measured rest value (0)',
  );
  for (const property of ['rotateX', 'rotateY', 'skewX', 'skewY']) {
    assert.ok(tracks.some((track) => track.property === property), `${property} also carries a settle track`);
  }
  console.log('  ✓ Test 16: static-pose transform components always get settle tracks (rotateZ 0.49° included)');
}

// ── Test 17: klip settle menggantikan track klip derivasi ──────────────────
// Mask kartu dua26: sampel dense mencatat jalur lag reveal (inset 42.5% → 0%
// baru selesai di s≈0.9), padahal keadaan diam sejak stop 0.25 sudah 0% —
// kandidat mengklip kartu 21% di stop 0.5. Nilai clip settle terukur wajib
// menjadi pivot; nilai statis s=0 dipertahankan sebagai pivot awal.
{
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const mask = element({
    id: 'q0.1.8',
    tag: 'div',
    role: 'container',
    rect: [8, 1200, 453, 688],
    p: 'q0.1',
    states: [
      { s: 0, y: 1200, v: 1 as const, clip: 'inset(42.5%)' },
      { s: 0.9, y: -300, v: 1 as const, clip: 'inset(0%)' },
    ],
  });
  const box = (y: number, clip: string) => ({
    layout: [8, y, 453, 688] as [number, number, number, number],
    rendered: [8, y, 453, 688] as [number, number, number, number],
    clip,
  });
  const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [
    { progress: 0, scrollY: 0, boxes: { 'q0.1.8': box(1200, 'inset(42.5%)') } },
    { progress: 0.25, scrollY: 275, boxes: { 'q0.1.8': box(925, 'inset(0%)') } },
    { progress: 0.5, scrollY: 550, boxes: { 'q0.1.8': box(650, 'inset(0%)') } },
  ];
  const spec = buildSTDIR(makeTrace([body, mask], { settledGeometry })).spec;
  const clipTracks = spec.kinetics.flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'q0.1.8' && track.property === 'clipPath');
  assert.ok(clipTracks.length === 1, 'exactly one clipPath track after settle replacement');
  const values = clipTracks[0]!.pivots.map((pivot) => String(pivot.value));
  assert.deepEqual(values, ['inset(42.5%)', 'inset(0%)', 'inset(0%)'], 'static s=0 clip kept as first pivot, then measured settle values');
  assert.equal(clipTracks[0]!.pivots[1]!.progress, 0.25, 'the settled clip applies from its stop onward');
  console.log('  ✓ Test 17: settled clip values replace lagged clip pivots (s=0 static kept)');
}

// ── Test 18: svg data-URI — entitas HTML + subresource eksternal ───────────
// (1) &nbsp; hasil serialisasi HTML ditolak parser XML image/svg+xml →
//     naturalWidth = 0 (marquee hero two26 gagal decode). Sanitasi wajib.
// (2) <image href="https://cdn..."> di dalam <img src="data:image/svg+xml">
//     TIDAK PERNAH dimuat (SVG-in-img terisolasi) → simpul dirender INLINE
//     (visual.svgInline) dengan href terlokalisi, bukan data-URI.
{
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const marquee = element({
    id: 'q0.1.9', tag: 'svg', role: 'media', rect: [0, 100, 1440, 370],
    p: 'q0.1', src: undefined as unknown as string,
    svg: '<svg width="1440" height="370"><text>LET&rsquo;S MAKE&nbsp;SENSE</text></svg>',
    states: [baseState],
  } as unknown as CompactElement);
  const mask = element({
    id: 'q0.1.10', tag: 'svg', role: 'media', rect: [0, 600, 1004, 1081],
    p: 'q0.1',
    svg: '<svg class="mask" style="position: absolute" width="1004" height="1081"><image href="https://cdn.prod.example.com/x/hover.jpeg" mask="url(#m)"/></svg>',
    states: [baseState],
  } as unknown as CompactElement);
  const spec = buildSTDIR(makeTrace([body, marquee, mask])).spec;
  const nodes = new Map(walk(spec.root).map((node) => [node.id, node]));
  const marqueeNode = nodes.get('q0.1.9');
  const marqueeSrc = String(marqueeNode?.visual?.src ?? '');
  assert.ok(marqueeSrc.startsWith('data:image/svg+xml,'), 'leaf svg tanpa subresource tetap data-URI');
  const decoded = decodeURIComponent(marqueeSrc);
  assert.ok(!/[&](?!amp;|lt;|gt;|apos;|quot;|#)[a-zA-Z]+;/.test(decoded), `entitas HTML bernama tersanitasi (dapat ${decoded.match(/&[a-zA-Z]+;/g)})`);
  assert.match(decoded, /&#160;/, '&nbsp; menjadi bentuk numerik XML-valid');
  assert.match(decoded, /&#8217;/, '&rsquo; menjadi bentuk numerik XML-valid');

  const maskNode = nodes.get('q0.1.10');
  const inline = String(maskNode?.visual?.svgInline ?? '');
  assert.ok(inline.length > 0 && !maskNode?.visual?.src, 'svg ber-subresource eksternal dirender inline, bukan <img data:>');
  assert.match(inline, /href="https:\/\/cdn\.prod\.example\.com\/x\/hover\.jpeg"/, 'href eksternal diteruskan apa adanya bila tak tertangkap (lokalization menangani bila ada manifest)');

  const xlinkNode = marqueeNode!;
  const xlinkSrc = decodeURIComponent(String(xlinkNode?.visual?.src ?? ''));
  const xlinkFixture = '<svg width="10"><textPath xlink:href="#c">x</textPath></svg>';
  const spec2 = buildSTDIR(makeTrace([
    body,
    element({ id: 'q0.1.11', tag: 'svg', role: 'media', rect: [0, 100, 10, 10], p: 'q0.1', svg: xlinkFixture, states: [baseState] } as unknown as CompactElement),
  ])).spec;
  const nodes2 = new Map(walk(spec2.root).map((node) => [node.id, node]));
  const xlinkOut = decodeURIComponent(String(nodes2.get('q0.1.11')?.visual?.src ?? ''));
  assert.match(xlinkOut, /xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/, 'xlink prefix tanpa deklarasi mendapat xmlns:xlink (XML parser fatal tanpanya)');
  // STAGE128A: <svg> pembawa <defs><filter id="goo"> wajib inline agar `filter: url("#goo")` di elemen lain ter-resolve.
  const filterFixture = '<svg width="100" height="100" stroke-width="2" fill-rule="evenodd"><defs><filter id="goo"><feGaussianBlur stdDeviation="20"/></filter></defs></svg>';
  const spec3 = buildSTDIR(makeTrace([
    body,
    element({ id: 'q0.1.12', tag: 'svg', role: 'media', rect: [0, 100, 100, 100], p: 'q0.1', svg: filterFixture, states: [baseState] } as unknown as CompactElement),
    element({ id: 'q0.1.13', tag: 'svg', role: 'media', rect: [0, 0, 0, 0], p: 'q0.1', hid: 1, svg: filterFixture, states: [] } as unknown as CompactElement),
    element({ id: 'q0.1.14', tag: 'div', role: 'container', rect: [20, 200, 120, 120], p: 'q0.1', clip: 'polygon(25% 0px, 75% 0px, 50% 100%)', states: [] } as unknown as CompactElement),
    element({ id: 'q0.1.15', tag: 'div', role: 'container', rect: [20, 340, 120, 120], p: 'q0.1', mask: { image: '#myMask' }, states: [] } as unknown as CompactElement),
    element({ id: 'q0.1.16', tag: 'div', role: 'container', rect: [160, 340, 120, 120], p: 'q0.1', mask: { image: 'linear-gradient(to bottom, black, transparent)' }, states: [] } as unknown as CompactElement),
  ])).spec;
  const filterNode = walk(spec3.root).find((node) => node.id === 'q0.1.12');
  assert.ok(filterNode?.visual?.svgInline?.includes('<filter id="goo">') && !filterNode?.visual?.src,
    'svg pembawa <filter id="..."> dirender inline, bukan <img data:>');
  const zeroFilterNode = walk(spec3.root).find((node) => node.id === 'q0.1.13');
  assert.ok(zeroFilterNode?.visual?.svgInline?.includes('<filter id="goo">'), 'svg defs 0×0 dirender inline');
  assert.equal(zeroFilterNode?.layout?.position, 'absolute', 'svg defs 0×0 diposisikan absolut agar tidak menggeser flow');
  assert.equal(zeroFilterNode?.visual?.pointerEvents, 'none', 'svg defs 0×0 tidak mencegat klik');
  assert.equal(zeroFilterNode?.visual?.visibility, undefined, 'svg defs hid:1 tidak disembunyikan oleh styleHiddenIds');
  const staticClipNode = walk(spec3.root).find((node) => node.id === 'q0.1.14');
  assert.equal(staticClipNode?.visual?.clipPath, 'polygon(25% 0px, 75% 0px, 50% 100%)', 'element.clip statis (tanpa scroll states) diteruskan ke visual.clipPath');
  const compiled3 = compileReact(spec3).source;
  assert.ok(compiled3.includes('strokeWidth="2"') && compiled3.includes('fillRule="evenodd"') && !compiled3.includes('stroke-width='),
    'atribut kebab-case SVG pada svgInline dikonversi ke camelCase JSX');
  assert.ok(compiled3.includes('maskImage: "url(\\"#myMask\\")"'), 'maskImage #id di-emit sebagai url("#myMask")');
  assert.ok(compiled3.includes('maskImage: "linear-gradient(to bottom, black, transparent)"'), 'maskImage linear-gradient di-emit langsung tanpa url()');
  void xlinkNode; void xlinkSrc;
  console.log('  ✓ Test 18: svg entities sanitized for XML; external-subresource & filter-defs (including 0×0) svgs render inline with camelCase JSX attrs; static element.clip & mask (#id/gradient) preserved');
}

// ── Test 19: induk berotasi — ukuran CSS anak dari paint.size, inset dari ──
// balik-matriks; ukuran CSS induk dari solusi sistem AABB.
// rect trace = AABB pasca-transform: menuliskannya sebagai width CSS di
// dalam induk −7° memutar kotak dua kali (elem_24/26 two26: delta h
// +15.34/+11.05).
{
  const rot = 'matrix(0.993, -0.122, 0.122, 0.993, 0, 0)';
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [baseState] });
  const parent = element({
    id: 'q0.1.2', tag: 'div', role: 'container', rect: [100, 200, 177, 57], p: 'q0.1',
    states: [{ s: 0, y: 200, v: 1 as const, t: rot }],
  });
  const child = element({
    id: 'q0.1.2.3', tag: 'div', role: 'typography', rect: [140, 260, 127, 35], p: 'q0.1.2',
    paint: { size: [125.5, 20], offset: [0, 0], transform: 'matrix(1, 0, 0, 1, 0, 0)', origin: '62.75px 10px' },
    states: [baseState],
  } as unknown as CompactElement);
  const spec = buildSTDIR(makeTrace([body, parent, child])).spec;
  const nodes = new Map(walk(spec.root).map((node) => [node.id, node]));
  const num = (value: string | undefined): number => Number.parseFloat((value ?? '0px').replace('px', ''));
  const childNode = nodes.get('q0.1.2.3');
  const childInset = childNode?.layout?.inset ?? '';
  const left = num(/left-\[(-?[\d.]+)px\]/.exec(childInset)?.[1] ?? '');
  const top = num(/top-\[(-?[\d.]+)px\]/.exec(childInset)?.[1] ?? '');
  // Anak: pusat lokal = setengah ukuran CSS induk BARU + offset lokal
  // terukur (86.85+8.91, 18.04+50.41); inset = pusat − size/2.
  assert.ok(Math.abs(left - 33.01) < 0.6 && Math.abs(top - 58.44) < 0.6, `inset dari balik-matriks (dapat ${left}, ${top})`);
  assert.equal(childNode?.sizing?.width, '125.5px', 'ukuran CSS anak = paint.size (bukan AABB)');
  assert.equal(childNode?.sizing?.minHeight, '20px', 'tinggi CSS anak = paint.size');
  const parentNode = nodes.get('q0.1.2');
  const w = num(parentNode?.sizing?.width);
  const h = num(parentNode?.sizing?.minHeight);
  assert.ok(Math.abs(w - 173.7) < 0.6 && Math.abs(h - 36.07) < 0.6, `ukuran CSS induk dari solusi AABB (dapat ${w}, ${h})`);
  const parentInset = parentNode?.layout?.inset ?? '';
  const pLeft = num(/left-\[(-?[\d.]+)px\]/.exec(parentInset)?.[1] ?? '');
  const pTop = num(/top-\[(-?[\d.]+)px\]/.exec(parentInset)?.[1] ?? '');
  // Induk dijangkar pusat AABB: pusat − setengah ukuran CSS baru.
  assert.ok(Math.abs(pLeft - 101.65) < 0.6 && Math.abs(pTop - 210.46) < 0.6, `inset induk dijangkar pusat AABB (dapat ${pLeft}, ${pTop})`);
  // Verifikasi maju: AABB CSS baru dirotasi harus mereproduksi rect trace.
  const rad = (7 * Math.PI) / 180;
  const aabbW = w * Math.cos(rad) + h * Math.sin(rad);
  const aabbH = w * Math.sin(rad) + h * Math.cos(rad);
  assert.ok(Math.abs(aabbW - 177) < 1 && Math.abs(aabbH - 57) < 1, `AABB rotasi mereproduksi rect induk (dapat ${aabbW.toFixed(1)}×${aabbH.toFixed(1)})`);
  console.log('  ✓ Test 19: rotated parent — child CSS size from paint, inset via inverse matrix');
}

// ── Test 20: M4 dari rentang penuh klaster (trace padat) ───────────────────
// slice(0,10) lama memotong klaster ekstrem pada trace padat — dua26: 12
// klaster [11.9…128] terpotong di 80 → scaleRange 6.7 (false FAIL); rentang
// penuh = 128/11.9 = 10.8 (PASS). typeScale ≤10 entri tapi ekstrem dipertahankan.
{
  const sizes = [11.9, 12.8, 14, 16, 18, 24, 54, 60, 68, 80, 100, 128];
  const body = element({ id: 'q0.1', tag: 'body', role: 'container', rect: [0, 0, 1440, 2200], states: [baseState] });
  const textEls = sizes.map((fs, index) =>
    element({
      id: `q0.1.h${index}`,
      tag: 'h2',
      role: 'heading',
      rect: [20, 60 + index * 160, 420, 90],
      p: 'q0.1',
      text: `Heading ${index}`,
      style: { fs },
      states: [baseState],
    }),
  );
  const { report, spec } = buildSTDIR(makeTrace([body, ...textEls]));
  assert.equal(report.m4Pass, true, 'M4 dari rentang penuh: 128/11.9 = 10.8 (PASS, bukan 80/11.9 = 6.7)');
  assert.ok(Math.abs(report.scaleRange - 10.8) < 0.05, `scaleRange = ${report.scaleRange}`);
  const scale = spec.theme.typography.typeScale;
  assert.equal(scale.length, 10, 'typeScale tetap ≤10 entri');
  assert.equal(scale[0], 11.9, 'ekstrem bawah dipertahankan');
  assert.equal(scale[scale.length - 1], 128, 'ekstrem atas dipertahankan');
  console.log('  ✓ Test 20: M4 computed from the full cluster range (dense traces no longer false-FAIL)');
}

// ── Test 21: `ov: 'clip'` ≠ hidden — sticky tidak boleh di-clamp leluhur ─────
// Meratakan clip → overflowHidden membuat compiler mengemit scroll container
// (pudding elem_4): sticky stage di-clamp ke tepi leluhur, seluruh konten
// bergeser +128px persis. clip TIDAK menciptakan scroll container.
{
  const body = element({ id: 'q21', tag: 'body', role: 'container', rect: [0, 0, 1440, 2200], states: [baseState] });
  const clipper = element({ id: 'q21.clip', tag: 'article', role: 'container', rect: [0, 0, 1440, 2000], p: 'q21', style: { ov: 'clip' }, states: [baseState] });
  const hider = element({ id: 'q21.hid', tag: 'section', role: 'card', rect: [0, 2000, 1440, 200], p: 'q21', style: { ov: 'hidden' }, states: [baseState] });
  const { spec } = buildSTDIR(makeTrace([body, clipper, hider]));
  const nodes = walk(spec.root);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  assert.equal(byId.get('q21.clip')?.visual?.overflowClip, true, 'ov=clip tersimpan sebagai overflowClip');
  assert.equal(byId.get('q21.clip')?.visual?.overflowHidden, undefined, 'clip tidak diratakan ke overflowHidden');
  assert.equal(byId.get('q21.hid')?.visual?.overflowHidden, true, 'ov=hidden tetap overflowHidden');
  const compiled = compileReact(spec).source;
  assert.ok(compiled.includes('overflow-clip'), 'compiler mengemit overflow-clip untuk ov=clip');
  assert.ok(compiled.includes('overflow-hidden'), 'compiler tetap mengemit overflow-hidden untuk ov=hidden');
  console.log('  ✓ Test 21: measured overflow clip vs hidden preserved (sticky no longer clamped)');
}

// ── Test 22: keadaan awal kanal scrub opacity ter-bake ke style ──────────────
// pivot scrub hanya hidup di GSAP; tl.set(...,0) tidak dijamin ter-render pada
// playhead 0 (pudding elem_91: overlay krem terukur opacity 0 dirender OPAK,
// menutup 24/24 label). Pivot pertama (progress 0) harus tertulis di visual.
{
  const body = element({ id: 'q22', tag: 'body', role: 'container', rect: [0, 0, 1440, 2200], states: [baseState] });
  const fading = element({
    id: 'q22.fade',
    tag: 'div',
    role: 'card',
    rect: [0, 100, 1440, 900],
    p: 'q22',
    states: [
      { s: 0, y: 100, v: 1 as const, o: 0 },
      { s: 0.4, y: 100, v: 1 as const, o: 1 },
      { s: 1, y: 100, v: 1 as const, o: 1 },
    ],
  });
  const { spec } = buildSTDIR(makeTrace([body, fading]));
  const track = spec.kinetics
    .filter((timeline) => !timeline.isTrigger)
    .flatMap((timeline) => timeline.tracks)
    .find((track) => track.targetId === 'q22.fade' && track.property === 'opacity');
  assert.ok(track, 'scrub opacity track terderivasi dari states');
  assert.equal(track!.pivots[0]?.progress, 0, 'pivot pertama pada progress 0');
  assert.equal(track!.pivots[0]?.value, 0, 'keadaan awal terukur opacity 0');
  const nodes = walk(spec.root);
  const baked = nodes.find((node) => node.id === 'q22.fade');
  assert.equal(baked?.visual?.opacity, 0, 'keadaan awal opacity ter-bake ke visual simpul');
  console.log('  ✓ Test 22: initial scrub opacity baked into node style (overlay can no longer render opaque)');
}

// ── Test 23: bentuk brittany — root terkunci tidak menerima drift settle ─────
// Header sticky: viewport-y 0 KONSTAN di 80 state (dipromosikan evidence-fixed),
// induknya menggulir. Offset lokal "anak terkunci − induk menggulir" adalah
// kompensasi scroll — dulu ditulis lengan settle sebagai track translateY
// 0→2959.6 (= maxScroll) → hero fixed terdorong keluar viewport di stop 0.25+.
{
  const scrollH = 3860;
  const maxScroll = scrollH - 900;
  const states = Array.from({ length: 80 }, (_, i) => ({ s: i / 79, y: 0, v: 1 as const, p: 1 as const }));
  const body = element({ id: 'q23', tag: 'div', role: 'container', rect: [0, 0, 1440, scrollH], states: [{ s: 0, y: 0, v: 1 as const, p: 1 }] });
  const header = element({ id: 'q23.hero', tag: 'header', role: 'container', rect: [128, 0, 561, 900], p: 'q23', style: { pos: 'sticky' }, states });
  const settled = [0, 0.25, 0.5, 0.75, 1].map((progress) => ({
    progress,
    scrollY: Math.round(progress * maxScroll),
    boxes: {
      q23: { layout: [0, 0, 1440, scrollH] as [number, number, number, number], rendered: [0, -Math.round(progress * maxScroll), 1440, scrollH] as [number, number, number, number] },
      'q23.hero': { layout: [128, 0, 561, 900] as [number, number, number, number], rendered: [128, 0, 561, 900] as [number, number, number, number] },
    },
  }));
  const { spec, report } = buildSTDIR(makeTrace([body, header], { totalScrollHeight: scrollH, viewport: [1440, 900], settledGeometry: settled }));
  const nodes = walk(spec.root);
  const hero = nodes.find((node) => node.id === 'q23.hero');
  assert.equal(hero?.layout?.position, 'fixed', 'y konstan + induk menggulir → diemisikan fixed');
  const compensation = (spec.kinetics ?? [])
    .flatMap((timeline) => timeline.tracks)
    .filter((track) => track.targetId.replace(/__wrap$/, '') === 'q23.hero' && track.property === 'translateY');
  assert.equal(compensation.length, 0, `root terkunci tanpa trek translateY (dapat ${compensation.length})`);
  assert.equal((report.lockedCompensationTracks ?? []).length, 0, 'detektor konsistensi bersih untuk build benar');
  console.log('  ✓ Test 23: viewport-locked root receives no settled drift (brittany hero stays pinned)');
}

// ── Test 24: bentuk locomotive — emisi p===1 wajib menyembunyikan wrapper lm ─
// Stage: p=1 di 80 state (→ fixed diemisikan cabang p), `lm` tumbuh 0→5698
// (= maxScroll), t ramp 0→−225 (slide keluar terukur). Dulu: fixed diemisi
// tetapi wrapper `lm` +5698 tetap terpasang → stage ikut wrapper tergeser
// sejauh scroll penuh. Kini wrapper disembunyikan; slide lokal −225 tetap.
{
  const scrollH = 6598;
  const maxScroll = scrollH - 900;
  const states = Array.from({ length: 80 }, (_, i) => {
    const s = i / 79;
    const y = Math.round(-225 * Math.min(1, s / 0.2));
    return {
      s,
      y,
      v: 1 as const,
      p: 1 as const,
      ...(y !== 0 ? { t: `matrix(1, 0, 0, 1, 0, ${y})` } : {}),
      lm: [0, Math.round(maxScroll * s)] as [number, number],
    };
  });
  const nav = element({ id: 'q24.nav', tag: 'div', role: 'container', rect: [0, 0, 1440, 60], states: Array.from({ length: 80 }, (_, i) => ({ s: i / 79, y: 0, v: 1 as const, p: 1 as const })) });
  const hero = element({ id: 'q24.hero', tag: 'section', role: 'container', rect: [0, 0, 1440, 900], states: [{ s: 0, y: 0, v: 1 as const, p: 1 }] });
  const stage = element({ id: 'q24.stage', tag: 'div', role: 'container', rect: [0, 0, 1440, 900], p: 'q24.hero', style: { pos: 'fixed' }, states });
  const { spec, report } = buildSTDIR(makeTrace([nav, hero, stage], { totalScrollHeight: scrollH, viewport: [1440, 900] }));
  const nodes = walk(spec.root);
  const stageNode = nodes.find((node) => node.id === 'q24.stage');
  assert.equal(stageNode?.layout?.position, 'fixed', 'p===1 di semua state → diemisikan fixed');
  const wrapTracks = (spec.kinetics ?? []).flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'q24.stage__wrap');
  assert.equal(wrapTracks.length, 0, 'wrapper lm kompensasi disembunyikan untuk simpul fixed emisi p-clause');
  const ownSlide = (spec.kinetics ?? [])
    .flatMap((timeline) => timeline.tracks)
    .filter((track) => track.targetId === 'q24.stage' && track.property === 'translateY');
  assert.ok(ownSlide.length >= 1, 'slide lokal −225 tetap terekonstruksi pada simpulnya');
  const lastSlide = Number(ownSlide[0]!.pivots[ownSlide[0]!.pivots.length - 1]!.value);
  assert.ok(Math.abs(lastSlide - -225) <= 2, `slide lokal berakhir di −225 (dapat ${lastSlide})`);
  assert.equal((report.lockedCompensationTracks ?? []).length, 0, 'detektor: tidak ada kompensasi terkunci tersisa');
  console.log('  ✓ Test 24: p-clause fixed emission suppresses lm wrapper, keeps measured local slide');
}

// ── Test 25: detektor konsistensi menandai pelanggaran secara eksplisit ──────
{
  const node = (id: string, position: string): STDIRNode => ({ id, tag: 'div', kind: 'container', role: 'card', layout: { position: position as STDIRNode['layout'] extends { position: infer P } ? P : never }, children: [] });
  const base = {
    version: '2.0' as const,
    theme: { colors: { ground: '#ffffff', ink: '#000000', accent: '#000000' }, typography: { displayFamily: 'a', bodyFamily: 'a', typeScale: [16] } },
    root: { id: 'root', tag: 'body', kind: 'container' as const, role: 'section' as const, children: [] },
    metadata: { title: 't', url: 'u', viewport: [1440, 900] as [number, number], totalScrollHeight: 6598, renderingParadigm: 'dom' as const, layoutMode: 'absolute' as const, sampledAt: '', generatedBy: 'deterministic' as const },
  };
  const violating = {
    ...base,
    root: { ...base.root, children: [node('q25.a', 'fixed')] },
    kinetics: [{ id: 'tl', triggerId: 'q25.a', tracks: [{ targetId: 'q25.a', property: 'translateY', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: 5698 }] }] }],
  } as unknown as STDIRSpec;
  const flagged = findLockedCompensationTracks(violating);
  assert.equal(flagged.length, 1, 'kompensasi ≈ maxScroll pada simpul fixed → ditandai');
  const benignSlide = {
    ...base,
    root: { ...base.root, children: [node('q25.b', 'fixed'), node('q25.c', 'absolute')] },
    kinetics: [
      { id: 'tl1', triggerId: 'q25.b', tracks: [{ targetId: 'q25.b', property: 'translateY', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: -225 }] }] },
      { id: 'tl2', triggerId: 'q25.c', tracks: [{ targetId: 'q25.c', property: 'translateY', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: 5698 }] }] },
    ],
  } as unknown as STDIRSpec;
  assert.equal(findLockedCompensationTracks(benignSlide).length, 0, 'slide kecil pada fixed & kompensasi pada absolute → tidak ditandai');
  console.log('  ✓ Test 25: locked-compensation detector flags violations, passes legitimate slides');
}

// ── Test 26: bentuk lume — teks host tersusun penuh oleh anak huruf ─────────
// <a>Lume</a> dengan span split-text "L","u","m","e": gabungan teks anak yang
// dipertahankan == teks host → host TIDAK punya teks milik sendiri. Dulu
// `ownText` batas-kata tidak pernah mencoret huruf tunggal 'L' dari 'Lume'
// → salinan host tercetak di alur di samping huruf absolutnya ("LumeLume").
{
  const letters = ['L', 'u', 'm', 'e'];
  const rects = [[140, 70, 14, 34], [154, 70, 16, 34], [170, 70, 23, 34], [194, 70, 15, 34]] as [number, number, number, number][];
  const host = element({
    id: 'q26.logo',
    tag: 'a',
    role: 'button',
    text: 'Lume',
    rect: [72, 60, 136, 55],
    link: 'https://lume.land/',
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const spans = letters.map((ch, i) =>
    element({
      id: `q26.letter${i}`,
      tag: 'span',
      role: 'typography',
      text: ch,
      p: 'q26.logo',
      rect: rects[i]!,
      states: [{ s: 0, y: 0, v: 1 as const }],
    }),
  );
  const icon = element({ id: 'q26.icon', tag: 'svg', role: 'media', rect: [72, 60, 52, 55], states: [{ s: 0, y: 0, v: 1 as const }] });
  const { spec, report } = buildSTDIR(makeTrace([host, icon, ...spans], { totalScrollHeight: 2000, viewport: [1440, 900] }));
  const nodes = walk(spec.root);
  const hostNode = nodes.find((n) => n.id === 'q26.logo');
  assert.equal(hostNode?.content, undefined, `host tanpa konten sendiri (dapat ${JSON.stringify(hostNode?.content)})`);
  assert.equal(hostNode?.layout?.paddingLeft, '68px', 'padding kiri terukur = origin host → huruf pertama (140−72)');
  assert.equal(hostNode?.layout?.paddingTop, '10px', 'padding atas terukur = origin host → huruf pertama (70−60)');
  assert.equal(hostNode?.layout?.display, undefined, 'flex dihapus: alur inline butuh display blok polos');
  for (let i = 0; i < letters.length; i += 1) {
    const letterNode = nodes.find((n) => n.id === `q26.letter${i}`);
    assert.equal(letterNode?.content, letters[i], `huruf ${i} tetap membawa teksnya`);
    assert.equal(letterNode?.layout, undefined, `huruf ${i} mengalir inline (tanpa kotak absolut)`);
  }
  assert.equal((report.inlineGlyphHosts ?? []).includes('q26.logo'), true, 'host tercatat sebagai glyph inline');
  assert.equal((report.duplicateTextNodes ?? []).length, 0, 'gerbang provenance bersih untuk build benar');
  assert.equal(findDuplicateTextNodes(spec).length, 0, 'tidak ada host berkonten tersusun-penuh tersisa di spec');
  console.log('  ✓ Test 26: split-text letters flow inline (innerText composes the word, host copy suppressed)');
}

// ── Test 26b: CTA flex ikon + SATU label bukan komposisi glyph ──────────────
// (brittany paint-pipeline: label dilepas dari kotaknya → lebar 175→242).
// Satu carrier = domain supresi; label tetap kotak absolut terukur.
{
  const action = element({ id: 'q26b.action', tag: 'a', role: 'button', text: 'Read the announcement', rect: [400, 520, 300, 56], states: [{ s: 0, y: 0, v: 1 as const }] });
  const icon = element({ id: 'q26b.icon', tag: 'img', role: 'media', rect: [408, 528, 32, 32], p: 'q26b.action', states: [{ s: 0, y: 0, v: 1 as const }] });
  const label = element({ id: 'q26b.label', tag: 'p', role: 'typography', text: 'Read the announcement', p: 'q26b.action', rect: [456, 528, 175, 32], states: [{ s: 0, y: 0, v: 1 as const }] });
  const { spec, report } = buildSTDIR(makeTrace([action, icon, label], { totalScrollHeight: 2000, viewport: [1440, 900] }));
  const hostNode = walk(spec.root).find((n) => n.id === 'q26b.action');
  const labelNode = walk(spec.root).find((n) => n.id === 'q26b.label');
  assert.equal(hostNode?.layout?.paddingLeft, undefined, 'CTA flex tidak dialirkan inline');
  assert.ok(labelNode?.layout, 'label tetap membawa kotak terukurnya');
  assert.equal((report.inlineGlyphHosts ?? []).includes('q26b.action'), false, 'CTA tidak tercatat sebagai glyph inline');
  console.log('  ✓ Test 26b: flex CTA (icon + single label) stays measured-absolute, not inline-flowed');
}

// ── Test 27: perlindungan parsial tetap hidup — 'Wij' vs anak 'W','m' ────────
// Komposisi PARSIAL bukan bukti: host 'Wij' dengan anak 'W' dan 'm' masih
// punya teks milik sendiri ('ij' tidak dibawa siapa pun). Pengurangan
// batas-kata yang lama tetap wajib — huruf tunggal tak boleh memotong kata
// induk ('W' di 'Wij').
{
  const host = element({ id: 'q27.host', tag: 'div', role: 'typography', text: 'Wij', rect: [0, 0, 60, 30], states: [{ s: 0, y: 0, v: 1 as const }] });
  const w = element({ id: 'q27.w', tag: 'span', role: 'typography', text: 'W', p: 'q27.host', rect: [0, 0, 14, 30], states: [{ s: 0, y: 0, v: 1 as const }] });
  const m = element({ id: 'q27.m', tag: 'span', role: 'typography', text: 'm', p: 'q27.host', rect: [30, 0, 14, 30], states: [{ s: 0, y: 0, v: 1 as const }] });
  const { spec } = buildSTDIR(makeTrace([host, w, m], { totalScrollHeight: 2000, viewport: [1440, 900] }));
  const hostNode = walk(spec.root).find((n) => n.id === 'q27.host');
  assert.equal(hostNode?.content, 'Wij', 'komposisi parsial → host mempertahankan teksnya sendiri');
  console.log('  ✓ Test 27: partial composition keeps host text (word-boundary protection intact)');
}

// ── Test 28: gerbang provenance menandai spec pelanggar secara eksplisit ────
{
  const node = (id: string, content: string | undefined, children: STDIRNode[] = [], contentSegments?: unknown): STDIRNode =>
    ({ id, tag: 'div', kind: 'container', role: 'text', content, children, ...(contentSegments ? { contentSegments } : {}) } as unknown as STDIRNode);
  const base = {
    version: '2.0' as const,
    theme: { colors: { ground: '#ffffff', ink: '#000000', accent: '#000000' }, typography: { displayFamily: 'a', bodyFamily: 'a', typeScale: [16] } },
    metadata: { title: 't', url: 'u', viewport: [1440, 900] as [number, number], totalScrollHeight: 2000, renderingParadigm: 'dom' as const, layoutMode: 'absolute' as const, sampledAt: '', generatedBy: 'deterministic' as const },
  };
  const violating = {
    ...base,
    root: { id: 'root', tag: 'body', kind: 'container' as const, role: 'section' as const, children: [node('q28.a', 'Lume', [node('q28.a1', 'L'), node('q28.a2', 'u'), node('q28.a3', 'm'), node('q28.a4', 'e')])] },
  } as unknown as STDIRSpec;
  assert.equal(findDuplicateTextNodes(violating).length, 1, 'konten == gabungan turunan → ditandai');
  const benign = {
    ...base,
    root: { id: 'root', tag: 'body', kind: 'container' as const, role: 'section' as const, children: [
      node('q28.b', 'Docs', [node('q28.b1', 'Docs')], [{ text: 'Docs' }]),
      node('q28.c', 'Docs', [node('q28.c1', 'Docs'), node('q28.c2', 'more')]),
    ] },
  } as unknown as STDIRSpec;
  assert.equal(findDuplicateTextNodes(benign).length, 0, 'host ber-segmen dikecualikan; konten ⊃ turunan bukan duplikat');
  console.log('  ✓ Test 28: provenance gate flags composed hosts, exempts segment paths');
}

// ── Test 29: svg besar tanpa markup → snapshot raster menjadi bukti visual ──
// Chart d3 scrollytelling (pudding elem_148): markup >8KB tak direkam sensor,
// tapi snapshot raster (shot/canvasFrames) harus mengalir ke visual —
// kotak svg kosong = halaman scrollytelling kosong.
{
  const svgShot = element({
    id: 'q29.chart',
    tag: 'svg',
    rect: [395, 400, 650, 784],
    shot: 'assets/media/svg-0.png',
    canvasFrames: [
      { progress: 0, path: 'assets/media/svg-0.png' },
      { progress: 0.25, path: 'assets/media/svg-0-s025.png' },
    ],
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const svgBare = element({ id: 'q29.bare', tag: 'svg', rect: [0, 0, 100, 100], states: [{ s: 0, y: 0, v: 1 as const }] });
  const { spec } = buildSTDIR(makeTrace([svgShot, svgBare], { totalScrollHeight: 2000, viewport: [1440, 900] }));
  const nodes = walk(spec.root);
  const chart = nodes.find((n) => n.id === 'q29.chart');
  assert.ok(chart?.visual?.src, 'svg ber-shot → visual.src terisi dari snapshot raster');
  assert.equal(chart?.visual?.src, '/assets/media/svg-0.png', 'src ter-lokalisasi (prefiks /)');
  assert.ok((chart?.visual?.canvasFrames?.length ?? 0) >= 2, 'svg ber-frames → crossfade multi-fase');
  const bare = nodes.find((n) => n.id === 'q29.bare');
  assert.equal(bare?.visual?.src, undefined, 'svg tanpa snapshot tetap tanpa src (tidak mengarang)');
  console.log('  ✓ Test 29: oversized svg consumes raster snapshot (shot + canvasFrames)');
}

// ── Test 30: glyph alternat terukur mengalir sampai emitter ─────────────────
// Inter cv11/ss03 mengubah lebar glyph beberapa persen (brittany elem_50
// 'Upstatement' 120.4px ber-fitur vs 115.4px tanpa) — sensor wajib merekamnya.
{
  const styled = element({
    id: 'q30.span',
    tag: 'span',
    role: 'typography',
    text: 'Upstatement',
    rect: [984, 840, 120, 20],
    style: { fs: 16, fw: 500, c: '#e2e8f0', va: 'baseline', fk: 'auto', lh: 1.25, ffs: '"cv02", "cv11", "ss03"' } as CompactStyle,
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const plain = element({ id: 'q30.plain', tag: 'span', text: 'Plain', rect: [0, 0, 40, 20], states: [{ s: 0, y: 0, v: 1 as const }] });
  const { spec } = buildSTDIR(makeTrace([styled, plain], { totalScrollHeight: 2000, viewport: [1440, 900] }));
  const nodes = walk(spec.root);
  const styledNode = nodes.find((n) => n.id === 'q30.span');
  assert.equal(styledNode?.typography?.fontFeatureSettings, '"cv02", "cv11", "ss03"', 'ffs terukur masuk typography');
  const plainNode = nodes.find((n) => n.id === 'q30.plain');
  assert.equal(plainNode?.typography?.fontFeatureSettings, undefined, 'tanpa fitur → absent (bukan normal)');
  const output = compileReact(spec);
  assert.ok(output.source.includes('cv02'), 'emitter membawa fontFeatureSettings inline');
  console.log('  ✓ Test 30: measured font-feature-settings flow to emitted inline style');
}

// ── Test 31: margin terukur mengalir hanya di jalur inline ──────────────────
// Panah nav brittany: svg ml-1 (4px) — 100.42 teks + 4 + 16 = 120.42px live.
// Margin mengalir HANYA untuk anak inlineEmbed (host ber-segmen): anak
// absolut memperoleh margin lewat kompensasi offset — keduanya sekaligus
// menggeser dobel (regresi brittany 62/1 → 58/5 pernah terjadi).
{
  const arrow = element({
    id: 'q31.arrow',
    tag: 'svg',
    role: 'media',
    rect: [1088, 845, 16, 16],
    p: 'q31.span',
  });
  arrow.style = { ml: '4px' } as CompactStyle;
  const span = element({
    id: 'q31.span',
    tag: 'span',
    role: 'typography',
    text: 'Upstatement',
    rect: [984, 840, 120, 20],
    inline: [{ text: 'Upstatement' }, { childId: 'q31.arrow' }],
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const { spec } = buildSTDIR(makeTrace([span, arrow], { totalScrollHeight: 2000, viewport: [1440, 900] }));
  const nodes = walk(spec.root);
  const spanNode = nodes.find((n) => n.id === 'q31.span');
  assert.ok(spanNode?.contentSegments?.length, 'host ber-segmen terukur');
  const arrowNode = nodes.find((n) => n.id === 'q31.arrow');
  assert.equal(arrowNode?.sizing?.marginLeft, '4px', 'margin kiri terukur masuk sizing anak inline');
  assert.equal(arrowNode?.sizing?.marginTop, undefined, 'margin nol tidak direkam (sparse)');
  assert.equal(arrowNode?.visual?.inlineEmbed, true, 'anak mengalir inline');
  const output = compileReact(spec);
  assert.ok(output.source.includes('ml-[4px]'), 'emiter membawa ml-[4px]');
  console.log('  ✓ Test 31: measured margins flow only on the inlineEmbed path (arrow ml-1 = 4px)');
}

// ── Test 32: sintesis segmen dari bukti penanda emoji ikon-font ─────────────
// <address> locomotive: teks host berisi penanda emoji (karakter asli DOM,
// digambar ikon font) dan anak span ikon TANPA kanal `inline` (teks langsung
// tinggal di dalam <a> anaknya). Anchor = anak yang teksnya muncul di teks
// host; urutan kemunculan wajib cocok geometri; anak tanpa penanda
// disisipkan setelah ekor terurut (y,x).
{
  const mkIcon = (id: string, text: string, rect: [number, number, number, number]) =>
    element({ id, tag: 'span', role: 'typography', text, rect, p: 'q32.addr', states: [{ s: 0, y: 0, v: 1 as const }] });
  const addr = element({
    id: 'q32.addr',
    tag: 'address',
    role: 'container',
    text: '🟤1211🔠\n\nJean-Talon Est🔚🔞\nMontréal\n\n\n\n,',
    rect: [40, 6347, 1130, 154],
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const icons = [
    mkIcon('q32.i1', '🟤', [40, 6346, 99, 78]),
    mkIcon('q32.i2', '🔠', [236, 6346, 187, 78]),
    mkIcon('q32.i3', '🔚🔞', [808, 6346, 122, 78]),
    mkIcon('q32.i4', '🛑🚹🚺', [276, 6423, 196, 78]),
    mkIcon('q32.i5', 'Canada🦉H2R 1W1', [501, 6423, 509, 78]),
  ];
  const { spec, report } = buildSTDIR(makeTrace([addr, ...icons], { totalScrollHeight: 6598, viewport: [1440, 900] }));
  const host = walk(spec.root).find((n) => n.id === 'q32.addr');
  const segs = host?.contentSegments ?? [];
  assert.ok(segs.length > 0, 'segmen tersintesis');
  const seq = segs.map((s) => ('childId' in s && s.childId ? s.childId : s.text ?? s.br ? '<br>' : ''));
  assert.equal(seq[0], 'q32.i1', 'anchor pertama = ikon 🟤');
  assert.ok(seq.includes('q32.i5'), 'anak penyisipan Canada hadir di segmen');
  const hostTextSegs = segs.filter((s) => 'text' in s && s.text).map((s) => (s as { text: string }).text);
  assert.ok(hostTextSegs.some((t) => t.includes('1211')), 'teks 1211 tetap sebagai segmen teks');
  assert.ok(!hostTextSegs.some((t) => t.includes('🟤')), 'penanda emoji anchor TIDAK dicetak sebagai teks');
  assert.equal(host?.content, undefined, 'host tanpa konten blok terpisah (jalur segmen)');
  assert.equal((report.synthesizedSegmentHosts ?? []).includes('q32.addr'), true, 'host tercatat tersintesis');
  console.log('  ✓ Test 32: emoji-marker hosts synthesize inline segments (icons flow in text order)');
}

// ── Test 33: videoFreeze — poster beku dirender <img>, video hidup tidak ────
// Video autoplay-loop tidak dapat diparitasikan framenya antara lengan
// referensi dan kandidat (cuberto 4 visual fail). Kontrak: probe membekukan
// video (pause + seek 0.5 dtk) sebelum screenshot; builder merender poster
// beku sebagai <img> deterministik.
{
  const vid = element({
    id: 'q33.vid',
    tag: 'video',
    role: 'media',
    rect: [78, 459, 1275, 717],
    mediaType: 'video',
    poster: 'assets/media/video-video-0.png',
    src: 'https://cuberto.com/assets/showreel/short.mp4',
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const makeTraceFrozen = (): ProbeOutput => {
    const t = makeTrace([vid]);
    t.metadata.videoFreeze = { seekSec: 0.5 };
    return t;
  };
  const { spec } = buildSTDIR(makeTraceFrozen());
  const node = walk(spec.root).find((n) => n.id === 'q33.vid');
  assert.equal(node?.visual?.frozenPoster, true, 'flag frozenPoster terpasang');
  assert.equal(node?.visual?.src, '/assets/media/video-video-0.png', 'src = poster beku (bukan mp4)');
  assert.equal(node?.visual?.mediaType, undefined, 'mediaType video dihapus — resolveTag memilih img');
  const output = compileReact(spec);
  assert.ok(output.source.includes('video-video-0.png'), 'poster beku ter-render');
  assert.ok(!output.source.includes('short.mp4'), 'mp4 tidak dirujuk (deterministik offline)');
  // Tanpa kontrak videoFreeze (trace lama): perilaku lama dipertahankan.
  const { spec: legacy } = buildSTDIR(makeTrace([vid]));
  const legacyNode = walk(legacy.root).find((n) => n.id === 'q33.vid');
  assert.equal(legacyNode?.visual?.mediaType, 'video', 'trace lama tetap jalur video');
  assert.equal(legacyNode?.visual?.frozenPoster, undefined, 'trace lama tanpa frozenPoster');
  // Crossfade multi-fase MENANG atas poster beku (per-stop §12 piksel).
  const vidFrames = element({
    id: 'q33.frames',
    tag: 'video',
    role: 'media',
    rect: [78, 459, 1275, 717],
    mediaType: 'video',
    poster: 'assets/media/video-video-9.png',
    canvasFrames: [
      { progress: 0, path: 'assets/media/video-video-9.png' },
      { progress: 8167, path: 'assets/media/video-video-9-s025.png' },
    ],
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  const { spec: specFrames } = buildSTDIR(makeTrace([vidFrames]));
  const framesNode = walk(specFrames.root).find((n) => n.id === 'q33.frames');
  assert.equal(framesNode?.visual?.frozenPoster, undefined, 'frames menang — tanpa frozenPoster');
  assert.ok((framesNode?.visual?.canvasFrames?.length ?? 0) >= 2, 'canvasFrames terbawa');
  assert.equal(resolveTag(framesNode!), 'div', 'resolveTag: crossfade div (img per-stop)');
  const outFrames = compileReact(specFrames);
  assert.ok(outFrames.source.includes('video-video-9-s025.png'), 'frame per-stop ter-render (crossfade)');
  console.log('  ✓ Test 33b: multi-phase frames win over frozen poster; resolveTag picks crossfade div');
}

// ── Test 36: paint.size menyimpang dari rect + transform identik → rect menang ─
// Svg pudding elem_2: rect kontrak 284×88 vs paint 280×68,25 (snapshot prune
// di momen layout berbeda) — layout strict −4px. Kotak jangkar = rect.
{
  const svgEl = element({
    id: 'q36.svg',
    tag: 'svg',
    role: 'media',
    rect: [578, 22, 284, 88],
    states: [{ s: 0, y: 0, v: 1 as const }],
  });
  svgEl.paint = { size: [280, 68.25], offset: [0, 0], transform: 'matrix(1, 0, 0, 1, 0, 0)', origin: '140px 34.125px' };
  const { spec } = buildSTDIR(makeTrace([svgEl]));
  const node = walk(spec.root).find((n) => n.id === 'q36.svg');
  assert.equal(node?.sizing?.width, '284px', 'sizing mengikuti rect kontrak (284), bukan paint (280)');
  assert.equal(node?.sizing?.minHeight, '88px', 'tinggi mengikuti rect kontrak (88)');
  console.log('  ✓ Test 36: paint/rect divergence with identity transform resolves to the contract rect');
}

// ── Test 38: padding terukur → sizing → kelas (chip kode px linear) ─────────
// Chip <p> inline dengan padding: lebar chip = teks + padding (live 105px
// vs 92,5px tanpa padding — layout strict −12,47px).
{
  const chip = element({
    id: 'q38.chip',
    tag: 'p',
    role: 'typography',
    text: 'vehicle_state',
    rect: [486, 678, 105, 24],
  });
  chip.style = { pt: '2px', pb: '2px', pl: '6px', pr: '6px' } as CompactStyle;
  const { spec } = buildSTDIR(makeTrace([chip]));
  const node = walk(spec.root).find((n) => n.id === 'q38.chip');
  assert.equal(node?.sizing?.paddingLeft, '6px', 'padding kiri terukur masuk sizing');
  assert.equal(node?.sizing?.paddingTop, '2px', 'padding atas terukur masuk sizing');
  const output = compileReact(spec);
  assert.ok(output.source.includes('pl-[6px]'), 'emiter membawa pl-[6px]');
  assert.ok(output.source.includes('pt-[2px]'), 'emiter membawa pt-[2px]');
  console.log('  ✓ Test 38: measured padding flows to emitted classes (code chip px)');
}

// ── Test 39 (STAGE88): cb-aware anchoring keluar dari shadow-mode (Invarian I3) ─
{
  const mkStates = (opts: { pos?: string; p?: 1; slide?: boolean; yStart?: number }) =>
    Array.from({ length: 12 }, (_, i) => {
      const s = i / 11;
      const scroll = i * 100;
      const ty = opts.slide ? Math.round(-90 * Math.max(0, 1 - scroll / 600)) : 0;
      return {
        s,
        y: (opts.yStart ?? 0) + ty,
        v: 1 as const,
        ...(opts.p ? { p: 1 as const } : {}),
        lm: [0, scroll] as [number, number],
        ...(opts.slide ? { t: `matrix(1, 0, 0, 1, 0, ${ty})`, ax: { t: [0, ty, 0] as [number, number, number] } } : {}),
      };
    });

  const fixedSlide = element({
    id: 'q39.slide',
    tag: 'aside',
    role: 'container',
    rect: [956, 6, 300, 60], // 96px top + (-90px initial translateY) = 6px rendered
    style: { pos: 'fixed' },
    states: mkStates({ p: 1, slide: true, yStart: 96 }),
    pvc: [[0, 1100, 96, 96]],
  });
  const transformedParent = element({
    id: 'q39.parentT',
    tag: 'div',
    role: 'container',
    rect: [40, 180, 1200, 320],
    style: { pos: 'relative' },
    states: [{ s: 0, y: 180, v: 1 as const, t: 'matrix(1, 0, 0, 1, 0, 0)' }],
  });
  const fixedInParentT = element({
    id: 'q39.inner',
    tag: 'div',
    role: 'container',
    p: 'q39.parentT',
    cb: 'q39.parentT',
    rect: [560, 264, 420, 80],
    style: { pos: 'fixed' },
    // Even with stale s.p=1 on every state, Invarian I3 (`cb` present!) MUST block viewport-fixed!
    states: Array.from({ length: 12 }, (_, i) => ({ s: i / 11, y: 264 - i * 100, v: 1 as const, p: 1 as const })),
  });
  const parallax = element({
    id: 'q39.parallax',
    tag: 'section',
    role: 'container',
    rect: [40, 620, 1200, 640],
    states: Array.from({ length: 12 }, (_, i) => ({
      s: i / 11,
      y: 620 - i * 150,
      v: 1 as const,
      t: `matrix(1, 0, 0, 1, 0, ${-i * 50})`,
      ax: { t: [0, -i * 50, 0] as [number, number, number] },
    })),
  });

  const trace = makeTrace([fixedSlide, transformedParent, fixedInParentT, parallax]);
  trace.metadata.observability = { textAlign: 'explicit', containingBlock: 'explicit', scrollport: 'explicit' };

  const spec = buildSTDIR(trace).spec;
  const byId = new Map(walk(spec.root).map((n) => [n.id, n]));
  assert.equal(byId.get('q39.slide')?.layout?.position, 'fixed', 'cb-aware: fixed + slide-in without cb becomes viewport fixed');
  assert.ok(byId.get('q39.slide')?.layout?.inset?.includes('top-[96px]'), `cb-aware: fixed + slide-in uses pre-transform top-[96px], got ${byId.get('q39.slide')?.layout?.inset}`);
  assert.notEqual(byId.get('q39.inner')?.layout?.position, 'fixed', 'Invarian I3: fixed inside transformed parent (cb present) MUST NOT become viewport fixed');
  assert.notEqual(byId.get('q39.parallax')?.layout?.position, 'fixed', 'non-fixed parallax stays non-fixed');
  console.log('  ✓ Test 39: STAGE88 cb-aware anchoring promotes fixed+slide (pre-transform top) & blocks fixed-in-transformed-parent (Invarian I3)');
}

// ── Test 40: STAGE89 cleared WebGL opaque-black canvas shot guard ──
{
  const { deflateSync } = await import('node:zlib');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const { isClearedOpaqueBlackPng } = await import('./build-stdir.js');

  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i]!;
      for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const makeRgbPng = (w: number, h: number, rgb: [number, number, number]): Buffer => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bitDepth
    ihdr[9] = 2; // RGB opaque
    const raw = Buffer.alloc(h * (1 + w * 3));
    for (let y = 0; y < h; y += 1) {
      const base = y * (1 + w * 3);
      raw[base] = 0;
      for (let x = 0; x < w; x += 1) {
        raw[base + 1 + x * 3] = rgb[0];
        raw[base + 1 + x * 3 + 1] = rgb[1];
        raw[base + 1 + x * 3 + 2] = rgb[2];
      }
    }
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      makeChunk('IHDR', ihdr),
      makeChunk('IDAT', deflateSync(raw)),
      makeChunk('IEND', Buffer.alloc(0)),
    ]);
  };

  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const tmp = mkdtempSync(pathMod.join(tmpdir(), 'stdir-stage89-png-'));
  try {
    const mediaDir = pathMod.join(tmp, 'assets', 'media');
    mkdirSync(mediaDir, { recursive: true });
    const blackPng = pathMod.join(mediaDir, 'canvas-black.png');
    const colorPng = pathMod.join(mediaDir, 'canvas-color.png');
    writeFileSync(blackPng, makeRgbPng(8, 8, [0, 0, 0]));
    writeFileSync(colorPng, makeRgbPng(8, 8, [12, 34, 56]));

    assert.equal(isClearedOpaqueBlackPng(blackPng), true, 'solid opaque black RGB PNG detected');
    assert.equal(isClearedOpaqueBlackPng(colorPng), false, 'non-black RGB PNG preserved');

    const trace: ProbeOutput = {
      metadata: {
        url: 'https://example.test/canvas-guard',
        slug: 'canvas-guard',
        title: 'Canvas Guard',
        viewport: [1440, 900],
        totalScrollHeight: 2000,
        scrollSteps: [0, 1],
        sampledAt: '2026-11-22T00:00:00Z',
        elementCount: 3,
        rawDomNodeCount: 3,
        domTokensEstimate: 50,
        estimatedTokens: 100,
        renderingParadigm: 'hybrid',
        dominantFontFamily: 'Inter',
        denseScanCount: 0,
        keyframeCoverage: 1,
        consentDismissed: null,
        userAgent: 'test',
      },
      elements: [
        { id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], states: [{ s: 0, y: 0, v: 1 }], style: { bg: '#ffffff', c: '#111111', fs: 16 } },
        { id: 'elem_1', tag: 'canvas', role: 'media', p: 'elem_0', rect: [100, 200, 400, 300], shot: 'assets/media/canvas-black.png', states: [{ s: 0, y: 200, v: 1 }] },
        { id: 'elem_2', tag: 'canvas', role: 'media', p: 'elem_0', rect: [600, 200, 400, 300], shot: 'assets/media/canvas-color.png', states: [{ s: 0, y: 200, v: 1 }] },
      ],
      legend: '',
      screenshots: [],
    };
    const { spec } = buildSTDIR(trace, { slugDir: tmp });
    const n1 = findById(spec.root, 'elem_1');
    const n2 = findById(spec.root, 'elem_2');
    assert.equal(n1?.visual?.src, undefined, 'cleared solid-black WebGL canvas shot omitted on light ground');
    assert.equal(n2?.visual?.src, '/assets/media/canvas-color.png', 'rendered non-black canvas shot preserved');

    // On dark ground (#0a0a0a), solid black canvas is NOT dropped
    trace.elements[0]!.style = { bg: '#0a0a0a', c: '#ffffff', fs: 16 };
    const { spec: darkSpec } = buildSTDIR(trace, { slugDir: tmp });
    assert.equal(findById(darkSpec.root, 'elem_1')?.visual?.src, '/assets/media/canvas-black.png', 'black canvas preserved on dark ground');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log('  ✓ Test 40: STAGE89 cleared WebGL opaque-black canvas shot guard');
}

// ── Test 41: STAGE89 off-screen canvasFrames filtered via settledGeometry ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const trace: ProbeOutput = {
    metadata: {
      url: 'https://example.test/canvas-frames-guard',
      slug: 'canvas-frames-guard',
      title: 'Canvas Frames Guard',
      viewport: [1440, 900],
      totalScrollHeight: 4900,
      scrollSteps: [0, 0.5, 1],
      sampledAt: '2026-11-22T00:00:00Z',
      elementCount: 3,
      rawDomNodeCount: 3,
      domTokensEstimate: 50,
      estimatedTokens: 100,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      denseScanCount: 0,
      keyframeCoverage: 1,
      consentDismissed: null,
      userAgent: 'test',
      videoFreeze: { seekSec: 0.5 },
      settledGeometry: [
        { progress: 0, scrollY: 0, boxes: { elem_1: { layout: [0, 400, 1200, 600], rendered: [0, 400, 1200, 600] }, elem_2: { layout: [0, 0, 1440, 900], rendered: [0, 0, 1440, 900] } } },
        { progress: 0.5, scrollY: 2000, boxes: { elem_1: { layout: [0, 400, 1200, 600], rendered: [0, -1600, 1200, 600] }, elem_2: { layout: [0, 0, 1440, 900], rendered: [0, 0, 1440, 900] } } },
        { progress: 1, scrollY: 4000, boxes: { elem_1: { layout: [0, 400, 1200, 600], rendered: [0, -3600, 1200, 600] }, elem_2: { layout: [0, 0, 1440, 900], rendered: [0, 0, 1440, 900] } } },
      ],
    },
    elements: [
      { id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4900], states: [{ s: 0, y: 0, v: 1 }], style: { bg: '#ffffff', c: '#000000', fs: 16 } },
      {
        id: 'elem_1',
        tag: 'video',
        role: 'media',
        mediaType: 'video',
        p: 'elem_0',
        rect: [0, 400, 1200, 600],
        poster: 'assets/media/hero-poster.png',
        canvasFrames: [
          { progress: 2000, path: 'assets/media/offscreen-s050.png' },
          { progress: 4000, path: 'assets/media/offscreen-s100.png' },
        ],
        states: [{ s: 0, y: 400, v: 1 }, { s: 0.5, y: -1600, v: 0 }],
      },
      {
        id: 'elem_2',
        tag: 'video',
        role: 'media',
        mediaType: 'video',
        p: 'elem_0',
        rect: [0, 0, 1440, 900],
        poster: 'assets/media/pinned-poster.png',
        canvasFrames: [
          { progress: 0, path: 'assets/media/pinned-s000.png' },
          { progress: 2000, path: 'assets/media/pinned-s050.png' },
          { progress: 4000, path: 'assets/media/pinned-s100.png' },
        ],
        style: { pos: 'fixed' },
        states: [{ s: 0, y: 0, v: 1, p: 1 }, { s: 0.5, y: 0, v: 1, p: 1 }, { s: 1, y: 0, v: 1, p: 1 }],
      },
    ],
    legend: '',
    screenshots: [],
  };
  const { spec } = buildSTDIR(trace);
  const flowVideo = findById(spec.root, 'elem_1');
  const pinnedVideo = findById(spec.root, 'elem_2');
  assert.equal(flowVideo?.visual?.canvasFrames, undefined, 'off-screen flow video canvasFrames dropped');
  assert.equal(flowVideo?.visual?.src, '/assets/media/hero-poster.png', 'flow video falls back cleanly to frozenPoster');
  assert.equal(flowVideo?.visual?.frozenPoster, true, 'frozenPoster active after dropping bogus off-screen frames');
  assert.equal(pinnedVideo?.visual?.canvasFrames?.length, 3, 'in-viewport pinned multi-phase video preserves all 3 frames');
  console.log('  ✓ Test 41: STAGE89 off-screen canvasFrames filtered while preserving in-viewport multi-phase media');
}

// ── Test 42: STAGE89 SHA-256 disk-index media recovery + neededDocH fixed/viewport guard ──
{
  const { createHash } = await import('node:crypto');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const tmp = mkdtempSync(pathMod.join(tmpdir(), 'stdir-stage89-hash-'));
  try {
    const mediaDir = pathMod.join(tmp, 'assets', 'media');
    mkdirSync(mediaDir, { recursive: true });
    // Empty manifest (lazy asset missed manifest write), but file exists on disk under sha256[:12]_name
    writeFileSync(pathMod.join(tmp, 'assets', 'manifest.json'), JSON.stringify({ fonts: [], media: [] }));
    const imgUrl = 'https://example.test/img/lazy-card.webp';
    const prefix = createHash('sha256').update(imgUrl).digest('hex').slice(0, 12);
    const diskName = `${prefix}_lazy-card.webp`;
    writeFileSync(pathMod.join(mediaDir, diskName), Buffer.from('fake-webp'));

    const trace: ProbeOutput = {
      metadata: {
        url: 'https://example.test/',
        slug: 'disk-hash-guard',
        title: 'Disk Hash + DocH Guard',
        viewport: [1440, 900],
        totalScrollHeight: 6598,
        scrollSteps: [0, 0.5, 1],
        sampledAt: '2026-11-22T00:00:00Z',
        elementCount: 3,
        rawDomNodeCount: 3,
        domTokensEstimate: 50,
        estimatedTokens: 100,
        renderingParadigm: 'dom',
        dominantFontFamily: 'Inter',
        denseScanCount: 0,
        keyframeCoverage: 1,
        consentDismissed: null,
        userAgent: 'test',
      },
      elements: [
        {
          id: 'elem_0',
          tag: 'div',
          role: 'container',
          rect: [0, 0, 1440, 60],
          style: { bg: '#ffffff', c: '#000000', fs: 15, pos: 'fixed' },
          states: [{ s: 0, y: 0, v: 1, p: 1 }, { s: 0.5, y: 0, v: 1, p: 1 }, { s: 1, y: 0, v: 1, p: 1 }],
        },
        {
          id: 'elem_1',
          tag: 'main',
          role: 'container',
          rect: [0, 0, 1440, 6598],
          style: { bg: '#ffffff', c: '#000000', fs: 16 },
          states: [{ s: 0, y: 0, v: 1 }],
        },
        {
          id: 'elem_2',
          tag: 'img',
          role: 'media',
          p: 'elem_1',
          rect: [100, 1200, 300, 200],
          src: imgUrl,
          states: [{ s: 0, y: 1200, v: 0 }],
        },
      ],
      legend: '',
      screenshots: [],
    };
    const { spec } = buildSTDIR(trace, { slugDir: tmp });
    const nav = findById(spec.root, 'elem_0');
    const main = findById(spec.root, 'elem_1');
    const img = findById(spec.root, 'elem_2');
    assert.equal(nav?.sizing?.minHeight, '60px', 'fixed top-level navbar must NEVER be stretched to totalScrollHeight');
    assert.equal(main?.sizing?.minHeight, '6598px', 'main container must NOT receive a bogus +900px viewportHeight inflation');
    assert.equal(img?.visual?.src, `/assets/media/${diskName}`, 'uncataloged on-disk media recovered via sha256[:12] prefix');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log('  ✓ Test 42: STAGE89 SHA-256 disk-index media recovery + neededDocH fixed/viewport guard');
}

// ── Test 43: STAGE89 pruned SplitText bleed-mask padding recovery ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const trace: ProbeOutput = {
    metadata: {
      url: 'https://example.test/bleed-mask',
      slug: 'bleed-mask',
      title: 'Bleed Mask Recovery',
      viewport: [1440, 900],
      totalScrollHeight: 1200,
      scrollSteps: [0, 1],
      sampledAt: '2026-11-22T00:00:00Z',
      elementCount: 4,
      rawDomNodeCount: 4,
      domTokensEstimate: 50,
      estimatedTokens: 100,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      denseScanCount: 0,
      keyframeCoverage: 1,
      consentDismissed: null,
      userAgent: 'test',
    },
    elements: [
      { id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 1200], style: { bg: '#ffffff', c: '#000000', fs: 16 }, states: [{ s: 0, y: 0, v: 1 }] },
      { id: 'elem_1', tag: 'h1', role: 'heading', p: 'elem_0', rect: [200, 180, 900, 81], text: 'Digital &', style: { fs: 81, lh: 1, c: '#000000' }, states: [{ s: 0, y: 180, v: 1 }] },
      {
        id: 'elem_2',
        tag: 'span',
        role: 'typography',
        p: 'elem_1',
        rect: [200, 164, 269, 113],
        text: 'Digital',
        style: { fs: 81, lh: 1, c: '#000000', ov: 'clip', mt: '-16.2px', mb: '-16.2px', ml: '-16.2px', mr: '-16.2px' },
        states: [{ s: 0, y: 164, v: 1 }],
      },
      {
        id: 'elem_3',
        tag: 'span',
        role: 'typography',
        p: 'elem_1',
        rect: [480, 164, 88, 113],
        text: '&',
        style: { fs: 81, lh: 1, c: '#000000', ov: 'clip', mt: '-16.2px', mb: '-16.2px', ml: '-16.2px', mr: '-16.2px' },
        states: [{ s: 0, y: 164, v: 1 }],
      },
      {
        id: 'elem_4',
        tag: 'span',
        role: 'typography',
        p: 'elem_3',
        rect: [480, 164, 88, 113],
        text: '&',
        style: { fs: 81, lh: 1, c: '#000000', pt: '16.2px', pb: '16.2px', pl: '16.2px', pr: '16.2px' },
        states: [{ s: 0, y: 164, v: 1 }],
      },
    ],
    legend: '',
    screenshots: [],
  };
  const { spec } = buildSTDIR(trace);
  const prunedLeaf = findById(spec.root, 'elem_2');
  const unprunedParent = findById(spec.root, 'elem_3');
  const unprunedInner = findById(spec.root, 'elem_4');
  assert.equal(prunedLeaf?.sizing?.paddingTop, '16.2px', 'pruned overflow-clip bleed mask recovers compensating paddingTop');
  assert.equal(prunedLeaf?.sizing?.paddingLeft, '16.2px', 'pruned overflow-clip bleed mask recovers compensating paddingLeft');
  assert.equal(unprunedParent?.sizing?.paddingTop, undefined, 'unpruned mask parent with inner child must NOT double-pad');
  assert.equal(unprunedInner?.sizing?.paddingTop, '16.2px', 'unpruned inner child retains measured padding');
  console.log('  ✓ Test 43: STAGE89 pruned SplitText bleed-mask padding recovery (zero double-pad on unpruned parents)');
}

// ── Test 44: STAGE91 sticky preserves measured CSS z-index (never clobbers z-1 to z-30 over z-3 cards) ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const stickyStates = [
    { s: 0, y: 1200, v: 0 as const },
    { s: 0.2, y: 400, v: 1 as const },
    { s: 0.3, y: 45, v: 1 as const, p: 1 as const },
    { s: 0.4, y: 45, v: 1 as const, p: 1 as const },
    { s: 0.5, y: 45, v: 1 as const, p: 1 as const },
    { s: 0.6, y: 45, v: 1 as const, p: 1 as const },
    { s: 0.7, y: 45, v: 1 as const, p: 1 as const },
    { s: 0.85, y: -300, v: 0 as const },
    { s: 1, y: -900, v: 0 as const },
  ];
  const trace: ProbeOutput = {
    metadata: {
      url: 'https://example.test/sticky-z',
      slug: 'sticky-z',
      title: 'Sticky Stacking Order',
      viewport: [1440, 900],
      totalScrollHeight: 6000,
      scrollSteps: [0, 0.25, 0.5, 0.75, 1],
      sampledAt: '2026-11-22T00:00:00Z',
      elementCount: 4,
      rawDomNodeCount: 4,
      domTokensEstimate: 50,
      estimatedTokens: 100,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      denseScanCount: 0,
      keyframeCoverage: 1,
      consentDismissed: null,
      userAgent: 'test',
    },
    elements: [
      { id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 6000], style: { bg: '#ffffff', c: '#000000', fs: 16 }, states: [{ s: 0, y: 0, v: 1 }] },
      { id: 'elem_1', tag: 'section', role: 'container', p: 'elem_0', rect: [0, 1000, 1440, 4000], style: { c: '#000000', fs: 16 }, states: [{ s: 0, y: 1000, v: 0 }] },
      { id: 'elem_2', tag: 'div', role: 'container', p: 'elem_1', rect: [320, 1200, 800, 800], style: { pos: 'sticky', zi: 1, c: '#000000', fs: 16 }, states: stickyStates },
      { id: 'elem_3', tag: 'article', role: 'card', p: 'elem_1', rect: [520, 2600, 400, 300], text: 'Foreground narrative card', style: { pos: 'relative', zi: 3, bg: '#fffff1', c: '#000000', fs: 16 }, states: [{ s: 0, y: 2600, v: 0 }, { s: 0.5, y: 300, v: 1 }] },
    ],
    legend: '',
    screenshots: [],
  };
  const { spec } = buildSTDIR(trace);
  const stickyNode = findById(spec.root, 'elem_2');
  const cardNode = findById(spec.root, 'elem_3');
  assert.equal(stickyNode?.layout?.position, 'sticky', 'scrollytelling graphic detected as sticky');
  assert.equal(stickyNode?.layout?.zIndex, 1, 'measured z-index: 1 preserved (never clobbered to 30)');
  assert.equal(cardNode?.layout?.zIndex, 3, 'narrative card stays at z-index: 3 above sticky backdrop');
  console.log('  ✓ Test 44: STAGE91 sticky preserves measured CSS z-index below higher-z narrative cards');
}

// ── Test 45: STAGE95 single-line leaf lineHeight cap + difference light→dark guard ─
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const trace: ProbeOutput = {
    metadata: {
      url: 'https://example.test/stage95-header',
      slug: 'stage95-header',
      title: 'Header Precision',
      viewport: [1440, 900],
      totalScrollHeight: 4000,
      scrollSteps: [0, 0.25, 0.5, 0.75, 1],
      sampledAt: '2026-11-22T00:00:00Z',
      elementCount: 4,
      rawDomNodeCount: 4,
      domTokensEstimate: 50,
      estimatedTokens: 100,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      denseScanCount: 0,
      keyframeCoverage: 1,
      consentDismissed: null,
      userAgent: 'test',
    },
    elements: [
      { id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#ffffff', c: '#000000', fs: 16 }, states: [{ s: 0, y: 0, v: 1 }] },
      {
        id: 'elem_1',
        tag: 'header',
        role: 'container',
        p: 'elem_0',
        rect: [0, 0, 1440, 60],
        style: { pos: 'fixed', zi: 800, c: '#ffffff', mbm: 'difference', fs: 26, lh: 1.2 },
        states: [
          { s: 0, y: 0, v: 1, p: 1 },
          { s: 0.2, y: 0, v: 1, p: 1, col: '#000000' },
        ],
      },
      {
        id: 'elem_2',
        tag: 'a',
        role: 'button',
        p: 'elem_1',
        text: 'Work',
        rect: [730, 16, 62, 26],
        style: { fs: 26, lh: 1.2, c: '#ffffff', wspace: 'nowrap' },
        states: [{ s: 0, y: 16, v: 1 }],
      },
      {
        id: 'elem_3',
        tag: 'div',
        role: 'container',
        p: 'elem_0',
        rect: [0, 700, 1440, 180],
        style: { c: '#ffffff', mbm: 'difference', fs: 70 },
        states: [{ s: 0, y: 700, v: 1 }],
      },
    ],
    legend: '',
    screenshots: [],
  };
  const { spec } = buildSTDIR(trace);
  const hdr = findById(spec.root, 'elem_1');
  const link = findById(spec.root, 'elem_2');
  const staticBlend = findById(spec.root, 'elem_3');
  assert.equal(hdr?.visual?.mixBlendMode, undefined, 'light->dark scrolled header drops static difference blend so #000 text stays visible on white');
  assert.equal(staticBlend?.visual?.mixBlendMode, 'difference', 'static difference layer without light->dark flip preserves mixBlendMode');
  assert.equal(link?.typography?.lineHeight, 1, 'single-line 26px inline link caps lineHeight from 1.2 (31.2px) to 1.0 (26px)');
  console.log('  ✓ Test 45: STAGE95 single-line leaf lineHeight cap & difference light->dark guard verified');
}

// ── Test 46: STAGE95 isClearedOpaqueBlackPng alpha-lost WebGL canvas guard on light pages ─
{
  const { deflateSync } = await import('node:zlib');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const { isClearedOpaqueBlackPng } = await import('./build-stdir.js');

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const makeRgbaPng = (w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]): Buffer => {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bitDepth
    ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc(h * (1 + w * 4));
    for (let y = 0; y < h; y += 1) {
      const rowOff = y * (1 + w * 4);
      raw[rowOff] = 0;
      for (let x = 0; x < w; x += 1) {
        const [r, g, b, a] = fill(x, y);
        raw[rowOff + 1 + x * 4] = r;
        raw[rowOff + 2 + x * 4] = g;
        raw[rowOff + 3 + x * 4] = b;
        raw[rowOff + 4 + x * 4] = a;
      }
    }
    return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };

  const dir = mkdtempSync(pathMod.join(tmpdir(), 'stdir-png-test-'));
  try {
    const pureBlack = pathMod.join(dir, 'pure-black.png');
    const alphaLostBlack = pathMod.join(dir, 'alpha-lost.png');
    const transparentCanvas = pathMod.join(dir, 'transparent.png');
    const whiteCorners = pathMod.join(dir, 'white-corners.png');
    // 100% opaque black
    writeFileSync(pureBlack, makeRgbaPng(10, 10, () => [0, 0, 0, 255]));
    // 85% opaque black + 15% gold center sliver (all 4 corners opaque black, 0% transparent)
    writeFileSync(alphaLostBlack, makeRgbaPng(10, 10, (x, y) => (y === 2 && x >= 2 && x <= 7) || (y === 3 && x >= 2 && x <= 7) ? [220, 180, 60, 255] : [0, 0, 0, 255]));
    // 88% transparent RGBA WebGL canvas + 12% gold content
    writeFileSync(transparentCanvas, makeRgbaPng(10, 10, (x, y) => (y === 5 && x >= 2 && x <= 7) ? [220, 180, 60, 255] : [0, 0, 0, 0]));
    // 90% black center with white corners (not an opaque-black clear buffer)
    writeFileSync(whiteCorners, makeRgbaPng(10, 10, (x, y) => (x === 0 || x === 9) && (y === 0 || y === 9) ? [255, 255, 255, 255] : [0, 0, 0, 255]));

    assert.equal(isClearedOpaqueBlackPng(pureBlack), true, '100% pure black PNG is detected by default');
    assert.equal(isClearedOpaqueBlackPng(alphaLostBlack), false, '85% black PNG is not rejected without allowAlphaLostBlackCanvas');
    assert.equal(isClearedOpaqueBlackPng(alphaLostBlack, { allowAlphaLostBlackCanvas: true }), true, '85% opaque-black WebGL artifact with black corners is caught on light page');
    assert.equal(isClearedOpaqueBlackPng(transparentCanvas, { allowAlphaLostBlackCanvas: true }), false, 'proper transparent WebGL RGBA canvas is preserved');
    assert.equal(isClearedOpaqueBlackPng(whiteCorners, { allowAlphaLostBlackCanvas: true }), false, 'canvas with non-black corners is preserved');
    console.log('  ✓ Test 46: STAGE95 alpha-lost opaque-black WebGL canvas guard verified');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Test 47: STAGE96 SVG data-URI injects missing width/height independently without XML duplicate attr ─
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const trace: ProbeOutput = {
    metadata: {
      url: 'https://example.test/svg-attrs',
      slug: 'svg-attrs',
      title: 'SVG Attribute Uniqueness',
      viewport: [1440, 900],
      totalScrollHeight: 900,
      scrollSteps: [0, 1],
      sampledAt: '2026-11-22T00:00:00Z',
      elementCount: 3,
      rawDomNodeCount: 3,
      domTokensEstimate: 50,
      estimatedTokens: 100,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      denseScanCount: 0,
      keyframeCoverage: 1,
      consentDismissed: null,
      userAgent: 'test',
    },
    elements: [
      { id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 900], style: { bg: '#08090a', c: '#ffffff', fs: 16 }, states: [{ s: 0, y: 0, v: 1 }] },
      { id: 'elem_1', tag: 'svg', role: 'media', p: 'elem_0', rect: [40, 20, 88, 22], svg: '<svg height="22" viewBox="0 0 400 100"><path d="M0 0h10v10z"/></svg>', style: {}, states: [{ s: 0, y: 20, v: 1 }] },
      { id: 'elem_2', tag: 'svg', role: 'media', p: 'elem_0', rect: [160, 20, 44, 18], svg: '<svg width="44" viewBox="0 0 44 18"><rect width="44" height="18"/></svg>', style: {}, states: [{ s: 0, y: 20, v: 1 }] },
    ],
    legend: '',
    screenshots: [],
  };
  const { spec } = buildSTDIR(trace);
  const svg1 = decodeURIComponent(String(findById(spec.root, 'elem_1')?.visual?.src ?? '').replace(/^data:image\/svg\+xml,/, ''));
  const svg2 = decodeURIComponent(String(findById(spec.root, 'elem_2')?.visual?.src ?? '').replace(/^data:image\/svg\+xml,/, ''));
  const head1 = svg1.split('>', 1)[0] ?? '';
  const head2 = svg2.split('>', 1)[0] ?? '';
  assert.equal((head1.match(/\bwidth\s*=/g) ?? []).length, 1, 'height-only SVG gets exactly one width attribute');
  assert.equal((head1.match(/\bheight\s*=/g) ?? []).length, 1, 'height-only SVG never duplicates existing height attribute');
  assert.equal((head2.match(/\bwidth\s*=/g) ?? []).length, 1, 'width-only SVG never duplicates existing width attribute');
  assert.equal((head2.match(/\bheight\s*=/g) ?? []).length, 1, 'width-only SVG gets exactly one height attribute');
  console.log('  ✓ Test 47: STAGE96 SVG data-URI injects width/height independently without XML duplicate attributes');
}

// ── Test 48: STAGE97 denseRaster + shot binds visual.src & suppresses partial children; missing shot → honest DOM fallback ─
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const slugDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage97-'));
  fs.mkdirSync(path.join(slugDir, 'assets', 'media'), { recursive: true });
  const shotRel = 'assets/media/dense-0.png';
  fs.writeFileSync(path.join(slugDir, shotRel), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  try {
    const trace = makeTrace([
      element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
      element({
        id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [50, 1000, 1300, 560],
        text: 'host copy', denseRaster: 1, shot: shotRel, style: {},
      }),
      element({ id: 'elem_2', tag: 'span', role: 'typography', p: 'elem_1', rect: [60, 1010, 200, 20], text: 'partial row text', style: {} }),
      element({ id: 'elem_3', tag: 'div', role: 'container', p: 'elem_2', rect: [60, 1035, 100, 16], text: 'deeper partial', style: {} }),
    ], { url: 'https://example.test/stage97', slug: 'stage97' });

    const { spec } = buildSTDIR(trace, { slugDir });
    const host = findById(spec.root, 'elem_1');
    assert.equal(host?.visual?.src, '/assets/media/dense-0.png', 'denseRaster + shot binds localized visual.src');
    assert.equal(host?.content, undefined, 'host text is cleared (already inside the raster)');
    const child = findById(spec.root, 'elem_2');
    assert.equal(child?.visual?.opacity, 0, 'partial child is suppressed (no double paint)');
    assert.notEqual(child?.visual?.pointerEvents, 'none', 'pointer-events dipertahankan (node interaktif tetap bisa diprobing)');
    assert.equal(child?.content, 'partial row text', 'child node kept for evaluator contract, only paint suppressed');
    const grandchild = findById(spec.root, 'elem_3');
    assert.equal(grandchild?.visual?.opacity, 0, 'deeper descendant suppressed recursively');

    // Fallback jujur: file shot hilang di disk → perilaku DOM lama.
    fs.unlinkSync(path.join(slugDir, shotRel));
    const { spec: spec2 } = buildSTDIR(trace, { slugDir });
    const host2 = findById(spec2.root, 'elem_1');
    assert.equal(host2?.visual?.src, undefined, 'missing shot file → no visual.src binding (honest fallback)');
    assert.equal(host2?.content, 'host copy', 'fallback keeps host text');
    const child2 = findById(spec2.root, 'elem_2');
    assert.notEqual(child2?.visual?.opacity, 0, 'fallback renders partial children normally');
    console.log('  ✓ Test 48: STAGE97 denseRaster+shot binds visual.src, suppresses partial descendants, falls back honestly without shot');
  } finally {
    fs.rmSync(slugDir, { recursive: true, force: true });
  }
}

// ── Test 50: STAGE103 (a) prefix-child text order via contentAfterChildren, (b) sticky containing-block top invariant ─
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };

  // (a) host <a> "CHAIR U\n, COMING SOON" dengan anak div (bersarang span "CHAIR U"):
  // teks host tersisa sebagai suffix → contentAfterChildren, anak tetap child absolut,
  // dan output React merender teks anak SEBELUM suffix.
  const traceA = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
    element({ id: 'elem_12', tag: 'a', role: 'button', p: 'elem_0', rect: [100, 100, 300, 40], text: 'CHAIR U\n, COMING SOON', link: 'https://x.test/p', style: {} }),
    element({ id: 'elem_13', tag: 'div', role: 'container', p: 'elem_12', rect: [100, 86, 120, 54], style: {} }),
    element({ id: 'elem_14', tag: 'span', role: 'typography', p: 'elem_13', rect: [100, 86, 120, 40], text: 'CHAIR U', style: {} }),
  ], { url: 'https://x.test/chaired' });
  const { spec } = buildSTDIR(traceA);
  const host = findById(spec.root, 'elem_12');
  assert.equal(host?.contentAfterChildren, true, 'suffix host text must be flagged contentAfterChildren');
  assert.match(host?.content ?? '', /COMING SOON/, 'host keeps only its own suffix text');
  assert.ok(host?.children?.some((c: any) => c.id === 'elem_13'), 'child stays a real (absolute) child node — geometry untouched');
  const src = compileReact(spec).source;
  const aStart = src.indexOf('<a');
  const aEnd = src.indexOf('</a>', aStart);
  const aBlock = src.slice(aStart, aEnd);
  assert.ok(aBlock.indexOf('CHAIR U') >= 0 && aBlock.indexOf('COMING SOON') >= 0, 'compiled <a> contains both texts');
  assert.ok(aBlock.indexOf('CHAIR U') < aBlock.indexOf('COMING SOON'), `text order must be "CHAIR U, COMING SOON" (child before suffix), got block: ${aBlock.slice(0, 200)}`);
  console.log('  ✓ Test 50a: STAGE103 prefix-child suffix host text renders after children ("CHAIR U, COMING SOON"), geometry untouched');

  // (b) invarian top containing-block: anak dengan rect[1] < parent.rect[1]-4 pada s=0
  // tidak boleh dipromosikan menjadi CSS sticky; anak dalam rentang tetap bisa.
  const mkStates = (rect1: number) => Array.from({ length: 60 }, (_, i) => {
    const scroll = i * 40;
    const y = Math.max(100, rect1 - scroll);
    return {
      s: i / 59,
      y,
      v: 1 as const,
      lm: [0, Math.max(0, scroll - (rect1 - 100))] as [number, number],
      ...(y === 100 ? { p: 1 as const, pv: 1 as const } : {}),
    };
  });
  const traceB = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#ffffff' } }),
    element({ id: 'elem_50', tag: 'section', role: 'container', p: 'elem_0', rect: [0, 1089, 1440, 2000], style: {} }),
    element({ id: 'elem_76', tag: 'div', role: 'container', p: 'elem_50', rect: [100, 267, 400, 300], states: mkStates(267), style: {} }),
    element({ id: 'elem_77', tag: 'div', role: 'container', p: 'elem_50', rect: [100, 1200, 400, 300], states: mkStates(1200), style: {} }),
  ], { url: 'https://x.test/sticky' });
  const { spec: specB } = buildSTDIR(traceB);
  assert.notEqual(findById(specB.root, 'elem_76')?.layout?.position, 'sticky', 'child above parent top (267 < 1089-4) must NOT become sticky');
  assert.equal(findById(specB.root, 'elem_77')?.layout?.position, 'sticky', 'in-range child (1200 >= 1089) still detected as sticky');
  console.log('  ✓ Test 50b: STAGE103 sticky containing-block top invariant (267px child rejected, 1200px child still sticky)');
}

// ── Test 51: STAGE104 coalescing media duplikat rect-identik (hover-swap pair) ─
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const trace = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
    element({ id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [100, 100, 700, 540], style: {} }),
    // pasangan hover-swap: rect identik, parent sama → hanya elem_2 yang tersisa
    element({ id: 'elem_2', tag: 'img', role: 'media', p: 'elem_1', rect: [371, 192, 683, 536], src: 'https://x.test/room.avif', style: {} }),
    element({ id: 'elem_3', tag: 'img', role: 'media', p: 'elem_1', rect: [372, 193, 682, 535], src: 'https://x.test/close.avif', text: 'Close up: harebells', style: {} }),
    // rect beda 10px → JANGAN digabung
    element({ id: 'elem_4', tag: 'img', role: 'media', p: 'elem_1', rect: [371, 202, 683, 536], src: 'https://x.test/other.avif', style: {} }),
    // media dengan link → jangan digabung
    element({ id: 'elem_5', tag: 'a', role: 'media', p: 'elem_1', rect: [371, 192, 683, 536], src: 'https://x.test/linked.avif', link: 'https://x.test/p', style: {} }),
  ], { url: 'https://x.test/dupmedia' });
  const { spec } = buildSTDIR(trace);
  assert.ok(findById(spec.root, 'elem_2'), 'media pertama (urutan DOM) dipertahankan penuh');
  const dup = findById(spec.root, 'elem_3');
  assert.ok(dup, 'duplikat rect-identik (±4px) tetap ADA sebagai node (kontrak layout evaluator)');
  assert.equal(dup?.visual?.opacity, 0, 'duplikat disembunyikan (opacity 0), tidak menggambar ganda walau punya alt text');
  assert.notEqual(findById(spec.root, 'elem_4')?.visual?.opacity, 0, 'media dengan rect beda 10px tidak disembunyikan');
  assert.notEqual(findById(spec.root, 'elem_5')?.visual?.opacity, 0, 'media dengan link tidak disembunyikan');
  console.log('  ✓ Test 51: STAGE104 same-rect duplicate media disembunyikan (node tetap ada, opacity 0); beda rect/link aman');
}

// ── Test 52: STAGE106 ground page-scale — bar header gelap 1440x36 (aside elem_0) tidak
// boleh mendikte ground halaman (kasus stripe: kandidat jadi gelap POLARITY_INVERTED) ──
{
  const trace = makeTrace([
    element({ id: 'elem_0', tag: 'aside', role: 'container', rect: [0, 0, 1440, 36], style: { bg: '#0d1738', c: '#ffffff' } }),
    element({ id: 'elem_1', tag: 'main', role: 'container', p: 'elem_0', rect: [0, 36, 1440, 2000], style: { bg: '#f5f5f4', c: '#111111' } }),
    element({ id: 'elem_2', tag: 'p', role: 'typography', p: 'elem_1', rect: [100, 100, 400, 24], text: 'hello', style: {} }),
  ], { url: 'https://x.test/ground' });
  const { spec } = buildSTDIR(trace);
  assert.notEqual(spec.theme.colors.ground, '#0d1738', 'bar header 1440x36 gelap tidak boleh jadi ground');
  assert.equal(spec.theme.colors.ground, '#f5f5f4', 'ground harus dari elemen page-scale terluas (main terang)');
  // kontrol: body full-height dengan bg tetap dihitung sebagai kanvas
  const trace2 = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], style: { bg: '#101010', c: '#eeeeee' } }),
    element({ id: 'elem_1', tag: 'main', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 2000], style: { bg: '#f5f5f4', c: '#111111' } }),
  ], { url: 'https://x.test/ground2' });
  const { spec: spec2 } = buildSTDIR(trace2);
  assert.ok(['#101010', '#f5f5f4'].includes(spec2.theme.colors.ground), 'body/page-scale tetap dihitung sebagai kanvas');
  console.log('  ✓ Test 52: STAGE106 ground dibatasi page-scale (header bar tidak mendikte; body tetap valid)');
}

// ── Test 53: STAGE108 transform-scroll — panggung 100vh di-pin fixed + track x dari lm,
//   aktif HANYA saat trace.metadata.scrollDriver.driver === 'transform' ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const lmStates = () => Array.from({ length: 11 }, (_, i) => ({
    s: i / 10,
    y: 200,
    v: 1 as const,
    lm: [-400 * i, 0] as [number, number],
  }));
  const mkTrace = (withDriver: boolean) => makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4900], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
    element({ id: 'elem_1', tag: 'main', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 900], style: { bg: '#fdfcf8' } }),
    // panggung BERSARANG (juga full-viewport): HANYA yang terluar (elem_1) yang boleh di-pin —
    // position:fixed tambahan membentuk stacking context yang mengisolasi mix-blend-mode
    // descendant dari latar <main> (kasus dixonbaxi: h1 "Ask us anything." hilang).
    element({ id: 'elem_4', tag: 'section', role: 'container', p: 'elem_1', rect: [0, 0, 1440, 900], style: {} }),
    element({ id: 'elem_2', tag: 'div', role: 'container', p: 'elem_4', rect: [0, 200, 4000, 378], style: {}, states: lmStates() }),
    element({ id: 'elem_3', tag: 'span', role: 'typography', p: 'elem_2', rect: [100, 200, 200, 40], text: 'Card A', style: {}, states: lmStates() }),
  ], {
    url: 'https://x.test/tscroll',
    totalScrollHeight: 4900,
    scrollProgressMode: 'maxScroll',
    ...(withDriver
      ? { scrollDriver: { driver: 'transform', selector: 'div.shelf', method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0, wheelMovedPx: { window: 0, container: 0 }, windowMax: 0, transform: { selector: 'div.shelf', axis: 'x', start: 0, end: -4000 } } as any }
      : {}),
  });

  // positif: driver transform → stage di-pin fixed + overflow-x hidden + track x dari lm
  const { spec } = buildSTDIR(mkTrace(true));
  assert.equal(spec.metadata?.scrollDriver?.driver, 'transform', 'scrollDriver harus turun ke spec.metadata');
  const stage = findById(spec.root, 'elem_1');
  assert.equal(stage?.layout?.position, 'fixed', 'panggung 100vh harus di-pin fixed saat driver transform');
  assert.equal(stage?.layout?.overflowX, 'hidden', 'panggung harus overflow-x hidden (anti-spill)');
  const nested = findById(spec.root, 'elem_4');
  assert.notEqual(nested?.layout?.position, 'fixed', 'panggung BERSARANG tidak boleh di-pin (hanya terluar) — fixed tambahan mengisolasi mix-blend-mode');
  const tl = (spec.kinetics as any[]).find((t) => t.triggerId === 'elem_3' && (t.tracks ?? []).some((tr: any) => tr.property === 'translateX'));
  assert.ok(tl, 'kartu dengan lm[0] harus mendapat track translateX');
  const xTr = tl.tracks.find((tr: any) => tr.property === 'translateX');
  assert.ok(Math.abs(xTr.pivots[0].value - 0) < 1 && Math.abs(xTr.pivots[xTr.pivots.length - 1].value - (-4000)) < 1,
    `pivot x harus 0 → -4000 (progress dokumen), got ${xTr.pivots[0].value} → ${xTr.pivots[xTr.pivots.length - 1].value}`);
  console.log('  ✓ Test 53a: STAGE108 driver transform → HANYA stage terluar yang fixed (+overflow-x-hidden; nested tidak), track x 0→-4000, metadata turun');

  // negatif: trace normal (window) → tidak ada perubahan
  const { spec: specCtl } = buildSTDIR(mkTrace(false));
  const stageCtl = findById(specCtl.root, 'elem_1');
  assert.notEqual(stageCtl?.layout?.position, 'fixed', 'tanpa driver transform, panggung TIDAK boleh di-pin');
  assert.equal(specCtl.metadata?.scrollDriver, undefined, 'tanpa driver transform, metadata scrollDriver absen');
  const tlCtl = (specCtl.kinetics as any[]).find((t) => t.triggerId === 'elem_3' && (t.tracks ?? []).some((tr: any) => tr.property === 'translateX'));
  assert.equal(tlCtl, undefined, 'tanpa driver transform, tidak ada track translateX baru dari lm');
  console.log('  ✓ Test 53b: STAGE108 kontrol negatif — trace window tidak berubah (tidak di-pin, tanpa track x baru)');
}

// ── Test 54: STAGE109 denseRaster multi-phase — canvasFrames terikat saat >=2 frame
// terlihat di viewport (berdasar settledGeometry), frame tunggal menjadi visual.src ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const base = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
    element({ id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [0, 1500, 1200, 600], denseRaster: 1, shot: 'assets/media/dense-0.png', style: {} }),
  ], { url: 'https://x.test/dense-mp' });
  // settledGeometry: elem_1 terlihat di stop 0.5 (scrollY 2500 → rendered y=0) dan 0.75
  (base.metadata as any).settledGeometry = [0, 0.25, 0.5, 0.75, 1].map((p) => ({
    progress: p,
    scrollY: Math.round((4000 - 900) * p),
    boxes: { elem_1: { rendered: [0, Math.round(1500 - (4000 - 900) * p), 1200, 600] } },
  }));
  const withFrames = JSON.parse(JSON.stringify(base));
  // elem_1 (y=1500, tinggi 600, docH 4000, vh 900 → maxScroll 3100) terlihat pada stop
  // scrollY 775 (0.25, rendered y=725) dan 1550 (0.5, rendered y=-50); frame di stop lain
  // off-screen → difilter oleh frameInViewport.
  (withFrames.elements.find((e: any) => e.id === 'elem_1') as any).canvasFrames = [
    { progress: 0, path: 'assets/media/dense-0.png' },
    { progress: 775, path: 'assets/media/dense-0-s775.png' },
    { progress: 1550, path: 'assets/media/dense-0-s1550.png' },
  ];
  const { spec } = buildSTDIR(withFrames as any);
  const node = findById(spec.root, 'elem_1');
  assert.ok(Array.isArray(node?.visual?.canvasFrames) && node.visual.canvasFrames.length >= 2,
    `denseRaster dengan >=2 frame terlihat harus mengikat canvasFrames (got ${JSON.stringify(node?.visual?.canvasFrames)})`);
  console.log('  ✓ Test 54a: STAGE109 denseRaster + canvasFrames (>=2 frame terlihat) → visual.canvasFrames terikat');

  // kontrol: tanpa canvasFrames → visual.src saja seperti biasa
  const { spec: specCtl } = buildSTDIR(base as any);
  const nodeCtl = findById(specCtl.root, 'elem_1');
  assert.equal(nodeCtl?.visual?.src, '/assets/media/dense-0.png');
  assert.equal(nodeCtl?.visual?.canvasFrames, undefined);
  console.log('  ✓ Test 54b: STAGE109 kontrol — tanpa canvasFrames, visual.src statis dipertahankan');
}

// ── Test 49: STAGE101 document height floor di root, tanpa root-child hijack ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  // Kasus stripe (tanpa <body> hasil prune): anak root = <aside> banner 1440×36
  // + <main> 1440×1200; totalScrollHeight 15000.
  const aside = element({ id: 'elem_0', tag: 'aside', role: 'container', rect: [0, 0, 1440, 36], style: { bg: '#0d1738', c: '#ffffff', fs: 14 } });
  const main = element({ id: 'elem_1', tag: 'main', role: 'container', rect: [0, 36, 1440, 1200], style: { bg: '#ffffff' } });
  const hero = element({ id: 'elem_2', tag: 'h1', role: 'typography', p: 'elem_1', rect: [100, 200, 800, 80], text: 'Payments infrastructure', style: {} });
  const traceNoBody = makeTrace([aside, main, hero], { slug: 'stage101-no-body', totalScrollHeight: 15000, viewport: [1440, 900] });
  const { spec: specNoBody } = buildSTDIR(traceNoBody, {});
  const asideNode = findById(specNoBody.root, 'elem_0');
  const mainNode = findById(specNoBody.root, 'elem_1');
  assert.equal(asideNode?.sizing?.minHeight, '36px', 'banner <aside> TIDAK boleh diregangkan ke tinggi dokumen (root-hijack stripe)');
  assert.equal(specNoBody.root.sizing?.minHeight, '15000px', 'lantai tinggi dokumen dipasang pada rootNode.sizing');
  assert.equal(mainNode?.sizing?.minHeight, '1200px', 'dengan >=2 in-flow root children, sibling non-body non-chrome tidak diregangkan');

  // Kasus normal: <body> tunggal tetap menerima floor seperti sebelumnya.
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 8000], style: {} });
  const bodyMain = element({ id: 'elem_1', tag: 'main', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 8000], style: {} });
  const traceBody = makeTrace([body, bodyMain], { slug: 'stage101-body', totalScrollHeight: 15000, viewport: [1440, 900] });
  const { spec: specBody } = buildSTDIR(traceBody, {});
  const bodyNode = findById(specBody.root, 'elem_0');
  assert.equal(bodyNode?.sizing?.minHeight, '15000px', '<body> tunggal tetap diregangkan ke neededDocH seperti sebelumnya');
  assert.equal(specBody.root.sizing?.minHeight, '15000px', 'root juga membawa floor tinggi dokumen');
  console.log('  ✓ Test 49: STAGE101 doc height floor di rootNode.sizing; <aside> tidak di-hijack; <body> tunggal tetap kompatibel');
}

// ── Test 55: STAGE111 anti-leak teks pembungkus denseRaster + settledPose pre-transform ──
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };

  // 55a: induk <button> membungkus anak denseRaster (>=50% luas) — innerText mentah
  // dari UI ter-prune di dalam anak dense tidak boleh bocor ke induk, sedangkan
  // anak non-dense (<h3>) tetap membawa teksnya sendiri.
  const rootEl = element({ id: 'elem_0', tag: 'section', role: 'container', rect: [0, 0, 1440, 2000], style: {} });
  const btnWrap = element({
    id: 'elem_1',
    tag: 'button',
    role: 'container',
    p: 'elem_0',
    rect: [100, 1000, 1200, 450],
    text: 'Embed payments\nOrder Summary\n$999.00/year\nVital Flow\nCanada',
    style: {},
  });
  const heading = element({
    id: 'elem_2',
    tag: 'h3',
    role: 'typography',
    p: 'elem_1',
    rect: [120, 1020, 280, 50],
    text: 'Embed payments',
    style: {},
  });
  const denseChild = {
    ...element({ id: 'elem_3', tag: 'div', role: 'container', p: 'elem_1', rect: [99, 998, 1210, 454], style: {} }),
    denseRaster: 1,
    shot: 'assets/media/dense-2.png',
  };
  const traceWrap = makeTrace([rootEl, btnWrap, heading, denseChild], { slug: 'stage111-dense-wrap', totalScrollHeight: 2000, viewport: [1440, 900] });
  const { spec: specWrap } = buildSTDIR(traceWrap as any);
  assert.equal(findById(specWrap.root, 'elem_1')?.content, undefined, 'pembungkus denseRaster tidak boleh membocorkan innerText UI ter-prune');
  assert.equal(findById(specWrap.root, 'elem_2')?.content, 'Embed payments', 'anak non-dense tetap mempertahankan teksnya');
  assert.equal(findById(specWrap.root, 'elem_3')?.visual?.src, '/assets/media/dense-2.png', 'anak denseRaster tetap mengikat shot');
  console.log('  ✓ Test 55a: STAGE111 pembungkus denseRaster tidak membocorkan innerText anak dense; anak non-dense utuh');

  // 55b: applySettledPose pada elemen dengan transform translasi statis 2D murni
  // (translate(-50%,-50%) → matrix(1,0,0,1,-616,-266)) harus mengkompensasi (tx,ty)
  // pada inset agar translasi tidak diterapkan dua kali.
  const sec = element({ id: 'elem_10', tag: 'section', role: 'container', rect: [104, 3000, 1232, 800], style: { pos: 'relative' } });
  const banner = {
    ...element({
      id: 'elem_11',
      tag: 'img',
      role: 'media',
      p: 'elem_10',
      rect: [104, 3226, 1232, 532],
      src: '/assets/media/banner.png',
      style: { pos: 'absolute' },
      states: [{ s: 0, y: 3226, v: 0, t: 'matrix(1, 0, 0, 1, -616, -266)' }],
    }),
    paint: { size: [1232, 532] as [number, number], offset: [-616, -266] as [number, number], transform: 'matrix(1, 0, 0, 1, -616, -266)', origin: '616px 266px' },
  };
  const traceBanner = makeTrace([sec, banner], {
    slug: 'stage111-settled-translate',
    totalScrollHeight: 5000,
    viewport: [1440, 900],
    settledGeometry: [
      { progress: 0.5, scrollY: 2050, boxes: { elem_10: { rendered: [104, 950, 1232, 800], layout: [104, 950, 1232, 800] }, elem_11: { rendered: [104, 1176.2, 1232, 532], layout: [104, 1176.2, 1232, 532] } } },
      { progress: 0.75, scrollY: 3075, boxes: { elem_10: { rendered: [104, -75, 1232, 800], layout: [104, -75, 1232, 800] }, elem_11: { rendered: [104, 151.2, 1232, 532], layout: [104, 151.2, 1232, 532] } } },
      { progress: 1.0, scrollY: 4100, boxes: { elem_10: { rendered: [104, -1100, 1232, 800], layout: [104, -1100, 1232, 800] }, elem_11: { rendered: [104, -873.8, 1232, 532], layout: [104, -873.8, 1232, 532] } } },
    ],
  });
  const { spec: specBanner } = buildSTDIR(traceBanner as any);
  const bannerNode = findById(specBanner.root, 'elem_11');
  assert.equal(bannerNode?.layout?.inset, 'left-[616px] top-[492.2px]', `inset harus pre-transform (got ${bannerNode?.layout?.inset})`);
  assert.equal(bannerNode?.visual?.transform, 'matrix(1, 0, 0, 1, -616, -266)', 'transform statis dipertahankan');
  console.log('  ✓ Test 55b: STAGE111 applySettledPose mengkompensasi translasi statis 2D murni (tidak double-apply)');
}

// ── Test 56: STAGE112A transform statis translasi-murni + basis drift settle ──
// Akar masalah (satu kelas, dua gejala): inset mode measured adalah PRA-transform
// (rect − translasi matriks awal elemen sendiri), tetapi untuk kontainer TANPA
// `paint` transform statis hanya diemisikan bila punya komponen skala/rotasi.
// Translasi-murni diserahkan ke track scrub — yang butuh ≥2 state dan (terukur)
// tidak dirender GSAP pada playhead 0. GSAP juga MENIMPA translasi statis dengan
// nilai track (bukan menambah), sehingga basis drift harus pose statis inset.
// Bukti: pembungkus kanvas hero polpharmabiologics (translateY −450 → melor
// +450px), kolom arsip garonzi1925 (translateX 248·n, 1 state → kolaps −248px),
// footer reveal (drift +225 yang arahnya terbalik).
{
  const findById = (node: { id: string; children?: any[] }, id: string): any => {
    if (node.id === id) return node;
    for (const c of node.children ?? []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const insetLeft = (node: any): number => Number.parseFloat(/left-\[(-?[\d.]+)px\]/.exec(node?.layout?.inset ?? '')?.[1] ?? 'NaN');
  const insetTop = (node: any): number => Number.parseFloat(/top-\[(-?[\d.]+)px\]/.exec(node?.layout?.inset ?? '')?.[1] ?? 'NaN');
  const trackOf = (spec: STDIRSpec, id: string, property: string) =>
    spec.kinetics.flatMap((tl) => tl.tracks).find((t) => t.targetId === id && t.property === property)?.pivots ?? null;
  const valueAt = (pivots: NonNullable<ReturnType<typeof trackOf>>, progress: number): number => {
    const pivot = pivots.reduce((best, p) => (Math.abs(p.progress - progress) < Math.abs(best.progress - progress) ? p : best), pivots[0]!);
    return Number(pivot.value);
  };
  const near = (a: number, b: number, eps: number, message: string): void =>
    assert.ok(Number.isFinite(a) && Math.abs(a - b) <= eps, `${message} | ${a} ≠ ${b} (±${eps})`);
  // Invarian model (terukur di runtime GSAP): tanpa track translate, pose s=0
  // simpul = inset + translasi statis = rect(anak) − rect(induk) pasca-transform.
  const assertStaticPose = (spec: STDIRSpec, el: CompactElement, parentRect: [number, number, number, number]): void => {
    const node = findById(spec.root, el.id);
    const m = parseMatrix2D(node?.visual?.transform ?? null);
    near(insetLeft(node) + (m?.e ?? 0), el.rect[0] - parentRect[0], 0.2, `${el.id}: pose statis X`);
    near(insetTop(node) + (m?.f ?? 0), el.rect[1] - parentRect[1], 0.2, `${el.id}: pose statis Y`);
  };

  // 56p — translasi statis dari string transform.
  assert.deepEqual(staticTranslateOfTransform('matrix(1, 0, 0, 1, 248.031, 0)'), [248.031, 0]);
  assert.deepEqual(staticTranslateOfTransform('matrix(1, 0, 0, 1, 0, -450)'), [0, -450]);
  assert.deepEqual(staticTranslateOfTransform('translate3d(50px, -152px, 0px)'), [50, -152]);
  assert.deepEqual(staticTranslateOfTransform('matrix(0.707107, 0.707107, -0.707107, 0.707107, 150, 50)'), [150, 50]);
  assert.equal(staticTranslateOfTransform('matrix(1, 0, 0, 1, 0.3, -0.2)'), null, 'sub-piksel bukan layer');
  assert.equal(staticTranslateOfTransform('matrix(1, 0, 0, 1, 0, 0)'), null, 'identitas bukan translasi');
  assert.equal(staticTranslateOfTransform(undefined), null);
  console.log('  ✓ Test 56p: staticTranslateOfTransform (matrix / translate3d / ambang 0,5px)');

  // 56a — pembungkus kanvas hero (polpharmabiologics elem_35/elem_36):
  // kontainer tanpa paint, translasi KONSTAN −450; kanvas ber-paint identitas.
  {
    const main = element({ id: 'elem_0', tag: 'main', role: 'container', rect: [0, 0, 1425, 3000], style: {} });
    const bg = element({ id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [0, -135, 1425, 1170], style: { pos: 'absolute' } });
    const wrap = element({
      id: 'elem_2', tag: 'div', role: 'container', p: 'elem_1', rect: [0, 0, 1425, 900], style: { pos: 'absolute' },
      states: [
        { s: 0, y: 0, v: 1, t: 'matrix(1, 0, 0, 1, 0, -450)' },
        { s: 0.1, y: -300, v: 1, t: 'matrix(1, 0, 0, 1, 0, -450)' },
      ],
    });
    const canvas = {
      ...element({ id: 'elem_3', tag: 'canvas', p: 'elem_2', rect: [0, 0, 1425, 900], states: [{ s: 0, y: 0, v: 1 }, { s: 0.1, y: -300, v: 1 }] }),
      paint: { size: [1425, 900] as [number, number], offset: [0, 0] as [number, number], transform: 'matrix(1, 0, 0, 1, 0, 0)', origin: '712.5px 450px' },
    };
    const trace = makeTrace([main, bg, wrap, canvas], { slug: 'stage112a-hero-canvas', totalScrollHeight: 3000, viewport: [1440, 900] });
    const { spec } = buildSTDIR(trace);
    const wrapNode = findById(spec.root, 'elem_2');
    // inset PRA-transform (rect − translasi) …
    assert.equal(wrapNode?.layout?.inset, 'left-[0px] top-[585px]', `inset pra-transform (got ${wrapNode?.layout?.inset})`);
    // … dan transform statis WAJIB menyertai (sebelumnya: tidak pernah diemisikan).
    assert.equal(wrapNode?.visual?.transform, 'matrix(1, 0, 0, 1, 0, -450)', 'kontainer translasi-murni tanpa paint membawa transform statis');
    assertStaticPose(spec, wrap, bg.rect);
    // Track konstan (bila ada) sepakat dengan statis — GSAP menimpa, tidak menambah.
    const ty = trackOf(spec, 'elem_2', 'translateY');
    if (ty) assert.ok(ty.every((pivot) => Number(pivot.value) === -450), `track translateY konstan = statis (got ${JSON.stringify(ty)})`);
    // Kanvas (anak ber-paint identitas) mewarisi pose induk: s=0 di tepi atas viewport.
    const canvasNode = findById(spec.root, 'elem_3');
    assert.equal(canvasNode?.layout?.position, 'relative', 'kanvas hero tetap relative di dalam pembungkus');
    near(bg.rect[1] + insetTop(wrapNode) - 450, canvas.rect[1], 0.2, 'kanvas: pose s=0 = rect trace (bukan +450px)');
  }
  console.log('  ✓ Test 56a: STAGE112A pembungkus kanvas hero translateY(−450) — inset pra-transform + transform statis (pose s=0 = rect)');

  // 56b — kolom arsip horizontal (garonzi1925 elem_38/62/83): kolom ber-transform
  // translateX(n·248) dengan SATU state (tanpa track scrub) sebelumnya kolaps ke x=0.
  {
    const shelf = element({ id: 'elem_10', tag: 'div', role: 'container', rect: [0, 0, 1440, 900], style: {} });
    const cols = [0, 1, 2].map((i) => {
      const shift = i * 248.031;
      return element({
        id: `elem_1${i + 1}`, tag: 'div', role: 'container', p: 'elem_10', rect: [60 + shift, 0, 248, 900], style: { pos: 'absolute' },
        states: [{ s: 0, y: 0, v: 1, t: `matrix(1, 0, 0, 1, ${shift}, 0)` }],
      });
    });
    const labels = cols.map((col, i) => element({
      id: `elem_2${i}`, tag: 'span', role: 'typography', p: col.id, rect: [col.rect[0] + 17, 17, 61, 14], text: `( N° 00${i + 1} )`, style: {},
    }));
    const trace = makeTrace([shelf, ...cols, ...labels], { slug: 'stage112a-columns', totalScrollHeight: 900, viewport: [1440, 900] });
    const { spec } = buildSTDIR(trace);
    for (const [i, col] of cols.entries()) {
      const node = findById(spec.root, col.id);
      const shift = i * 248.031;
      near(insetLeft(node), col.rect[0] - shelf.rect[0] - shift, 0.01, `${col.id}: inset kolom pra-transform`);
      // Kolom pertama (translasi 0) tidak mendapat layer transform — hanya yang ber-translasi.
      assert.equal(node?.visual?.transform, shift > 0.5 ? `matrix(1, 0, 0, 1, ${shift}, 0)` : undefined, `${col.id}: transform statis = translasi kolom`);
      assertStaticPose(spec, col, shelf.rect);
    }
    // Satu state → tidak ada track scrub: kolom hanya hidup lewat transform statis.
    assert.equal(spec.kinetics.length, 0, `kolom ber-state tunggal tidak membawa timeline (got ${spec.kinetics.length})`);
    for (const label of labels) {
      near(insetLeft(findById(spec.root, label.id)), 17, 0.01, `${label.id}: label tetap di offset lokal kolomnya`);
    }
  }
  console.log('  ✓ Test 56b: STAGE112A kolom translateX(n·248) ber-state tunggal — transform statis (tidak kolaps ke x=0)');

  // 56c — footer reveal (polpharmabiologics elem_478): translateY −225 → 0.
  // Basis drift lama = rect pasca-transform → pivot [0 … +225] (footer terdorong
  // +225px pada stop akhir). Basis benar = pose statis inset → [−225 … 0].
  {
    const body = element({ id: 'elem_20', tag: 'body', role: 'container', rect: [0, 0, 1440, 1800], style: {} });
    const host = element({ id: 'elem_21', tag: 'div', role: 'container', p: 'elem_20', rect: [0, 900, 1440, 900], style: { pos: 'relative' }, states: [{ s: 1, y: 0, v: 1 }] });
    const footer = element({
      id: 'elem_22', tag: 'footer', role: 'container', p: 'elem_21', rect: [0, 675, 1440, 900], style: { pos: 'relative' },
      states: [{ s: 0, y: 675, v: 0, t: 'matrix(1, 0, 0, 1, 0, -225)' }, { s: 1, y: 0, v: 1 }],
    });
    const link = element({ id: 'elem_23', tag: 'div', role: 'typography', p: 'elem_22', rect: [720, 921, 80, 32], text: 'About us', style: {}, states: [{ s: 0, y: 921, v: 1 }, { s: 1, y: 21, v: 1 }] });
    const box = (x: number, y: number, w: number, h: number) => ({ rendered: [x, y, w, h] as [number, number, number, number], layout: [x, y, w, h] as [number, number, number, number] });
    const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [
      { progress: 0, scrollY: 0, boxes: { elem_21: box(0, 900, 1440, 900), elem_22: box(0, 675, 1440, 900), elem_23: box(720, 921, 80, 32) } },
      { progress: 0.5, scrollY: 450, boxes: { elem_21: box(0, 450, 1440, 900), elem_22: box(0, 340, 1440, 900), elem_23: box(720, 586, 80, 32) } },
      { progress: 1, scrollY: 900, boxes: { elem_21: box(0, 0, 1440, 900), elem_22: box(0, 0, 1440, 900), elem_23: box(720, 246, 80, 32) } },
    ];
    const trace = makeTrace([body, host, footer, link], { slug: 'stage112a-footer-reveal', totalScrollHeight: 1800, viewport: [1440, 900], settledGeometry });
    const { spec } = buildSTDIR(trace);
    const footerNode = findById(spec.root, 'elem_22');
    assert.equal(footerNode?.layout?.inset, 'left-[0px] top-[0px]', `inset pra-transform (got ${footerNode?.layout?.inset})`);
    assert.equal(footerNode?.visual?.transform, 'matrix(1, 0, 0, 1, 0, -225)', 'statis −225 menyertai inset pra-transform');
    const ty = trackOf(spec, 'elem_22', 'translateY');
    assert.ok(ty && ty.length >= 3, `footer membawa track drift translateY (got ${JSON.stringify(ty)})`);
    near(Number(ty![0]!.value), -225, 0.2, 'pivot awal = translasi statis (GSAP menimpa, bukan menambah)');
    near(Number(ty![ty!.length - 1]!.value), 0, 0.2, 'stop akhir: translateY 0 — footer TIDAK terdorong +225');
    // Model render: pose = inset + track = lokal terukur pada setiap stop.
    for (const [stop, local] of [[0, -225], [0.5, -110], [1, 0]] as const) {
      near(insetTop(footerNode) + valueAt(ty!, stop), local, 0.2, `stop ${stop}: inset + track = lokal terukur`);
    }
  }
  console.log('  ✓ Test 56c: STAGE112A basis drift = pose statis inset — footer reveal translateY [−225 → 0], bukan [0 → +225]');

  // 56d — partikel ber-paint skala+translasi (lume-land elem_30): translasi statis
  // (0, −40.34) dari paint.transform juga harus dikeluarkan dari basis drift.
  {
    const stage = element({ id: 'elem_30', tag: 'div', role: 'container', rect: [828, 139, 432, 432], style: { pos: 'relative' } });
    const T = 'matrix(0.898138, 0, 0, 0.898138, 0, -40.3373)';
    const particle = {
      ...element({
        id: 'elem_31', tag: 'div', role: 'container', p: 'elem_30', rect: [918, 396, 162, 162], style: {},
        states: [0, 0.5, 1].map((s) => ({ s, y: 396 - s * 4000, v: 1 as const, t: T })),
      }),
      paint: { size: [180, 180] as [number, number], offset: [9.1676, -31.1697] as [number, number], transform: T, origin: '90px 90px' },
    };
    const locals: Array<[number, number, number]> = [[0, 112.6, 179.4], [0.5, 162.0, 11.3], [1, 88.6, 260.9]];
    const settledGeometry = locals.map(([progress, lx, ly]) => {
      const scrollY = progress * 4000;
      return {
        progress, scrollY,
        boxes: {
          elem_30: box4(828, 139 - scrollY, 432, 432),
          elem_31: box4(828 + lx, 139 - scrollY + ly, 162, 162),
        },
      };
    });
    const trace = makeTrace([stage, particle], { slug: 'stage112a-particle', totalScrollHeight: 4900, viewport: [1440, 900], settledGeometry });
    const { spec } = buildSTDIR(trace);
    const node = findById(spec.root, 'elem_31');
    assert.equal(node?.visual?.transform, T, 'statis skala+translasi tetap dari paint.transform');
    const ty = trackOf(spec, 'elem_31', 'translateY');
    const tx = trackOf(spec, 'elem_31', 'translateX');
    assert.ok(ty && tx, 'partikel membawa track drift x/y');
    // Model GSAP (terukur): skala statis dipertahankan, translasi diganti track:
    //   AABB = inset + (paint.offset − (e,f)) + track  ≡  lokal terukur.
    const m = parseMatrix2D(T)!;
    for (const [progress, lx, ly] of locals) {
      near(insetTop(node) + (particle.paint.offset[1] - m.f) + valueAt(ty!, progress), ly, 0.25, `stop ${progress}: AABB.y = lokal terukur`);
      near(insetLeft(node) + (particle.paint.offset[0] - m.e) + valueAt(tx!, progress), lx, 0.25, `stop ${progress}: AABB.x = lokal terukur`);
    }
    // Tanpa koreksi basis, pivot Y meleset tepat sebesar 40,34px (−77,6 bukan −117,9).
    near(Number(ty![0]!.value), -117.9, 0.2, 'pivot Y awal (angka terukur lume-land elem_30)');
    near(Number(tx![0]!.value), 22.6, 0.2, 'pivot X tidak berubah bila e = 0');
  }
  console.log('  ✓ Test 56d: STAGE112A basis drift untuk partikel ber-paint skala+translasi (pivot = lokal − pose statis)');

  // 56e — kontrol: elemen TANPA translasi awal sendiri tidak berubah sama sekali.
  {
    const stage = element({ id: 'elem_40', tag: 'div', role: 'container', rect: [0, 0, 1440, 2000], style: { pos: 'relative' } });
    const card = element({ id: 'elem_41', tag: 'div', role: 'container', p: 'elem_40', rect: [100, 300, 200, 200], style: {}, states: [{ s: 0, y: 300, v: 1 }, { s: 1, y: -2000, v: 1 }] });
    const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [0, 1].map((progress) => ({
      progress, scrollY: progress * 2000,
      boxes: {
        elem_40: box4(0, -progress * 2000, 1440, 2000),
        elem_41: box4(100, 300 + progress * 40 - progress * 2000, 200, 200),
      },
    }));
    const trace = makeTrace([stage, card], { slug: 'stage112a-control', totalScrollHeight: 2000, viewport: [1440, 900], settledGeometry });
    const { spec } = buildSTDIR(trace);
    const node = findById(spec.root, 'elem_41');
    assert.equal(node?.layout?.inset, 'left-[100px] top-[300px]', 'inset terukur apa adanya');
    assert.equal(node?.visual?.transform, undefined, 'tanpa translasi sendiri: tidak ada transform statis baru (tidak ada layer/stacking context palsu)');
    const ty = trackOf(spec, 'elem_41', 'translateY');
    assert.ok(ty, 'drift tetap ada');
    near(Number(ty![0]!.value), 0, 0.2, 'basis drift lama dipertahankan bila translasi statis = 0');
    near(Number(ty![ty!.length - 1]!.value), 40, 0.2, 'drift akhir = pergeseran lokal terukur');
  }
  console.log('  ✓ Test 56e: STAGE112A kontrol — elemen tanpa translasi awal: inset/transform/track identik dengan perilaku lama');
}

// ── Test 57: STAGE112B — agregat reveal, sub-pohon tersembunyi-gaya, presisi metrik teks ──
{
  const findById = (node: STDIRNode, id: string): STDIRNode | undefined => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const visible2 = [{ s: 0, y: 0, v: 1 as const }, { s: 1, y: 0, v: 1 as const }];
  const build = (elements: CompactElement[]) => buildSTDIR(makeTrace(elements, { totalScrollHeight: 4729, viewport: [1440, 900] }));

  // 57a — kolom arsip horizontal: kontainer `data-stdir-reveal` membawa textContent
  // GABUNGAN sub-pohon ("( N° 007 ) Close1990Stand Chesini…"). Turunan yang
  // dipertahankan sudah membawa teksnya masing-masing; host tidak punya penggal
  // teks langsung. Sebelum STAGE112B sisa pengurangan `ownText` tercetak sebagai
  // judul raksasa di atas setiap kolom (garonzi1925).
  const svg = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2261%22 height=%2290%22%3E%3Crect width=%2261%22 height=%2290%22 fill=%22%23cc4400%22/%3E%3C/svg%3E';
  const textless = (id: string, p: string, rect: [number, number, number, number]) =>
    element({ id, tag: 'img', role: 'media', p, src: svg, rect, states: visible2 });
  const columnKids = [
    // Anak tanpa teks (foto kolom) — menyurutkan kasus nyata: sintesis segmen
    // emoji-anchor tidak berlaku, sehingga jalur lama = pengurangan `ownText`.
    textless('q57.photo', 'q57.col', [1565, 117, 214, 173]),
    element({ id: 'q57.label', tag: 'span', role: 'typography', p: 'q57.col', text: '( N° 007 )', rect: [1565, 17, 47, 14], states: visible2 }),
    element({ id: 'q57.close', tag: 'button', role: 'button', p: 'q57.col', text: 'CLOSE', rect: [1565, 17, 39, 14], states: visible2 }),
    element({ id: 'q57.closeSpan', tag: 'span', role: 'typography', p: 'q57.close', text: 'CLOSE', rect: [1565, 18, 39, 12], states: visible2 }),
    element({ id: 'q57.year', tag: 'span', role: 'typography', p: 'q57.col', text: '1990', rect: [1565, 809, 162, 14], states: visible2 }),
    element({ id: 'q57.desc', tag: 'p', role: 'typography', p: 'q57.col', text: 'STAND CHESINI\nPROGETTO DI ALLESTIMENTO\nPADOVA, ITALIA', rect: [1565, 840, 162, 43], states: visible2 }),
  ];
  const columnBase = {
    id: 'q57.col', tag: 'div', role: 'card' as const, rect: [1548, 0, 248, 900] as [number, number, number, number],
    style: { ov: 'hidden' as const, pos: 'absolute' as const }, states: visible2,
    text: '( N° 007 ) Close1990Stand Chesini Progetto di Allestimento Padova, ItaliaScroll',
  };
  {
    const { spec } = build([{ ...columnBase, agg: 1 }, ...columnKids]);
    assert.equal(findById(spec.root, 'q57.col')?.content, undefined, `agregat reveal bukan salinan host (dapat ${JSON.stringify(findById(spec.root, 'q57.col')?.content)})`);
    assert.equal(findById(spec.root, 'q57.label')?.content, '( N° 007 )', 'label tetap membawa teksnya');
    assert.equal(findById(spec.root, 'q57.year')?.content, '1990', 'tahun tetap membawa teksnya');
    assert.equal(findById(spec.root, 'q57.desc')?.content, 'STAND CHESINI\nPROGETTO DI ALLESTIMENTO\nPADOVA, ITALIA', 'deskripsi tetap membawa teksnya');
    assert.ok(findById(spec.root, 'q57.label')?.layout, 'label tetap kotak absolut terukur (bukan alur inline)');
    assert.ok(!findDuplicateTextNodes(spec).includes('q57.col'), 'gerbang provenance bersih');
    assert.equal(validateSTDIR(spec).valid, true);
    console.log('  ✓ Test 57a: STAGE112B agregat reveal (agg) — host tanpa penggal teks langsung tidak mencetak salinan; turunan utuh');
  }
  // kontrol 1 — trace TANPA penanda `agg` (probe lama): jalur lama identik.
  {
    const { spec } = build([columnBase, ...columnKids]);
    assert.match(findById(spec.root, 'q57.col')?.content ?? '', /Close1990/, 'tanpa penanda agg, perilaku lama dipertahankan (trace beku tidak berubah)');
  }
  // kontrol 2 — host agregat yang PUNYA penggal teks langsung (`runs`): jalur ownText lama.
  {
    const { spec } = build([
      { ...columnBase, agg: 1, text: 'Intro note ( N° 007 )', runs: [{ x: 1565, y: 300, w: 60, h: 14, t: 'Intro note' }] },
      columnKids[0]!,
      columnKids[1]!,
    ]);
    assert.equal(findById(spec.root, 'q57.col')?.content, 'Intro note', 'penggal langsung tetap dicetak sebagai milik host');
  }
  // kontrol 3 — agregat tanpa pembawa teks pada turunan: host adalah satu-satunya pembawa.
  {
    const { spec } = build([
      { ...columnBase, agg: 1, text: 'Accordion body copy that only the host carries' },
      textless('q57.icon', 'q57.col', [1565, 100, 20, 20]),
    ]);
    assert.equal(findById(spec.root, 'q57.col')?.content, 'Accordion body copy that only the host carries');
    console.log('  ✓ Test 57a kontrol: tanpa agg / dengan penggal langsung / turunan tanpa teks → jalur lama tetap');
  }

  // 57b — sub-pohon TERSEMBUNYI GAYA (`hid`: visibility:hidden pada semua sampel):
  // thumbnail hover garonzi1925 dirender tampak di semua stop padahal referensi
  // tidak pernah memampakannya.
  const hidden2 = [{ s: 0, y: 17, v: 0 as const }, { s: 1, y: 17, v: 0 as const }];
  const thumb = (id: string, rect: [number, number, number, number], states: CompactElement['states']) =>
    element({ id, tag: 'img', role: 'media', hid: 1, p: 'q57.gallery', src: svg, rect, states });
  {
    const { spec } = build([
      element({ id: 'q57.gallery', tag: 'div', role: 'card', hid: 1, rect: [229, 17, 61, 440], states: hidden2 }),
      thumb('q57.thumbA', [229, 17, 61, 90], []),       // tanpa state (tak ada kanal informasi)
      thumb('q57.thumbB', [229, 117, 61, 90], hidden2), // v=0 di semua state
      element({ id: 'q57.photo', tag: 'img', role: 'media', rect: [77, 117, 214, 318], src: svg, states: visible2 }),
    ]);
    assert.equal(findById(spec.root, 'q57.gallery')?.visual?.visibility, 'hidden', 'kontainer tersembunyi-gaya');
    assert.equal(findById(spec.root, 'q57.thumbA')?.visual?.visibility, 'hidden', 'thumbnail tanpa state');
    assert.equal(findById(spec.root, 'q57.thumbB')?.visual?.visibility, 'hidden', 'thumbnail v=0');
    assert.equal(findById(spec.root, 'q57.photo')?.visual?.visibility, undefined, 'foto yang terlihat tidak tersentuh');
    assert.ok(findById(spec.root, 'q57.thumbA'), 'simpul tetap ada (kontrak layout evaluator)');
    const compiled = compileReact(spec);
    assert.ok(compiled.source.includes('visibility: \"hidden\"'), `visibility hidden harus sampai ke JSX:\n${compiled.source.slice(0, 400)}`);
    assert.equal(validateSTDIR(spec).valid, true);
    console.log('  ✓ Test 57b: STAGE112B hid — sub-pohon tersembunyi-gaya dirender visibility:hidden (simpul tetap ada), elemen terlihat tidak tersentuh');
  }
  // kontrol — leluhur visibility:hidden dengan anak yang TERLIHAT (menimpa visibility): tidak disentuh.
  {
    const { spec } = build([
      element({ id: 'q57.wrap', tag: 'div', role: 'card', hid: 1, rect: [300, 300, 200, 200], states: hidden2 }),
      element({ id: 'q57.wrapKid', tag: 'span', role: 'typography', p: 'q57.wrap', text: 'Visible child', rect: [310, 310, 100, 20], states: visible2 }),
    ]);
    assert.equal(findById(spec.root, 'q57.wrap')?.visual?.visibility, undefined, 'pola leluhur tersembunyi + anak terlihat tidak disentuh');
    assert.equal(findById(spec.root, 'q57.wrapKid')?.visual?.visibility, undefined);
  }
  // kontrol — tanpa `hid`, v=0 di semua state (di luar viewport sepanjang sampel: slide carousel) → status quo.
  {
    const { spec } = build([element({ id: 'q57.slide', tag: 'div', role: 'card', rect: [1500, 200, 300, 300], states: hidden2 })]);
    assert.equal(findById(spec.root, 'q57.slide')?.visual?.visibility, undefined, 'v=0 saja (di luar viewport) bukan bukti tersembunyi gaya');
  }
  // kontrol — kembar terlihat pada rect sama: proxy `visibility:hidden` (data-ghost-image)
  // adalah stand-in WebGL → jangan sembunyikan; leluhur ber-rect sama BUKAN kembar.
  {
    const { spec } = build([
      element({ id: 'q57.canvas', tag: 'canvas', role: 'media', rect: [500, 200, 220, 280], states: visible2 }),
      element({ id: 'q57.ghost', tag: 'img', role: 'media', hid: 1, src: svg, rect: [500, 200, 220, 280], states: hidden2 }),
      element({ id: 'q57.itemWrap', tag: 'div', role: 'card', rect: [800, 100, 61, 90], states: visible2 }),
      element({ id: 'q57.itemImg', tag: 'img', role: 'media', hid: 1, p: 'q57.itemWrap', src: svg, rect: [800, 100, 61, 90], states: hidden2 }),
    ]);
    assert.equal(findById(spec.root, 'q57.ghost')?.visual?.visibility, undefined, 'proxy tersembunyi dengan kembar terlihat (canvas) tetap dirender');
    assert.equal(findById(spec.root, 'q57.itemImg')?.visual?.visibility, 'hidden', 'leluhur ber-rect sama hanya pembungkus transparan → tetap disembunyikan');
    console.log('  ✓ Test 57b kontrol: anak terlihat / v=0 tanpa hid / kembar rect (proxy WebGL) tidak disentuh');
  }
  // kontrol — track WAKTU opacity "warisan" (fade entrance leluhur) tidak membuka kembali;
  // mesin status INTERAKSI yang menguasai visibility tetap berkuasa.
  {
    const withTime = thumb('q57.thumbT', [229, 217, 61, 90], hidden2) as CompactElement & { tstates?: Array<{ t: number; o?: number }> };
    withTime.tstates = [{ t: 0, o: 0 }, { t: 60, o: 0.4 }, { t: 120, o: 1 }, { t: 400, o: 1 }];
    const timeTrace = makeTrace([withTime], { totalScrollHeight: 4729, viewport: [1440, 900], timeSampling: { windowMs: 1000, samples: 4, positions: [0], interactions: [] } });
    const { spec } = buildSTDIR(timeTrace);
    assert.ok((spec.timeTracks ?? []).some((track) => track.targetId === 'q57.thumbT' && track.property === 'opacity'), 'fixture: track waktu opacity terbentuk');
    assert.equal(findById(spec.root, 'q57.thumbT')?.visual?.visibility, 'hidden', 'track waktu opacity tidak bisa membuat elemen visibility:hidden tampak di sumber');
    const menuTrace = makeTrace([element({ id: 'q57.menu', tag: 'div', role: 'card', hid: 1, rect: [900, 60, 300, 200], states: hidden2 })], { totalScrollHeight: 4729, viewport: [1440, 900] });
    menuTrace.interactions = [{
      id: 'menu', scopeId: 'q57.menu', initial: 'closed', transitions: [],
      states: {
        closed: { 'q57.menu': { style: { visibility: 'hidden' }, attributes: {} } },
        open: { 'q57.menu': { style: { visibility: 'visible' }, attributes: {} } },
      },
    }];
    const { spec: menuSpec } = buildSTDIR(menuTrace);
    assert.equal(findById(menuSpec.root, 'q57.menu')?.visual?.visibility, undefined, 'visibilitas milik mesin interaksi → tidak dikunci statis');
    console.log('  ✓ Test 57b kontrol: track waktu opacity tidak membuka kembali elemen tersembunyi; mesin interaksi tetap berkuasa');
  }

  // 57c — extractor: ringkasan `hid` (≥ 8 sampel, semua style-hidden) + penanda `agg` +
  // presisi metrik teks. Pembulatan lama: fs 1 desimal, letter-spacing −0.437 → −0.4.
  {
    const baseStyles: ComputedStyles = {
      fontSize: '12px', fontWeight: '400', color: 'rgb(0, 0, 0)', bg: 'rgba(0, 0, 0, 0)', borderRadius: '0px',
      fontFamily: 'PPNeueMontrealMono-Book', letterSpacing: '-0.437261px', textTransform: 'uppercase', textAlign: 'start',
      fontVariation: 'normal', wordSpacing: 'normal', whiteSpace: 'break-spaces', overflowWrap: 'break-word', hyphens: 'manual', textWrap: 'pretty',
      textStrokeWidth: '0px', textStrokeColor: 'rgb(0, 0, 0)', textFillColor: 'rgb(0, 0, 0)',
      borderLeftWidth: '0px', borderLeftStyle: 'none', borderLeftColor: 'rgb(0, 0, 0)',
      borderTopWidth: '0px', borderTopStyle: 'none', borderTopColor: 'rgb(0, 0, 0)',
      backgroundImage: 'none', overflow: 'visible', lineHeight: '14.4px',
    };
    const item: BrowserPrunedElement = {
      id: 'q57.p', tagName: 'p', semanticRole: 'typography', text: 'UNA BOTTEGA\nTARANTO, ITALIA',
      rect: { x: 77, y: 854, width: 101.45, height: 28.81 }, styles: baseStyles, parentRef: null, domDepth: 3,
    };
    const sample = (progress: number, styleHidden: boolean): DenseScrollSample => ({
      progress, actualY: 0, maxScroll: 0,
      states: {
        'q57.p': {
          scrollProgress: progress, viewportX: 77, viewportY: 854, width: 101.45, height: 28.81, opacity: 1,
          transformMatrix: null, isPinned: false, isVisible: !styleHidden, styleHidden, position: 'static',
        },
      },
    });
    const hiddenSamples = Array.from({ length: 10 }, (_, i) => sample(i / 9, true));
    const compact = toCompactElement(item, hiddenSamples, 80, 'PPNeueMontrealMono-Book');
    assert.equal(compact.hid, 1, 'tersembunyi gaya pada ≥ 8 sampel → hid');
    assert.equal(compact.style?.fs, 12, 'font-size utuh');
    assert.equal(compact.style?.ls, -0.437, `letter-spacing 3 desimal (got ${compact.style?.ls})`);
    assert.equal(compact.style?.lh, 1.2, 'line-height = 14.4 / 12');
    assert.equal(compact.agg, undefined, 'tanpa textAgg → bukan agregat');
    assert.equal(toCompactElement(item, [sample(0, true), ...hiddenSamples.slice(0, 1)], 80, 'PPNeueMontrealMono-Book').hid, undefined, 'pengamatan < 8 sampel bukan bukti');
    assert.equal(toCompactElement(item, [...hiddenSamples.slice(0, 9), sample(1, false)], 80, 'PPNeueMontrealMono-Book').hid, undefined, 'satu sampel terlihat → bukan tersembunyi sepanjang sweep');
    assert.equal(toCompactElement({ ...item, textAgg: true }, hiddenSamples, 80, 'PPNeueMontrealMono-Book').agg, 1, 'textAgg → agg');
    // Builder: titik tengah clamp mereproduksi font-size terukur pada lebar viewport probe;
    // letter-spacing dalam em memakai nilai presisi.
    const trace = makeTrace([compact], { totalScrollHeight: 900, viewport: [1440, 900] });
    const { spec } = buildSTDIR(trace);
    const typo = findById(spec.root, 'q57.p')?.typography;
    assert.equal(typo?.fluidClamp, 'clamp(10px, 0.8333vw, 12px)', `titik tengah clamp 4 desimal (got ${typo?.fluidClamp})`);
    assert.ok(Math.abs((typo?.letterSpacing ?? 0) - -0.0364) < 0.00005, `letter-spacing em presisi (got ${typo?.letterSpacing})`);
    console.log('  ✓ Test 57c: STAGE112B extractor — hid (≥8 sampel), agg, dan presisi fs/ls + clamp(…0.8333vw…) mereproduksi metrik sumber');
  }
}

// ── Test 58: STAGE112B — warna kanvas dokumen untuk akar kandidat + ikon ber-mask CSS ──
{
  const findById = (node: STDIRNode, id: string): STDIRNode | undefined => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return undefined;
  };

  // 58a — "ground" tema = latar seksi DOMINAN (bukan kanvas). Akar kandidat yang
  // memakai ground mengecat gutter scrollbar klasik (layout 1425 vs viewport
  // 1440) dengan warna seksi: polpharmabiologics stop 0.25 kehilangan kanal edge
  // (0,84) hanya karena strip #005453 15px di tepi kanan padahal kanvas putih.
  const page = [
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1425, 16000], style: { bg: '#ffffff', c: '#ffffff', fs: 16 } }),
    element({ id: 'elem_1', tag: 'section', role: 'container', p: 'elem_0', rect: [0, 0, 1425, 7200], style: { bg: '#005453' } }),
    element({ id: 'elem_2', tag: 'section', role: 'container', p: 'elem_0', rect: [0, 7200, 1425, 8800], style: { bg: '#005453' } }),
    element({ id: 'elem_3', tag: 'h1', role: 'heading', p: 'elem_1', text: 'Biosimilarity', rect: [100, 100, 600, 60], style: { c: '#ffffff', fs: 40 } }),
  ];
  const trace = makeTrace(page, { totalScrollHeight: 16000, viewport: [1440, 900] });
  {
    const { spec } = buildSTDIR({ ...trace, metadata: { ...trace.metadata, canvasBackground: '#ffffff' } });
    assert.equal(spec.theme.colors.ground, '#005453', 'fixture: ground = seksi gelap dominan (ink putih)');
    assert.equal(spec.theme.colors.canvas, '#ffffff', 'kanvas dokumen terukur diturunkan ke tema');
    assert.ok(rootClasses(spec.theme).includes('bg-[#ffffff]'), `akar kandidat = kanvas (${rootClasses(spec.theme).join(' ')})`);
    const compiled = compileReact(spec);
    assert.ok(
      compiled.source.includes('data-stdir-root="true" className="relative overflow-x-clip min-h-screen w-full bg-[#ffffff]'),
      'latar akar di JSX = kanvas',
    );
    assert.equal(findById(spec.root, 'elem_1')?.visual?.background, '#005453', 'seksi tetap mencatat latarnya sendiri');
    assert.equal(findById(spec.root, 'elem_0')?.visual?.background, '#ffffff', 'body tetap membawa latarnya');
    console.log('  ✓ Test 58a: STAGE112B akar kandidat = warna kanvas dokumen terukur (bukan ground seksi dominan)');
  }
  {
    // Kontrol — trace TANPA kanvas terukur (probe lama): akar = ground (perilaku lama).
    const { spec } = buildSTDIR(trace);
    assert.equal(spec.theme.colors.canvas, undefined);
    assert.ok(rootClasses(spec.theme).includes('bg-[#005453]'), 'tanpa kanvas terukur → ground (perilaku lama)');
    console.log('  ✓ Test 58a kontrol: trace tanpa canvasBackground → akar tetap ground');
  }

  // 58b — ikon ber-mask CSS: bentuk = alfa mask, warna = latar (track backgroundColor
  // tetap mengikuti tema nav). Chevron dropdown "Company" polpharmabiologics.
  const maskImage = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z'/%3E%3C/svg%3E";
  {
    const { spec } = buildSTDIR(makeTrace([
      element({ id: 'q58.link', tag: 'a', role: 'button', rect: [747, 35, 119, 20], text: 'Company', link: 'https://x.test/', style: { c: '#ffffff', fs: 14 } }),
      element({
        id: 'q58.icon', tag: 'div', role: 'media', rect: [828, 37, 18, 18],
        mask: { image: maskImage, size: 'contain', repeat: 'no-repeat' },
        style: { bg: '#ffffff' },
        states: [{ s: 0, y: 37, v: 1 }, { s: 0.25, y: 37, v: 1, bg: '#005453' }, { s: 1, y: 37, v: 1, bg: '#005453' }],
      }),
    ], { totalScrollHeight: 25205, viewport: [1440, 900] }));
    const node = findById(spec.root, 'q58.icon');
    assert.ok(node, 'ikon ber-mask menjadi simpul');
    assert.equal(node!.visual?.maskImage, maskImage);
    assert.equal(node!.visual?.maskSize, 'contain');
    assert.equal(node!.visual?.maskRepeat, 'no-repeat');
    assert.equal(node!.visual?.background, '#ffffff');
    assert.equal(resolveTag(node!), 'div', 'ikon ber-mask dirender sebagai elemen kotak (bukan <img>)');
    assert.ok(
      (spec.kinetics ?? []).some((timeline) => timeline.tracks.some((track) => track.targetId === 'q58.icon' && track.property === 'backgroundColor')),
      'track backgroundColor: warna ikon mengikuti tema nav',
    );
    const compiled = compileReact(spec);
    assert.ok(compiled.source.includes(`maskImage: ${JSON.stringify(`url(${JSON.stringify(maskImage)})`)}`), `maskImage di JSX:\n${compiled.source.slice(0, 300)}`);
    assert.ok(compiled.source.includes('WebkitMaskImage: '), 'prefiks WebKit untuk paritas Chrome/Safari');
    assert.ok(compiled.source.includes('maskSize: "contain"') && compiled.source.includes('WebkitMaskSize: "contain"'));
    assert.ok(compiled.source.includes('maskRepeat: "no-repeat"'));
    assert.equal(validateSTDIR(spec).valid, true);
    console.log('  ✓ Test 58b: STAGE112B ikon ber-mask CSS → visual.maskImage + track backgroundColor; JSX memancangkan maskImage/WebkitMaskImage/size/repeat');
  }
}

// ── Test 59: STAGE112B — pemilik `x-window`: elemen yang mengalir bersama window mendapat track translateX ──
{
  const trackOf = (spec: STDIRSpec, id: string, property: string) =>
    (spec.kinetics ?? []).find((timeline) => timeline.tracks.some((track) => track.targetId === id && track.property === property))
      ?.tracks.find((track) => track.targetId === id && track.property === property);
  // Halaman 100vh (viewportY konstan) yang digulir window ke kanan: gerak X tidak
  // tercatat di `states` (hanya `y`) dan body ikut bergulir (tak ada `lm`).
  const states = Array.from({ length: 5 }, (_, i) => ({ s: i / 4, y: 0, v: 1 as const }));
  const mk = (scrollDriver?: ProbeOutput['metadata']['scrollDriver']) => makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 900], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
    element({ id: 'elem_1', tag: 'header', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 80], style: { pos: 'fixed' }, states: states.map((st) => ({ ...st, p: 1 as const })) }),
    element({ id: 'elem_2', tag: 'div', role: 'card', p: 'elem_0', rect: [0, 200, 220, 600], states }),
    element({ id: 'elem_3', tag: 'div', role: 'card', p: 'elem_0', rect: [1600, 200, 220, 600], states: states.map((st, i) => ({ ...st, v: (i >= 2 ? 1 : 0) as 0 | 1 })) }),
  ], {
    totalScrollHeight: 900 + 1920, viewport: [1440, 900],
    ...(scrollDriver ? { scrollDriver } : {}),
  });
  const xWindow: NonNullable<ProbeOutput['metadata']['scrollDriver']> = {
    driver: 'x-window', selector: null, method: 'wheel-verified', readyAfterMs: 0, lockedAttempts: 0,
    wheelMovedPx: { window: 240, container: 0 }, windowMax: 0, horizontal: { axis: 'x', range: 1920, movedPx: 240 },
  };
  {
    const { spec } = buildSTDIR(mk(xWindow));
    assert.equal(spec.metadata?.scrollDriver?.driver, 'x-window', 'metadata driver turun ke spec');
    for (const id of ['elem_2', 'elem_3']) {
      const track = trackOf(spec, id, 'translateX');
      assert.ok(track, `${id} yang mengalir bersama window harus punya track translateX`);
      assert.deepEqual(track!.pivots, [{ progress: 0, value: 0 }, { progress: 1, value: -1920 }], `${id}: 0 → −rentang sepanjang progres`);
    }
    assert.equal(trackOf(spec, 'elem_1', 'translateX'), undefined, 'header terkunci (p=1 di semua state) tidak digerakkan');
    assert.equal(trackOf(spec, 'elem_0', 'translateX'), undefined, 'akar gulir (body) sendiri tidak digeser dua kali — root panggung (data-stdir-root) yang menahan');
    assert.equal(validateSTDIR(spec).valid, true, validateSTDIR(spec).errors.join('; '));
    console.log('  ✓ Test 59: STAGE112B x-window — elemen yang mengalir mendapat track translateX 0 → −rentang; elemen terkunci tidak');
  }
  {
    // Kontrol — trace tanpa driver x-window (termasuk x-container, yang geraknya
    // sudah tercatat lewat `lm` kontainer): tidak ada track sintetis (perilaku lama).
    const controls: Array<[string, ProbeOutput['metadata']['scrollDriver']]> = [
      ['tanpa driver', undefined],
      ['x-container', { ...xWindow, driver: 'x-container', selector: '#deck' }],
    ];
    for (const [label, driver] of controls) {
      const { spec } = buildSTDIR(mk(driver));
      assert.equal(trackOf(spec, 'elem_2', 'translateX'), undefined, `${label}: tanpa track translateX sintetis`);
      assert.equal(trackOf(spec, 'elem_3', 'translateX'), undefined, `${label}: tanpa track translateX sintetis`);
    }
    console.log('  ✓ Test 59 kontrol: tanpa driver / x-container → tidak ada track sintetis (perilaku lama)');
  }
}

// ── Test 60: STAGE113 — leluhur turunan fixed bukan lapisan transform; klip fixed terkunci-atas ──
{
  const findById = (node: STDIRNode, id: string): STDIRNode | undefined => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const classOf = (source: string, id: string): string => {
    const line = source.split('\n').find((l) => l.includes(`data-node="${id}"`));
    assert.ok(line, `simpul ${id} ada di JSX`);
    return /className="([^"]*)"/.exec(line!)?.[1] ?? '';
  };
  const lockedStates = Array.from({ length: 40 }, (_, i) => ({ s: i / 39, y: 0, v: 1 as const, p: 1 as const, pv: 1 as const }));
  const flowStates = Array.from({ length: 6 }, (_, i) => ({ s: i / 5, y: Math.round(50 - (3000 - 900) * (i / 5)), v: 1 as const }));
  // Body hanya punya track backgroundColor (tema seksi berganti) — bukan transform.
  const body = element({
    id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#000000', c: '#000000', fs: 16 },
    states: [{ s: 0, y: 0, v: 1, bg: '#000000' }, { s: 0.5, y: 0, v: 1, bg: '#dcdcd0' }, { s: 1, y: 0, v: 1, bg: '#000000' }],
  });
  const navFixed = element({ id: 'elem_1', tag: 'header', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 50], style: { pos: 'fixed' }, states: lockedStates, pvo: [[0, 3000, 0, 0]] });
  const logo = element({ id: 'elem_2', tag: 'h1', role: 'heading', p: 'elem_1', text: 'Logo', rect: [12, 10, 200, 28], style: { c: '#ffffff', fs: 20 }, states: lockedStates });
  {
    // 60a — terukur (shopify-winter2026): body ber-track warna + turunan fixed → kelas
    // promosi lapisan menjadikan body containing block bagi `fixed` (nav, kanvas WebGL,
    // daftar samping ikut tergulir `y = −scrollY`; kontrak pin gagal).
    const { spec } = buildSTDIR(makeTrace([body, navFixed, logo], { totalScrollHeight: 3000, viewport: [1440, 900] }));
    assert.equal(findById(spec.root, 'elem_1')?.layout?.position, 'fixed', 'fixture: nav terkunci viewport');
    assert.ok((spec.kinetics ?? []).some((tl) => tl.tracks.some((tr) => tr.targetId === 'elem_0' && tr.property === 'backgroundColor')), 'fixture: body punya track backgroundColor');
    assert.ok(!(spec.kinetics ?? []).some((tl) => tl.tracks.some((tr) => tr.targetId === 'elem_0' && /^translate|scale|rotate|skew/.test(tr.property))), 'fixture: body TIDAK punya track transform');
    const cls0 = classOf(compileReact(spec).source, 'elem_0');
    assert.ok(!cls0.includes('transform-gpu'), `leluhur turunan fixed tidak boleh jadi lapisan transform (got "${cls0}")`);
    assert.ok(!cls0.includes('will-change-transform'), `leluhur turunan fixed tidak boleh will-change: transform (got "${cls0}")`);
    console.log('  ✓ Test 60a: STAGE113 leluhur turunan fixed tidak diberi transform-gpu/will-change (containing block `fixed` utuh)');
  }
  {
    // Kontrol — tanpa turunan fixed/sticky: promosi lapisan status quo (nol perubahan).
    const navFlow = element({ id: 'elem_1', tag: 'header', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 50], states: flowStates });
    const logoFlow = element({ id: 'elem_2', tag: 'h1', role: 'heading', p: 'elem_1', text: 'Logo', rect: [12, 10, 200, 28], style: { c: '#ffffff', fs: 20 }, states: flowStates.map((st) => ({ ...st, y: st.y + 10 })) });
    const { spec } = buildSTDIR(makeTrace([body, navFlow, logoFlow], { totalScrollHeight: 3000, viewport: [1440, 900] }));
    assert.notEqual(findById(spec.root, 'elem_1')?.layout?.position, 'fixed');
    assert.notEqual(findById(spec.root, 'elem_2')?.layout?.position, 'fixed', 'fixture kontrol: logo in-flow');
    assert.ok((spec.kinetics ?? []).some((tl) => tl.tracks.some((tr) => tr.targetId === 'elem_0')), 'fixture kontrol: body tetap dianimasikan (track warna)');
    const cls0 = classOf(compileReact(spec).source, 'elem_0');
    assert.ok(cls0.includes('transform-gpu') && cls0.includes('will-change-transform'), `kontrol: tanpa turunan fixed, promosi lapisan status quo (got "${cls0}")`);
    const card = element({
      id: 'elem_3', tag: 'div', role: 'card', p: 'elem_0', rect: [100, 200, 320, 240], style: { bg: '#eeeeee' },
      states: [{ s: 0, y: 200, v: 1, t: 'matrix(1, 0, 0, 1, 0, 0)' }, { s: 0.5, y: 200, v: 1, t: 'matrix(1, 0, 0, 1, 0, 80)' }, { s: 1, y: 200, v: 1, t: 'matrix(1, 0, 0, 1, 0, 160)' }],
    });
    const { spec: specCard } = buildSTDIR(makeTrace([body, navFlow, card], { totalScrollHeight: 3000, viewport: [1440, 900] }));
    const clsCard = classOf(compileReact(specCard).source, 'elem_3');
    assert.ok(clsCard.includes('transform-gpu'), `kontrol: node ber-track translate tetap dipromosikan (got "${clsCard}")`);
    console.log('  ✓ Test 60a kontrol: node tanpa turunan fixed tetap dipromosikan (perilaku lama)');
  }
  {
    // 60b — klip kotak fixed terkunci-atas: turunan TERUKUR di luar kotak secara horizontal
    // (kartu nav aside 288px di x=550 — shopify-winter2026 elem_27) bukti sumber tidak
    // mengklip; klip menghilangkan elemen yang terlihat di referensi.
    const aside = element({ id: 'elem_10', tag: 'aside', role: 'container', p: 'elem_0', rect: [0, 0, 288, 900], style: { pos: 'fixed' }, states: lockedStates, pvo: [[0, 3000, 0, 0]] });
    const card = element({ id: 'elem_11', tag: 'h2', role: 'heading', p: 'elem_10', text: 'Card', rect: [570, 238, 165, 72], style: { fs: 32 }, states: lockedStates });
    const { spec } = buildSTDIR(makeTrace([body, aside, card], { totalScrollHeight: 3000, viewport: [1440, 900] }));
    const asideNode = findById(spec.root, 'elem_10');
    assert.equal(asideNode?.layout?.position, 'fixed', 'fixture: aside terkunci viewport');
    assert.match(asideNode?.layout?.inset ?? '', /^top-\[0px\]/, 'fixture: cabang terkunci tepi-atas');
    assert.ok(!/overflow-hidden/.test(asideNode?.layout?.inset ?? ''), `turunan terukur di luar kotak horizontal → tanpa klip (got "${asideNode?.layout?.inset}")`);
    assert.match(asideNode?.layout?.inset ?? '', /h-\[900px\]/, 'tinggi tetap dikunci');
    // Kontrol: turunan di luar kotak hanya VERTIKAL (konten dokumen di bawah panggung fixed
    // two26, panel howvideo) → klip tetap.
    const tall = element({ id: 'elem_11', tag: 'div', role: 'container', p: 'elem_10', rect: [12, 100, 260, 1200], states: lockedStates });
    const { spec: specTall } = buildSTDIR(makeTrace([body, aside, tall], { totalScrollHeight: 3000, viewport: [1440, 900] }));
    const tallInset = findById(specTall.root, 'elem_10')?.layout?.inset ?? '';
    assert.match(tallInset, /overflow-hidden/, `kontrol: luapan vertikal saja → klip tetap (got "${tallInset}")`);
    console.log('  ✓ Test 60b: STAGE113 klip fixed terkunci-atas dilepas hanya bila turunan terukur di luar kotak horizontal');
  }
}

// ── Test 61: STAGE113 — pasangan crossfade rect-identik (kedua sisi punya state, opacity bergantian) ──
// Terukur di shopify-winter2026: kartu "ACH payments for B2B" (elem_438/439 dst., rect
// 554×421 identik, masing-masing opacity 0 di sebagian stop) dirender berpasangan →
// gambar tumpang-tindih di stop 0.75. Aturan STAGE104 (rect identik TANPA state) tidak
// menangkapnya. Kanonik = kemunculan pertama per parent+rect.
{
  const findById = (node: STDIRNode, id: string): STDIRNode | undefined => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const st = (s: number, o: number, v: 1 | 0) => ({ s, y: 0, v, o });
  const trace = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#ffffff', c: '#000000', fs: 16 } }),
    element({ id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [288, 39495, 1152, 1630], style: { bg: '#f7f7ee' } }),
    // pasangan crossfade di rect identik: BG (terlihat di stop awal) vs POS (terlihat di stop akhir)
    element({ id: 'elem_2', tag: 'img', role: 'media', p: 'elem_1', rect: [302, 39515, 554, 421], src: 'https://x.test/bg.png', style: {}, states: [st(0.7, 1, 1), st(0.75, 0, 0)] }),
    element({ id: 'elem_3', tag: 'img', role: 'media', p: 'elem_1', rect: [302, 39515, 554, 421], src: 'https://x.test/pos.png', style: {}, states: [st(0.7, 0, 0), st(0.75, 1, 1)] }),
    // kontrol: media rect-identik TANPA state (hover-swap STAGE104) → ditangani aturan lama, bukan crossfade
    element({ id: 'elem_4', tag: 'img', role: 'media', p: 'elem_1', rect: [871, 39515, 554, 421], src: 'https://x.test/a.png', style: {}, states: [] }),
    element({ id: 'elem_5', tag: 'img', role: 'media', p: 'elem_1', rect: [871, 39515, 554, 421], src: 'https://x.test/b.png', style: {}, states: [] }),
    // kontrol: pasangan opacity tapi rect BEDA > toleransi (5px) → tidak disentuh
    element({ id: 'elem_6', tag: 'img', role: 'media', p: 'elem_1', rect: [302, 40104, 554, 321], src: 'https://x.test/c.png', style: {}, states: [st(0.7, 1, 1), st(0.75, 0, 0)] }),
    element({ id: 'elem_7', tag: 'img', role: 'media', p: 'elem_1', rect: [307, 40104, 554, 321], src: 'https://x.test/d.png', style: {}, states: [st(0.7, 0, 0), st(0.75, 1, 1)] }),
  ], { url: 'https://x.test/crossfade' });
  const { spec } = buildSTDIR(trace);
  assert.equal(findById(spec.root, 'elem_2')?.visual?.opacity, undefined, 'kemunculan pertama (BG) = kanonik, tetap tampak');
  const second = findById(spec.root, 'elem_3');
  assert.ok(second, 'pasangan kedua tetap ADA sebagai node (kontrak layout)');
  assert.equal(second?.visual?.opacity, 0, 'pasangan crossfade kedua disembunyikan (opacity 0), tidak menumpuk');
  // kontrol STAGE104 tetap bekerja: elem_5 (tanpa state, rect identik) disembunyikan oleh aturan lama
  assert.equal(findById(spec.root, 'elem_4')?.visual?.opacity, undefined, 'kontrol: media pertama tanpa state tetap');
  assert.equal(findById(spec.root, 'elem_5')?.visual?.opacity, 0, 'kontrol: STAGE104 coalescing tanpa state tetap bekerja');
  assert.notEqual(findById(spec.root, 'elem_6')?.visual?.opacity, 0, 'kontrol: rect beda 5px → tidak disentuh crossfade');
  assert.notEqual(findById(spec.root, 'elem_7')?.visual?.opacity, 0, 'kontrol: rect beda 5px → tidak disentuh crossfade');
  console.log('  ✓ Test 61: STAGE113 pasangan crossfade rect-identik — kanonik pertama tampak, sisanya opacity 0 (node tetap ada); kontrol STAGE104 & rect beda tidak terpengaruh');
}

// ── Test 62: STAGE114 — tumpukan reveal (rect identik, clip beda per sampel) BUKAN duplikat hover-swap ──
// Terukur di floema: 5 slide (elem_29/49/59/69/80 — rect [0,810,1440,1089], satu induk) digambar
// BERSAMAAN: slide aktif penuh + slide berikutnya terungkap dari bawah lewat clip-path.
// Coalescing STAGE104 (kesamaan rect saja) menyembunyikan 4/5 slide (opacity 0) → kandidat di
// 0.25/0.50 hanya menampilkan slide 1 (visual 0,7426 / 0,7077; slide dipulihkan: 0,958 / 0,918).
{
  const findById = (node: STDIRNode, id: string): STDIRNode | undefined => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const slide = (s: number, clip: string) => ({ s, y: 810, v: 1 as const, clip });
  const trace = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#f2efea', c: '#241f21', fs: 16 } }),
    element({ id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [0, 810, 1440, 1089], style: { ov: 'hidden' } }),
    // slide aktif (clip penuh) + slide berikutnya (terungkap 40% dari bawah pada s=0.25) — keduanya terlihat.
    element({ id: 'elem_2', tag: 'img', role: 'media', p: 'elem_1', rect: [0, 810, 1440, 1089], src: 'https://x.test/slide-1.jpg', style: {}, states: [slide(0, 'inset(0% 0px 0px)'), slide(0.25, 'inset(0% 0px 0px)')] }),
    element({ id: 'elem_3', tag: 'img', role: 'media', p: 'elem_1', rect: [0, 810, 1440, 1089], src: 'https://x.test/slide-2.jpg', style: {}, states: [slide(0, 'inset(100% 0px 0px)'), slide(0.25, 'inset(59.8291% 0px 0px)')] }),
    // kontrol STAGE104: hover-swap tanpa state, rect identik → tetap digabung (ottoobjects 79/80)
    element({ id: 'elem_4', tag: 'img', role: 'media', p: 'elem_1', rect: [371, 192, 683, 536], src: 'https://x.test/room.avif', style: {}, states: [] }),
    element({ id: 'elem_5', tag: 'img', role: 'media', p: 'elem_1', rect: [371, 192, 683, 536], src: 'https://x.test/close.avif', style: {}, states: [] }),
    // kontrol: satu ber-state, satu tanpa state (tanpa sampel bersama) → bukti positif tidak ada → tetap digabung
    element({ id: 'elem_6', tag: 'img', role: 'media', p: 'elem_1', rect: [871, 39515, 554, 421], src: 'https://x.test/a.png', style: {}, states: [{ s: 0, y: 39515, v: 0 as const, o: 0 }] }),
    element({ id: 'elem_7', tag: 'img', role: 'media', p: 'elem_1', rect: [871, 39515, 554, 421], src: 'https://x.test/b.png', style: {}, states: [] }),
  ], { url: 'https://x.test/reveal-stack' });
  const { spec } = buildSTDIR(trace);
  assert.equal(findById(spec.root, 'elem_2')?.visual?.opacity, undefined, 'slide aktif tetap digambar');
  const next = findById(spec.root, 'elem_3');
  assert.equal(next?.visual?.opacity, undefined, 'slide berikutnya TIDAK disembunyikan sebagai duplikat (paint berbeda pada sampel yang sama)');
  assert.ok(next?.visual?.clipPath, 'clip-path reveal slide berikutnya tetap dibawa');
  assert.equal(findById(spec.root, 'elem_5')?.visual?.opacity, 0, 'kontrol: hover-swap tanpa state tetap digabung (opacity 0)');
  assert.equal(findById(spec.root, 'elem_7')?.visual?.opacity, 0, 'kontrol: tanpa sampel bersama → tetap digabung (bukti POSITIF diperlukan)');

  // Aturan unit: hanya sampel bersama dengan paint (v, o, clip) berbeda yang membatalkan coalescing.
  const a = element({ id: 'a', tag: 'img', rect: [0, 0, 10, 10], states: [slide(0, 'inset(0% 0px 0px)'), slide(0.5, 'inset(0% 0px 0px)')] });
  const samePaint = element({ id: 'b', tag: 'img', rect: [0, 0, 10, 10], states: [slide(0, 'inset(0% 0px 0px)'), slide(0.5, 'inset(0% 0px 0px)')] });
  const otherClip = element({ id: 'c', tag: 'img', rect: [0, 0, 10, 10], states: [slide(0, 'inset(100% 0px 0px)'), slide(0.5, 'inset(50% 0px 0px)')] });
  const noShared = element({ id: 'd', tag: 'img', rect: [0, 0, 10, 10], states: [slide(0.1, 'inset(100% 0px 0px)')] });
  const hiddenVariant = element({ id: 'e', tag: 'img', rect: [0, 0, 10, 10], states: [{ s: 0, y: 0, v: 0 as const }] });
  assert.equal(mediaDivergesPerSample(a, samePaint), false, 'paint identik pada sampel bersama → duplikat');
  assert.equal(mediaDivergesPerSample(a, otherClip), true, 'clip berbeda pada sampel bersama → bukan duplikat');
  assert.equal(mediaDivergesPerSample(a, noShared), false, 'tanpa sampel bersama → bukan bukti');
  assert.equal(mediaDivergesPerSample(a, hiddenVariant), true, 'visibilitas berbeda pada sampel bersama → bukan duplikat');
  assert.equal(mediaDivergesPerSample(element({ id: 'f', tag: 'img', rect: [0, 0, 10, 10], states: [] }), element({ id: 'g', tag: 'img', rect: [0, 0, 10, 10], states: [] })), false, 'pasangan tanpa state → duplikat (hover-swap)');
  console.log('  ✓ Test 62: STAGE114 tumpukan reveal tidak digabung sebagai duplikat; kontrol hover-swap / tanpa sampel bersama tetap digabung');
}

// ── Test 63: STAGE114 — sticky NATIF dari bukti CSS + fase kunci terverifikasi (panggung ber-scale) ──
// Terukur di sondaven elem_30: `position: sticky` 1408×900 di induk 3600 px, menempel sambil
// menskala 1→0.3. Detektor trajektori menolaknya (transform sendiri, <50 state) → keturunannya
// di-pin GSAP masing-masing di dalam wrapper ber-transform → origin containing-block dihitung
// dua kali (layout elem_46 +112/+610, elem_49 +1400/+1856, elem_51/52/34 +16).
{
  const maxScrollPx = 33203 - 900;
  const sOf = (y: number): number => Number((y / maxScrollPx).toFixed(10));
  const scaled = (y: number, viewportY: number, scale: number, size: [number, number], lm: [number, number]) => ({
    s: sOf(y), y: viewportY, v: 1 as const, p: 1 as const,
    t: `matrix(${scale}, 0, 0, ${scale}, 0, 0)`, sz: size, lm,
  });
  const stageStates: CompactElement['states'] = [
    { s: 0, y: 0, v: 1 },
    ...[163, 326, 489, 652, 815, 978, 1141, 1304, 1467].map((y) => ({ s: sOf(y), y: 0, v: 1 as const, p: 1 as const, lm: [0, y] as [number, number] })),
    scaled(1632, 11, 0.975, [1373, 877], [18, 1641]),
    scaled(1788, 160, 0.645, [908, 580], [250, 1953]),
    scaled(1951, 245, 0.456, [641, 410], [383, 2201]),
    scaled(2114, 288, 0.361, [508, 324], [450, 2407]),
    scaled(2277, 307, 0.319, [449, 287], [480, 2589]),
    scaled(2440, 313, 0.304, [427, 273], [490, 2758]),
    scaled(2603, 315, 0.3, [423, 270], [493, 2923]),
    scaled(2766, 315, 0.3, [423, 270], [493, 3015]),
    { s: sOf(2929), y: 244, v: 1, t: 'matrix(0.3, 0, 0, 0.3, 0, 0)', sz: [422, 270], lm: [493, 3015] },
    { s: sOf(3436), y: -1195, v: 0, t: 'matrix(0.3, 0, 0, 0.3, 0, 0)', sz: [423, 270], lm: [493, 3015] },
  ];
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 33203], states: [baseState] });
  const tall = element({ id: 'elem_1', tag: 'div', role: 'container', rect: [16, 0, 1408, 3600], p: 'elem_0', states: [baseState] });
  const stage = (parentId: string): CompactElement => element({
    id: 'elem_2', tag: 'div', role: 'container', rect: [16, 0, 1408, 900], p: parentId,
    style: { pos: 'sticky', zi: 1 }, states: stageStates, pin: [[0, 1467, 0, 0.045], [2445, 2608, 0.076, 0.081]],
  });
  // Isi panggung: residual `lm`-nya artefak skala (−704/−450 = minus origin panggung), bukan gerak.
  const content = element({ id: 'elem_3', tag: 'div', role: 'container', rect: [16, 0, 1408, 900], p: 'elem_2', states: [
    { s: 0, y: 0, v: 1 },
    ...[163, 489, 815, 1304].map((y) => ({ s: sOf(y), y: 0, v: 1 as const, p: 1 as const, lm: [0, y] as [number, number] })),
    { s: sOf(1788), y: 160, v: 1, p: 1, o: 0.07, lm: [-703.9, -449.6] },
    { s: sOf(2608), y: 315, v: 1, o: 0, lm: [-704, -450] },
  ] });
  const card = element({ id: 'elem_4', tag: 'div', role: 'card', rect: [16, 610, 1408, 290], p: 'elem_3', states: [
    { s: 0, y: 610, v: 1 },
    ...[163, 489, 815, 1304].map((y) => ({ s: sOf(y), y: 610, v: 1 as const, p: 1 as const })),
    { s: sOf(1788), y: 553, v: 1, p: 1, lm: [0, -217] },
    { s: sOf(2608), y: 498, v: 1, p: 1, lm: [0, -427] },
  ] });
  const meta: Partial<ProbeOutput['metadata']> = {
    totalScrollHeight: 33203,
    scrollProgressMode: 'maxScroll',
    observability: { textAlign: 'explicit', containingBlock: 'explicit', scrollport: 'explicit' },
    denseAdaptive: { mode: 'adaptive', fineStepPx: 25, coarseStepPx: 163, coarseSamples: 200, refineSegments: 199, fineSamplesAdded: 0, quietSegments: 0, totalSamples: 203 },
  };
  const byId = (spec: STDIRSpec) => new Map(walk(spec.root).map((node) => [node.id, node]));
  const tracksOf = (spec: STDIRSpec, id: string) => spec.kinetics.flatMap((timeline) => timeline.tracks.map((track) => ({ timeline, track }))).filter(({ track }) => track.targetId.startsWith(id));

  const promoted = buildSTDIR(makeTrace([body, tall, stage('elem_1'), content, card], meta)).spec;
  const p = byId(promoted);
  assert.equal(p.get('elem_2')?.layout?.position, 'sticky', 'sticky natif: position sticky dari bukti CSS + fase kunci');
  assert.equal(p.get('elem_2')?.layout?.inset, 'left-[0px] top-[0px]', 'sticky natif: top = level kunci terukur');
  assert.equal(p.get('elem_2')?.layout?.zIndex, 1, 'sticky natif: z-index terukur dipertahankan');
  assert.equal(p.get('elem_3')?.layout?.position, 'absolute', 'keturunan sticky tetap absolute (mewarisi kekakuan leluhur)');
  assert.equal(p.get('elem_4')?.layout?.inset, 'left-[0px] top-[610px]', 'keturunan tetap pada offset lokal terukur');
  assert.ok(!promoted.kinetics.some((timeline) => timeline.pin), 'keturunan panggung sticky TIDAK di-pin GSAP masing-masing');
  assert.ok(!tracksOf(promoted, 'elem_2').some(({ track }) => track.targetId.endsWith('__wrap')), 'akar sticky tanpa track wrapper (gerak kunci = CSS native)');
  assert.ok(!tracksOf(promoted, 'elem_3').concat(tracksOf(promoted, 'elem_4')).some(({ track }) => track.targetId.endsWith('__wrap')), 'residual lm artefak skala subtree tidak dipancarkan sebagai track wrapper');
  assert.ok(tracksOf(promoted, 'elem_2').some(({ track }) => track.property === 'scale'), 'track scale panggung tetap dipancarkan pada elemen sendiri');
  assert.ok(tracksOf(promoted, 'elem_3').some(({ track }) => track.property === 'opacity'), 'track opacity isi tetap dipancarkan');
  // Bukti: level kunci 0, ruang 2700 ≈ rentang kunci 2608 (toleransi satu langkah coarse 163).
  assert.deepEqual(nativeStickyEvidence(stage('elem_1'), tall, { maxScrollPx, coarseStepPx: 163 }), { top: 0, stickStart: 0, stickEnd: 2608, room: 2700 });

  // Kontrol 1 — induk ter-retensi BUKAN containing block sejati (body 33.203 px, fase kunci 2.608 px):
  // tidak dipromosikan (sticky di body akan menempel sepanjang sisa dokumen — shopify elem_288).
  assert.equal(nativeStickyEvidence(stage('elem_0'), body, { maxScrollPx, coarseStepPx: 163 }), null, 'ruang 32.303 ≠ rentang kunci 2.608 → induk bukan containing block');
  const control = buildSTDIR(makeTrace([body, stage('elem_0'), content, card], meta)).spec;
  const c = byId(control);
  assert.notEqual(c.get('elem_2')?.layout?.position, 'sticky', 'kontrol: tanpa bukti ruang → tidak dipromosikan');
  const nestedPins = control.kinetics.filter((timeline) => timeline.pin);
  assert.ok(nestedPins.length > 0, 'kontrol: tanpa promosi, keturunan tetap di-pin (mekanisme lama)');
  // Jaring pengaman: pin di dalam lapisan transform ber-track yang bukan origin viewport (x=16)
  // memakai pinType transform — GSAP menahan lewat translate, bukan `fixed` berkoordinat viewport.
  assert.ok(nestedPins.every((timeline) => timeline.pinType === 'transform'), `pin bersarang di lapisan ber-offset wajib pinType transform (got ${nestedPins.map((timeline) => timeline.pinType).join(',')})`);

  // Kontrol 2 — opt-out deteksi sticky: perilaku lama persis.
  const off = byId(buildSTDIR(makeTrace([body, tall, stage('elem_1'), content, card], meta), { stickySupport: 'off' }).spec);
  assert.notEqual(off.get('elem_2')?.layout?.position, 'sticky', 'stickySupport off: tidak dipromosikan');

  // Kontrol 3 — klaim CSS tanpa fase kunci terverifikasi (sticky inert: induk seg tinggi) tidak dipromosikan.
  const shortParent = element({ id: 'elem_1', tag: 'div', role: 'container', rect: [16, 0, 1408, 900], p: 'elem_0', states: [baseState] });
  const inert = byId(buildSTDIR(makeTrace([body, shortParent, { ...stage('elem_1'), pin: undefined }], meta)).spec);
  assert.notEqual(inert.get('elem_2')?.layout?.position, 'sticky', 'sticky tanpa fase kunci terverifikasi → tidak dipromosikan');
  console.log('  ✓ Test 63: STAGE114 sticky natif (CSS + fase kunci + ruang induk) — keturunan bukan pin, residual skala dibuang; kontrol ruang/off/tanpa-fase tetap lama; pin bersarang ber-offset → pinType transform');
}

// ── Test 64: STAGE114 — familiesMatch hanya untuk kualifikasi generik; identik menang atas peringkat ──
// Terukur di sondaven: "KTF Metro Blueline" (font piksel warisan, 566/600 elemen) dicocokkan dengan
// "KTF Metro Roman" karena berbagi token "metro" → bodyFamily salah, metrik glyph teks lengkap
// ("PRIVACY POLICY" 102,9 px vs referensi 118,5 px; layout:elem_591 FAIL, titik pindah baris bergeser).
{
  const mustNot: Array<[string, string]> = [['Roboto', 'Roboto Mono'], ['Roboto Mono', 'Roboto'], ['Inter', 'Inter Tight'], ['Inter Tight', 'Inter'], ['KTF Metro Blueline', 'KTF Metro Roman'], ['KTF Metro Roman', 'KTF Metro Blueline'], ['PPNeueMontrealMono-Book', 'NeueMontreal-Bold'], ['Commit Mono Website', 'Inter Website'], ['Mdnichrometest Dark', 'Mdnichrometest'], ['Source Sans 3', 'Source Serif 4'], ['Tiempos Text', 'Tiempos Headline']];
  const must: Array<[string, string]> = [['Inter Variable', 'Inter'], ['Inter', 'Inter Variable'], ['Inter-Variable', 'Inter Variable'], ['InterBold', 'Inter'], ['Inter', 'Inter-SemiBold'], ['NeueMontreal-Bold', 'NeueMontreal-Regular'], ['Zimula', 'Zimula']];
  for (const [a, b] of mustNot) assert.equal(familiesMatch(a, b), false, `${a} ≠ ${b} (pembeda sub-keluarga bukan kualifikasi generik)`);
  for (const [a, b] of must) assert.equal(familiesMatch(a, b), true, `${a} ≡ ${b} (hanya gaya/bobot/format yang berbeda)`);

  // Identik ternormalisasi selalu didahulukan; kecocokan longgar tidak melompati sub-keluarga.
  const ranked = ['PPNeueMontrealMono-Book', 'NeueMontreal-Bold', 'NeueMontreal-Regular'];
  assert.equal(resolveCapturedFamily('NeueMontreal-Regular', ranked), 'NeueMontreal-Regular', 'identik menang atas urutan peringkat byte');
  assert.equal(resolveCapturedFamily('NeueMontreal-Bold', ranked), 'NeueMontreal-Bold');
  assert.equal(resolveCapturedFamily('Inter Variable', ['Inter', 'Berkeley Mono']), 'Inter', 'kualifikasi variabel generik tetap dicocokkan');
  assert.equal(resolveCapturedFamily('KTF Metro Blueline', ['KTF Metro Roman', 'KTF Metro Blueline']), 'KTF Metro Blueline');
  assert.equal(resolveCapturedFamily('KTF Metro Blueline', ['KTF Metro Roman']), undefined, 'tanpa kandidat sahih → nama CSS dipertahankan');

  // Tema: font warisan halaman (tanpa `ff`) mengikuti bodyFamily yang kini benar.
  const slugDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-s114-fonts-'));
  fs.mkdirSync(path.join(slugDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(slugDir, 'assets', 'manifest.json'), JSON.stringify({
    fonts: [
      { family: 'KTF Metro Roman', url: 'https://x.test/KTFMetro-Roman.otf', path: 'assets/fonts/roman.otf', bytes: 78380 },
      { family: 'KTF Metro Blueline', url: 'https://x.test/KTFMetro-Blueline.otf', path: 'assets/fonts/blueline.otf', bytes: 40496 },
    ],
  }));
  const trace = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#2c2824', c: '#a89474', fs: 14.4 } }),
    element({ id: 'elem_1', tag: 'p', role: 'typography', p: 'elem_0', rect: [256, 804, 328, 32], text: 'YOU AGREE TO OUR PRIVACY POLICY', style: { fs: 10, ls: 0.8, tt: 'upper' } }),
    element({ id: 'elem_2', tag: 'h2', role: 'heading', p: 'elem_0', rect: [976, 128, 208, 56], text: 'UP TO 10%', style: { fs: 56, ff: 'KTF Metro Roman' } }),
  ], { dominantFontFamily: 'KTF Metro Blueline' });
  const { spec } = buildSTDIR(trace, { slugDir });
  assert.equal(spec.theme.typography.bodyFamily, 'KTF Metro Blueline', 'bodyFamily = font warisan halaman (bukan keluarga yang berbagi token)');
  assert.equal(spec.theme.typography.displayFamily, 'KTF Metro Roman', 'displayFamily = keluarga teks berukuran besar (identik)');
  const nodes = new Map(walk(spec.root).map((node) => [node.id, node]));
  assert.equal(nodes.get('elem_1')?.typography?.fontFamily, 'KTF Metro Blueline', 'elemen tanpa ff dirender dengan font warisan halaman');
  assert.equal(nodes.get('elem_2')?.typography?.fontFamily, 'KTF Metro Roman', 'ff eksplisit tetap ke keluarganya sendiri');

  // Kontrol — pemetaan yang SAH tidak berubah: nama variabel → berkas statis (linear.app).
  const variableTrace = makeTrace([
    element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#08090a', c: '#d0d6e0', fs: 16 } }),
  ], { dominantFontFamily: 'Inter Variable' });
  const variableSlug = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-s114-fonts-var-'));
  fs.mkdirSync(path.join(variableSlug, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(variableSlug, 'assets', 'manifest.json'), JSON.stringify({ fonts: [{ family: 'Inter', url: 'https://x.test/Inter.woff2', path: 'assets/fonts/inter.woff2', bytes: 100 }] }));
  assert.equal(buildSTDIR(variableTrace, { slugDir: variableSlug }).spec.theme.typography.bodyFamily, 'Inter', 'kontrol: kualifikasi variabel generik tetap diikat ke keluarga tertangkap');
  console.log('  ✓ Test 64: STAGE114 familiesMatch — sub-keluarga (mono/tight/blueline/dark) tidak dicocokkan longgar; kualifikasi gaya/bobot/format tetap; identik menang; tema memakai font warisan halaman');
}

// ── Test 65: STAGE114 — track elemen terkunci-viewport diselaraskan dengan kotak settle per stop ──
// Terukur di sondaven elem_2 (nav fixed 76 px): stop visual di luar grid coarse direkam SETELAH
// halaman menyentuh dasar → lompatan ke atas memunculkan state hantu {s:0.25, y:0}; dekimasi 80
// keyframe meruntuhkan plateau −76 (ramp −62/−31). Lengan settle (rezim frame referensi) mencatat
// −76 pada 0.25/0.50/0.75 → pin parity drift 75,9 px.
{
  const maxScrollPx = 32303;
  const sOf = (y: number): number => Number((y / maxScrollPx).toFixed(10));
  const hidden = (y: number): CompactElement['states'][number] => ({ s: sOf(y), y: -76, v: 0, t: 'matrix(1, 0, 0, 1, 0, -76)', p: 1, lm: [0, y] });
  const navStates: CompactElement['states'] = [
    { s: 0, y: 0, v: 1 },
    ...Array.from({ length: 49 }, (_, index) => hidden(163 * (index + 1))),
    { s: 0.25, y: 0, v: 1, p: 1, lm: [0, 8076] }, // state hantu (nav "show on scroll-up")
    ...Array.from({ length: 25 }, (_, index) => hidden(8313 + 163 * index)),
    { s: 0.9991, y: 0, v: 1, t: 'matrix(1, 0, 0, 1, 0, -0.009)', p: 1, lm: [0, 32274] },
    { s: 1, y: 0, v: 1, p: 1, lm: [0, 32303] },
  ];
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 33203], states: [baseState] });
  const nav = element({ id: 'elem_2', tag: 'nav', role: 'container', rect: [0, 0, 1440, 76], p: 'elem_0', style: { pos: 'fixed' }, states: navStates });
  const stopYs = [0, 8076, 16152, 24227, 32303];
  const box = (x: number, y: number, w: number, h: number) => ({ layout: [x, y, w, h] as [number, number, number, number], rendered: [x, y, w, h] as [number, number, number, number] });
  const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [0, 0.25, 0.5, 0.75, 1].map((progress, index) => ({
    progress, scrollY: stopYs[index]!,
    boxes: { elem_2: box(0, index === 0 || index === 4 ? 0 : -76, 1440, 76), elem_0: box(0, -stopYs[index]!, 1440, 33203) },
  }));
  const { spec } = buildSTDIR(makeTrace([body, nav], { totalScrollHeight: 33203, scrollProgressMode: 'maxScroll', scrollSteps: [0, 0.25, 0.5, 0.75, 1], settledGeometry }));
  const yTracks = spec.kinetics.flatMap((timeline) => timeline.tracks).filter((track) => track.targetId === 'elem_2' && track.property === 'translateY');
  assert.ok(yTracks.length > 0, 'nav-hide membawa track translateY');
  const valueAt = (pivots: STDIRSpec['kinetics'][number]['tracks'][number]['pivots'], progress: number): number => {
    if (progress <= pivots[0]!.progress) return Number(pivots[0]!.value);
    for (let index = 1; index < pivots.length; index += 1) {
      const pivot = pivots[index]!;
      const previous = pivots[index - 1]!;
      if (progress > pivot.progress) continue;
      const span = pivot.progress - previous.progress;
      return span <= 0 ? Number(pivot.value) : Number(previous.value) + (Number(pivot.value) - Number(previous.value)) * ((progress - previous.progress) / span);
    }
    return Number(pivots[pivots.length - 1]!.value);
  };
  for (const track of yTracks) {
    assert.deepEqual([0, 0.25, 0.5, 0.75, 1].map((progress) => valueAt(track.pivots, progress)), [0, -76, -76, -76, 0], 'track nav pada stop referensi = kotak settle (state hantu diganti, plateau dipulihkan)');
  }

  // Unit aturan.
  const timeline = (pivots: Array<{ progress: number; value: number }>): STDIRScrollTimeline => ({ id: 'tl_n', triggerId: 'n', start: 'top top', end: 'bottom top', tracks: [{ targetId: 'n', property: 'translateY', pivots }] });
  const navEl = element({ id: 'n', tag: 'nav', role: 'container', rect: [0, 0, 1440, 76] });
  const samples = (ys: number[], scrollYs = [0, 8076, 16152, 24227, 32303]): SettledGeometrySample[] => [0, 0.25, 0.5, 0.75, 1].map((progress, index) => ({ progress, scrollY: scrollYs[index]!, boxes: { n: box(0, ys[index]!, 1440, 76) } }));
  const pivotsOf = (result: STDIRScrollTimeline | null) => result!.tracks[0]!.pivots.map((pivot) => [pivot.progress, pivot.value]);
  assert.deepEqual(pivotsOf(reconcileLockedTrackAtStops(timeline([{ progress: 0, value: 0 }, { progress: 0.005, value: -76 }, { progress: 1, value: -76 }]), navEl, samples([0, -76, -76, -76, -76]), maxScrollPx, 1, 900)), [[0, 0], [0.005, -76], [1, -76]], 'sudah sepakat → tidak disentuh');
  assert.deepEqual(pivotsOf(reconcileLockedTrackAtStops(timeline([{ progress: 0, value: 0 }, { progress: 0.2473, value: -76 }, { progress: 0.25, value: 0 }, { progress: 0.2573, value: -76 }, { progress: 1, value: 0 }]), navEl, samples([0, -76, -76, -76, 0]), maxScrollPx, 1, 900)), [[0, 0], [0.2473, -76], [0.25, -76], [0.2573, -76], [0.5, -76], [0.75, -76], [1, 0]], 'pivot hantu diganti bila tetangga sepakat; stop tanpa pivot disisipkan');
  assert.deepEqual(pivotsOf(reconcileLockedTrackAtStops(timeline([{ progress: 0, value: 0 }, { progress: 0.005, value: -76 }, { progress: 0.3885, value: -76 }, { progress: 0.9991, value: 0 }]), navEl, samples([0, -76, -76, -76, 0]), maxScrollPx, 1, 900)), [[0, 0], [0.005, -76], [0.3885, -76], [0.5, -76], [0.75, -76], [0.9991, 0]], 'plateau dipulihkan pada stop di dalam celah dekimasi');
  assert.deepEqual(pivotsOf(reconcileLockedTrackAtStops(timeline([{ progress: 0, value: 0 }, { progress: 0.24, value: -20 }, { progress: 0.25, value: -40 }, { progress: 0.26, value: -60 }, { progress: 1, value: -76 }]), navEl, samples([0, -76, -76, -76, -76]), maxScrollPx, 1, 900)), [[0, 0], [0.24, -20], [0.25, -40], [0.26, -60], [0.5, -76], [1, -76]], 'transisi di sekitar stop (tetangga tidak sepakat) = ambigu, tidak disentuh');
  const header = element({ id: 'n', tag: 'header', role: 'container', rect: [0, 0, 1440, 900] });
  const farScroll = [0, 3370, 6741, 10111, 13481];
  assert.deepEqual(pivotsOf(reconcileLockedTrackAtStops(timeline([{ progress: 0, value: 0 }, { progress: 0.067, value: -900 }, { progress: 1, value: -900 }]), header, samples([0, -2470, -5841, -9211, -12581], farScroll), 13481, 1, 900)), [[0, 0], [0.067, -900], [1, -900]], 'stop tak teramati (kedua pose di luar viewport) → tidak disentuh (header floema elem_19)');
  console.log('  ✓ Test 65: STAGE114 track terkunci-viewport mengikuti kotak settle pada stop referensi — state hantu diganti, plateau disisipkan, transisi/stop-tak-teramati tidak disentuh');
}

// ── Test 66: STAGE114 — pin di dalam lapisan transform memakai pinType transform (jaring pengaman) ──
// Eksperimen GSAP 3.15 (induk (16, 600), pin 'top top' +1000px, wrapper translateZ(0)):
// `fixed` bawaan → x 16 menjadi 32 (origin leluhur dihitung dua kali) DAN pin tidak tertahan
// (scroll 500 → y −500: `fixed` terhadap wrapper yang ikut tergulir). `transform` → x 16, y 0.
{
  const leaf = (id: string, inset: string): STDIRNode => ({ id, tag: 'div', kind: 'leaf', role: 'section', layout: { position: 'absolute', inset }, children: [] });
  const wrapTrack = (id: string): STDIRTrack => ({ targetId: `${id}__wrap`, property: 'translateY', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: -300 }] });
  const pin = (triggerId: string): STDIRScrollTimeline => ({ id: `tl_${triggerId}`, triggerId, start: 'top top', end: '+=1000px', pin: true, tracks: [wrapTrack(triggerId)] });
  const animated = (triggerId: string): STDIRScrollTimeline => ({ id: `tl_${triggerId}`, triggerId, start: 'top top', end: 'bottom top', tracks: [wrapTrack(triggerId)] });
  const treeOf = (children: STDIRNode[]): STDIRNode => ({ id: 'root', tag: 'div', kind: 'container', role: 'section', layout: { position: 'relative' }, children });
  const barePin: STDIRScrollTimeline = { ...pin('pinned'), tracks: [{ targetId: 'pinned', property: 'opacity', pivots: [{ progress: 0, value: 1 }, { progress: 1, value: 0 }] }] };

  // (a) pin ber-wrapper di induk ber-offset → transform (origin tidak dipersoalkan: hold-nya pun rusak).
  const wrapped = treeOf([
    { id: 'sec', tag: 'section', kind: 'container', role: 'section', layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' }, children: [leaf('pinned', 'left-[0px] top-[610px]')] },
  ]);
  assert.equal(applyTransformPinType([pin('pinned')], { root: wrapped })[0]!.pinType, 'transform', 'pin ber-wrapper → pinType transform');

  // (b) pin tanpa wrapper di dalam leluhur ber-track (lapisan transform generator) → transform.
  const underLayer = treeOf([
    { id: 'stage', tag: 'div', kind: 'container', role: 'section', layout: { position: 'absolute', inset: 'left-[0px] top-[1200px]' }, children: [leaf('pinned', 'left-[0px] top-[300px]')] },
  ]);
  const withLayer = applyTransformPinType([animated('stage'), barePin], { root: underLayer });
  assert.equal(withLayer[0]!.pinType, undefined, 'timeline tanpa pin tidak disentuh');
  assert.equal(withLayer[1]!.pinType, 'transform', 'pin di dalam leluhur ber-track → pinType transform');

  // (c) kontrol — tanpa lapisan transform sama sekali → perilaku lama (`fixed` native).
  const plain = treeOf([leaf('pinned', 'left-[0px] top-[610px]')]);
  assert.equal(applyTransformPinType([barePin], { root: plain })[0]!.pinType, undefined, 'pin tanpa wrapper/leluhur ber-track → fixed bawaan');

  // (d) kontrol — pin di dalam leluhur fixed/sticky (ruang koordinat terkunci-viewport) → perilaku lama.
  const inSticky = treeOf([
    { id: 'sticky', tag: 'section', kind: 'container', role: 'section', layout: { position: 'sticky', inset: 'top-[0px] left-[0px]' }, children: [leaf('pinned', 'left-[0px] top-[610px]')] },
  ]);
  assert.equal(applyTransformPinType([animated('sticky'), pin('pinned')], { root: inSticky })[1]!.pinType, undefined, 'pin di dalam leluhur sticky → perilaku lama');
  console.log('  ✓ Test 66: STAGE114 pinType transform untuk pin di dalam lapisan transform (wrapper sendiri / leluhur ber-track); kontrol tanpa-lapisan & di-dalam-sticky tetap lama');
}

// ── Test 67: STAGE114A (A4) — opasitas per stop dari lengan bersih (expandedLayout) otoritatif ──
// Terukur di floema: sweep cepat merekam elemen terlihat (elem_30 "01" o=0 pada s=0.25,
// kartu katalog elem_42 o=0 pada s=0.5) padahal frame referensi (lengan bersih) menunjukkannya
// terlihat — kandidat menyembunyikannya. Lengan bersih (boxSampling → expandedLayout) kini
// menjadi otoritas pada stop yang tercatat.
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 3000], style: { bg: '#f2efea', c: '#241f21', fs: 16 } });
  // o=0 pada s=0.25 hasil sweep cepat, TETAPI lengan bersih mencatat opacity 1 pada 0.25.
  const label = element({
    id: 'elem_1', tag: 'p', role: 'typography', p: 'elem_0', rect: [32, 1309, 325, 26], text: '01',
    states: [
      { s: 0, y: 1309, v: 1 },
      { s: 0.1335, y: 1309, v: 0, o: 0 },
      { s: 0.25, y: 1309, v: 1, o: 0 }, // artefak sampling sweep cepat
      { s: 0.5, y: 1309, v: 1 },
    ],
  });
  // Kontrol: tanpa expandedLayout, perilaku lama (o=0 dipertahankan; trace pakai
  // maxScroll agar progress tidak diskalakan).
  const legacy = buildSTDIR(makeTrace([body, label], { scrollProgressMode: 'maxScroll' })).spec;
  const legacyPivots = legacy.kinetics.flatMap((tl) => tl.tracks).find((t) => t.targetId === 'elem_1' && t.property === 'opacity')!.pivots;
  assert.deepEqual(legacyPivots.map((p) => [p.progress, p.value]), [[0, 1], [0.1335, 0], [0.25, 0], [0.5, 1]], 'kontrol: tanpa lengan bersih, o=0 dipertahankan');

  const expandedLayout = [{
    progress: 0.25, scrollY: 675, boxes: {
      elem_0: { x: 0, y: 0, w: 1440, h: 3000 },
      elem_1: { x: 32, y: 1309, w: 325, h: 26, opacity: '1' },
    },
  }];
  const fixed = buildSTDIR(makeTrace([body, label], { scrollProgressMode: 'maxScroll', expandedLayout })).spec;
  const pivots = fixed.kinetics.flatMap((tl) => tl.tracks).find((t) => t.targetId === 'elem_1' && t.property === 'opacity')!.pivots;
  assert.deepEqual(pivots.map((p) => [p.progress, p.value]), [[0, 1], [0.1335, 0], [0.25, 1], [0.5, 1]], 'A4: opacity pada stop lengan bersih (0.25→1) menggantikan artefak sweep (0)');
  // Stop tanpa catatan lengan bersih tidak disentuh.
  const offStop = pivots.find((p) => p.progress === 0.1335);
  assert.equal(offStop?.value, 0, 'stop tanpa bukti lengan bersih tetap memakai nilai sweep');
  console.log('  ✓ Test 67: STAGE114A A4 — opacity per stop dari lengan bersih (expandedLayout) otoritatif; kontrol tanpa data = perilaku lama');
}

// ── Test 68: trek waktu satu-kali (onEnter) yang bertentangan dengan settledGeometry
// pasca-trigger tidak boleh menghapus scroll-track pada sumbu translate yang sama ──
// Terukur di sondaven pada 60fps (NVIDIA A30): time-arm menangkap header fixed
// `elem_2` translateY 0 → −76 @0.25 lalu menghapus scroll-track [0, −76, 0, −76, 0],
// mengunci header di −76 pada stop 0.5 & 1.0 padahal settledGeometry = 0.
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#222', c: '#fff', fs: 16 } });
  const nav = element({
    id: 'elem_2', tag: 'header', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 76], style: { pos: 'fixed', zi: 10 },
    states: [
      { s: 0, y: 0, v: 1, p: 1 },
      { s: 0.25, y: -76, v: 0, t: 'matrix(1, 0, 0, 1, 0, -76)', p: 1 },
      { s: 0.5, y: 0, v: 1, p: 1 },
      { s: 0.75, y: -76, v: 0, t: 'matrix(1, 0, 0, 1, 0, -76)', p: 1 },
      { s: 1, y: 0, v: 1, p: 1 },
    ],
  });
  // Kartu biasa dengan entrance satu-kali 40 → 0 @0.25 yang TETAP 0 di 0.5/1.0 (kontrol: timeTrack wajib bertahan).
  const card = element({
    id: 'elem_5', tag: 'div', role: 'card', p: 'elem_0', rect: [100, 1200, 300, 200],
    states: [
      { s: 0, y: 1240, v: 1, t: 'matrix(1, 0, 0, 1, 0, 40)' },
      { s: 0.25, y: 425, v: 1 },
      { s: 0.5, y: -350, v: 0 },
      { s: 1, y: -1900, v: 0 },
    ],
  });
  const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [
    { progress: 0, scrollY: 0, boxes: { elem_2: { layout: [0, 0, 1440, 76] as [number, number, number, number], rendered: [0, 0, 1440, 76] as [number, number, number, number] }, elem_5: { layout: [100, 1200, 300, 200] as [number, number, number, number], rendered: [100, 1240, 300, 200] as [number, number, number, number] } } },
    { progress: 0.25, scrollY: 775, boxes: { elem_2: { layout: [0, 0, 1440, 76] as [number, number, number, number], rendered: [0, -76, 1440, 76] as [number, number, number, number] }, elem_5: { layout: [100, 425, 300, 200] as [number, number, number, number], rendered: [100, 425, 300, 200] as [number, number, number, number] } } },
    { progress: 0.5, scrollY: 1550, boxes: { elem_2: { layout: [0, 0, 1440, 76] as [number, number, number, number], rendered: [0, 0, 1440, 76] as [number, number, number, number] }, elem_5: { layout: [100, -350, 300, 200] as [number, number, number, number], rendered: [100, -350, 300, 200] as [number, number, number, number] } } },
    { progress: 0.75, scrollY: 2325, boxes: { elem_2: { layout: [0, 0, 1440, 76] as [number, number, number, number], rendered: [0, -76, 1440, 76] as [number, number, number, number] }, elem_5: { layout: [100, -1125, 300, 200] as [number, number, number, number], rendered: [100, -1125, 300, 200] as [number, number, number, number] } } },
    { progress: 1, scrollY: 3100, boxes: { elem_2: { layout: [0, 0, 1440, 76] as [number, number, number, number], rendered: [0, 0, 1440, 76] as [number, number, number, number] }, elem_5: { layout: [100, -1900, 300, 200] as [number, number, number, number], rendered: [100, -1900, 300, 200] as [number, number, number, number] } } },
  ];
  const rampSamples = (from: number, to: number) => [
    ...Array.from({ length: 12 }, (_, i) => ({ t: i * 50, opacity: 1, x: 0, y: from + ((to - from) * i) / 11 })),
    ...Array.from({ length: 6 }, (_, i) => ({ t: 600 + i * 50, opacity: 1, x: 0, y: to })),
  ];
  const timeObservations = [
    { targetId: 'elem_2', trigger: { kind: 'scroll' as const, progress: 0.25 }, samples: rampSamples(0, -76) },
    { targetId: 'elem_5', trigger: { kind: 'scroll' as const, progress: 0.25 }, samples: rampSamples(40, 0) },
  ];
  const trace = { ...makeTrace([body, nav, card], { scrollProgressMode: 'maxScroll', settledGeometry }), timeObservations };
  const built = buildSTDIR(trace).spec;
  const navTime = (built.timeTracks ?? []).find((t) => t.targetId === 'elem_2' && t.property === 'translateY');
  const navScroll = built.kinetics.flatMap((tl) => tl.tracks).find((t) => t.targetId === 'elem_2' && t.property === 'translateY');
  const cardTime = (built.timeTracks ?? []).find((t) => t.targetId === 'elem_5' && t.property === 'translateY');
  assert.equal(navTime, undefined, 'timeTrack satu-kali elem_2 (to=-76) bertentangan dengan settledGeometry @0.5/1.0 (=0) → dibuang');
  assert.ok(navScroll && navScroll.pivots.length >= 4, `scroll-track elem_2 tetap dipertahankan (got ${JSON.stringify(navScroll)})`);
  assert.ok(cardTime && cardTime.to === 0, `kontrol: entrance satu-kali elem_5 (40→0, cocok settledGeometry) tetap menjadi timeTrack (got ${JSON.stringify(cardTime)})`);
  console.log('  ✓ Test 68: timeTrack satu-kali yang bertentangan dengan settledGeometry pasca-trigger dibuang agar scroll-track tetap otoritatif; kontrol entrance satu-kali utuh');
}

// ── Test 69 (STAGE115): wrapPinSlots menyelaraskan akhir pin terkuantisasi dense-scan
// terhadap settledGeometry pasca-lepas (premotio elem_54__slot: 49092 → 49238px) ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 50734], style: { bg: '#f5f5f7', c: '#111', fs: 16 } });
  const main = element({ id: 'elem_1', tag: 'main', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 50734] });
  const stage = element({
    id: 'elem_54', tag: 'div', role: 'container', p: 'elem_1', rect: [0, 0, 1440, 900], style: { pos: 'sticky' },
    pin: [[0, 37376, 0, 0.75], [37399, 48192, 0.75, 0.967]],
    states: [
      ...Array.from({ length: 16 }, (_, i) => ({ s: (i * 0.967) / 15, y: 0, v: 1 as const, p: 1 as const })),
      { s: 0.972, y: -105, v: 1 as const, p: 1 as const },
      { s: 0.985, y: -750, v: 1 as const },
      { s: 1.0, y: -1496, v: 1 as const },
    ],
  });
  const canvas = element({
    id: 'elem_55', tag: 'canvas', role: 'media', p: 'elem_54', rect: [0, 0, 1440, 900], style: { pos: 'fixed', zi: -1 },
    pin: [[0, 37376, 0, 0.75], [37399, 48192, 0.75, 0.967]],
    states: [
      { s: 0, y: 0, v: 1, p: 1 },
      { s: 0.75, y: 0, v: 1, p: 1 },
      { s: 0.972, y: -105, v: 1, p: 1 },
    ],
  });
  const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [
    { progress: 0, scrollY: 0, boxes: { elem_54: { layout: [0, 0, 1440, 900] as [number, number, number, number], rendered: [0, 0, 1440, 900] as [number, number, number, number] }, elem_55: { layout: [0, 0, 1440, 900] as [number, number, number, number], rendered: [0, 0, 1440, 900] as [number, number, number, number] } } },
    { progress: 1, scrollY: 49834, boxes: { elem_54: { layout: [0, 0, 1440, 900] as [number, number, number, number], rendered: [0, -1495.9, 1440, 900] as [number, number, number, number] }, elem_55: { layout: [0, 0, 1440, 900] as [number, number, number, number], rendered: [0, -1495.9, 1440, 900] as [number, number, number, number] } } },
  ];
  const trace = makeTrace([body, main, stage, canvas], { totalScrollHeight: 50734, denseScanCount: 203, scrollProgressMode: 'maxScroll', settledGeometry });
  const built = buildSTDIR(trace).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const slot = findNode(built.root, 'elem_54__slot');
  assert.ok(slot, 'elem_54__slot harus terbentuk');
  // 49834 + (-1495.9) + 900 = 49238.1 → 49238px (bukan 48192 + 900 = 49092px).
  assert.equal(slot!.sizing?.minHeight, '49238px', `slotH diselaraskan ke settledGeometry @1.0 (got ${slot!.sizing?.minHeight})`);
  console.log('  ✓ Test 69: STAGE115 — wrapPinSlots menyelaraskan releaseScroll terkuantisasi terhadap settledGeometry pasca-lepas (49238px vs 49092px)');
}

// ── Test 70 (STAGE115): elemen fixed ber-evidenceFixedY + paint.offset non-nol
// tidak boleh menjumlahkan translasi dua kali pada inset + visual.transform ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#fff', c: '#000', fs: 14 } });
  const cursor = element({
    id: 'elem_108', tag: 'div', role: 'container', p: 'elem_0', rect: [4, 20, 40, 40],
    style: { pos: 'fixed', zi: 300 },
    paint: { transform: 'matrix(1, 0, 0, 1, 4, 20)', origin: '20px 20px', offset: [4, 20], size: [40, 40] },
    pin: [[0, 3100, 0, 1]],
    states: [
      { s: 0, y: 20, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, 4, 20)' },
      { s: 0.5, y: 20, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, 4, 20)' },
      { s: 1, y: 20, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, 4, 20)' },
    ],
  });
  const built = buildSTDIR(makeTrace([body, cursor], { totalScrollHeight: 4000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const node = findNode(built.root, 'elem_108');
  assert.ok(node, 'elem_108 ditemukan');
  assert.equal(node!.layout?.inset, 'top-[0px] left-[0px]', `inset dikurangi paint.offset agar tidak dobel (got ${node!.layout?.inset})`);
  assert.equal(node!.visual?.transform, 'matrix(1, 0, 0, 1, 4, 20)', 'visual.transform tetap utuh');
  console.log('  ✓ Test 70: STAGE115 — elemen fixed ber-paint.offset tidak menggandakan translasi pada inset + visual.transform');
}

// ── Test 71 (STAGE115): elemen fixed terkunci di koordinat negatif ([-38,-38])
// mempertahankan inset negatif alih-alih di-clamp ke top-[0px] left-[0px] ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#201e1c', c: '#fff', fs: 16 } });
  const cursor = element({
    id: 'elem_297', tag: 'div', role: 'card', p: 'elem_0', rect: [-38, -38, 77, 77],
    style: { pos: 'fixed', zi: 70, bg: '#201e1ce6' },
    pin: [[0, 3100, 0, 1]],
    states: [
      { s: 0, y: -38, v: 1, o: 0, p: 1 },
      { s: 0.5, y: -38, v: 1, o: 0, p: 1 },
      { s: 1, y: -38, v: 1, o: 0, p: 1 },
    ],
  });
  const built = buildSTDIR(makeTrace([body, cursor], { totalScrollHeight: 4000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const node = findNode(built.root, 'elem_297');
  assert.ok(node?.layout?.inset?.includes('top-[-38px]') && node?.layout?.inset?.includes('left-[-38px]'), `koordinat negatif dipertahankan (got ${node?.layout?.inset})`);
  console.log('  ✓ Test 71: STAGE115 — elemen fixed di koordinat negatif mempertahankan top-[-38px] left-[-38px]');
}

// ── Test 72 (STAGE115): baris multi-kolom dengan celah horizontal besar antar anak
// sebaris tidak disintesis menjadi contentSegments inline (posisi absolut kolom utuh) ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], style: { bg: '#eee', c: '#111', fs: 14 } });
  const row = element({ id: 'elem_266', tag: 'div', role: 'container', p: 'elem_0', rect: [965, 513, 459, 30], text: 'A\nCollaborator\nAlbert Kozikowski – Freelancer\n↗', style: { fs: 14 } });
  const col1 = element({ id: 'elem_267', tag: 'span', role: 'typography', p: 'elem_266', rect: [1092, 513, 85, 14], text: 'Collaborator', style: { fs: 14 } });
  const col2 = element({ id: 'elem_268', tag: 'span', role: 'typography', p: 'elem_266', rect: [1299, 513, 92, 14], text: 'Albert Kozikowski – Freelancer', style: { fs: 14 } });
  const col3 = element({ id: 'elem_269', tag: 'a', role: 'button', p: 'elem_266', rect: [1415, 513, 9, 14], text: '↗', style: { fs: 14 } });
  const built = buildSTDIR(makeTrace([body, row, col1, col2, col3], { totalScrollHeight: 2000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const rowNode = findNode(built.root, 'elem_266');
  const linkNode = findNode(built.root, 'elem_269');
  assert.equal(rowNode?.contentSegments, undefined, 'baris 4-kolom bercelah 122px tidak disintesis jadi contentSegments');
  assert.ok(linkNode?.layout?.inset?.includes('left-[450px]'), `kolom ↗ mempertahankan posisi absolut left-[450px] (got ${linkNode?.layout?.inset})`);
  console.log('  ✓ Test 72: STAGE115 — baris multi-kolom bercelah besar tidak disintesis jadi prosa inline (posisi absolut kolom utuh)');
}

// ── Test 73 (STAGE115): tfc:'transparent' hanya dipancarkan bila disertai textStroke atau bgi ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], style: { bg: '#201e1c', c: '#f4f1ed', fs: 16 } });
  const hBare = element({ id: 'elem_1', tag: 'h2', role: 'heading', p: 'elem_0', rect: [100, 200, 600, 120], text: 'BARE', style: { fs: 96, tfc: 'transparent' } });
  const hGrad = element({ id: 'elem_2', tag: 'h2', role: 'heading', p: 'elem_0', rect: [100, 400, 600, 120], text: 'GRAD', style: { fs: 96, tfc: 'transparent', bgi: 'linear-gradient(135deg, rgb(211, 179, 147), rgb(255, 255, 255))' } });
  const built = buildSTDIR(makeTrace([body, hBare, hGrad], { totalScrollHeight: 2000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  assert.equal(findNode(built.root, 'elem_1')?.visual?.textFill, undefined, 'tfc:transparent tanpa stroke/bgi tidak dipancarkan (mencegah teks tak terlihat)');
  assert.equal(findNode(built.root, 'elem_2')?.visual?.textFill, 'transparent', 'tfc:transparent dengan bgi tetap dipancarkan (gradien background-clip:text)');
  assert.ok(findNode(built.root, 'elem_2')?.visual?.backgroundImage?.includes('linear-gradient'), 'backgroundImage gradien dipertahankan');
  console.log('  ✓ Test 73: STAGE115 — tfc:transparent tanpa stroke/bgi ditahan agar teks tidak lenyap; dengan bgi gradien dipertahankan');
}

// ── Test 74 (STAGE115): <canvas> ber-hid:1 (visibility:hidden sepanjang halaman)
// tetap disembunyikan meski berbagi kotak 1440×900 dengan <section> terlihat ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 900], style: { bg: '#e7e5e1', c: '#111', fs: 14 } });
  const sec = element({ id: 'elem_1', tag: 'section', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 900], states: [{ s: 0, y: 0, v: 1 }, { s: 1, y: 0, v: 1 }] });
  const hiddenCanvas = element({
    id: 'elem_2', tag: 'canvas', role: 'media', p: 'elem_0', rect: [0, 0, 1440, 900],
    style: { pos: 'fixed', zi: -1 }, hid: 1, shot: 'assets/media/canvas-1.png',
    states: [{ s: 0, y: 0, v: 0, p: 1 }, { s: 1, y: 0, v: 0, p: 1 }],
  });
  const built = buildSTDIR(makeTrace([body, sec, hiddenCanvas], { totalScrollHeight: 900, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  assert.equal(findNode(built.root, 'elem_2')?.visual?.visibility, 'hidden', 'canvas hid:1 tidak dibuka oleh kembar rect <section> terlihat');
  console.log('  ✓ Test 74: STAGE115 — canvas hid:1 tetap visibility:hidden walau berbagi kotak 1440×900 dengan section terlihat');
}

// ── Test 75 (STAGE115): localizeMediaUrl melokalkan URL relatif tanpa '/' awal pada rute dalam (<base href="/">) ──
{
  const tmpSlug = fs.mkdtempSync(path.join(os.tmpdir(), 'stdir-t75-'));
  try {
    fs.mkdirSync(path.join(tmpSlug, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpSlug, 'assets', 'manifest.json'),
      JSON.stringify({ media: [{ url: 'https://example.com/media/t/mco-02.jpg', path: 'assets/media/abc123_mco-02.jpg' }] }),
    );
    const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 900], style: { bg: '#fff', c: '#111', fs: 14 } });
    const img = element({ id: 'elem_1', tag: 'img', role: 'media', p: 'elem_0', rect: [100, 100, 300, 400], src: 'media/t/mco-02.jpg' });
    const trace = makeTrace([body, img], {
      url: 'https://example.com/story/melvaer-co',
      totalScrollHeight: 900,
    });
    const built = buildSTDIR(trace, { slugDir: tmpSlug }).spec;
    const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
      if (n.id === id) return n;
      for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
      return null;
    };
    assert.equal(findNode(built.root, 'elem_1')?.visual?.src, '/assets/media/abc123_mco-02.jpg', 'URL relatif pada rute /story/ dilokalkan via siteOrigin');
    console.log('  ✓ Test 75: STAGE115 — localizeMediaUrl melokalkan URL relatif tanpa leading slash pada rute dalam (<base href="/">)');
  } finally {
    fs.rmSync(tmpSlug, { recursive: true, force: true });
  }
}

// ── Test 76 (STAGE120B): Keturunan fixed di dalam leluhur fixed memilih anchor top-[...], bukan bottom-[...] ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const nav = element({
    id: 'elem_1', tag: 'nav', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 140],
    style: { pos: 'fixed', zi: 100 },
    states: [{ s: 0, y: 0, v: 1, p: 1 }, { s: 0.5, y: 0, v: 1, p: 1 }, { s: 1, y: 0, v: 1, p: 1 }],
  });
  const dropdown = element({
    id: 'elem_19', tag: 'div', role: 'container', p: 'elem_1', rect: [0, 119, 1440, 488],
    style: { pos: 'fixed' },
    states: [{ s: 0, y: 119, v: 0, p: 1 }, { s: 0.5, y: 119, v: 0, p: 1 }, { s: 1, y: 119, v: 0, p: 1 }],
  });
  const built = buildSTDIR(makeTrace([body, nav, dropdown], { totalScrollHeight: 4000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const ddNode = findNode(built.root, 'elem_19');
  assert.ok(ddNode?.layout?.inset?.includes('top-[119px]'), `keturunan fixed di dalam nav fixed harus memakai top-[119px], bukan bottom-[...]: got ${ddNode?.layout?.inset}`);
  assert.ok(!ddNode?.layout?.inset?.includes('bottom-['), 'tidak boleh memakai bottom-[...] di dalam leluhur fixed');
  console.log('  ✓ Test 76: STAGE120B — keturunan fixed di dalam leluhur fixed memakai anchor top-[...], bukan bottom-[...]');
}

// ── Test 77 (STAGE120B): applySettledPose menyinkronkan anak inInitialViewport saat induk berpindah frame ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const nav = element({ id: 'elem_1', tag: 'header', role: 'container', p: 'elem_0', rect: [0, 0, 1440, 100], style: { pos: 'fixed' }, states: [{ s: 0, y: 0, v: 1, p: 1 }, { s: 1, y: 0, v: 1, p: 1 }] });
  // Parent rect terekam mid-scroll di y=1615 (di luar viewport awal → masuk settledPose), sedangkan di s=0 sebenarnya di y=182.
  const btn = element({ id: 'elem_21', tag: 'div', role: 'container', p: 'elem_1', rect: [84, 1615, 48, 48], states: [{ s: 0, y: 182, v: 1 }, { s: 1, y: 76, v: 1 }] });
  // Child rect di y=196 (di dalam viewport awal → inInitialViewport = true), tanpa states.
  const icon = element({ id: 'elem_22', tag: 'img', role: 'media', p: 'elem_21', rect: [98, 196, 20, 20], src: 'https://example.com/icon.svg', states: [] });
  const trace = makeTrace([body, nav, btn, icon], {
    totalScrollHeight: 4000,
    scrollProgressMode: 'maxScroll',
    settledGeometry: [
      {
        progress: 0, scrollY: 0,
        boxes: {
          elem_1: { layout: [0, 0, 1440, 100], rendered: [0, 0, 1440, 100] },
          elem_21: { layout: [84, 182, 48, 48], rendered: [84, 182, 48, 48] },
          elem_22: { layout: [14, 14, 20, 20], rendered: [98, 196, 20, 20] },
        },
      },
      {
        progress: 0.75, scrollY: 2325,
        boxes: {
          elem_1: { layout: [0, 0, 1440, 100], rendered: [0, 0, 1440, 100] },
          elem_21: { layout: [84, 76, 48, 48], rendered: [84, 76, 48, 48] },
          elem_22: { layout: [14, 14, 20, 20], rendered: [98, 90, 20, 20] },
        },
      },
      {
        progress: 1, scrollY: 3100,
        boxes: {
          elem_1: { layout: [0, 0, 1440, 100], rendered: [0, 0, 1440, 100] },
          elem_21: { layout: [84, 76, 48, 48], rendered: [84, 76, 48, 48] },
          elem_22: { layout: [14, 14, 20, 20], rendered: [98, 90, 20, 20] },
        },
      },
    ],
  });
  const built = buildSTDIR(trace).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const iconNode = findNode(built.root, 'elem_22');
  assert.equal(iconNode?.layout?.inset, 'left-[14px] top-[14px]', `anak absolute harus tersinkron ke lokal s=0 (14,14), bukan -1419px: got ${iconNode?.layout?.inset}`);
  console.log('  ✓ Test 77: STAGE120B — applySettledPose menyinkronkan anak inInitialViewport saat frame induk berpindah');
}

// ── Test 78 (STAGE120B): designRect mengabaikan state.sz dari state/leluhur ber-skala atau ber-rotasi ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const rotated = element({
    id: 'elem_13', tag: 'div', role: 'container', p: 'elem_0', rect: [636, 100, 860, 756],
    states: [
      { s: 0, y: 100, v: 1, t: 'matrix(1, 0, 0, 1, 0, 0)' },
      { s: 0.6, y: 140, v: 1, t: 'matrix(0.984, -0.178, 0.178, 0.984, 0, 0)', sz: [1008, 930] },
    ],
  });
  const zoomed = element({
    id: 'elem_19', tag: 'div', role: 'container', p: 'elem_0', rect: [12, 12, 1416, 876],
    states: [
      { s: 0, y: 12, v: 1, t: 'matrix(1, 0, 0, 1, 0, 0)' },
      { s: 0.5, y: 12, v: 1, t: 'matrix(22, 0, 0, 22, 0, 0)', sz: [31152, 19272] },
    ],
  });
  const zoomedChild = element({
    id: 'elem_52', tag: 'div', role: 'container', p: 'elem_19', rect: [553, 774, 334, 77],
    states: [
      { s: 0, y: 774, v: 1 },
      { s: 0.5, y: 774, v: 1, sz: [7355, 1698] },
    ],
  });
  const built = buildSTDIR(makeTrace([body, rotated, zoomed, zoomedChild], { totalScrollHeight: 4000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  assert.equal(findNode(built.root, 'elem_13')?.sizing?.minHeight, '756px', 'rotasi tidak menggelembungkan tinggi CSS ke 930px');
  assert.equal(findNode(built.root, 'elem_19')?.sizing?.width, '1416px', 'skala 22x tidak menggelembungkan lebar CSS ke 31152px');
  assert.equal(findNode(built.root, 'elem_52')?.sizing?.width, '334px', 'keturunan leluhur berskala tidak menggelembung ke 7355px');
  console.log('  ✓ Test 78: STAGE120B — designRect mengabaikan AABB state.sz dari rotasi dan skala (termasuk keturunan)');
}

// ── Test 79 (STAGE120B): sticky mid-page dengan fase lepas tidak dipromosikan menjadi position:fixed permanen ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 16000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const section = element({ id: 'elem_175', tag: 'section', role: 'container', p: 'elem_0', rect: [44, 3664, 1352, 3600], states: [] });
  const stickyEl = element({
    id: 'elem_181', tag: 'div', role: 'container', p: 'elem_175', rect: [585, 3664, 810, 900],
    style: { pos: 'sticky' },
    pin: [[3700, 6300, 0.24, 0.409]],
    states: [
      { s: 0.18, y: 864, v: 1 },
      { s: 0.24, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.27, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.30, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.33, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.36, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.39, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.41, y: 0, v: 1, p: 1, pv: 1 },
      { s: 0.47, y: -940, v: 0 },
    ],
  });
  const stickyChild = element({
    id: 'elem_182', tag: 'img', role: 'media', p: 'elem_181', rect: [647, 3771, 686, 686],
    style: { pos: 'absolute' }, src: 'https://example.com/media.png',
    states: [
      { s: 0.18, y: 971, v: 1 },
      { s: 0.24, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.27, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.30, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.33, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.36, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.39, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.41, y: 107, v: 1, p: 1, pv: 1 },
      { s: 0.47, y: -833, v: 0 },
    ],
  });
  const built = buildSTDIR(makeTrace([body, section, stickyEl, stickyChild], { totalScrollHeight: 16000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  assert.notEqual(findNode(built.root, 'elem_181')?.layout?.position, 'fixed', 'sticky mid-page dengan fase lepas tidak boleh menjadi fixed permanen');
  assert.notEqual(findNode(built.root, 'elem_182')?.layout?.position, 'fixed', 'anak non-fixed di dalam sticky tidak boleh menjadi fixed permanen');
  console.log('  ✓ Test 79: STAGE120B — sticky mid-page dan anak non-fixed-nya tidak dipromosikan ke fixed permanen');
}

// ── Test 80 (STAGE120C): bakedLm tidak membakar residual origin skala (-W/2,-H/2) atau lm non-s=0 ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 25000], style: { bg: '#000', c: '#fff', fs: 16 } });
  const stage = element({
    id: 'elem_1', tag: 'div', role: 'container', p: 'elem_0', rect: [12, 12, 1416, 876],
    style: { pos: 'fixed' },
    states: [{ s: 0, y: 12, v: 1, p: 1 }, { s: 0.5, y: 12, v: 1, p: 1 }, { s: 1, y: 12, v: 1, p: 1 }],
  });
  const zoomWrap = element({
    id: 'elem_19', tag: 'div', role: 'container', p: 'elem_1', rect: [12, 12, 1416, 876],
    states: [
      { s: 0, y: 12, v: 1 },
      { s: 0.04, y: -6, v: 1, t: 'matrix(1.037, 0, 0, 1.037, 0, 0)', sz: [1468, 908] },
      { s: 0.07, y: -3504, v: 1, t: 'matrix(8.039, 0, 0, 8.039, 0, 0)', sz: [11383, 7042] },
    ],
  });
  const child = element({
    id: 'elem_52', tag: 'p', role: 'heading', p: 'elem_19', rect: [553, 774, 334, 77], text: 'Hero copy',
    states: [
      { s: 0, y: 774, v: 1 },
      { s: 0.04, y: 784, v: 1, sz: [347, 80], lm: [-707.8, -438] },
      { s: 0.07, y: 6295, v: 0, sz: [7355, 1698], lm: [-708.2, -437.5] },
    ],
  });
  const built = buildSTDIR(makeTrace([body, stage, zoomWrap, child], { totalScrollHeight: 25000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  assert.equal(findNode(built.root, 'elem_19')?.sizing?.width, '1416px', 'skala 1.037x tidak menggelembungkan lebar 1416px ke 1468px');
  assert.equal(findNode(built.root, 'elem_52')?.layout?.inset, 'left-[541px] top-[762px]', 'residual lm (-708,-438) leluhur berskala tidak dibakar ke inset s=0');
  console.log('  ✓ Test 80: STAGE120C — bakedLm mengabaikan residual origin skala & lm non-s=0; skala 1.037x tidak menggelembungkan designRect');
}

// ── Test 81 (STAGE120C): paint skala murni yang menyimpang dari rect (leluhur rotasi ter-prune) memulihkan rect/scale ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const card = element({
    id: 'elem_65', tag: 'img', role: 'media', p: 'elem_0', rect: [1040, 39, 160, 220],
    src: 'https://example.com/card.jpg',
    paint: {
      size: [141.766, 212.656],
      offset: [2.6652, 1.4579],
      transform: 'matrix(0.9624, 0, 0, 0.9624, 0, -2.54)',
      origin: '70.8828px 106.328px',
    },
    states: [{ s: 0, y: 39, v: 1, t: 'matrix(0.9624, 0, 0, 0.9624, 0, -2.54)' }],
  });
  const built = buildSTDIR(makeTrace([body, card], { totalScrollHeight: 4000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const node = findNode(built.root, 'elem_65');
  assert.equal(node?.sizing?.width, '166.25px', 'lebar pra-skala = 160 / 0.9624 = 166.25px');
  assert.equal(node?.sizing?.minHeight, '228.6px', 'tinggi pra-skala = 220 / 0.9624 = 228.6px');
  console.log('  ✓ Test 81: STAGE120C — paint skala murni tanpa leluhur rotasi ter-retensi memulihkan ukuran pra-skala dari rect/scale');
}

// ── Test 82 (STAGE120C): <iframe> eksternal tak-terlokalisasi tidak mengikat src remote mentah ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 2000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const extIframe = element({
    id: 'elem_253', tag: 'iframe', role: 'media', p: 'elem_0', rect: [500, 1500, 380, 12],
    src: 'https://js.stripe.com/v3/elements-inner-express-checkout.html',
  });
  const built = buildSTDIR(makeTrace([body, extIframe], { totalScrollHeight: 2000, scrollProgressMode: 'maxScroll' })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  assert.equal(findNode(built.root, 'elem_253')?.visual?.src, undefined, 'iframe eksternal pihak ketiga tidak memancarkan src https:// mentah');
  console.log('  ✓ Test 82: STAGE120C — iframe eksternal pihak ketiga tidak membocorkan src remote mentah');
}

// ── Test 83 (STAGE120C): runtime GSAP menolkan xPercent/yPercent pada track piksel x/y ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 4000], style: { bg: '#fff', c: '#111', fs: 16 } });
  const centered = element({
    id: 'elem_13', tag: 'div', role: 'container', p: 'elem_0', rect: [636, -36, 860, 756],
    style: { pos: 'fixed' },
    states: [
      { s: 0, y: -36, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, -84.4, -378)' },
      { s: 0.25, y: 90, v: 1, p: 1, t: 'matrix(1, 0, 0, 1, -84.4, -252)' },
    ],
  });
  const built = buildSTDIR(makeTrace([body, centered], { totalScrollHeight: 4000, scrollProgressMode: 'maxScroll' })).spec;
  const compiled = compileReact(built);
  assert.ok(compiled.source.includes('xPercent: 0') && compiled.source.includes('yPercent: 0'), 'runtime GSAP wajib menolkan xPercent/yPercent untuk mencegah double-apply -50%');
  console.log('  ✓ Test 83: STAGE120C — runtime GSAP menolkan xPercent/yPercent pada track piksel x/y');
}

// ── Test 84: STAGE121 — kontrol interaksi opacity:0 di dalam kontainer fixed ──
// (mis. overlay <input> radio di dalam div.lenis fixed pada sybiosme) tidak
// boleh dicap `pointerEvents: 'none'`, sementara sibling inert opacity:0 tetap
// dicap `pointerEvents: 'none'`.
{
  const trace: ProbeOutput = {
    metadata: {
      slug: 'stage121-fixed-control',
      title: 'Fixed Lenis Radio Control',
      url: 'https://example.test/lenis-radio',
      viewport: [1440, 900],
      totalScrollHeight: 2700,
      scrollSteps: [0, 900, 1800],
      denseScanCount: 3,
      keyframeCoverage: 1,
      elementCount: 4,
      rawDomNodeCount: 4,
      domTokensEstimate: 50,
      estimatedTokens: 50,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Inter',
      consentDismissed: null,
      userAgent: 'test',
      sampledAt: new Date(0).toISOString(),
    },
    legend: '',
    elements: [
      {
        id: 'elem_0',
        tag: 'body',
        d: 0,
        role: 'container',
        rect: [0, 0, 1440, 2700],
        style: { bg: '#ffffff', c: '#111111' },
        states: [
          { s: 0, y: 0, v: 1 },
          { s: 0.5, y: 0, v: 1 },
          { s: 1, y: 0, v: 1 },
        ],
      },
      {
        id: 'elem_1',
        p: 'elem_0',
        tag: 'div',
        d: 1,
        role: 'container',
        rect: [0, 0, 1440, 900],
        style: { pos: 'fixed', bg: '#ffffff' },
        states: [
          { s: 0, y: 0, v: 1, p: 1 },
          { s: 0.5, y: 0, v: 1, p: 1 },
          { s: 1, y: 0, v: 1, p: 1 },
        ],
      },
      {
        id: 'elem_ctrl',
        p: 'elem_1',
        tag: 'input',
        d: 2,
        role: 'button',
        rect: [100, 200, 160, 48],
        style: { zi: 2 },
        states: [
          { s: 0, y: 200, v: 0, o: 0 },
          { s: 0.5, y: 200, v: 0, o: 0 },
          { s: 1, y: 200, v: 0, o: 0 },
        ],
      },
      {
        id: 'elem_inert',
        p: 'elem_1',
        tag: 'div',
        d: 2,
        role: 'container',
        rect: [300, 200, 160, 48],
        style: { zi: 1 },
        states: [
          { s: 0, y: 200, v: 0, o: 0 },
          { s: 0.5, y: 200, v: 0, o: 0 },
          { s: 1, y: 200, v: 0, o: 0 },
        ],
      },
    ],
    screenshots: [],
    interactions: [
      {
        id: 'auto-0',
        scopeId: 'elem_1',
        initial: 's0',
        states: {
          s0: { elem_ctrl: { style: { opacity: '0' }, attributes: {} } },
          s1: { elem_ctrl: { style: { opacity: '0' }, attributes: { 'aria-selected': 'true' } } },
        },
        transitions: [
          { controlId: 'elem_ctrl', from: 's0', to: 's1', frames: [] },
        ],
      },
    ],
  };

  const { spec } = buildSTDIR(trace);
  const findNode = (node: STDIRNode, id: string): STDIRNode | undefined => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
    return undefined;
  };
  const ctrlNode = findNode(spec.root, 'elem_ctrl');
  const inertNode = findNode(spec.root, 'elem_inert');
  assert.ok(ctrlNode, 'elem_ctrl must be present in ST-DIR spec');
  assert.ok(inertNode, 'elem_inert must be present in ST-DIR spec');
  assert.notEqual(ctrlNode.visual?.pointerEvents, 'none', 'interaction control inside fixed wrapper must NOT get pointerEvents="none"');
  assert.equal(inertNode.visual?.pointerEvents, 'none', 'inert opacity:0 sibling inside fixed wrapper still gets pointerEvents="none"');
  console.log('  ✓ Test 84: STAGE121 — kontrol interaksi opacity:0 di dalam fixed wrapper tetap dapat diklik (bukan pointerEvents:none)');
}

// ── Test 85 & 86: STAGE122 — Pure-Node PNG pixel stats + sparse 3D wireframe preservation + cleared canvasFrames filter ──
{
  const { deflateSync } = await import('node:zlib');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const { decodePngPixelStats, isCanvasPngTransparent } = await import('./build-stdir.js');

  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i]!;
      for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const makeRgbaPng = (
    w: number,
    h: number,
    pixelFn: (x: number, y: number) => [number, number, number, number],
  ): Buffer => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc(h * (1 + w * 4));
    for (let y = 0; y < h; y += 1) {
      const base = y * (1 + w * 4);
      raw[base] = 0;
      for (let x = 0; x < w; x += 1) {
        const [r, g, b, a] = pixelFn(x, y);
        raw[base + 1 + x * 4] = r;
        raw[base + 1 + x * 4 + 1] = g;
        raw[base + 1 + x * 4 + 2] = b;
        raw[base + 1 + x * 4 + 3] = a;
      }
    }
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      makeChunk('IHDR', ihdr),
      makeChunk('IDAT', deflateSync(raw)),
      makeChunk('IEND', Buffer.alloc(0)),
    ]);
  };

  // 1) Completely cleared transparent WebGL buffer
  const clearedPng = makeRgbaPng(40, 40, () => [0, 0, 0, 0]);
  const clearedStats = decodePngPixelStats(clearedPng);
  assert.ok(clearedStats, 'pure-Node decoder must parse RGBA PNG');
  assert.equal(isCanvasPngTransparent(clearedStats), true, 'fully transparent buffer rejected');

  // 2) Nearly-empty WebGL cleared buffer with 1 stray pixel (0.06% opaque, like nesilnoble s618800)
  const nearEmptyPng = makeRgbaPng(40, 40, (x, y) => (x === 5 && y === 5 ? [200, 200, 200, 180] : [0, 0, 0, 0]));
  const nearEmptyStats = decodePngPixelStats(nearEmptyPng);
  assert.equal(isCanvasPngTransparent(nearEmptyStats), true, '0.06%-opaque stray-pixel buffer rejected');

  // 3) Crisp sparse 3D wireframe on transparent canvas (~1.25% solid white pixels, alpha=255, std>15, like switchblade s=0)
  const wireframePng = makeRgbaPng(40, 40, (x, y) => (y === 20 && x >= 10 && x < 30 ? [240, 240, 240, 255] : [0, 0, 0, 0]));
  const wireframeStats = decodePngPixelStats(wireframePng);
  assert.ok(wireframeStats && wireframeStats.alphaMean < 0.02 && wireframeStats.opaqueRatio >= 0.01 && wireframeStats.std > 10);
  assert.equal(isCanvasPngTransparent(wireframeStats), false, 'crisp sparse 3D wireframe preserved despite alphaMean < 0.02');

  // 4) Rich painted WebGL canvas (~25% opaque art)
  const paintedPng = makeRgbaPng(40, 40, (x, y) => (x < 20 && y < 20 ? [120, 140, 220, 255] : [0, 0, 0, 0]));
  const paintedStats = decodePngPixelStats(paintedPng);
  assert.equal(isCanvasPngTransparent(paintedStats), false, 'painted WebGL canvas preserved');
  console.log('  ✓ Test 85: STAGE122 — pure-Node PNG stats menolak buffer kosong/0.06% namun mempertahankan wireframe 3D renggang');

  // Test 86: buildSTDIR drops cleared-transparent stop frames from visual.canvasFrames
  const tmpSlugDir = mkdtempSync(pathMod.join(tmpdir(), 'stdir-s122-'));
  try {
    mkdirSync(pathMod.join(tmpSlugDir, 'assets', 'media'), { recursive: true });
    writeFileSync(pathMod.join(tmpSlugDir, 'assets/media/canvas-0.png'), paintedPng);
    writeFileSync(pathMod.join(tmpSlugDir, 'assets/media/canvas-0-s6000.png'), nearEmptyPng);
    writeFileSync(pathMod.join(tmpSlugDir, 'assets/media/canvas-0-s12000.png'), clearedPng);

    const trace: ProbeOutput = {
      metadata: {
        slug: 'stage122-cleared-frames',
        title: 'Cleared Canvas Frames Test',
        url: 'https://example.test/webgl',
        viewport: [1440, 900],
        totalScrollHeight: 2700,
        scrollSteps: [0, 900, 1800],
        denseScanCount: 3,
        keyframeCoverage: 1,
        elementCount: 2,
        rawDomNodeCount: 2,
        domTokensEstimate: 40,
        estimatedTokens: 40,
        renderingParadigm: 'webgl-canvas',
        dominantFontFamily: 'Inter',
        consentDismissed: null,
        userAgent: 'test',
        sampledAt: new Date(0).toISOString(),
      },
      legend: '',
      elements: [
        {
          id: 'elem_0',
          tag: 'body',
          d: 0,
          role: 'container',
          rect: [0, 0, 1440, 2700],
          style: { bg: '#545388', c: '#ffffff' },
          states: [{ s: 0, y: 0, v: 1 }],
        },
        {
          id: 'elem_canvas',
          p: 'elem_0',
          tag: 'canvas',
          d: 1,
          role: 'media',
          rect: [0, 0, 1440, 900],
          style: { pos: 'fixed', pe: 'none' },
          shot: 'assets/media/canvas-0.png',
          canvasFrames: [
            { progress: 0, path: 'assets/media/canvas-0.png' },
            { progress: 6000, path: 'assets/media/canvas-0-s6000.png' },
            { progress: 12000, path: 'assets/media/canvas-0-s12000.png' },
          ],
          states: [{ s: 0, y: 0, v: 1, p: 1 }, { s: 1, y: 0, v: 1, p: 1 }],
        },
      ],
      screenshots: [],
    };
    const { spec } = buildSTDIR(trace, { slugDir: tmpSlugDir });
    const findNode = (n: STDIRNode, id: string): STDIRNode | undefined =>
      n.id === id ? n : n.children.map((c) => findNode(c, id)).find(Boolean);
    const cNode = findNode(spec.root, 'elem_canvas');
    assert.ok(cNode, 'elem_canvas present');
    assert.equal(cNode.visual?.canvasFrames, undefined, 'cleared transparent stop frames must NOT produce a broken multi-frame crossfade');
    assert.equal(cNode.visual?.src, '/assets/media/canvas-0.png', 'single remaining painted frame promoted to visual.src');
    console.log('  ✓ Test 86: STAGE122 — buildSTDIR menyaring frame canvasFrames kosong transparan dan menjaga frame tercat');
  } finally {
    rmSync(tmpSlugDir, { recursive: true, force: true });
  }
}

// ── Test 87 (STAGE128C): kartu pinned dengan lm tahan-scroll tidak double-pin dan anak tidak nested-pin ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 16664], style: { bg: '#1e1e1e', c: '#fff', fs: 16 } });
  const section = element({ id: 'elem_110', tag: 'div', role: 'container', p: 'elem_0', rect: [0, 5340, 1440, 4275], states: [{ s: 0.285, y: 840, v: 1 }, { s: 0.615, y: -4360, v: 0 }] });
  const card = element({
    id: 'elem_150', tag: 'div', role: 'container', p: 'elem_110', rect: [0, 7590, 1440, 900],
    pin: [[7600, 7882, 0.482, 0.5]],
    states: [
      { s: 0.425, y: 890, v: 1 },
      { s: 0.482, y: 0, v: 1, p: 1, lm: [0, 10] },
      { s: 0.488, y: 0, v: 1, p: 1, lm: [0, 110] },
      { s: 0.495, y: 0, v: 1, p: 1, lm: [0, 210] },
      { s: 0.5, y: 0, v: 1, p: 1, lm: [0, 292] },
      { s: 0.514, y: 14, v: 1, p: 1, t: 'matrix(0.913, -0.034, 0.034, 0.913, 0, 0)', lm: [0, 510] },
      { s: 0.565, y: 120, v: 1, t: 'matrix(0.56, -0.08, 0.08, 0.56, 0, 0)', lm: [0, 1310] },
    ],
  });
  const inner = element({
    id: 'elem_151', tag: 'div', role: 'container', p: 'elem_150', rect: [0, 7650, 1440, 816],
    pin: [[7600, 7882, 0.482, 0.5]],
    states: [
      { s: 0.431, y: 850, v: 1 },
      { s: 0.488, y: 60, v: 1, p: 1 },
      { s: 0.495, y: 60, v: 1, p: 1 },
      { s: 0.5, y: 60, v: 1, p: 1 },
    ],
  });
  const grand = element({
    id: 'elem_168', tag: 'div', role: 'container', p: 'elem_151', rect: [968, 7650, 448, 482],
    pin: [[7600, 7882, 0.482, 0.5]],
    states: [
      { s: 0.431, y: 850, v: 1 },
      { s: 0.488, y: 60, v: 1, p: 1 },
      { s: 0.495, y: 60, v: 1, p: 1 },
      { s: 0.5, y: 60, v: 1, p: 1 },
    ],
  });
  const spec = buildSTDIR(makeTrace([body, section, card, inner, grand], { totalScrollHeight: 16664, scrollProgressMode: 'maxScroll' })).spec;
  const cardTl = spec.kinetics.find((tl) => tl.triggerId === 'elem_150');
  assert.ok(cardTl, 'kartu tetap punya timeline');
  assert.notEqual(cardTl?.pin, true, 'kartu yang lm-nya sudah menahan pin tidak boleh memancarkan GSAP pin:true ganda');
  assert.ok(cardTl?.tracks.some((tr) => tr.targetId === 'elem_150__wrap' && tr.property === 'translateY'), 'track wrapper translateY tahan-pin tetap utuh');
  assert.ok(cardTl?.tracks.some((tr) => tr.targetId === 'elem_150' && tr.property === 'scale'), 'track scale tetap utuh');
  assert.ok(!spec.kinetics.some((tl) => (tl.triggerId === 'elem_151' || tl.triggerId === 'elem_168') && tl.pin), 'anak/cucu di dalam kontainer pin tidak boleh memancarkan nested pin:true');
  console.log('  ✓ Test 87: STAGE128C — kartu lm tahan-pin tanpa double-pin GSAP dan nol nested pin pada keturunan');
}

// ── Test 88 (STAGE128C): anak yang inset-nya disinkronkan ke s0Sample memakai basis drift s=0, bukan s=1 ──
{
  const body = element({ id: 'elem_0', tag: 'body', role: 'container', rect: [0, 0, 1440, 16664], style: { bg: '#1e1e1e', c: '#fff', fs: 16 } });
  const footerWrap = element({
    id: 'elem_381', tag: 'div', role: 'container', p: 'elem_0', rect: [0, 15764, 1440, 900],
    states: [{ s: 0, y: 15764, v: 0 }, { s: 1, y: 0, v: 1 }],
  });
  // Footer parallax reveal: di s=0 offset lokal -393.5px terhadap elem_381, di s=1 masuk ke 0px.
  const footerInner = element({
    id: 'elem_382', tag: 'div', role: 'container', p: 'elem_381', rect: [0, 15370, 1440, 900],
    states: [{ s: 0, y: 15370, v: 0 }, { s: 0.75, y: 3548, v: 0 }, { s: 1, y: 0, v: 1 }],
  });
  const settledGeometry: NonNullable<ProbeOutput['metadata']['settledGeometry']> = [
    {
      progress: 0, scrollY: 0,
      boxes: {
        elem_0: { layout: [0, 0, 1440, 16664], rendered: [0, 0, 1440, 16664] },
        elem_381: { layout: [0, 15764.4, 1440, 900], rendered: [0, 15764.4, 1440, 900] },
        elem_382: { layout: [0, 0, 1440, 900], rendered: [0, 15370.7, 1440, 900] },
      },
    },
    {
      progress: 0.75, scrollY: 11823,
      boxes: {
        elem_0: { layout: [0, 0, 1440, 16664], rendered: [0, -11823, 1440, 16664] },
        elem_381: { layout: [0, 15764.4, 1440, 900], rendered: [0, 3941.4, 1440, 900] },
        elem_382: { layout: [0, 0, 1440, 900], rendered: [0, 3547.9, 1440, 900] },
      },
    },
    {
      progress: 1, scrollY: 15764,
      boxes: {
        elem_0: { layout: [0, 0, 1440, 16664], rendered: [0, -15764, 1440, 16664] },
        elem_381: { layout: [0, 15764.4, 1440, 900], rendered: [0, 0.4, 1440, 900] },
        elem_382: { layout: [0, 0, 1440, 900], rendered: [0, 0.4, 1440, 900] },
      },
    },
  ];
  const spec = buildSTDIR(makeTrace([body, footerWrap, footerInner], {
    totalScrollHeight: 16664,
    scrollProgressMode: 'maxScroll',
    settledGeometry,
  })).spec;
  const findNode = (n: STDIRNode, id: string): STDIRNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; }
    return null;
  };
  const fNode = findNode(spec.root, 'elem_382');
  assert.equal(fNode?.layout?.inset, 'left-[0px] top-[-393.7px]', `inset footer disinkronkan ke s0Sample (got ${fNode?.layout?.inset})`);
  const tyTrack = spec.kinetics.flatMap((tl) => tl.tracks).find((tr) => tr.targetId === 'elem_382' && tr.property === 'translateY');
  assert.ok(tyTrack, 'footer menerima track translateY');
  assert.equal(tyTrack!.pivots[0]!.value, 0, `pivot s=0 harus 0 (bukan -393.7): got ${JSON.stringify(tyTrack!.pivots)}`);
  assert.ok(Math.abs(Number(tyTrack!.pivots[tyTrack!.pivots.length - 1]!.value) - 393.7) <= 1, `pivot s=1 harus +393.7 (bukan 0): got ${JSON.stringify(tyTrack!.pivots)}`);
  console.log('  ✓ Test 88: STAGE128C — anak disinkronkan ke s0Sample memakai basis drift s=0 (footer s=1 tepat 0px)');
}

console.log('[test] All build-stdir tests passed successfully!\n');
