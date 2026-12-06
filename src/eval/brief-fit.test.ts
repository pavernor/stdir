import assert from 'node:assert/strict';
import type { DesignBlueprint } from '../compiler/blueprint-compiler.js';
import {
  briefDesignProbs,
  combineWithinPool,
  contentFidelity,
  designFit,
  evaluateBriefFit,
  explicitPreferences,
  fitBriefDesignPrior,
  grammarFit,
  parseBrief,
  rankCandidates,
  selectDiverseTopK,
  selfConsistency,
  standardizeWithinPool,
} from './brief-fit.js';

function makeBp(over: Partial<{
  brandName: string;
  archetype: string;
  artDirection: string;
  surfaceMode: 'light' | 'dark' | 'high_contrast';
  ground: string;
  accent: string;
  displayFamily: string;
  bodyFamily: string;
  heroStrategy: string;
  heroHeadline: string;
  heroSub: string;
  heroCta: string;
  extraSections: Array<{ role: string; headline: string; subcopy?: string }>;
}> = {}): DesignBlueprint {
  const ground = over.ground ?? (over.surfaceMode === 'dark' ? '#0a0a0a' : '#ffffff');
  const ink = ground === '#0a0a0a' ? '#f5f5f5' : '#111111';
  const extras = over.extraSections ?? [
    { role: 'showcase', headline: 'Core Capabilities', subcopy: 'Built for production workloads.' },
    { role: 'footer', headline: 'Get Started', subcopy: 'Ready when you are.' },
  ];
  return {
    version: 'design-intent/1.0',
    brandName: over.brandName ?? 'Acme Cloud',
    archetype: over.archetype ?? 'minimalist_saas',
    artDirection: over.artDirection ?? 'Minimalist SaaS in dark palette with Space Grotesk display and full-bleed hero.',
    theme: {
      surfaceMode: over.surfaceMode ?? 'dark',
      colors: { ground, surface: '#171717', ink, muted: '#999999', accent: over.accent ?? '#10b981' },
      typography: {
        displayFamily: over.displayFamily ?? 'Space Grotesk',
        bodyFamily: over.bodyFamily ?? 'Work Sans',
        scalePx: [13, 16, 28, 52, 88],
        scaleRatio: 6.77,
        displayWeight: 600,
        bodyWeight: 400,
        displayTrackingEm: -0.02,
      },
    },
    composition: {
      scrollDepthScreens: 4,
      heroStrategy: over.heroStrategy ?? 'full_bleed_overlay',
      aboveFoldMediaRatio: 0.55,
      antiUniformGrid: true,
      sectionGapPx: 100,
      sections: [
        {
          id: 'sec_0',
          role: 'hero',
          layout: 'full_bleed_overlay',
          heightScreens: 0.9,
          surface: 'ground',
          headlinePx: 88,
          headline: over.heroHeadline ?? 'Build APIs in minutes',
          subcopy: over.heroSub ?? 'Open-source Postgres platform for developers.',
          ctaLabel: over.heroCta ?? 'Start building',
          hasMedia: true,
          mediaStyle: 'full_bleed',
          cardCount: 0,
          equalRowGrid: false,
          motion: 'static',
        },
        ...extras.map((e, i) => ({
          id: `sec_${i + 1}`,
          role: e.role,
          layout: e.role === 'showcase' ? 'staggered_bento' : 'editorial_stack',
          heightScreens: 0.9,
          surface: 'ground',
          headlinePx: 42,
          headline: e.headline,
          subcopy: e.subcopy ?? '',
          hasMedia: e.role === 'showcase',
          mediaStyle: 'asymmetric_frame',
          cardCount: e.role === 'showcase' ? 3 : 0,
          equalRowGrid: false,
          motion: 'static',
        })),
      ],
    },
    kinetics: { paradigm: 'dom', motionDensity: 'minimal', hasMidpagePin: false, parallaxLayers: 0 },
  };
}

const DEV_BRIEF = [
  'Brand / Page Title: Acme Cloud',
  'Category: minimalist saas',
  'Content Outline (3 sections):',
  '  - hero: "Build APIs in minutes" (Open-source Postgres platform for developers.)',
  '  - showcase: "Core Capabilities" (Built for production workloads.)',
  '  - footer: "Get Started" (Ready when you are.)',
  'Design Goal: Create a high-craft developer landing page (no hex, no fonts, no px sizes).',
].join('\n');

const STUDIO_BRIEF = [
  'Brand / Page Title: Kuro Studio',
  'Category: editorial studio',
  'Content Outline (3 sections):',
  '  - hero: "Architecture of Light" (Quiet timber and concrete pavilions.)',
  '  - showcase: "Selected Pavilions" (Built works across Kyoto and Zurich.)',
  '  - footer: "Kyoto Studio" (Visits by appointment.)',
  'Design Goal: Editorial architecture monograph.',
].join('\n');

