import assert from 'node:assert/strict';
import { coalesceTextStacks, compileReact } from './react-generator.js';
import { collectLocalizedMediaRefs } from './media-bundle.js';
import { resolveSourceIdentity, resolveSourceUrl } from './source-url.js';
import type { STDIRNode, STDIRSpec } from '../dsl/types.js';

console.log('[test] Starting react-generator.test.ts...');

{
  const ruled: STDIRNode = {
    id: 'rule',
    tag: 'div',
    kind: 'leaf',
    role: 'card',
    visual: { borderTopWidth: '1px', borderTopColor: '#042a22', borderTopStyle: 'dashed' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#fff', ink: '#111', accent: '#0a0' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [ruled] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  assert.match(source, /borderTopStyle: "dashed"/, 'dashed rule must override Tailwind preflight solid');
  console.log('  ✓ dashed border style is emitted inline');
}

function textNode(id: string, top: number, horizontal = 'left-[40px]'): STDIRNode {
  return {
    id,
    tag: 'h2',
    kind: 'leaf',
    role: 'text',
    layout: { position: 'absolute', inset: `top-[${top}px] ${horizontal}`, zIndex: 10 },
    sizing: { width: '400px' },
    content: id,
    children: [],
  };
}

// -------------------------------------------------------------
// Test 1: consecutive absolute text nodes are coalesced into one flex-col stack
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200), textNode('elem_2', 270), textNode('elem_3', 330)],
  };

  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 1, 'three text nodes must collapse into one stack');
  const stack = coalesced.children[0] as STDIRNode;
  assert.equal(stack.id, 'elem_1__stack', 'stack id derives from the first child');
  assert.equal(stack.layout?.display, 'flex', 'stack is a flex container');
  assert.equal(stack.layout?.direction, 'col', 'stack flows vertically');
  assert.equal(stack.layout?.gap, '65px', 'gap is the median of [70,60] => 65');
  assert.equal(stack.layout?.position, 'absolute', 'stack keeps absolute anchoring');
  assert.equal(stack.layout?.inset, 'top-[200px] left-[40px]', 'stack anchors at the first child');
  assert.equal(stack.children.length, 3, 'all three nodes moved under the stack');
  for (const child of stack.children) {
    assert.equal(child.layout?.position, undefined, `${child.id} must be in flow (no absolute)`);
    assert.equal(child.layout?.inset, undefined, `${child.id} must not keep rigid insets`);
  }
}

// -------------------------------------------------------------
// Test 2: overlapping absolute text nodes (intentional layering) are NOT coalesced
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200), textNode('elem_2', 180)],
  };

  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 2, 'negative delta means intentional overlap; keep siblings');
  assert.equal(coalesced.children[0]?.layout?.position, 'absolute', 'first node unchanged');
  assert.equal(coalesced.children[1]?.layout?.position, 'absolute', 'second node unchanged');
}

// -------------------------------------------------------------
// Test 3: non-text absolute siblings and flows are untouched
// -------------------------------------------------------------
{
  const media: STDIRNode = {
    id: 'elem_9',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    layout: { position: 'absolute', inset: 'top-[100px] left-[10px]', zIndex: 5 },
    children: [],
  };
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [media, textNode('elem_1', 300)],
  };
  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 2, 'single text node does not form a stack');
  assert.equal(coalesced.children[0]?.id, 'elem_9', 'media sibling preserved');
  assert.equal(coalesced.children[1]?.layout?.position, 'absolute', 'lone text node stays absolute');
}

// -------------------------------------------------------------
// Test 4: same-row (delta 0) and distant (delta > 220) siblings are NOT stacked
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200), textNode('elem_2', 200), textNode('elem_3', 3000)],
  };
  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 3, 'same-row and distant text nodes must stay independent');
  for (const child of coalesced.children) {
    assert.equal(child.layout?.position, 'absolute', `${child.id} stays absolute`);
  }
}

// -------------------------------------------------------------
// Test 5: different horizontal anchors are NOT stacked
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200, 'left-[40px]'), textNode('elem_2', 280, 'right-[40px]')],
  };
  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 2, 'left and right anchored text must not stack vertically');
}

// -------------------------------------------------------------
// Test 6: Mux HLS video element emits live video with MP4 fallback & hls.js player
// -------------------------------------------------------------
{
  const muxVideo: STDIRNode = {
    id: 'hero_video',
    tag: 'mux-video',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://stream.mux.com/uNSzCRdcdhvgngsypEJY016PoQPE5rrHzjfkAlRz02cg8.m3u8?redundant_streams=true',
      mediaType: 'video',
    },
    layout: { position: 'absolute', inset: 'top-[100px] left-[50px]' },
    sizing: { width: '1200px' },
    children: [],
  };

  const spec: STDIRSpec = {
    version: '2.0',
    metadata: {
      layoutMode: 'measured',
    },
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Portrait Text', bodyFamily: 'Graphik', typeScale: [16, 24, 72] },
      scaleRange: 4.5,
    },
    root: {
      id: 'root',
      tag: 'div',
      kind: 'container',
      role: 'section',
      children: [muxVideo],
    },
    kinetics: [],
  };

  const compiled = compileReact(spec);
  assert.ok(compiled.source.includes('<video'), 'video tag must be emitted');
  assert.ok(compiled.source.includes('autoPlay loop muted playsInline'), 'video must have autoplay attributes');
  assert.ok(compiled.source.includes('data-hls={"https://stream.mux.com/uNSzCRdcdhvgngsypEJY016PoQPE5rrHzjfkAlRz02cg8.m3u8'), 'video must have data-hls attribute');
  assert.ok(compiled.source.includes('poster={"https://image.mux.com/uNSzCRdcdhvgngsypEJY016PoQPE5rrHzjfkAlRz02cg8/thumbnail.webp?width=1200"}'), 'poster must be derived for Mux video');
  assert.ok(compiled.source.includes('https://stream.mux.com/uNSzCRdcdhvgngsypEJY016PoQPE5rrHzjfkAlRz02cg8/high.mp4'), 'MP4 rendition fallback must be included');
  assert.ok(compiled.source.includes('https://stream.mux.com/uNSzCRdcdhvgngsypEJY016PoQPE5rrHzjfkAlRz02cg8/medium.mp4'), 'Medium MP4 rendition fallback must be included');
  assert.ok(compiled.source.includes('hls.js'), 'hls.js runtime script loader must be included in component');
}

// ── Test 7: Multi-video HLS initialization and lifecycle cleanup ──────────────
{
  const video1: STDIRNode = {
    id: 'hero-video',
    tag: 'mux-video',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://stream.mux.com/videoA123.m3u8',
      mediaType: 'video',
    },
    layout: { position: 'relative' },
    children: [],
  };

  const video2: STDIRNode = {
    id: 'footer-video',
    tag: 'video',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://stream.mux.com/videoB456.m3u8',
      mediaType: 'video',
    },
    layout: { position: 'relative' },
    children: [],
  };

  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      children: [video1, video2],
    },
    kinetics: [],
  };

  const compiled = compileReact(spec);
  assert.ok(compiled.source.includes('data-hls={"https://stream.mux.com/videoA123.m3u8"}'), 'Video 1 HLS attribute emitted');
  assert.ok(compiled.source.includes('data-hls={"https://stream.mux.com/videoB456.m3u8"}'), 'Video 2 HLS attribute emitted');
  assert.ok(compiled.source.includes('hlsInstances.forEach'), 'Cleanup destroy hook emitted on unmount');
  assert.ok(compiled.source.includes('video.muted = true'), 'Autoplay policy explicitly sets muted on video DOM');
  console.log('  ✓ Test 7: Multi-video HLS stream isolation, cleanup hooks, and autoplay compliance verified');
}

// ── Test 8: Single unified style attribute (no duplicate JSX style keys) ─────
{
  const nodeWithBoth: STDIRNode = {
    id: 'display-title',
    tag: 'h1',
    kind: 'leaf',
    role: 'text',
    content: 'Hero Title',
    visual: {
      opacity: 0.8,
      transform: 'translateY(10px)',
    },
    typography: {
      fontRole: 'display',
    },
    layout: { position: 'relative' },
    children: [],
  };

  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#000000', ink: '#ffffff', accent: '#3b82f6' },
      typography: { displayFamily: 'Portrait Text', bodyFamily: 'Graphik', typeScale: [16, 72] },
      scaleRange: 1,
    },
    root: {
      id: 'root',
      tag: 'div',
      kind: 'container',
      role: 'section',
      children: [nodeWithBoth],
    },
    kinetics: [],
  };

  const compiled = compileReact(spec);
  // Must not have two style attributes on the same tag
  assert.ok(!compiled.source.includes('style={{') || !compiled.source.includes('}} style={{'), 'Duplicate style attributes forbidden in JSX');
  assert.ok(compiled.source.includes("fontFamily: \"'Portrait Text', system-ui, sans-serif\""), 'Display family emitted inside style');
  assert.ok(compiled.source.includes('opacity: 0.8'), 'Opacity emitted inside unified style');
  assert.ok(compiled.source.includes("transform: 'translateY(10px)'"), 'Transform emitted inside unified style');
  console.log('  ✓ Test 8: Single unified style attribute verified without duplicate JSX style keys');
}

