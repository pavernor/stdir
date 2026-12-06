import assert from 'node:assert/strict';
import type { DesignBlueprint } from '../compiler/blueprint-compiler.js';
import {
  blueprintDistance,
  blueprintDiversityReport,
  categorySpread,
  cosineDistance,
  crossBatchDistance,
  deltaE76,
  fontClass,
  isChromaticAccent,
  pixelDiversityReport,
  scaleDistance,
  sequenceDistance,
} from './design-diversity.js';

function bp(over: Partial<{
  display: string;
  body: string;
  ground: string;
  ink: string;
  accent: string;
  surface: string;
  hero: string;
  mode: string;
  scale: number[];
  skeleton: Array<[string, string]>;
}> = {}): DesignBlueprint {
  const skeleton = over.skeleton ?? ([
    ['hero', 'full_bleed_overlay'],
    ['showcase', 'staggered_bento'],
    ['feature_split', 'asymmetric_split'],
    ['footer', 'editorial_stack'],
  ] as Array<[string, string]>);
  return {
    version: 'design-intent/1.0',
    brandName: 'Brand',
    archetype: 'minimalist_saas',
    artDirection: 'x',
    theme: {
      surfaceMode: over.mode ?? 'dark',
      colors: {
        ground: over.ground ?? '#0a0a0a',
        surface: '#141414',
        ink: over.ink ?? '#f5f5f5',
        muted: '#8a8a8a',
        accent: over.accent ?? '#f5f5f5',
      },
      typography: {
        displayFamily: over.display ?? 'Gloock',
        bodyFamily: over.body ?? 'Work Sans',
        scalePx: over.scale ?? [13, 16, 28, 52, 88],
        scaleRatio: 6.77,
        displayWeight: 400,
        bodyWeight: 400,
        displayTrackingEm: -0.02,
      },
    },
    composition: {
      scrollDepthScreens: 4,
      heroStrategy: over.hero ?? 'full_bleed_overlay',
      aboveFoldMediaRatio: 0.6,
      antiUniformGrid: true,
      sectionGapPx: 100,
      sections: skeleton.map(([role, layout], i) => ({
        id: `sec_${i}`,
        role,
        layout,
        heightScreens: i === 0 ? 0.88 : 0.9,
        surface: 'ground',
        headlinePx: i === 0 ? 88 : 40,
        headline: i === 0 ? 'Build in a weekend' : 'Selected Work',
        subcopy: 'Copy.',
        ctaLabel: i === 0 ? 'Explore Work' : undefined,
        hasMedia: true,
        mediaStyle: 'full_bleed',
        cardCount: 3,
        equalRowGrid: false,
        motion: 'static',
      })),
    },
    kinetics: { paradigm: 'dom', motionDensity: 'minimal', hasMidpagePin: false, parallaxLayers: 0 },
  };
}

// 1) Self-distance is exactly zero and the metric is symmetric
{
  const a = bp();
  const d = blueprintDistance(a, a);
  assert.equal(d.total, 0);
  const b = bp({ ground: '#ffffff', ink: '#000000', accent: '#000000', mode: 'light', display: 'Young Serif' });
  assert.equal(blueprintDistance(a, b).total, blueprintDistance(b, a).total);
}

// 2) The real v3.1 twins (supabase.com vs reapi.ai: same font, ground, hero, skeleton) must be flagged
{
  const supabase = bp({
    scale: [13, 16, 28, 52, 88],
    skeleton: [
      ['hero', 'full_bleed_overlay'],
      ['showcase', 'staggered_bento'],
      ['showcase', 'staggered_bento'],
      ['feature_split', 'asymmetric_split'],
      ['gallery', 'staggered_bento'],
      ['footer', 'editorial_stack'],
    ],
  });
  const reapi = bp({
    ink: '#f4f3ef',
    accent: '#f4f3ef',
    scale: [13, 14, 16, 28, 52],
    skeleton: [
      ['hero', 'full_bleed_overlay'],
      ['showcase', 'staggered_bento'],
      ['showcase', 'staggered_bento'],
      ['feature_split', 'asymmetric_split'],
      ['gallery', 'staggered_bento'],
      ['statement', 'sticky_narrative'],
      ['footer', 'editorial_stack'],
    ],
  });
  const d = blueprintDistance(supabase, reapi);
  assert.ok(d.total < 0.1, `expected twin, got ${d.total}`);
  assert.equal(d.displayFont, 0);
  assert.equal(d.heroStrategy, 0);
  assert.ok(d.accent < 0.05, `#f5f5f5 vs #f4f3ef should be a near-zero accent distance, got ${d.accent}`);
}

// 3) Font class grading: same-class serif swap < cross-class swap
{
  const g = bp({ display: 'Gloock' });
  assert.equal(blueprintDistance(g, bp({ display: 'Gloock' })).displayFont, 0);
  assert.equal(blueprintDistance(g, bp({ display: 'Crimson Pro' })).displayFont, 0.3);
  assert.equal(blueprintDistance(g, bp({ display: 'Space Grotesk' })).displayFont, 1);
  assert.equal(fontClass('Big Shoulders'), 'condensed');
  assert.equal(fontClass('Syne'), 'display');
  assert.equal(fontClass('JetBrains Mono'), 'mono');
  assert.equal(fontClass('Playfair Display'), 'serif');
  assert.equal(fontClass('Helvetica Neue'), 'sans');
}

