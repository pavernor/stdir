import assert from 'node:assert/strict';
import { buildCanonicalMediaGraph } from './media-canonical.js';
import type { CompactElement } from '../probe/types.js';

console.log('[test] Starting media-canonical.test.ts...');

const baseState = { s: 0, y: 0, v: 1 as const };

function element(
  partial: Partial<CompactElement> & { id: string; tag: string; rect: [number, number, number, number] },
): CompactElement {
  return {
    role: 'media',
    states: [baseState],
    ...partial,
  };
}

// ── Test 1: klaster hero COLLINS — morf img→mux-player, fase terpisah ───────
{
  const poster = element({
    id: 'q0.1.0.0.1.0.1.0.0.0',
    tag: 'img',
    rect: [344.97, 903.01, 1206.07, 678.41],
    src: 'https://image.mux.com/ABC123/thumbnail.webp?time=0',
    media: 1,
    mediaType: 'image',
    style: { of: 'cover' },
  });
  const host = element({
    id: 'q0.1.0.0.1.0.1.0.0.0#1',
    tag: 'mux-player',
    rect: [333.5, 987.1, 1229, 691.31],
    src: 'https://stream.mux.com/ABC123.m3u8?redundant_streams=true',
    poster: 'https://image.mux.com/ABC123/thumbnail.webp',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
    style: { bg: 'rgb(204, 204, 204)', of: 'cover' },
  });
  const content = element({
    id: 'q0.1.0.0.1.0.1.0.0.0s.1.0',
    tag: 'mux-video',
    rect: [333.5, 987.1, 1229, 691.31],
    src: 'https://stream.mux.com/ABC123.m3u8?redundant_streams=true',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
  });
  const posterImage = element({
    id: 'q0.1.0.0.1.0.1.0.0.0s.1.1.0',
    tag: 'media-poster-image',
    rect: [333.5, 987.1, 1229, 691.31],
    src: 'https://image.mux.com/ABC123/thumbnail.webp',
    media: 1,
    shadow: 1,
  });
  const shadowPoster = element({
    id: 'q0.1.0.0.1.0.1.0.0.0s.1.1.0s.1',
    tag: 'img',
    rect: [333.5, 987.1, 1229, 691.31],
    src: 'https://image.mux.com/ABC123/thumbnail.webp',
    media: 1,
    shadow: 1,
  });
  const grandchild = element({
    id: 'q0.1.0.0.1.0.1.0.0.0s.1.1.0s.1.0',
    tag: 'img',
    rect: [333.5, 987.1, 20, 20],
    src: 'https://image.mux.com/ABC123/thumbnail.webp',
    media: 1,
    shadow: 1,
  });
  const elements = [poster, host, content, posterImage, shadowPoster, grandchild];

  const graph = buildCanonicalMediaGraph(elements);
  assert.equal(graph.media.length, 1, 'one canonical media for the whole atomic cluster');
  const entry = graph.media[0]!;
  assert.equal(entry.hostId, host.id, 'mux-player is the canonical host');
  assert.equal(entry.kind, 'mux-player');
  assert.equal(entry.hostTag, 'mux-player');
  assert.equal(entry.poster?.nodeId, poster.id, 'poster layer is the loading img in the same slot');
  assert.equal(entry.content?.nodeId, content.id, 'content layer is the stream-bearing mux-video');
  assert.equal(entry.content?.mediaType, 'video');

  // Rail #1: readiness dan animation terpisah.
  assert.deepEqual(entry.phases.readiness.loading, [344.97, 903.01, 1206.07, 678.41]);
  assert.deepEqual(entry.phases.readiness.ready, [333.5, 987.1, 1229, 691.31]);
  assert.deepEqual(entry.phases.readiness.delta, [-11.47, 84.09, 22.93, 12.9], 'COLLINS 11px/84px is a readiness delta, not layout');
  assert.equal(entry.phases.readiness.swap, true, 'img -> mux-player swap is readiness evidence');
  assert.deepEqual(entry.phases.readiness.contentInset, [0, 0, 0, 0], 'content is flush with the host');
  assert.deepEqual(entry.phases.animation.delta, [0, 0, 0, 0], 'no size animation on the hero');
  assert.equal(entry.phases.animation.kind, 'static');
  assert.equal(entry.phases.classification.loadingToReady, 'readiness');
  assert.equal(entry.phases.classification.readyToSettled, 'static');

  assert.ok(entry.lifecycle, 'video host has a lifecycle contract');
  assert.equal(entry.lifecycle?.initial, 'poster');
  assert.equal(entry.lifecycle?.ready, 'content');
  assert.equal(entry.lifecycle?.timeout, 'poster');
  assert.equal(entry.lifecycle?.error, 'poster');
  assert.equal(entry.lifecycle?.readyRule, 'fill-host', 'rail #2: no size reveal -> fill-host');
  assert.equal(entry.lifecycle?.fallbackColor, 'rgb(204, 204, 204)');
  assert.equal(entry.playbackId, 'ABC123');

  assert.deepEqual(
    entry.shadowInternalIds,
    [posterImage.id, shadowPoster.id],
    'shadow internals exclude the canonical content layer',
  );

  assert.ok(graph.droppedIds.has(poster.id), 'loading poster is not re-rendered as a separate node');
  assert.ok(graph.droppedIds.has(posterImage.id));
  assert.ok(graph.droppedIds.has(shadowPoster.id));
  assert.ok(graph.droppedIds.has(grandchild.id));
  assert.ok(!graph.droppedIds.has(host.id), 'the canonical host stays');

  for (const el of elements) {
    assert.equal(graph.byNodeId.get(el.id), entry.id, `coverage: ${el.id} maps to the canonical media`);
  }
  assert.ok(graph.hostIds.has(host.id));

  const again = buildCanonicalMediaGraph(elements);
  assert.deepEqual(again.media, graph.media, 'graph construction is deterministic');
  assert.deepEqual([...again.droppedIds].sort(), [...graph.droppedIds].sort());
  console.log('  ✓ Test 1: COLLINS hero cluster -> one canonical media, phase-separated (delta -11.47/+84.09), host owns layout');
}