// ── Test 9: Video node with image.mux.com URL derives .m3u8 stream and poster ─
{
  const muxThumbNode: STDIRNode = {
    id: 'video-thumb-source',
    tag: 'video',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://image.mux.com/abc123XYZ/thumbnail.webp',
      mediaType: 'video',
    },
    layout: { position: 'relative' },
    children: [],
  };

  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] },
      scaleRange: 1,
    },
    root: {
      id: 'root',
      tag: 'div',
      kind: 'container',
      role: 'section',
      children: [muxThumbNode],
    },
    kinetics: [],
  };

  const compiled = compileReact(spec);
  assert.ok(compiled.source.includes('data-hls={"https://stream.mux.com/abc123XYZ.m3u8?redundant_streams=true"}'), 'Derived .m3u8 stream from image.mux.com URL');
  assert.ok(compiled.source.includes('poster={"https://image.mux.com/abc123XYZ/thumbnail.webp?width=1200"}'), 'Derived thumbnail poster');
  assert.ok(!compiled.source.includes('type="application/x-mpegURL" src={"https://image.mux.com'), 'Must not emit image URL as application/x-mpegURL');
  console.log('  ✓ Test 9: Video node with image.mux.com properly derives HLS stream and poster');
}

// ── Test 10: Chromium HlsClass priority over canPlayType ──────────────────────
{
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] },
      scaleRange: 1,
    },
    root: {
      id: 'root',
      tag: 'div',
      kind: 'container',
      role: 'section',
      children: [
        {
          id: 'v1',
          tag: 'video',
          kind: 'leaf',
          role: 'media',
          visual: { src: 'https://stream.mux.com/test.m3u8', mediaType: 'video' },
          layout: { position: 'relative' },
          children: [],
        },
      ],
    },
    kinetics: [],
  };

  const compiled = compileReact(spec);
  const hlsPos = compiled.source.indexOf('if (HlsClass && HlsClass.isSupported())');
  const canPlayPos = compiled.source.indexOf('else if (video.canPlayType("application/vnd.apple.mpegurl"))');
  assert.ok(hlsPos > 0 && canPlayPos > 0 && hlsPos < canPlayPos, 'HlsClass.isSupported() must precede canPlayType for Chromium MSE');
  console.log('  ✓ Test 10: HlsClass.isSupported() precedes canPlayType, guaranteeing Chromium Hls.js initialization');
}

// ── Test 11: horizontal shelf extent must not create a vertical scrollbar ────
{
  const shelf: STDIRNode = {
    id: 'shelf',
    tag: 'div',
    kind: 'container',
    role: 'grid',
    layout: {
      position: 'absolute',
      inset: 'top-[100px] left-[0px]',
      display: 'flex',
      direction: 'row',
      overflowX: 'auto',
    },
    sizing: { width: '1911px', minHeight: '607px', scrollExtent: '4053px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    metadata: { layoutMode: 'measured' },
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [shelf] },
    kinetics: [],
  };
  const compiled = compileReact(spec);
  assert.ok(compiled.source.includes('overflow-x-auto overflow-y-hidden'), 'horizontal shelves must suppress unintended vertical gutter');
  assert.ok(compiled.source.includes('width: "4053px"'), 'measured scroll extent must be emitted as a native content extent');
  console.log('  ✓ Test 11: measured horizontal shelf emits extent without a vertical scrollbar gutter');
}

// ── Test 12: media-host poster fills the measured video surface while HLS warms ─
{
  const poster = 'https://image.mux.com/poster123/thumbnail.webp?width=1200';
  const video: STDIRNode = {
    id: 'hero-video',
    tag: 'video',
    kind: 'leaf',
    role: 'media',
    visual: { src: 'https://stream.mux.com/poster123.m3u8', mediaType: 'video', poster },
    layout: { position: 'absolute', inset: 'top-[90px] left-[0px]' },
    sizing: { width: '1200px', minHeight: '680px' },
    children: [],
  };
  const mediaHost: STDIRNode = {
    id: 'media-host',
    tag: 'div',
    kind: 'container',
    role: 'section',
    visual: { background: 'rgb(204, 204, 204)' },
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '1200px', minHeight: '680px' },
    children: [video],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    metadata: { layoutMode: 'measured' },
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [mediaHost] },
    kinetics: [],
  };
  const compiled = compileReact(spec);
  assert.ok(compiled.source.includes(`backgroundImage: "url('${poster}')"`), 'video poster must paint the media host while HLS loads');
  assert.ok(!compiled.source.includes('backgroundColor: "rgb(12, 10, 10)"'), 'poster layer must not override the measured host background');
  assert.ok(compiled.source.includes('backgroundSize: "cover"'), 'poster fallback must cover the measured media surface');
  console.log('  ✓ Test 12: HLS poster fallback covers the measured media host without overriding its measured paint');
}

// ── Test 13: transparent/empty SVG fallbacks must not become gray placeholders
{
  const icon: STDIRNode = {
    id: 'empty-icon',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    visual: { src: 'data:image/svg+xml,%3Csvg viewBox="0 0 1 1"%3E%3C/svg%3E' },
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '18px', minHeight: '18px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [icon] },
    kinetics: [],
  };
  const compiled = compileReact(spec);
  const iconLine = compiled.source.split('\n').find((line) => line.includes('data-node="empty-icon"')) ?? '';
  assert.ok(!iconLine.includes('from-neutral-100'), 'empty SVG must not receive a gray gradient placeholder');
  console.log('  ✓ Test 13: empty SVG/icon hosts no longer receive gray placeholder surfaces');
}

// ── Test 14: the ready mux-player must occupy the measured media surface ───
{
  const player: STDIRNode = {
    id: 'hero-player#1',
    tag: 'mux-player',
    kind: 'leaf',
    role: 'section',
    visual: {
      src: 'https://stream.mux.com/hero123.m3u8',
      mediaType: 'video',
      poster: 'https://image.mux.com/hero123/thumbnail.webp?width=1200',
    },
    layout: { position: 'absolute', inset: 'top-[84px] left-[-11px]' },
    sizing: { width: '1200px', minHeight: '680px' },
    children: [],
  };
  const layer: STDIRNode = {
    id: 'hero-layer',
    tag: 'div',
    kind: 'container',
    role: 'section',
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '1200px', minHeight: '680px' },
    children: [player],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [layer] },
    kinetics: [{
      id: 'tl-hero-layer',
      triggerId: 'hero-layer',
      start: 'top top',
      end: 'bottom bottom',
      tracks: [{
        targetId: 'hero-layer__wrap',
        property: 'translateY',
        pivots: [{ progress: 0, value: 0 }, { progress: 1, value: 84 }],
      }],
      scrub: true,
      pin: false,
    }],
  };
  const compiled = compileReact(spec);
  assert.ok(compiled.source.includes('data-media-layer="true"'), 'mux surface wrapper must be marked as a media layer');
  assert.ok(compiled.source.includes('top: "0px"'), 'ready mux-player must reset the captured top offset');
  assert.ok(compiled.source.includes("target.dataset.mediaLayer === 'true'"), 'kinetics runtime must suppress the transient media-layer movement');
  console.log('  ✓ Test 14: ready mux-player is aligned to the media surface');
}

// ── Test 15: canonical layered host (fill-host) — rails #1/#3/#4 ────────────
{
  const phases = {
    readiness: {
      loading: [100, 200, 800, 450] as [number, number, number, number],
      ready: [100, 200, 800, 450] as [number, number, number, number],
      delta: [0, 0, 0, 0] as [number, number, number, number],
      swap: false,
      contentInset: [0, 0, 0, 0] as [number, number, number, number],
    },
    animation: {
      initial: [100, 200, 800, 450] as [number, number, number, number],
      settled: [100, 200, 800, 450] as [number, number, number, number],
      delta: [0, 0, 0, 0] as [number, number, number, number],
      kind: 'static' as const,
    },
    classification: { loadingToReady: 'static' as const, readyToSettled: 'static' as const },
  };
  const host: STDIRNode = {
    id: 'q5.0#1',
    tag: 'mux-player',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://stream.mux.com/ABC123.m3u8',
      mediaType: 'video',
      poster: 'https://image.mux.com/ABC123/thumbnail.webp',
      mediaHost: true,
      mediaLifecycle: { initial: 'poster', ready: 'content', timeout: 'poster', error: 'poster', readyRule: 'fill-host' },
      mediaPhases: phases,
      mediaLayerIds: { poster: 'q5.0.0', content: 'q5.0#1s.1.0' },
    },
    layout: { position: 'absolute', inset: 'top-[200px] left-[100px]' },
    sizing: { width: '800px', minHeight: '450px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [host] },
    kinetics: [],
  };
  const compiled = compileReact(spec);
  const source = compiled.source;
  assert.ok(source.includes('<mux-player'), 'canonical host keeps its reference tag');
  assert.ok(source.includes('data-media-host="true"'), 'host is marked');
  assert.ok(source.includes('data-media-poster="true"') && source.includes('data-node="q5.0.0"'), 'poster is its own layer with the reference id');
  assert.ok(source.includes('data-media-content="true"') && source.includes('data-node="q5.0#1s.1.0"'), 'content is its own layer with the reference id');
  assert.ok(source.includes('inset-0 w-full h-full'), 'fill-host layers fill the host');
  assert.ok(!source.includes('rgb(12, 10, 10)'), 'host is never repainted with the dark fallback');
  assert.ok(!source.includes('backgroundImage'), 'host carries no poster repaint when the poster layer exists');
  console.log('  ✓ Test 15: canonical fill-host renders host + poster/content layers, no host repaint');
}

