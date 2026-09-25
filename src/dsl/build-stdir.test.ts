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

console.log('[test] All build-stdir tests passed successfully!\n');