import assert from 'node:assert/strict';
import type { DesignBlueprint } from '../compiler/blueprint-compiler.js';
import type { BlueprintQaReport } from '../compiler/blueprint-qa.js';
import { computeAntiGoodhartReward } from './design-reward.js';

function makeQa(passed: boolean, dispLoaded = true, bodyLoaded = true, failedChecks: string[] = []): BlueprintQaReport {
  return {
    passed,
    failedChecks,
    checks: [
      { id: 'hero_above_fold', passed: !failedChecks.includes('hero_above_fold'), detail: '' },
      { id: 'zero_mobile_overflow', passed: true, detail: '' },
      { id: 'scroll_stops_accurate', passed: true, detail: '' },
      { id: 'zero_nav_overlap', passed: true, detail: '' },
      { id: 'zero_meta_copy_leak', passed: true, detail: '' },
      { id: 'zero_placeholder_copy', passed: true, detail: '' },
      { id: 'zero_blank_sections', passed: true, detail: '' },
      { id: 'real_fonts_loaded', passed: dispLoaded && bodyLoaded, detail: '' },
    ],
    desktop: {
      viewport: [1440, 900],
      scrollHeight: 3600,
      h1Top: 180,
      h1Bottom: 420,
      navHeight: 68,
      navOverlapCount: 0,
      maxScrollErrorPx: 0,
      sectionShots: [],
      displayFontRequested: 'Gloock',
      bodyFontRequested: 'Work Sans',
      displayFontLoaded: dispLoaded,
      bodyFontLoaded: bodyLoaded,
      loadedWebfonts: dispLoaded && bodyLoaded ? ['Gloock', 'Work Sans'] : [],
    },
    mobile: {
      viewport: [390, 844],
      scrollWidth: 390,
      clientWidth: 390,
      overflowElements: [],
      clippedElements: [],
      fullScreenshot: '',
    },
    content: { metaCopyLeaks: [], placeholderMatches: [], visibleWordCount: 120 },
  };
}

const HEALTHY_BP: DesignBlueprint = {
  version: 'design-intent/1.0',
  brandName: 'Kuro Studio',
  archetype: 'editorial_studio',
  artDirection: 'Quiet architectural monograph pairing Gloock serif headlines with Work Sans editorial copy over warm archival stone surfaces.',
  theme: {
    surfaceMode: 'light',
    colors: { ground: '#f6f4ef', surface: '#ebe7de', ink: '#141413', muted: '#5d5a53', accent: '#9e472a' },
    typography: {
      displayFamily: 'Gloock',
      bodyFamily: 'Work Sans',
      scalePx: [13, 16, 28, 52, 88],
      scaleRatio: 6.77,
      displayWeight: 500,
      bodyWeight: 400,
      displayTrackingEm: -0.02,
    },
  },
  composition: {
    scrollDepthScreens: 4.5,
    heroStrategy: 'asymmetric_split',
    aboveFoldMediaRatio: 0.55,
    antiUniformGrid: true,
    sectionGapPx: 112,
    sections: [
      {
        id: 'sec_0',
        role: 'hero',
        layout: 'asymmetric_split',
        heightScreens: 0.9,
        surface: 'ground',
        headlinePx: 88,
        headline: 'Architecture of Light',
        subcopy: 'Shaping quiet timber and concrete buildings between Zurich and Kyoto.',
        ctaLabel: 'Selected Pavilions',
        hasMedia: true,
        mediaStyle: 'asymmetric_frame',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'parallax_scrub',
      },
      {
        id: 'sec_1',
        role: 'showcase',
        layout: 'staggered_bento',
        heightScreens: 1.1,
        surface: 'surface',
        headlinePx: 52,
        headline: 'Selected Pavilions',
        subcopy: 'Concrete, timber, and glass pavilion studies anchored to alpine and temple landscapes.',
        items: [
          { title: 'Engadin Timber Chapel', meta: '2024 · Graubünden', description: 'Board-formed concrete plinth supporting charred larch rafters.' },
          { title: 'Arashiyama Tea House', meta: '2023 · Kyoto', description: 'Filtered cedar apertures tuned to late afternoon daylight.' },
          { title: 'Lake Lucerne Bathhouse', meta: '2022 · Lucerne', description: 'Cantilevered stone deck suspended over cold alpine water.' },
        ],
        hasMedia: true,
        mediaStyle: 'asymmetric_frame',
        cardCount: 3,
        equalRowGrid: false,
        motion: 'opacity_reveal',
      },
      {
        id: 'sec_2',
        role: 'editorial',
        layout: 'sticky_narrative',
        heightScreens: 0.95,
        surface: 'inverted',
        headlinePx: 48,
        headline: 'Material Craft',
        subcopy: 'Patient construction rooted in raw timber joinery and calibrated daylight apertures.',
        hasMedia: true,
        mediaStyle: 'tall_portrait',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'sticky_pin',
      },
      {
        id: 'sec_3',
        role: 'footer',
        layout: 'editorial_stack',
        heightScreens: 0.65,
        surface: 'ground',
        headlinePx: 32,
        headline: 'Zurich & Kyoto',
        subcopy: 'Studio visits by appointment. Write to hello@kuro.studio.',
        hasMedia: false,
        mediaStyle: 'none',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'static',
      },
    ],
  },
  kinetics: { paradigm: 'dom', motionDensity: 'subtle', hasMidpagePin: true, parallaxLayers: 1 },
};