// ── Test 16: preserve-measured-inset keeps the measured layer offset ────────
{
  const host: STDIRNode = {
    id: 'q6.0#1',
    tag: 'shadow-media-player',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://stream.mux.com/XYZ789.m3u8',
      mediaType: 'video',
      poster: 'https://image.mux.com/XYZ789/thumbnail.webp',
      mediaHost: true,
      mediaLifecycle: { initial: 'poster', ready: 'content', timeout: 'poster', error: 'poster', readyRule: 'preserve-measured-inset' },
      mediaPhases: {
        readiness: {
          loading: [100, 200, 800, 450] as [number, number, number, number],
          ready: [100, 200, 800, 450] as [number, number, number, number],
          delta: [0, 0, 0, 0] as [number, number, number, number],
          swap: true,
          contentInset: [10, -10, 0, 0] as [number, number, number, number],
        },
        animation: {
          initial: [100, 200, 800, 450] as [number, number, number, number],
          settled: [100, 27, 800, 623] as [number, number, number, number],
          delta: [0, -173, 0, 173] as [number, number, number, number],
          kind: 'reveal' as const,
        },
        classification: { loadingToReady: 'readiness' as const, readyToSettled: 'animation:reveal' as const },
      },
      mediaLayerIds: { poster: 'q6.0.0', content: 'q6.0#1s.1.0' },
    },
    layout: { position: 'absolute', inset: 'top-[200px] left-[100px]' },
    sizing: { width: '800px', minHeight: '450px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [host] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  assert.ok(source.includes('left: "10px"') && source.includes('top: "-10px"'), 'measured inset is preserved, not forced to zero');
  assert.ok(source.includes('calc(100% + 0px)'), 'layer size derives from the measured box');
  assert.ok(!source.includes('inset-0 w-full h-full'), 'preserve-measured-inset does not use the fill-host shorthand');
  assert.ok(source.includes('top: "0px"') && source.includes('left: "0px"'), 'swap keeps the host aligned to the ready frame');
  console.log('  ✓ Test 16: preserve-measured-inset keeps measured offsets; swap aligns only the host');
}

// ── Test 17: fallback is a layer, never a host repaint (rail #4) ────────────
{
  const host: STDIRNode = {
    id: 'q7.0#1',
    tag: 'mux-player',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: 'https://stream.mux.com/FALLBACK1.m3u8',
      mediaType: 'video',
      poster: 'https://image.mux.com/FALLBACK1/thumbnail.webp',
      background: 'rgb(204, 204, 204)',
      mediaHost: true,
      mediaLifecycle: { initial: 'poster', ready: 'content', timeout: 'poster', error: 'poster', readyRule: 'fill-host', fallbackColor: 'rgb(204, 204, 204)' },
      mediaPhases: {
        readiness: {
          loading: [0, 0, 800, 450] as [number, number, number, number],
          ready: [0, 0, 800, 450] as [number, number, number, number],
          delta: [0, 0, 0, 0] as [number, number, number, number],
          swap: false,
          contentInset: [0, 0, 0, 0] as [number, number, number, number],
        },
        animation: {
          initial: [0, 0, 800, 450] as [number, number, number, number],
          settled: [0, 0, 800, 450] as [number, number, number, number],
          delta: [0, 0, 0, 0] as [number, number, number, number],
          kind: 'static' as const,
        },
        classification: { loadingToReady: 'static' as const, readyToSettled: 'static' as const },
      },
      mediaLayerIds: { poster: 'q7.0.0', content: 'q7.0#1s.1.0' },
    },
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '800px', minHeight: '450px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [host] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  const fallbackLine = source.split('\n').find((line) => line.includes('data-media-fallback'));
  const hostLine = source.split('\n').find((line) => line.includes('data-media-host="true"'));
  assert.ok(fallbackLine?.includes('backgroundColor: "rgb(204, 204, 204)"'), 'fallbackColor lives on the fallback layer');
  assert.ok(!hostLine?.includes('backgroundColor'), 'host background is not repainted by the fallback');
  assert.ok(hostLine?.includes('bg-[rgb(204,_204,_204)]'), 'host keeps its measured background class');
  console.log('  ✓ Test 17: fallbackColor stays on its own layer; host keeps measured background');
}

// ── Test 18: canonical native video — wrapper div, poster as attribute ─────
{
  const host: STDIRNode = {
    id: 'q9.0',
    tag: 'video',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: '/fixtures/test-video.webm',
      mediaType: 'video',
      poster: '/fixtures/poster.png',
      mediaHost: true,
      mediaLifecycle: { initial: 'poster', ready: 'content', timeout: 'poster', error: 'poster', readyRule: 'fill-host' },
      mediaPhases: {
        readiness: {
          loading: [0, 0, 800, 450] as [number, number, number, number],
          ready: [0, 0, 800, 450] as [number, number, number, number],
          delta: [0, 0, 0, 0] as [number, number, number, number],
          swap: false,
          contentInset: [0, 0, 0, 0] as [number, number, number, number],
        },
        animation: {
          initial: [0, 0, 800, 450] as [number, number, number, number],
          settled: [0, 0, 800, 450] as [number, number, number, number],
          delta: [0, 0, 0, 0] as [number, number, number, number],
          kind: 'static' as const,
        },
        classification: { loadingToReady: 'static' as const, readyToSettled: 'static' as const },
      },
      mediaLayerIds: { poster: 'q9.0__poster', content: 'q9.0__content' },
    },
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '800px', minHeight: '450px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [host] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  assert.ok(source.includes('<div data-node="q9.0"'), 'native host renders as a wrapper div');
  assert.ok(source.includes('data-media-host="true"'), 'wrapper carries the media-host marker');
  assert.ok(!source.includes('<video data-node="q9.0"'), 'the video element is not the host');
  assert.ok(source.includes('data-media-content="true"') && source.includes('data-node="q9.0__content"'), 'content layer has the reference id');
  assert.ok(source.includes('data-media-poster="true"') && source.includes('poster={"/fixtures/poster.png"}'), 'poster is an attribute on the content video');
  assert.ok(!source.includes('<img data-media-poster'), 'no separate poster <img> layer for native hosts');
  console.log('  ✓ Test 18: canonical native video uses a wrapper div host and a native poster attribute');
}

// -------------------------------------------------------------
// Test 19 (F2 track): placeholder-src <img> keeps the measured aspect ratio
// -------------------------------------------------------------
{
  const wide: STDIRNode = {
    id: 'q0.1.3.4.0',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    layout: { position: 'absolute', inset: 'top-[216px] left-[1936px]' },
    sizing: { width: '325.81px', minHeight: '28px' },
    children: [],
  };
  const square: STDIRNode = {
    id: 'q0.0.0',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '12.8px', minHeight: '12.8px' },
    children: [],
  };
  const photo: STDIRNode = {
    id: 'q0.0.1',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    visual: { src: 'https://cdn.example.com/photo.jpg' },
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    sizing: { width: '800px', minHeight: '450px' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#000000', accent: '#3b82f6' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 24] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [wide, square, photo] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  const wideLine = source.split('\n').find((line) => line.includes('data-node="q0.1.3.4.0"')) ?? '';
  assert.ok(wideLine.includes(`aspectRatio: '325.81 / 28'`), 'wide placeholder img must carry the measured aspect ratio');
  const squareLine = source.split('\n').find((line) => line.includes('data-node="q0.0.0"')) ?? '';
  assert.ok(!squareLine.includes('aspectRatio'), 'near-square icons must not gain aspect-ratio noise');
  const photoLine = source.split('\n').find((line) => line.includes('data-node="q0.0.1"')) ?? '';
  assert.ok(!photoLine.includes('aspectRatio'), 'imgs with a real src keep their intrinsic ratio untouched');
  console.log('  ✓ Test 19: placeholder img preserves measured aspect ratio; icons and real photos untouched');
}

// -------------------------------------------------------------
// Test 20: inline-embed image flows INSIDE headline text (hero flag).
// Regresi nyata: preflight Tailwind `img { display: block }` memecah baris
// "Mistral ⚑ is #1" menjadi tiga baris; nudge optis referensi juga hilang.
// -------------------------------------------------------------
{
  const flag: STDIRNode = {
    id: 'elem_30',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    visual: {
      src: '/assets/media/sovereign-flag.gif',
      inlineEmbed: true,
      aspectRatio: '77 / 77',
      transform: 'translate(-14.4px, -9.6px)',
    },
    sizing: { width: '77px', minHeight: '77px' },
    children: [],
  };
  const headline: STDIRNode = {
    id: 'elem_29',
    tag: 'div',
    kind: 'container',
    role: 'text',
    content: 'Mistral is #1\nin Sovereign AI.',
    contentSegments: [
      { text: 'Mistral' },
      { text: ' ' },
      { childId: 'elem_30' },
      { text: 'is #1' },
      { br: true },
      { text: 'in Sovereign AI.' },
    ],
    typography: { whiteSpace: 'normal' },
    layout: { position: 'absolute', inset: 'top-[254px] left-[406px]' },
    sizing: { width: '628px', minHeight: '192px' },
    children: [flag],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#fbfbf8', ink: '#000000', accent: '#ff5229' },
      typography: { displayFamily: 'ALTMistral', bodyFamily: 'Inter', typeScale: [16, 96] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [headline] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  const flagLine = source.split('\n').find((line) => line.includes('data-node="elem_30"')) ?? '';
  assert.ok(flagLine.includes('display: "inline-block"'), 'inline flag must override preflight img{display:block}');
  assert.ok(flagLine.includes("transform: 'translate(-14.4px, -9.6px)'"), 'measured optical nudge is replayed as inline transform');
  assert.ok(source.includes('{"Mistral"}{" "}<img'), 'gap space is emitted BEFORE the inline image (reference "Mistral " + <img>)');
  const occurrences = source.split('data-node="elem_30"').length - 1;
  assert.equal(occurrences, 1, 'inline flag is rendered exactly once (not duplicated as a separate child)');
  console.log('  ✓ Test 20: inline-embed image flows inside text with measured nudge, no preflight line break');
}

// -------------------------------------------------------------
// Test 20b: inline ANCHOR tetap plain inline; hanya media/transform yang
// dapat inline-block. Regresi nyata (Brittany elem_24/25): anchor inline-block
// mengambil kotak line-height (26px, bukan kotak glyph 20px) → Δh +6, Δy −3,
// Δx −20 pada layout contract; sumbernya plain inline.
// -------------------------------------------------------------
{
  const link: STDIRNode = {
    id: 'q1.24',
    tag: 'a',
    kind: 'leaf',
    role: 'text',
    visual: { inlineEmbed: true, verticalAlign: 'baseline', link: 'https://www.klaviyo.com/' },
    content: 'Klaviyo',
    children: [],
  };
  const plainSpan: STDIRNode = { ...link, id: 'q1.27', tag: 'span', visual: { inlineEmbed: true }, content: 'Korok seeds', link: undefined } as STDIRNode;
  const transformedSpan: STDIRNode = {
    ...plainSpan,
    id: 'q1.28',
    visual: { inlineEmbed: true, transform: 'matrix(0,1,-1,0,0,0)' },
  } as STDIRNode;
  const host: STDIRNode = {
    id: 'q1.23',
    tag: 'div',
    kind: 'container',
    role: 'text',
    content: "Currently, I'm a Senior Frontend Engineer at Klaviyo.",
    contentSegments: [
      { text: "Currently, I'm a Senior Frontend Engineer at" },
      { text: ' ' },
      { childId: 'q1.24' },
      { text: '. ' },
      { childId: 'q1.27' },
      { text: '. ' },
      { childId: 'q1.28' },
      { text: '.' },
    ],
    layout: { position: 'absolute', inset: 'top-[267px] left-[705px]' },
    sizing: { width: '607px' },
    children: [link, plainSpan, transformedSpan],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#0a192f', ink: '#e2e8f0', accent: '#64ffda' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [host] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  const linkLine = source.split('\n').find((line) => line.includes('data-node="q1.24"')) ?? '';
  const spanLine = source.split('\n').find((line) => line.includes('data-node="q1.27"')) ?? '';
  const transformedLine = source.split('\n').find((line) => line.includes('data-node="q1.28"')) ?? '';
  assert.ok(linkLine.includes('display: "inline"'), `anchor inline harus plain inline eksplisit (dapat: ${linkLine})`);
  assert.ok(spanLine.includes('display: "inline"'), 'span teks inline tetap inline eksplisit');
  assert.ok(transformedLine.includes('inline-block'), 'node inline ber-transform sendiri tetap butuh box inline-block');

  // Div ber-tag inline (hasil resolusi tag) harus mendapat display:inline —
  // tanpa ini preflight membuatnya block dan baris patah (elem_46/47).
  const inlineDiv: STDIRNode = { ...plainSpan, id: 'q1.29', tag: 'div' } as STDIRNode;
  const host2: STDIRNode = {
    ...host,
    id: 'q1.23b',
    contentSegments: [{ text: 'Lead Engineer · ' }, { childId: 'q1.29' }],
    children: [inlineDiv],
  };
  const spec2: STDIRSpec = { ...spec, root: { ...spec.root, children: [host2] } };
  const source2 = compileReact(spec2).source;
  const divLine = source2.split('\n').find((line) => line.includes('data-node="q1.29"')) ?? '';
  assert.ok(divLine.includes('display: "inline"'), `div inline wajib display:inline eksplisit (dapat: ${divLine})`);
  console.log('  ✓ Test 20b: inline anchor/span plain inline; media & transformed keep inline-block');
}

// -------------------------------------------------------------
// Test 21: alt text with embedded quotes must be a JSX expression attr
// -------------------------------------------------------------
{
  const img: STDIRNode = {
    id: 'elem_q',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    content: 'Welcome with "quoted" alt',
    visual: { src: '/assets/media/x.webp' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#000', ink: '#fff', accent: '#0f0' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] },
      scaleRange: 1,
    },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [img] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  assert.ok(
    source.includes('alt={"Welcome with \\"quoted\\" alt"}'),
    'quoted alt must use JSX expression form, not raw alt="...\\"..."',
  );
  assert.equal(source.includes('alt="Welcome with \\"'), false, 'raw JSON-in-attribute form is invalid JSX');
  console.log('  ✓ Test 21: quoted alt emits JSX expression attribute');
}

// ── R-B: decode media (offline) ─────────────────────────────────────────────
{
  const videoLocal: STDIRNode = {
    id: 'vidlocal',
    tag: 'video',
    kind: 'leaf',
    role: 'media',
    visual: { src: '/assets/media/f2a4341f752d_cover.mp4' },
    children: [],
  };
  const videoUnsupported: STDIRNode = {
    id: 'vidhls',
    tag: 'video',
    kind: 'leaf',
    role: 'media',
    visual: { src: 'https://stream.mux.com/24sVhODKN2Ml3fXJ5b01RJ4iON02mwZe2uvRM1sqU45DU.m3u8', mediaDecode: 'unsupported', poster: '/assets/media/poster.jpg' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    theme: { colors: { ground: '#fff', ink: '#111', accent: '#0a0' }, typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16] }, scaleRange: 1 },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [videoLocal, videoUnsupported] },
    kinetics: [],
  };
  const source = compileReact(spec).source;
  assert.match(source, /type="video\/mp4"[\s\S]*?assets\/media\/f2a4341f752d_cover\.mp4/, 'mp4 lokal terikat sebagai sumber decodable');
  assert.ok(!/data-hls=[^>]*assets\/media/.test(source), 'mp4 lokal TIDAK memicu runtime HLS eksternal');
  assert.match(source, /data-media-decode="unsupported"/, 'video HLS tanpa remux membawa deklarasi unsupported eksplisit');
  assert.match(source, /poster=.*assets\/media\/poster\.jpg[\s\S]*?data-media-decode="unsupported"|data-media-decode="unsupported"[^>]*poster=/, 'unsupported tetap menampilkan poster');
  console.log('  ✓ Test 22: R-B — mp4 lokal tanpa runtime eksternal; HLS tanpa remux = unsupported + poster');
}

// ── Test 23 (STAGE86): Responsive mobile reflow (<768px) + gsap.matchMedia + opt-out ─
{
  const bottomFirst: STDIRNode = {
    id: 'elem_b',
    tag: 'div',
    kind: 'leaf',
    role: 'text',
    layout: { position: 'absolute', inset: 'top-[400px] left-[20px]' },
    sizing: { width: '900px' },
    typography: { fluidClamp: 'clamp(64px,5vw,96px)' },
    visual: { opacity: 0 },
    content: 'Big Display Headline',
    children: [],
  };
  const topSecond: STDIRNode = {
    id: 'elem_a',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    layout: { position: 'absolute', inset: 'top-[40px] left-[20px]' },
    sizing: { width: '24px', minHeight: '24px' },
    visual: { src: '/assets/media/logo.svg' },
    children: [],
  };
  const heroPhoto: STDIRNode = {
    id: 'elem_photo',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    layout: { position: 'absolute', inset: 'top-[120px] left-[400px]' },
    sizing: { width: '800px', minHeight: '450px' },
    visual: { src: '/assets/media/hero.webp' },
    children: [],
  };
  const spec: STDIRSpec = {
    version: '2.0',
    metadata: { layoutMode: 'measured', viewport: [1440, 900], totalScrollHeight: 2400 },
    theme: { colors: { ground: '#0a0a0a', ink: '#f0f0f0', accent: '#38bdf8' }, typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 96] }, scaleRange: 6 },
    root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [bottomFirst, topSecond, heroPhoto] },
    kinetics: [{
      id: 'tl-reveal',
      triggerId: 'elem_b',
      start: 'top top',
      end: 'bottom bottom',
      tracks: [{ targetId: 'elem_b', property: 'opacity', pivots: [{ progress: 0, value: 0 }, { progress: 1, value: 1 }] }],
      scrub: true,
    }],
  };

  const resp = compileReact(spec).source;
  assert.ok(resp.includes('data-stdir-root="true"'), 'responsive mode marks scope root');
  assert.ok(resp.includes('@media (max-width: 767px)'), 'responsive stylesheet scoped strictly to < 768px');
  assert.ok(resp.includes('gsap.matchMedia()'), 'desktop ScrollTrigger kinetics gated by gsap.matchMedia');
  assert.ok(resp.includes('data-stdir-display="true"'), 'large non-heading display typography capped on mobile');
  assert.ok(resp.includes('data-stdir-scroll-hidden="true"'), 'scroll-reveal opacity-0 target revealed when mobile disables desktop kinetics');
  assert.ok(resp.includes('data-stdir-icon="true"'), 'small icon <=120px marked to avoid full-width stretching');
  assert.ok(resp.includes('data-stdir-media-fluid="true"'), 'large photo >120px marked for fluid width');
  assert.ok(resp.includes('["--stdir-m-order" as any]: 0'), 'reading-order CSS custom property emitted when visual order differs from DOM');

  const optOut = compileReact(spec, { responsive: false }).source;
  assert.ok(!optOut.includes('RESPONSIVE_CSS'), 'responsive:false omits mobile stylesheet');
  assert.ok(!optOut.includes('gsap.matchMedia()'), 'responsive:false preserves legacy gsap.context path');

  // Sticky slot wrapper (`__slot` at top-0 with child offsetY: 1297px) must sort AFTER hero
  const slotHero: STDIRNode = { id: 'hero', tag: 'h1', kind: 'leaf', role: 'text', layout: { position: 'absolute', inset: 'top-[190px] left-[0px]' }, content: 'Hero', children: [] };
  const slotWrap: STDIRNode = {
    id: 'bar__slot', tag: 'div', kind: 'container', role: 'section',
    layout: { position: 'absolute', inset: 'top-[0px] left-[0px]' },
    children: [{ id: 'bar', tag: 'div', kind: 'leaf', role: 'section', layout: { position: 'sticky', inset: 'top-[0px] left-[0px]' }, sizing: { offsetY: '1297px' }, content: 'Bar', children: [] }],
  };
  const pillNode: STDIRNode = { id: 'pill', tag: 'span', kind: 'leaf', role: 'text', typography: { fluidClamp: 'clamp(10px,0.8vw,12px)' }, content: 'TS', children: [] };
  const slotSpec: STDIRSpec = { ...spec, kinetics: [], root: { id: 'root', tag: 'main', kind: 'container', role: 'section', children: [slotWrap, slotHero, pillNode] } };
  const slotOut = compileReact(slotSpec).source;
  assert.ok(slotOut.includes('margin-top: 0 !important;'), 'mobile reflow clears desktop sticky offsetY margins');
  assert.ok(slotOut.includes(':where([data-stdir-root='), 'base mobile reset uses :where() so [data-canvas-frames]/[data-media-host] position:relative always wins specificity');
  assert.ok(slotOut.includes('["--stdir-m-fs" as any]: "13px"'), 'tiny 12px pill lifted to readable 13px mobile floor');
  const heroLine = slotOut.split('\n').find((l) => l.includes('data-node="hero"')) ?? '';
  const slotLine = slotOut.split('\n').find((l) => l.includes('data-node="bar__slot"')) ?? '';
  assert.ok(heroLine.includes('["--stdir-m-order" as any]: 0') && slotLine.includes('["--stdir-m-order" as any]: 1'), 'hero sorts before sticky __slot wrapper in mobile reading order');
  console.log('  ✓ Test 23: STAGE86 responsive mobile reflow (<768px), matchMedia, reading-order, sticky-slot, font floor & opt-out verified');
}

// ── Test 24 (STAGE87): 5-channel localized media collector ────────────────────
{
  const root: STDIRNode = {
    id: 'root',
    tag: 'main',
    kind: 'container',
    role: 'section',
    children: [
      { id: 'img1', tag: 'img', kind: 'leaf', role: 'media', visual: { src: '/assets/media/a.webp' }, children: [] },
      { id: 'vid1', tag: 'video', kind: 'leaf', role: 'media', visual: { src: '/assets/media/v.mp4', poster: '/assets/media/p.png' }, children: [] },
      {
        id: 'cf1',
        tag: 'canvas',
        kind: 'leaf',
        role: 'media',
        visual: { canvasFrames: [{ progress: 0, src: '/assets/media/f0.png' }, { progress: 1, src: '/assets/media/f1.png' }] },
        children: [],
      },
      {
        id: 'svg1',
        tag: 'svg',
        kind: 'leaf',
        role: 'media',
        visual: { svgInline: '<svg><image href="/assets/media/mask.jpg" /><image xlink:href="/assets/media/mask2.jpg" /></svg>' },
        children: [],
      },
      {
        id: 'bg1',
        tag: 'div',
        kind: 'leaf',
        role: 'card',
        visual: { backgroundImage: "linear-gradient(black, transparent), url('/assets/media/hero-bg.jpg')" },
        children: [],
      },
    ],
  };
  const { urls, channels } = collectLocalizedMediaRefs(root);
  assert.equal(urls.size, 8, 'all 8 unique localized media assets across 5 channels collected');
  assert.equal(channels.src, 2);
  assert.equal(channels.poster, 1);
  assert.equal(channels.canvasFrames, 2);
  assert.equal(channels.svgInline, 2);
  assert.equal(channels.backgroundImage, 1);
  console.log('  ✓ Test 24: STAGE87 5-channel media collector captures src, poster, canvasFrames, svgInline, backgroundImage');
}

// ── Test 25: STAGE89 scroll-threshold timeTracks bind end=startPx at progress < 1 too ──
{
  const timeSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#111111' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
      scaleRange: 3,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      sizing: { width: '1440px', minHeight: '2000px' },
      children: [
        {
          id: 'hero',
          tag: 'div',
          kind: 'leaf',
          role: 'card',
          layout: { position: 'absolute', inset: 'left-[0px] top-[0px]' },
          sizing: { width: '300px', minHeight: '100px' },
          children: [],
        },
      ],
    },
    kinetics: [],
    timeTracks: [
      {
        targetId: 'hero',
        property: 'opacity',
        from: 0,
        to: 1,
        delayMs: 50,
        durationMs: 300,
        trigger: { kind: 'scroll', progress: 0.25 },
      },
    ],
    metadata: {
      url: 'https://example.test/time',
      title: 'Time Track Threshold',
      viewport: [1440, 900],
      totalScrollHeight: 2000,
      renderingParadigm: 'dom',
      sampledAt: '2026-11-22T00:00:00Z',
      generatedBy: 'deterministic',
    },
  };
  const out = compileReact(timeSpec);
  assert.ok(out.source.includes("const isScrollThreshold = track.trigger?.kind === 'scroll';"), 'scroll threshold flag emitted');
  assert.ok(out.source.includes('...(isScrollThreshold ? { end: startPx } : {})'), 'end=startPx bound for all scroll-threshold timeTracks including progress < 1');
  assert.ok(out.source.includes('Math.floor(raw) - 1'), '1px floor tolerance prevents rounding miss at stop boundary');
  console.log('  ✓ Test 25: STAGE89 scroll-threshold timeTracks bind end=startPx across all progress stops');
}

