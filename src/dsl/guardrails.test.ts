/**
 * Guardrail regression tests (Fase 4.7) — mengunci kelas error nyata yang
 * ditemukan saat penggunaan lapangan, supaya tidak bisa terulang:
 *
 *   1. ALIASING guard   — opacity yang berubah saat elemen TAK PERNAH terlihat
 *                          (v:0 semua) adalah mid-tween tertangkap basah,
 *                          bukan scrub (kasus: 4 timeline palsu carousel mistral).
 *   2. TOP-EDGE FIXED   — nav pin tepi-atas harus `top-[0px]` + tinggi terkunci
 *                          + overflow clip (kasus: bottom-851 salah di viewport
 *                          lain; child wrapper men-stretch nav jadi 6330px).
 *   3. MEDIA LOCALIZE   — src root-relative yang tak tertangkap DIABSOLUTKAN ke
 *                          origin situs (kasus: `/_astro/…` → 404 → SPA-fallback
 *                          text/html di carousel mistral); yang tertangkap
 *                          dipetakan ke `/assets/media/…`.
 *
 * Jalankan: tsx src/dsl/guardrails.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildSTDIR } from './build-stdir.js';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import type { STDIRNode, STDIRSpec } from './types.js';

console.log('[guardrails] Starting guardrails.test.ts...');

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

function byId(spec: STDIRSpec): Map<string, STDIRNode> {
  return new Map(walk(spec.root).map((node) => [node.id, node]));
}

// ── Guardrail 1: aliasing — opacity mid-tween saat tak pernah terlihat ───────
{
  // Replika persis states elem_16 carousel mistral (o 0→0.9→1, v:0 ×3).
  const aliasStates = [
    { s: 0, y: 4162, v: 0 as const, o: 0 },
    { s: 0.25, y: 2796, v: 0 as const, o: 0.9 },
    { s: 0.8888888888888888, y: -703, v: 0 as const },
  ];
  const slide = element({
    id: 'q0.5',
    tag: 'img',
    rect: [831, 4162, 527, 545],
    media: 1,
    mediaType: 'image',
    src: 'https://cdn.example.com/slide.webp',
    states: aliasStates,
  });
  const spec = buildSTDIR(makeTrace([slide])).spec;
  const opacityTracks = spec.kinetics
    .flatMap((timeline) => timeline.tracks)
    .filter((track) => track.targetId === 'q0.5' && track.property === 'opacity');
  assert.equal(opacityTracks.length, 0, 'never-visible opacity harus TIDAK menjadi scrub track (aliasing guard)');

  // Kontrol: state tengah terlihat (v:1) → track scrub legit dipertahankan.
  const visibleStates = aliasStates.map((state, index) => (index === 1 ? { ...state, v: 1 as const } : state));
  const visibleSlide = element({ ...slide, states: visibleStates });
  const spec2 = buildSTDIR(makeTrace([visibleSlide])).spec;
  const kept = spec2.kinetics
    .flatMap((timeline) => timeline.tracks)
    .filter((track) => track.targetId === 'q0.5' && track.property === 'opacity');
  assert.ok(kept.length > 0, 'visible opacity tetap menjadi track scrub (kontrol)');
  console.log('  ✓ Guardrail 1: aliasing guard drops never-visible opacity scrub; visible control kept');
}

// ── Guardrail 2: fixed tepi-atas — top anchor + tinggi terkunci + clip ───────
{
  const navStates = [
    { s: 0, y: 0, v: 1 as const, p: 1 as const },
    { s: 0.5, y: 0, v: 1 as const, p: 1 as const, pv: 1 as const },
    { s: 1, y: 0, v: 1 as const, p: 1 as const, pv: 1 as const },
  ];
  const nav = element({ id: 'q0.0', tag: 'header', role: 'container', rect: [0, 0, 1440, 49], states: navStates });
  const spec = buildSTDIR(makeTrace([nav])).spec;
  const node = byId(spec).get('q0.0');
  assert.equal(node?.layout?.position, 'fixed', 'nav pin harus fixed');
  assert.ok(node?.layout?.inset?.startsWith('top-[0px] left-[0px]'), `nav tepi-atas harus top-anchor (dapat: ${node?.layout?.inset})`);
  assert.ok(node?.layout?.inset?.includes('h-[49px]'), 'tinggi terukur harus dikunci (anti-stretch)');
  assert.ok(node?.layout?.inset?.includes('overflow-hidden'), 'clip wajib agar child in-flow tak menutupi halaman');

  // Kontrol: pin tepi-bawah tetap bottom/right (perilaku lama terkunci).
  const corner = element({
    id: 'q0.7',
    tag: 'div',
    role: 'container',
    rect: [1300, 800, 100, 40],
    states: [
      { s: 0, y: 800, v: 1 as const, p: 1 as const },
      { s: 1, y: 800, v: 1 as const, p: 1 as const, pv: 1 as const },
    ],
  });
  const cornerNode = byId(buildSTDIR(makeTrace([corner])).spec).get('q0.7');
  assert.equal(cornerNode?.layout?.inset, 'bottom-[60px] right-[40px]', 'pin tepi-bawah tetap bottom/right');
  console.log('  ✓ Guardrail 2: top-edge fixed = top anchor + clamped height + clip; bottom-edge unchanged');
}

// ── Guardrail 4: fixed pita-atas (logo/nav child) — top anchor, bukan bottom ─
{
  // Angka persis APC (runs/consistency/apc): logo <a> di dalam nav fixed
  // ber-transform. Dulu di-emit `bottom-[828px] right-[1271px]` — benar hanya
  // untuk viewport, tetapi transformed ancestor (nav) menjadi containing
  // block `position:fixed` descendant → bottom diukur dari kotak nav 80px →
  // logo melayang delta-y −820px (layout:elem_2/3/4 FAIL).
  const logoStates = [
    { s: 0, y: 31, v: 1 as const, p: 1 as const },
    { s: 0.5, y: 31, v: 1 as const, p: 1 as const, pv: 1 as const },
    { s: 1, y: 31, v: 1 as const, p: 1 as const, pv: 1 as const },
  ];
  const logo = element({ id: 'q0.2', tag: 'a', role: 'container', rect: [44, 31, 125, 41], states: logoStates, link: 'https://example.com/' });
  const logoNode = byId(buildSTDIR(makeTrace([logo])).spec).get('q0.2');
  assert.equal(logoNode?.layout?.position, 'fixed');
  assert.equal(
    logoNode?.layout?.inset,
    'top-[31px] left-[44px]',
    `elemen fixed pita-atas harus top-anchor dengan y terkunci (dapat: ${logoNode?.layout?.inset})`,
  );

  // Kontrol: elemen fixed di PARUH BAWAH viewport tetap bottom/right —
  // di luar itu memang semantiknya menempel ke bawah.
  const chat = element({
    id: 'q0.9',
    tag: 'div',
    role: 'container',
    rect: [1240, 780, 160, 80],
    states: [
      { s: 0, y: 780, v: 1 as const, p: 1 as const },
      { s: 1, y: 780, v: 1 as const, p: 1 as const, pv: 1 as const },
    ],
  });
  const chatNode = byId(buildSTDIR(makeTrace([chat])).spec).get('q0.9');
  assert.equal(chatNode?.layout?.inset, 'bottom-[40px] right-[40px]', 'fixed paruh-bawah tetap bottom/right');
  console.log('  ✓ Guardrail 4: near-top fixed = top-[lockedY]; bottom-half unchanged (APC −820 kasus)');
}

// ── Guardrail 5: innerText induk tidak dicetak ulang di atas cucu ───────────
{
  const li = element({
    id: 'li',
    tag: 'li',
    role: 'typography',
    rect: [0, 0, 600, 180],
    text: '2024 — PRESENT\nSenior Frontend Engineer\n\nBuild and maintain the product.',
  });
  const wrap = element({ id: 'wrap', tag: 'div', role: 'container', rect: [0, 0, 600, 180], p: 'li' });
  const title = element({
    id: 'title',
    tag: 'h3',
    role: 'heading',
    rect: [160, 0, 400, 22],
    text: 'Senior Frontend Engineer',
    p: 'wrap',
  });
  const body = element({
    id: 'body',
    tag: 'p',
    role: 'typography',
    rect: [160, 30, 400, 80],
    text: 'Build and maintain the product.',
    p: 'wrap',
  });
  const spec = buildSTDIR(makeTrace([li, wrap, title, body])).spec;
  const node = byId(spec).get('li');
  assert.equal(node?.content, '2024 — PRESENT', `sisa copy induk harus hanya yang tidak dibawa cucu (dapat: ${JSON.stringify(node?.content)})`);
  assert.equal(byId(spec).get('title')?.content, 'Senior Frontend Engineer');

  // Kontrol: glyph satu huruf tidak boleh memakan kata induk ("W" ⊂ "Wij").
  const word = element({ id: 'word', tag: 'div', role: 'typography', rect: [0, 0, 80, 20], text: 'Wij maken' });
  const glyph = element({ id: 'glyph', tag: 'div', role: 'typography', rect: [0, 0, 12, 20], text: 'W', p: 'word' });
  const wordNode = byId(buildSTDIR(makeTrace([word, glyph])).spec).get('word');
  assert.match(wordNode?.content ?? '', /Wij/, `batas kata wajib: "W" tidak memakan "Wij" (dapat: ${JSON.stringify(wordNode?.content)})`);
  console.log('  ✓ Guardrail 5: parent innerText drops descendant copy only; word boundary holds');
}

// ── Guardrail 3: media root-relative — absolutkan, jangan tinggalkan relatif ─
{
  const rootRel = element({
    id: 'q0.6',
    tag: 'img',
    rect: [100, 100, 500, 300],
    media: 1,
    mediaType: 'image',
    src: '/_astro/bento.webp?dpl=abc',
  });
  const spec = buildSTDIR(makeTrace([rootRel])).spec;
  const src = byId(spec).get('q0.6')?.visual?.src;
  assert.equal(src, 'https://example.com/_astro/bento.webp?dpl=abc', 'src root-relative tak tertangkap harus diabsolutkan ke origin (cegah 404/SPA-fallback)');

  // Tertangkap: dipetakan ke aset lokal /assets/media/<nama>.
  const slugDir = mkdtempSync(path.join(tmpdir(), 'guardrail-media-'));
  mkdirSync(path.join(slugDir, 'assets'), { recursive: true });
  writeFileSync(
    path.join(slugDir, 'assets', 'manifest.json'),
    JSON.stringify({ media: [{ url: 'https://example.com/media/a.png', path: 'assets/media/a.png' }] }),
  );
  const captured = element({
    id: 'q0.6',
    tag: 'img',
    rect: [100, 100, 500, 300],
    media: 1,
    mediaType: 'image',
    src: 'https://example.com/media/a.png',
  });
  const capturedSrc = byId(buildSTDIR(makeTrace([captured]), { slugDir }).spec).get('q0.6')?.visual?.src;
  assert.equal(capturedSrc, '/assets/media/a.png', 'src tertangkap harus dipetakan ke /assets/media/<nama>');
  console.log('  ✓ Guardrail 3: root-relative absolutized to origin; captured mapped to local /assets/media');
}

console.log('[guardrails] All guardrail regression tests passed successfully.\n');