// ── Test 2: media gambar mandiri tidak digabung dan tidak punya lifecycle ───
{
  const left = element({
    id: 'q0.0',
    tag: 'img',
    rect: [0, 0, 400, 300],
    src: 'https://cdn.example.com/a.jpg',
    media: 1,
    mediaType: 'image',
    style: { of: 'cover' },
  });
  const right = element({
    id: 'q0.1',
    tag: 'img',
    rect: [800, 1000, 400, 300],
    src: 'https://cdn.example.com/b.jpg',
    media: 1,
    mediaType: 'image',
  });
  const graph = buildCanonicalMediaGraph([left, right]);
  assert.equal(graph.media.length, 2, 'separate image boxes stay separate');
  for (const entry of graph.media) {
    assert.equal(entry.kind, 'image');
    assert.equal(entry.lifecycle, undefined, 'images carry no lifecycle contract');
    assert.deepEqual(entry.phases.readiness.delta, [0, 0, 0, 0]);
    assert.equal(entry.phases.animation.kind, 'static');
  }
  assert.ok(graph.hostIds.has(left.id) && graph.hostIds.has(right.id));
  assert.equal(graph.droppedIds.size, 0);
  console.log('  ✓ Test 2: independent image media remain distinct, preserve-inset, no lifecycle');
}

// ── Test 3: klaster tanpa poster (video langsung) tetap punya host & content ─
{
  const video = element({
    id: 'q1.0',
    tag: 'video',
    rect: [10, 10, 640, 360],
    src: 'https://cdn.example.com/clip.webm',
    media: 1,
    mediaType: 'video',
    style: { of: 'contain' },
  });
  const graph = buildCanonicalMediaGraph([video]);
  const entry = graph.media[0]!;
  assert.equal(entry.kind, 'video');
  assert.equal(entry.poster, undefined);
  assert.equal(entry.lifecycle?.initial, 'content', 'posterless video starts on content');
  assert.equal(entry.lifecycle?.error, 'fallback');
  assert.equal(entry.lifecycle?.readyRule, 'fill-host');
  assert.deepEqual(entry.phases.readiness.loading, entry.phases.readiness.ready);
  console.log('  ✓ Test 3: posterless native video starts on content, error falls back');
}

// ── Test 4: reveal kartu shelf — animation BUKAN readiness (rail #1/#2) ─────
{
  const poster = element({
    id: 'q2.0.0.0',
    tag: 'img',
    rect: [1089.5, 3241.53, 362, 278.73],
    src: 'https://image.mux.com/XYZ789/thumbnail.webp',
    media: 1,
    mediaType: 'image',
  });
  const host = element({
    id: 'q2.0.0.0#1',
    tag: 'mux-player',
    rect: [1089.5, 3243.13, 362, 278.73],
    src: 'https://stream.mux.com/XYZ789.m3u8',
    poster: 'https://image.mux.com/XYZ789/thumbnail.webp',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
    states: [
      { s: 0, y: 0, v: 1, sz: [362, 278.73] },
      { s: 0.5, y: 2000, v: 1, sz: [362, 452.5], lm: [0, -173.77] },
    ],
  });
  const content = element({
    id: 'q2.0.0.0s.1.0',
    tag: 'mux-video',
    rect: [1089.5, 3243.13, 362, 278.73],
    src: 'https://stream.mux.com/XYZ789.m3u8',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
  });
  const graph = buildCanonicalMediaGraph([poster, host, content]);
  const entry = graph.media[0]!;
  assert.equal(entry.phases.animation.kind, 'reveal', 'size growth across states is animation, not readiness');
  assert.deepEqual(entry.phases.animation.delta, [0, -173.77, 0, 173.77]);
  assert.deepEqual(entry.phases.readiness.delta, [0, 1.6, 0, 0]);
  assert.equal(entry.phases.classification.readyToSettled, 'animation:reveal');
  assert.equal(entry.lifecycle?.readyRule, 'preserve-measured-inset', 'rail #2: reveal -> preserve measured inset');
  console.log('  ✓ Test 4: shelf reveal is animation (not readiness) -> preserve-measured-inset');
}

