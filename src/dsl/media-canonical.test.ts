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

  // Fase tidak boleh tercampur: loading dari poster, ready dari host.
  assert.deepEqual(entry.phases.loading, [344.97, 903.01, 1206.07, 678.41]);
  assert.deepEqual(entry.phases.ready, [333.5, 987.1, 1229, 691.31]);
  assert.deepEqual(entry.phases.delta, [-11.47, 84.09, 22.93, 12.9], 'COLLINS 11px/84px appears as a phase delta, not a layout');

  assert.ok(entry.lifecycle, 'video host has a lifecycle contract');
  assert.equal(entry.lifecycle?.initial, 'poster');
  assert.equal(entry.lifecycle?.ready, 'content');
  assert.equal(entry.lifecycle?.timeout, 'poster');
  assert.equal(entry.lifecycle?.error, 'poster');
  assert.equal(entry.lifecycle?.readyRule, 'fill-host');
  assert.equal(entry.lifecycle?.fallbackColor, 'rgb(204, 204, 204)');
  assert.equal(entry.geometryRule, 'fill-host');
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
    assert.equal(entry.geometryRule, 'preserve-inset');
    assert.equal(entry.lifecycle, undefined, 'images carry no lifecycle contract');
    assert.deepEqual(entry.phases.delta, [0, 0, 0, 0]);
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
  assert.equal(entry.geometryRule, 'fill-host');
  assert.deepEqual(entry.phases.loading, entry.phases.ready);
  console.log('  ✓ Test 3: posterless native video starts on content, error falls back');
}

console.log('[test] All media-canonical tests passed successfully!\n');