// ── Test 26: STAGE90 paint channels (boxShadow, textShadow, objectPosition) lower cleanly ──
{
  const paintSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#111111' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
      scaleRange: 3,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      sizing: { width: '1440px', minHeight: '900px' },
      children: [
        {
          id: 'elevated_nav',
          tag: 'nav',
          kind: 'container',
          role: 'section',
          layout: { position: 'sticky', inset: 'left-[0px] top-[0px]' },
          sizing: { width: '1440px', minHeight: '64px' },
          visual: { background: '#ffffff', boxShadow: 'rgba(0, 0, 0, 0.08) 0px 4px 16px 0px' },
          children: [],
        },
        {
          id: 'hero_title',
          tag: 'h1',
          kind: 'leaf',
          role: 'text',
          content: 'Shadowed Display',
          layout: { position: 'absolute', inset: 'left-[40px] top-[120px]' },
          sizing: { width: '500px', minHeight: '64px' },
          visual: { color: '#ffffff', textShadow: 'rgba(0, 0, 0, 0.4) 0px 2px 12px' },
          children: [],
        },
        {
          id: 'portrait_img',
          tag: 'img',
          kind: 'leaf',
          role: 'media',
          layout: { position: 'absolute', inset: 'left-[40px] top-[240px]' },
          sizing: { width: '400px', minHeight: '300px' },
          visual: { src: '/assets/media/portrait.png', objectFit: 'cover', objectPosition: '50% 18%' },
          children: [],
        },
      ],
    },
    kinetics: [],
    metadata: {
      url: 'https://example.test/stage90-paint',
      title: 'Stage90 Paint Channels',
      viewport: [1440, 900],
      totalScrollHeight: 900,
      renderingParadigm: 'dom',
      sampledAt: '2026-11-22T00:00:00Z',
      generatedBy: 'deterministic',
    },
  };
  const out = compileReact(paintSpec);
  assert.ok(out.source.includes('boxShadow: "rgba(0, 0, 0, 0.08) 0px 4px 16px 0px"'), 'boxShadow emitted on elevated nav');
  assert.ok(out.source.includes('textShadow: "rgba(0, 0, 0, 0.4) 0px 2px 12px"'), 'textShadow emitted on hero title');
  assert.ok(out.source.includes('object-cover') && out.source.includes('objectPosition: "50% 18%"'), 'objectFit + objectPosition emitted on img');
  console.log('  ✓ Test 26: STAGE90 boxShadow, textShadow, and objectPosition paint channels emitted cleanly');
}