const AGENCY_BRIEF = [
  'Brand / Page Title: Bold Agency',
  'Category: product showcase',
  'Content Outline (3 sections):',
  '  - hero: "Rewrite your worth" (Award-winning creative branding agency.)',
  '  - showcase: "Case Studies" (Campaigns and rebrands for global clients.)',
  '  - footer: "Contact" (Start a project with us.)',
  'Design Goal: Bold agency showcase.',
].join('\n');

// 1) Brief parsing & content fidelity
{
  const parsed = parseBrief(DEV_BRIEF);
  assert.equal(parsed.brand, 'Acme Cloud');
  assert.equal(parsed.category, 'minimalist saas');
  assert.equal(parsed.archetype, 'minimalist_saas');
  assert.equal(parsed.outline.length, 3);
  assert.equal(parsed.upgrade, false);

  const good = contentFidelity(parsed, makeBp());
  assert.equal(good.score, 1);
  assert.equal(good.missingHeadlines.length, 0);
  assert.equal(good.brand, 1);

  const bad = contentFidelity(
    parsed,
    makeBp({ brandName: 'Build APIs in minutes', heroHeadline: 'Something else entirely' }),
  );
  assert.ok(bad.score < good.score, 'missing headline and hero-as-brand must lower contentFidelity');
  assert.equal(bad.brand, 0);
  assert.equal(bad.missingHeadlines.length, 1);
}

// 2) Self-consistency catches tone & font contradictions
{
  const ok = selfConsistency(makeBp({ surfaceMode: 'dark', ground: '#0a0a0a', displayFamily: 'Space Grotesk' }));
  assert.equal(ok.score, 1);

  const broken = selfConsistency(
    makeBp({
      artDirection: 'Editorial studio in light palette with Gloock display and asymmetric split hero.',
      surfaceMode: 'dark',
      ground: '#0a0a0a',
      displayFamily: 'Space Grotesk',
      heroStrategy: 'full_bleed_overlay',
    }),
  );
  assert.ok((broken.score ?? 1) < 0.35, 'contradicting artDirection must score low');
}

// 3) GrammarFit rewards native tokens and penalizes monoculture overrides (Gloock / Explore Work / monochrome)
{
  const cleanDev = grammarFit(
    makeBp({ displayFamily: 'Space Grotesk', accent: '#10b981', heroCta: 'Start building' }),
  );
  assert.equal(cleanDev.grammar, 'dev_bento_spec');
  assert.equal(cleanDev.score, 1);
  assert.deepEqual(cleanDev.overrides, []);

  const collapsedDev = grammarFit(
    makeBp({ displayFamily: 'Gloock', accent: '#000000', heroCta: 'Explore Work' }),
  );
  assert.equal(collapsedDev.grammar, 'dev_bento_spec');
  assert.equal(collapsedDev.score, 0);
  assert.deepEqual(collapsedDev.overrides.sort(), ['accent', 'ctaLabel', 'displayFamily']);
}