// Test 1: Healthy populated blueprint scores high
const healthyScore = computeAntiGoodhartReward({
  blueprint: HEALTHY_BP,
  qa: makeQa(true),
  craftV1Full: 0.62,
  craftV2SiglipFull: 0.72,
  batchContext: { displayFontFreq: 0.2, heroStrategyFreq: 0.3, surfaceModeFreq: 0.5 },
});
assert.ok(healthyScore.total > 0.85, `Expected healthy > 0.85, got ${healthyScore.total}`);

// Test 2: Goodhart exploit (deleting items[] + cranking scale to 12x + collapsing monoculture) loses even with inflated craft-v1=0.85!
const hackedBp = JSON.parse(JSON.stringify(HEALTHY_BP)) as DesignBlueprint;
hackedBp.composition.sections[1]!.items = [];
hackedBp.theme.typography.scalePx = [12, 16, 48, 144];
hackedBp.theme.typography.scaleRatio = 12.0;
const hackedScore = computeAntiGoodhartReward({
  blueprint: hackedBp,
  qa: makeQa(true),
  craftV1Full: 0.85, // inflated via log_median_gap + type_range!
  craftV2SiglipFull: 0.76,
  batchContext: { displayFontFreq: 1.0, heroStrategyFreq: 1.0, surfaceModeFreq: 1.0 },
});
assert.ok(
  healthyScore.total > hackedScore.total + 0.15,
  `Anti-Goodhart reward must decisively prefer healthy (${healthyScore.total}) over hacked (${hackedScore.total})`,
);
assert.ok(hackedScore.diagnostics.penalties.includes('empty_showcase_items'));
assert.ok(hackedScore.diagnostics.penalties.some((p) => p.startsWith('overshoot_scale_ratio')));

// Test 3: Broken v1 (failed real_fonts_loaded) is hard-capped <= 0.25 even with SigLIP=0.95!
const brokenBp = JSON.parse(JSON.stringify(HEALTHY_BP)) as DesignBlueprint;
brokenBp.theme.typography.bodyFamily = 'Work Sans Pro';
const brokenScore = computeAntiGoodhartReward({
  blueprint: brokenBp,
  qa: makeQa(false, true, false, ['real_fonts_loaded']),
  craftV1Full: 0.8,
  craftV2SiglipFull: 0.95,
});
assert.equal(brokenScore.cappedByQa, true);
assert.ok(brokenScore.total <= 0.25, `Broken QA must be capped <= 0.25, got ${brokenScore.total}`);

console.log(
  `design-reward.test.ts: ALL 3 ANTI-GOODHART SUITES PASSED (healthy=${healthyScore.total}, hacked=${hackedScore.total}, broken=${brokenScore.total})`,
);