// ── Test 27: STAGE93 fluid tablet breakpoint (768px..1279px) + 0px desktop drift ─
{
  const baseSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#111111' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
      scaleRange: 3,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      sizing: { width: '1440px', minHeight: '900px' },
      children: [
        {
          id: 'hero',
          tag: 'h1',
          kind: 'leaf',
          role: 'text',
          content: 'Tablet Fluid Heading',
          layout: { position: 'absolute', inset: 'left-[40px] top-[80px]' },
          sizing: { width: '600px', minHeight: '64px' },
          children: [],
        },
      ],
    },
    kinetics: [],
    metadata: {
      url: 'https://example.test/stage93-tablet',
      title: 'Stage93 Tablet',
      viewport: [1440, 900],
      totalScrollHeight: 900,
      renderingParadigm: 'dom',
      sampledAt: '2026-11-22T00:00:00Z',
      generatedBy: 'deterministic',
    },
  };

  const out1440 = compileReact(baseSpec).source;
  assert.ok(out1440.includes('@media (max-width: 767px)'), 'mobile breakpoint preserved');
  assert.ok(out1440.includes('@media (min-width: 768px) and (max-width: 1279px)'), 'tablet breakpoint emitted for 1440px spec');
  assert.ok(out1440.includes('mm.add("(min-width: 1280px)"'), 'desktop kinetics gated at >= 1280px');
  assert.ok(out1440.includes('scope.dataset.stdirViewportMode = "tablet"'), 'tablet viewport mode tagged at runtime');
  assert.ok(out1440.includes('max(14px, var(--stdir-m-fs))'), 'tablet enforces >= 14px body readability floor');

  // Narrow desktop spec (960px) caps tablet upper bound at 959px so 960px desktop has 0px drift
  const out960 = compileReact({
    ...baseSpec,
    metadata: { ...baseSpec.metadata!, viewport: [960, 600] },
  }).source;
  assert.ok(out960.includes('@media (min-width: 768px) and (max-width: 959px)'), '960px spec caps tablet at 959px');
  assert.ok(out960.includes('mm.add("(min-width: 960px)"'), '960px spec keeps desktop kinetics at >= 960px');

  // Very narrow spec (768px) omits tablet range cleanly
  const out768 = compileReact({
    ...baseSpec,
    metadata: { ...baseSpec.metadata!, viewport: [768, 600] },
  }).source;
  assert.ok(!out768.includes('@media (min-width: 768px)'), '768px spec omits empty tablet block');

  // Opt-out omits both mobile & tablet rules
  const optOut = compileReact(baseSpec, { responsive: false }).source;
  assert.ok(!optOut.includes('RESPONSIVE_CSS') && !optOut.includes('stdirViewportMode'), 'responsive:false omits mobile & tablet rules');
  console.log('  ✓ Test 27: STAGE93 fluid tablet breakpoint (768px..1279px), narrow-desktop cap & 0px desktop drift verified');
}