// 4) Chromatic accent detection rejects near-black/near-white tints
{
  assert.equal(isChromaticAccent('#000000'), false);
  assert.equal(isChromaticAccent('#1a1a1a'), false);
  assert.equal(isChromaticAccent('#ffffff'), false);
  assert.equal(isChromaticAccent('#f5f5f5'), false);
  assert.equal(isChromaticAccent('#3ecf8e'), true);
  assert.equal(isChromaticAccent('#ff9f1c'), true);
  assert.equal(isChromaticAccent('nonsense'), false);
  assert.ok(deltaE76('#ffffff', '#f5f5f5') < 4);
  assert.ok(deltaE76('#ffffff', '#0a0a0a') > 90);
}

// 5) Scale + sequence distances
{
  assert.equal(scaleDistance([13, 16, 28, 52, 88], [13, 16, 28, 52, 88]), 0);
  const near = scaleDistance([13, 16, 28, 52, 88], [13, 16, 28, 52]);
  assert.ok(near > 0 && near < 0.25, `near scale distance ${near}`);
  // 1.7x average mismatch per step (log 0.55 / log 4) — clearly different scales, not saturating
  assert.ok(scaleDistance([13, 16, 28, 52, 88], [12, 14, 16, 18, 36]) > 0.35);
  assert.equal(scaleDistance([10, 20, 40, 80, 160], [10, 20, 40, 80, 160]), 0);
  assert.equal(sequenceDistance(['a', 'b', 'c'], ['a', 'b', 'c']), 0);
  assert.equal(sequenceDistance(['a', 'b'], ['x', 'y']), 1);
  assert.ok(Math.abs(sequenceDistance(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd']) - 0.25) < 1e-9);
}

// 6) Category spread: monoculture vs uniform
{
  const mono = categorySpread(new Array<string>(21).fill('Gloock'));
  assert.equal(mono.unique, 1);
  assert.equal(mono.topShare, 1);
  assert.equal(mono.effectiveCount, 1);
  const uni = categorySpread(new Array<string>(21).fill('').map((_, i) => ['a', 'b', 'c'][i % 3]!));
  assert.equal(uni.unique, 3);
  assert.ok(Math.abs(uni.normalizedEntropy - Math.log2(3) / Math.log2(21)) < 0.002); // rounded to 3 decimals
  assert.equal(uni.effectiveCount, 3);
  const skewed = categorySpread(['Gloock', 'Gloock', 'Gloock', 'Syne']);
  assert.equal(skewed.top, 'Gloock');
  assert.equal(skewed.topShare, 0.75);
  assert.ok(skewed.effectiveCount > 1 && skewed.effectiveCount < 2);
}

// 7) Batch report names the twins and the most generic page
{
  const report = blueprintDiversityReport([
    { domain: 'supabase.com', blueprint: bp() },
    { domain: 'reapi.ai', blueprint: bp({ ink: '#f4f3ef', accent: '#f4f3ef' }) },
    { domain: 'wearecollins.com', blueprint: bp({ ground: '#ffffff', ink: '#000000', accent: '#000000', mode: 'light' }) },
  ]);
  assert.equal(report.n, 3);
  assert.equal(report.pairs, 3);
  assert.equal(report.twinPairs.length, 1);
  assert.deepEqual(
    [report.twinPairs[0]!.a, report.twinPairs[0]!.b].sort(),
    ['reapi.ai', 'supabase.com'],
  );
  assert.ok(report.mostGenericPage);
  assert.ok(['supabase.com', 'reapi.ai'].includes(report.mostGenericPage!.domain));
  assert.equal(report.dimensions.displayFont.effectiveCount, 1);
  assert.equal(report.chromaticAccentShare, 0);
  assert.equal(report.meanScaleRatio, 6.77);
  assert.ok(report.meanDimensionDistance.palette > 0);
  assert.equal(report.meanDimensionDistance.structure, 0);
}

// 8) Pixel-space report + compiler attribution on identical vectors
{
  const emb = new Map<string, readonly number[]>([
    ['a', [1, 0, 0]],
    ['b', [1, 0, 0]],
    ['c', [0, 1, 0]],
  ]);
  const r = pixelDiversityReport(emb, { twinThreshold: 0.06 });
  assert.equal(r.pairs, 3);
  assert.equal(r.twinPairs.length, 1);
  assert.equal(r.minPairwiseDistance, 0);
  assert.equal(r.maxPairwiseDistance, 1);
  assert.ok(Math.abs(r.meanPairwiseDistance - 2 / 3) < 1e-3); // rounded to 4 decimals
  assert.equal(r.mostGenericPage!.domain === 'a' || r.mostGenericPage!.domain === 'b', true);
  assert.equal(cosineDistance([1, 0], [0, 1]), 1);
  const same = crossBatchDistance(emb, emb);
  assert.equal(same.mean, 0);
  assert.equal(same.n, 3);
}

console.log('design-diversity.test.ts: ALL 8 SUITES PASSED');