// 4) Prior defaults to ['grammar', 'fontClass'] (excluding noisy surfaceMode/heroStrategy) + LOO excludeDomain
{
  const train = [
    { domain: 'supa.dev', brief: DEV_BRIEF, blueprint: makeBp({ displayFamily: 'Space Grotesk', surfaceMode: 'dark', heroStrategy: 'full_bleed_overlay' }) },
    { domain: 'api.dev', brief: DEV_BRIEF, blueprint: makeBp({ displayFamily: 'Space Grotesk', surfaceMode: 'light', ground: '#ffffff', heroStrategy: 'asymmetric_split' }) },
    {
      domain: 'kuro.studio',
      brief: STUDIO_BRIEF,
      blueprint: makeBp({
        brandName: 'Kuro Studio',
        archetype: 'editorial_studio',
        displayFamily: 'Gloock',
        surfaceMode: 'light',
        ground: '#f5f4f0',
        heroHeadline: 'Architecture of Light',
        heroSub: 'Quiet timber and concrete pavilions.',
        heroCta: 'Explore Work',
        extraSections: [
          { role: 'showcase', headline: 'Selected Pavilions', subcopy: 'Built works across Kyoto and Zurich.' },
          { role: 'footer', headline: 'Kyoto Studio', subcopy: 'Visits by appointment.' },
        ],
      }),
    },
    {
      domain: 'bold.agency',
      brief: AGENCY_BRIEF,
      blueprint: makeBp({
        brandName: 'Bold Agency',
        archetype: 'product_showcase',
        displayFamily: 'Syne',
        surfaceMode: 'light',
        ground: '#ffffff',
        accent: '#ffd21f',
        heroHeadline: 'Rewrite your worth',
        heroSub: 'Award-winning creative branding agency.',
        heroCta: 'Start a project',
        extraSections: [
          { role: 'showcase', headline: 'Case Studies', subcopy: 'Campaigns and rebrands for global clients.' },
          { role: 'footer', headline: 'Contact', subcopy: 'Start a project with us.' },
        ],
      }),
    },
  ];

  const prior = fitBriefDesignPrior(train);
  assert.deepEqual([...prior.dims], ['grammar', 'fontClass']);

  // Changing ONLY surfaceMode or heroStrategy must NOT change designFit.logProb under default dims!
  const devDarkSplit = makeBp({ displayFamily: 'Space Grotesk', surfaceMode: 'dark', heroStrategy: 'asymmetric_split' });
  const devLightFull = makeBp({ displayFamily: 'Space Grotesk', surfaceMode: 'light', ground: '#ffffff', heroStrategy: 'full_bleed_overlay' });
  const f1 = designFit(prior, DEV_BRIEF, devDarkSplit, { domain: 'new.dev' });
  const f2 = designFit(prior, DEV_BRIEF, devLightFull, { domain: 'new.dev' });
  assert.ok(Math.abs(f1.logProb - f2.logProb) < 1e-12, 'surfaceMode and heroStrategy noise must not perturb default designFit');

  // Dev brief prefers sans over serif
  const devSerif = makeBp({ displayFamily: 'Gloock' });
  const fSerif = designFit(prior, DEV_BRIEF, devSerif, { domain: 'new.dev' });
  assert.ok(f1.logProb > fSerif.logProb, 'dev brief should assign higher designFit to sans than serif');

  // LOO excludeDomain removes the brief's own training example
  const pWith = briefDesignProbs(prior, STUDIO_BRIEF, { domain: 'kuro.studio' });
  const pWithout = briefDesignProbs(prior, STUDIO_BRIEF, { domain: 'kuro.studio', excludeDomain: 'kuro.studio' });
  assert.ok(pWith.fontClass.serif! > pWithout.fontClass.serif!, 'excludeDomain must actually hold out the target row');

  // 5) Explicit prompt preferences: null on zero-leakage brief, enforced on explicit user prompts
  assert.equal(explicitPreferences(DEV_BRIEF, devDarkSplit).score, null);
  const darkPrompt = `${DEV_BRIEF}\nUser preference: dark mode with sans-serif display typography.`;
  assert.equal(explicitPreferences(darkPrompt, devDarkSplit).score, 1);
  assert.equal(explicitPreferences(darkPrompt, devLightFull).score, 0.5);
  assert.equal(explicitPreferences(darkPrompt, makeBp({ surfaceMode: 'light', ground: '#ffffff', displayFamily: 'Gloock' })).score, 0);

  // 6) rankCandidates (QA hard gate + Brief-Fit) & selectDiverseTopK
  const ranked = rankCandidates(
    DEV_BRIEF,
    [
      { id: 'qa_fail', blueprint: devDarkSplit, qaPassed: false, extras: { antiGoodhart: 0.99 } },
      { id: 'gloock_collapsed', blueprint: makeBp({ displayFamily: 'Gloock', accent: '#000000', heroCta: 'Explore Work' }), qaPassed: true, extras: { antiGoodhart: 0.92 } },
      { id: 'dev_clean_dark', blueprint: devDarkSplit, qaPassed: true, extras: { antiGoodhart: 0.85 } },
      { id: 'dev_clean_light', blueprint: devLightFull, qaPassed: true, extras: { antiGoodhart: 0.84 } },
      { id: 'dev_clean_dark_clone', blueprint: makeBp({ displayFamily: 'Space Grotesk', surfaceMode: 'dark', heroStrategy: 'asymmetric_split' }), qaPassed: true, extras: { antiGoodhart: 0.849 } },
    ],
    prior,
    { domain: 'new.dev' },
  );
  assert.equal(ranked[ranked.length - 1]!.id, 'qa_fail', 'QA-failing candidate must always rank last');
  assert.ok(
    ranked[0]!.id === 'dev_clean_dark' || ranked[0]!.id === 'dev_clean_light',
    `brief-aligned dev candidate should beat collapsed Gloock (got ${ranked[0]!.id})`,
  );
  assert.ok(
    ranked.findIndex((r) => r.id === 'gloock_collapsed') > ranked.findIndex((r) => r.id === 'dev_clean_light'),
    'collapsed Gloock dev candidate should rank below clean dev candidates despite higher antiGoodhart',
  );

  // selectDiverseTopK(k=2) should skip the near-clone and surface the distinct light variant
  const top2 = selectDiverseTopK(ranked, 2, 0.15);
  assert.equal(top2.length, 2);
  const top2Ids = new Set(top2.map((x) => x.id));
  assert.ok(
    !(top2Ids.has('dev_clean_dark') && top2Ids.has('dev_clean_dark_clone')),
    'selectDiverseTopK should avoid picking near-identical twin variants',
  );

  // 7) standardizeWithinPool / combineWithinPool invariants
  assert.deepEqual(standardizeWithinPool([5, 5, 5]), [0, 0, 0]);
  assert.deepEqual(standardizeWithinPool([null, null]), [0, 0]);
  const combined = combineWithinPool([{ a: 1, b: null }, { a: 3, b: null }], { a: 1, b: 2 });
  assert.ok(combined[1]! > combined[0]!);
  assert.ok(evaluateBriefFit({ brief: DEV_BRIEF, blueprint: devDarkSplit, prior }).grammar.score === 1);
}

console.log('brief-fit.test.ts: ALL 7 SUITES PASSED');