// ── Test 28: STAGE112A `Source URL` export-manifest → REPORT.md ──────────────
// Bukti: setiap ekspor dari trace beku (`--trace`, tanpa `--url`) menulis
// `source.url = spec.metadata?.title`, sehingga baris `Source URL` REPORT.md
// mencetak "Polpharma Biologics | Global Biosimilar Developer & Manufacturer"
// padahal URL asli tersimpan di trace.metadata.url / spec.metadata.url.
{
  const TRACE_URL = 'https://www.polpharmabiologics.com/';
  const PAGE_TITLE = 'Polpharma Biologics | Global Biosimilar Developer & Manufacturer';

  // Ekspor dari trace beku: URL asli dari spec/trace, judul sebagai kolom terpisah.
  const fromTrace = resolveSourceIdentity({ specUrl: TRACE_URL, traceUrl: TRACE_URL, title: PAGE_TITLE, traceTitle: PAGE_TITLE });
  assert.equal(fromTrace.url, TRACE_URL, 'ekspor --trace: source.url = URL asli, bukan judul');
  assert.equal(fromTrace.title, PAGE_TITLE, 'judul tetap tercatat di kolom terpisah');
  assert.notEqual(fromTrace.url, PAGE_TITLE, 'judul tidak pernah menjadi URL');

  // `--url` (probe live) menang di atas spec/trace.
  assert.equal(resolveSourceUrl({ url: 'https://live.example/', specUrl: TRACE_URL, traceUrl: TRACE_URL }), 'https://live.example/');

  // Spec tanpa metadata.url → jatuh ke URL trace; tanpa keduanya → null (jujur), bukan judul.
  assert.equal(resolveSourceUrl({ traceUrl: TRACE_URL, title: PAGE_TITLE }), TRACE_URL, 'fallback URL trace');
  assert.equal(resolveSourceUrl({ title: PAGE_TITLE }), null, 'tanpa URL apa pun: null — judul tidak dipakai sebagai URL');
  assert.equal(resolveSourceUrl({ specUrl: '   ', traceUrl: '' }), null, 'string kosong/whitespace bukan URL');
  assert.equal(resolveSourceIdentity({ url: `  ${TRACE_URL}  ` }).url, TRACE_URL, 'URL dipangkas');
  assert.equal(resolveSourceIdentity({ specUrl: TRACE_URL }).title, null, 'tanpa judul: title null');
  assert.equal(resolveSourceIdentity({ specUrl: TRACE_URL, traceTitle: PAGE_TITLE }).title, PAGE_TITLE, 'judul trace dipakai bila spec tidak membawanya');

  // Paritas dengan kontrak pembaca REPORT.md (crates/stdir-cli/src/report.rs):
  // `source.url` selalu URL atau null; `source.title` kolom terpisah.
  const legacyLogic = (_optsUrl: undefined, specTitle: string | undefined) => _optsUrl ?? specTitle ?? null;
  assert.equal(legacyLogic(undefined, PAGE_TITLE), PAGE_TITLE, 'logika lama memang mencetak judul sebagai URL (bug)');
  assert.equal(fromTrace.url, TRACE_URL);
}
console.log('  ✓ Test 28: STAGE112A source.url = URL asli (--url > spec > trace); judul di kolom source.title terpisah');