// ── Test 5: kontrol negatif — overlap 100% bukan satu slot logis ────────────
{
  const independent = buildCanonicalMediaGraph([
    element({ id: 'q5.0', tag: 'video', rect: [0, 0, 800, 450], src: 'https://cdn.example.com/a.webm', media: 1, mediaType: 'video' }),
    element({ id: 'q6.0', tag: 'video', rect: [0, 0, 800, 450], src: 'https://cdn.example.com/b.webm', media: 1, mediaType: 'video' }),
  ]);
  assert.equal(independent.media.length, 2, 'two independent overlapping videos stay two logical media');
  assert.equal(independent.droppedIds.size, 0, 'nothing is dropped for independent media');

  const siblings = buildCanonicalMediaGraph([
    element({ id: 'q7.0.0', tag: 'video', rect: [0, 0, 800, 450], src: 'https://cdn.example.com/a.webm', media: 1, mediaType: 'video', p: 'q7.0' }),
    element({ id: 'q7.0.1', tag: 'video', rect: [0, 0, 800, 450], src: 'https://cdn.example.com/b.webm', media: 1, mediaType: 'video', p: 'q7.0' }),
  ]);
  assert.equal(siblings.media.length, 2, 'sibling videos (crossfade/overlay) do not merge on IoU alone');

  const compound = buildCanonicalMediaGraph([
    element({ id: 'q8.0.0', tag: 'img', rect: [0, 0, 800, 450], src: 'https://image.mux.com/X/thumbnail.webp', media: 1, mediaType: 'image', p: 'q8.0' }),
    element({ id: 'q8.0.1', tag: 'mux-video', rect: [0, 0, 800, 450], src: 'https://stream.mux.com/X.m3u8', media: 1, mediaType: 'video', atomic: 1, shadow: 1, p: 'q8.0' }),
  ]);
  assert.equal(compound.media.length, 1, 'poster img + sibling video still merge as one compound media');
  console.log('  ✓ Test 5: IoU alone never merges separate media; sibling poster+video still compounds');
}

// ── Test 6: layer tidak boleh memakai id host (overlay video+img) ───────────
{
  const graph = buildCanonicalMediaGraph([
    element({ id: 'q9.0.0', tag: 'video', rect: [0, 0, 250, 250], src: 'https://cdn.example.com/a.mp4', media: 1, mediaType: 'video', p: 'q9.0' }),
    element({ id: 'q9.0.1', tag: 'video', rect: [0, 0, 250, 250], src: 'https://cdn.example.com/b.webm', media: 1, mediaType: 'video', p: 'q9.0' }),
    element({ id: 'q9.0.2', tag: 'img', rect: [0, 0, 250, 250], src: 'https://cdn.example.com/a.jpg', media: 1, mediaType: 'image', p: 'q9.0' }),
  ]);
  assert.equal(graph.media.length, 1, 'overlay video+img siblings merge into one logical slot');
  const entry = graph.media[0]!;
  if (!entry.content) throw new Error('Test 6 Failed: content member expected');
  assert.notEqual(entry.content.nodeId, entry.hostId, 'content layer id must never duplicate the host id');
  assert.equal(entry.content.nodeId, `${entry.hostId}__content`, 'self-content gets a deterministic synthetic id');
  console.log('  ✓ Test 6: content member equal to the representative gets a unique layer id');
}

// ── Test 7 (7.3): poster via media-poster-image (custom/mux shadow) ─────────
{
  const host = element({
    id: 'q10.0',
    tag: 'mux-player',
    rect: [0, 0, 800, 450],
    src: 'https://stream.mux.com/POSTER1.m3u8',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
  });
  const content = element({
    id: 'q10.0s.1.0',
    tag: 'mux-video',
    rect: [0, 0, 800, 450],
    src: 'https://stream.mux.com/POSTER1.m3u8',
    media: 1,
    mediaType: 'video',
    atomic: 1,
    shadow: 1,
  });
  const posterImage = element({
    id: 'q10.0s.1.1.0',
    tag: 'media-poster-image',
    rect: [0, 0, 800, 450],
    src: 'https://image.mux.com/POSTER1/thumbnail.webp',
    media: 1,
    shadow: 1,
  });
  const graph = buildCanonicalMediaGraph([host, content, posterImage]);
  assert.equal(graph.media.length, 1, 'media-poster-image must not become an independent media');
  const entry = graph.media[0]!;
  assert.ok(entry.poster, 'media-poster-image must be recognized as the poster layer');
  assert.equal(entry.poster?.nodeId, posterImage.id);
  assert.equal(entry.content?.nodeId, content.id);
  console.log('  ✓ Test 7: media-poster-image is recognized as a poster layer, not a separate media');
}

console.log('[test] All media-canonical tests passed successfully!\n');