// ── Test 29: STAGE123 semantic HTML5 headings, icon-only aria-labels & safe external rel ──
{
  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#fe4701' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 64] },
      scaleRange: 4,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      sizing: { width: '1440px', minHeight: '900px' },
      children: [
        // Pure phrasing children inside <h1> → MUST remain semantic <h1>
        {
          id: 'h1_phrasing',
          tag: 'h1',
          kind: 'container',
          role: 'text',
          layout: { position: 'absolute', inset: 'left-[40px] top-[40px]' },
          sizing: { width: '600px', minHeight: '72px' },
          children: [
            { id: 'h1_span', tag: 'span', kind: 'leaf', role: 'text', content: 'Design ', children: [] },
            { id: 'h1_em', tag: 'em', kind: 'leaf', role: 'text', content: 'Systems', children: [] },
          ],
        },
        // Block child inside <h2> → MUST safely downgrade to <div>
        {
          id: 'h2_block',
          tag: 'h2',
          kind: 'container',
          role: 'text',
          layout: { position: 'absolute', inset: 'left-[40px] top-[140px]' },
          sizing: { width: '600px', minHeight: '48px' },
          children: [
            { id: 'h2_inner_div', tag: 'div', kind: 'leaf', role: 'card', content: 'Block child', children: [] },
          ],
        },
        // Icon-only external link → rel="noopener noreferrer" + inferred aria-label
        {
          id: 'icon_link',
          tag: 'a',
          kind: 'container',
          role: 'button',
          visual: { link: 'https://example.com/pricing' },
          layout: { position: 'absolute', inset: 'left-[40px] top-[220px]' },
          sizing: { width: '40px', minHeight: '40px' },
          children: [
            { id: 'icon_img', tag: 'img', kind: 'leaf', role: 'media', visual: { src: '/assets/media/icon.svg' }, children: [] },
          ],
        },
        // Icon-only button → aria-label="Action"; text-labeled button → NO redundant aria-label
        {
          id: 'icon_btn',
          tag: 'button',
          kind: 'leaf',
          role: 'button',
          layout: { position: 'absolute', inset: 'left-[100px] top-[220px]' },
          sizing: { width: '40px', minHeight: '40px' },
          children: [],
        },
        {
          id: 'text_btn',
          tag: 'button',
          kind: 'leaf',
          role: 'button',
          content: 'Book a call',
          layout: { position: 'absolute', inset: 'left-[160px] top-[220px]' },
          sizing: { width: '140px', minHeight: '40px' },
          children: [],
        },
      ],
    },
    kinetics: [],
    metadata: {
      url: 'https://example.test/stage123-semantic',
      title: 'Stage123 Semantic',
      viewport: [1440, 900],
      totalScrollHeight: 900,
      renderingParadigm: 'dom',
      layoutMode: 'measured',
      sampledAt: '2026-11-29T00:00:00Z',
      generatedBy: 'deterministic',
    },
  };

  const out = compileReact(spec).source;
  const line = (id: string) => out.split('\n').find((l) => l.includes(`data-node="${id}"`)) ?? '';
  assert.ok(line('h1_phrasing').trim().startsWith('<h1 '), `phrasing-only heading must stay <h1>: ${line('h1_phrasing')}`);
  assert.ok(line('h2_block').trim().startsWith('<div '), `heading with block child must downgrade to <div>: ${line('h2_block')}`);
  assert.ok(line('icon_link').includes('rel="noopener noreferrer"'), 'external link gets rel="noopener noreferrer"');
  assert.ok(line('icon_link').includes('title={"Pricing"}'), `icon-only link gets accessible fallback title: ${line('icon_link')}`);
  assert.ok(line('icon_btn').includes('title={"Action"}'), 'icon-only button gets accessible fallback title');
  assert.ok(!line('text_btn').includes('title='), 'text-labeled button must not emit redundant title');
  console.log('  ✓ Test 29: STAGE123 semantic phrasing <h1> preservation, icon-only accessible title & external rel verified');
}

// ── Test 30 & 31: STAGE123 adaptive tablet grid, mobile row bars, micro-interactions & live Chromium multi-viewport proof ──
{
  const { buildResponsiveStylesheet } = await import('./responsive-builder.js');
  const { chromium } = await import('playwright');

  const spec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#fe4701' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
      scaleRange: 3,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      sizing: { width: '1440px', minHeight: '900px' },
      children: [
        {
          id: 'cta_row',
          tag: 'div',
          kind: 'container',
          role: 'section',
          layout: { position: 'absolute', inset: 'left-[40px] top-[40px]', display: 'flex', direction: 'row', gap: '12px' },
          sizing: { width: '420px', minHeight: '44px' },
          children: [
            { id: 'cta_1', tag: 'a', kind: 'leaf', role: 'button', content: 'Get started', visual: { link: '#start' }, layout: { position: 'absolute', inset: 'left-[0px] top-[0px]' }, sizing: { width: '140px', minHeight: '44px' }, children: [] },
            { id: 'cta_2', tag: 'button', kind: 'leaf', role: 'button', content: 'Watch demo', layout: { position: 'absolute', inset: 'left-[152px] top-[0px]' }, sizing: { width: '140px', minHeight: '44px' }, children: [] },
          ],
        },
        {
          id: 'cards_grid',
          tag: 'section',
          kind: 'container',
          role: 'section',
          layout: { position: 'absolute', inset: 'left-[40px] top-[140px]', display: 'grid', columns: 'repeat(3, minmax(0, 1fr))', gap: '24px' },
          sizing: { width: '1360px', minHeight: '300px' },
          children: [
            { id: 'card_1', tag: 'article', kind: 'leaf', role: 'card', content: 'Card One', layout: { position: 'absolute', inset: 'left-[0px] top-[0px]' }, sizing: { width: '430px', minHeight: '220px' }, children: [] },
            { id: 'card_2', tag: 'article', kind: 'leaf', role: 'card', content: 'Card Two', layout: { position: 'absolute', inset: 'left-[465px] top-[0px]' }, sizing: { width: '430px', minHeight: '220px' }, children: [] },
            { id: 'card_3', tag: 'article', kind: 'leaf', role: 'card', content: 'Card Three', layout: { position: 'absolute', inset: 'left-[930px] top-[0px]' }, sizing: { width: '430px', minHeight: '220px' }, children: [] },
          ],
        },
      ],
    },
    kinetics: [],
    metadata: {
      url: 'https://example.test/stage123-adaptive',
      title: 'Stage123 Adaptive',
      viewport: [1440, 900],
      totalScrollHeight: 900,
      renderingParadigm: 'dom',
      layoutMode: 'measured',
      sampledAt: '2026-11-29T00:00:00Z',
      generatedBy: 'deterministic',
    },
  };

  const out = compileReact(spec).source;
  const rowLine = out.split('\n').find((l) => l.includes('data-node="cta_row"')) ?? '';
  const gridLine = out.split('\n').find((l) => l.includes('data-node="cards_grid"')) ?? '';
  assert.ok(rowLine.includes('data-stdir-layout="row"'), `compact CTA bar gets data-stdir-layout="row": ${rowLine}`);
  assert.ok(gridLine.includes('data-stdir-layout="grid"') && gridLine.includes('["--stdir-tablet-cols" as any]: 3'), `3-col grid gets tablet grid hint: ${gridLine}`);
  assert.ok(out.includes(':focus-visible') && out.includes('prefers-reduced-motion: reduce'), 'interactive focus-visible & reduced-motion CSS emitted');
  console.log('  ✓ Test 30: STAGE123 adaptive grid/row hints, focus-visible & reduced-motion CSS emitted');

  // Live Chromium multi-viewport verification (1440 desktop, 1024 tablet, 390 mobile)
  const css = buildResponsiveStylesheet(768, 1280);
  const html = `<!doctype html><html><head><style>
    * { box-sizing: border-box; margin: 0; }
    ${css}
  </style></head><body>
    <div data-stdir-root="true" style="position:relative;width:1440px;min-height:900px">
      <div data-node="cta_row" data-stdir-container="true" data-stdir-layout="row" style="position:absolute;left:40px;top:40px;width:420px;min-height:44px">
        <a data-node="cta_1" href="#start" style="position:absolute;left:0;top:0;width:140px;min-height:44px">Get started</a>
        <button data-node="cta_2" type="button" style="position:absolute;left:152px;top:0;width:140px;min-height:44px">Watch demo</button>
      </div>
      <section data-node="cards_grid" data-stdir-container="true" data-stdir-layout="grid" style="position:absolute;left:40px;top:140px;width:1360px;min-height:300px;--stdir-tablet-cols:2">
        <article data-node="card_1" style="position:absolute;left:0;top:0;width:430px;min-height:220px">Card One</article>
        <article data-node="card_2" style="position:absolute;left:465px;top:0;width:430px;min-height:220px">Card Two</article>
        <article data-node="card_3" style="position:absolute;left:930px;top:0;width:430px;min-height:220px">Card Three</article>
      </section>
    </div>
  </body></html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    // 1) Desktop 1440px: 0px drift, rest-state filter=none
    const pDesktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await pDesktop.setContent(html);
    const desk = await pDesktop.evaluate(() => {
      const c1 = document.querySelector('[data-node="card_1"]')!.getBoundingClientRect();
      const c2 = document.querySelector('[data-node="card_2"]')!.getBoundingClientRect();
      const btn = getComputedStyle(document.querySelector('[data-node="cta_2"]')!);
      return { c1Left: Math.round(c1.left), c2Left: Math.round(c2.left), filter: btn.filter, cursor: btn.cursor };
    });
    assert.equal(desk.c1Left, 40, 'desktop card_1 exact 0px drift');
    assert.equal(desk.c2Left, 505, 'desktop card_2 exact 0px drift');
    assert.equal(desk.filter, 'none', 'desktop rest-state filter untouched');
    assert.equal(desk.cursor, 'pointer', 'button gets pointer cursor');
    await pDesktop.close();

    // 2) Tablet 1024px: genuine 2-column CSS grid + 0% horizontal spill
    const pTablet = await browser.newPage({ viewport: { width: 1024, height: 900 } });
    await pTablet.setContent(html);
    const tab = await pTablet.evaluate(() => {
      const gridCs = getComputedStyle(document.querySelector('[data-node="cards_grid"]')!);
      const c1 = document.querySelector('[data-node="card_1"]')!.getBoundingClientRect();
      const c2 = document.querySelector('[data-node="card_2"]')!.getBoundingClientRect();
      return { display: gridCs.display, c1Left: c1.left, c2Left: c2.left, c1Top: c1.top, c2Top: c2.top, scrollW: document.documentElement.scrollWidth };
    });
    assert.equal(tab.display, 'grid', 'tablet cards_grid renders as genuine CSS grid');
    assert.ok(tab.c2Left > tab.c1Left + 100 && Math.abs(tab.c2Top - tab.c1Top) <= 2, `card_2 sits beside card_1 in 2-col tablet grid: ${JSON.stringify(tab)}`);
    assert.ok(tab.scrollW <= 1024, `zero tablet horizontal spill (scrollW=${tab.scrollW})`);
    await pTablet.close();

    // 3) Mobile 390px: CTA row stays wrapped horizontal row + 0% horizontal spill
    const pMobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await pMobile.setContent(html);
    const mob = await pMobile.evaluate(() => {
      const rowCs = getComputedStyle(document.querySelector('[data-node="cta_row"]')!);
      const b1 = document.querySelector('[data-node="cta_1"]')!.getBoundingClientRect();
      const b2 = document.querySelector('[data-node="cta_2"]')!.getBoundingClientRect();
      return { dir: rowCs.flexDirection, wrap: rowCs.flexWrap, b1Top: b1.top, b2Top: b2.top, b2Left: b2.left, b1Right: b1.right, scrollW: document.documentElement.scrollWidth };
    });
    assert.equal(mob.dir, 'row', 'mobile CTA bar preserves horizontal row direction');
    assert.equal(mob.wrap, 'wrap', 'mobile CTA bar wraps safely');
    assert.ok(Math.abs(mob.b2Top - mob.b1Top) <= 4 && mob.b2Left >= mob.b1Right, `mobile CTAs sit side by side: ${JSON.stringify(mob)}`);
    assert.ok(mob.scrollW <= 390, `zero mobile horizontal spill (scrollW=${mob.scrollW})`);
    await pMobile.close();
    console.log('  ✓ Test 31: STAGE123 live Chromium multi-viewport proof (1440px 0px drift, 1024px 2-col grid, 390px wrapped row, 0% spill)');
  } finally {
    await browser.close();
  }
}

// ── Test 32: STAGE124 grid classification rejects page/control hosts ─────────
{
  const { classifyResponsiveContainer } = await import('./responsive-builder.js');
  const sectionNode = (id: string, top: number): STDIRNode => ({
    id,
    tag: 'section',
    kind: 'container',
    role: 'section',
    layout: { position: 'absolute', inset: `left-[0px] top-[${top}px]`, display: 'flex', direction: 'col' },
    sizing: { width: '1440px', minHeight: '820px' },
    children: [],
  });
  const cardNode = (id: string, left: number): STDIRNode => ({
    id,
    tag: 'article',
    kind: 'leaf',
    role: 'card',
    layout: { position: 'absolute', inset: `left-[${left}px] top-[0px]` },
    sizing: { width: '430px', minHeight: '220px' },
    content: id,
    children: [],
  });

  // <main> berisi section lebar penuh 1440px yang bertumpuk vertikal: inferLayout
  // memberi display:grid karena pita bertumpuk, tetapi tablet TIDAK boleh
  // membelah halaman menjadi 2 kolom.
  const pageMain: STDIRNode = {
    id: 'page_main',
    tag: 'main',
    kind: 'container',
    role: 'section',
    layout: { position: 'absolute', inset: 'left-[0px] top-[0px]', display: 'grid', columns: 'repeat(2, minmax(0, 1fr))', gap: '0px' },
    sizing: { width: '1440px', minHeight: '1640px' },
    children: [sectionNode('sec_a', 0), sectionNode('sec_b', 820)],
  };
  assert.equal(classifyResponsiveContainer(pageMain, pageMain.children), null, '<main> dengan section full-width tidak menjadi grid tablet');

  // div grid dengan anak full-width (bukan kartu): lebar terukur = bukti tolak.
  const fullWidthGrid: STDIRNode = {
    ...pageMain,
    id: 'flow_grid',
    tag: 'div',
    sizing: { width: '1440px', minHeight: '1640px' },
  };
  assert.equal(classifyResponsiveContainer(fullWidthGrid, fullWidthGrid.children), null, 'anak full-width bukan kartu → bukan grid tablet');

  // <a> dengan label + layer hover bertumpuk pada koordinat identik.
  const stackedLink: STDIRNode = {
    id: 'cta_link',
    tag: 'a',
    kind: 'container',
    role: 'button',
    layout: { position: 'absolute', inset: 'left-[40px] top-[40px]', display: 'grid', columns: 'repeat(2, minmax(0, 1fr))', gap: '0px' },
    sizing: { width: '180px', minHeight: '44px' },
    children: [
      { id: 'cta_label', tag: 'span', kind: 'leaf', role: 'text', layout: { position: 'absolute', inset: 'left-[0px] top-[0px]' }, sizing: { width: '120px' }, content: 'Go', children: [] },
      { id: 'cta_hover', tag: 'span', kind: 'leaf', role: 'text', layout: { position: 'absolute', inset: 'left-[0px] top-[0px]' }, sizing: { width: '120px' }, content: 'Go!', children: [] },
    ],
  };
  assert.equal(classifyResponsiveContainer(stackedLink, stackedLink.children), null, '<a> dengan layer hover bertumpuk bukan grid tablet');

  // div grid dengan dua layer bertumpuk: koordinat identik = bukan kolom kartu.
  const stackedGrid: STDIRNode = {
    ...stackedLink,
    id: 'stack_grid',
    tag: 'div',
    role: 'section',
  };
  assert.equal(classifyResponsiveContainer(stackedGrid, stackedGrid.children), null, 'anak bertumpuk di kotak yang sama bukan grid tablet');

  // Grid kartu sejati tetap dipertahankan (3 kolom desktop, 3 di tablet).
  const cardsGrid: STDIRNode = {
    id: 'cards_grid',
    tag: 'div',
    kind: 'container',
    role: 'grid',
    layout: { position: 'absolute', inset: 'left-[40px] top-[140px]', display: 'grid', columns: 'repeat(3, minmax(0, 1fr))', gap: '24px' },
    sizing: { width: '1360px', minHeight: '300px' },
    children: [cardNode('card_1', 0), cardNode('card_2', 465), cardNode('card_3', 930)],
  };
  assert.deepEqual(
    classifyResponsiveContainer(cardsGrid, cardsGrid.children),
    { mode: 'grid', tabletCols: 3 },
    'grid kartu sejati tetap mendapat hint grid tablet',
  );

  // Lebar anak tidak terukur → abstain (fallback reflow default, bukan grid).
  const unmeasured: STDIRNode = {
    ...cardsGrid,
    id: 'unmeasured_grid',
    children: [
      { id: 'u1', tag: 'div', kind: 'leaf', role: 'card', layout: { position: 'absolute', inset: 'left-[0px] top-[0px]' }, children: [] },
      { id: 'u2', tag: 'div', kind: 'leaf', role: 'card', layout: { position: 'absolute', inset: 'left-[465px] top-[0px]' }, children: [] },
    ],
  };
  assert.equal(classifyResponsiveContainer(unmeasured, unmeasured.children), null, 'lebar tak terukur → abstain');

  // Kompilasi: dugaan grid pada <main> tidak boleh sampai ke markup.
  const spec: STDIRSpec = {
    version: '2.0',
    theme: { colors: { ground: '#ffffff', ink: '#111111', accent: '#fe4701' }, typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] }, scaleRange: 3 },
    root: { id: 'root', tag: 'div', kind: 'container', role: 'section', children: [pageMain] },
    kinetics: [],
  };
  const out = compileReact(spec).source;
  const mainLine = out.split('\n').find((line) => line.includes('data-node="page_main"')) ?? '';
  assert.ok(mainLine.length > 0, 'page_main dirender');
  assert.ok(!mainLine.includes('data-stdir-layout="grid"'), `<main> tidak diberi grid tablet: ${mainLine}`);
  assert.ok(!mainLine.includes('--stdir-tablet-cols'), '<main> tidak membawa jumlah kolom tablet');
  console.log('  ✓ Test 32: STAGE124 klasifikasi grid menolak <main>/<a>/layer bertumpuk, kartu sejati tetap grid');
}

console.log('[test] All react-generator tests passed successfully!');
