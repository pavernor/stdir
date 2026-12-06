import assert from 'node:assert/strict';
import {
  compileBlueprintToHtml,
  compileBlueprintToStdir,
  extractJsonObject,
  inferBrandName,
  isMetaCopyLeak,
  resolveArchetypeSkin,
  resolveFont,
  validateBlueprint,
  type DesignBlueprint,
} from './blueprint-compiler.js';

const CURATED_SAMPLE: DesignBlueprint = {
  version: 'design-intent/1.0',
  brandName: 'Kuro Studio',
  archetype: 'editorial_studio',
  artDirection: 'Editorial Studio in dark palette (#0a0a0a/#f5f5f5), anchoring Gloock at 7.2x display contrast with minimal scroll choreography across 3 sections.',
  theme: {
    surfaceMode: 'light',
    colors: {
      ground: '#f7f5f0',
      surface: '#ebe6dc',
      ink: '#141414',
      muted: '#6b675f',
      accent: '#c84b31',
    },
    typography: {
      displayFamily: 'PP Neue Montreal',
      bodyFamily: 'PP Neue Montreal',
      scalePx: [12, 16, 28, 64, 128],
      scaleRatio: 8.0,
      displayWeight: 500,
      bodyWeight: 400,
      displayTrackingEm: -0.04,
    },
  },
  composition: {
    scrollDepthScreens: 5.2,
    heroStrategy: 'full_bleed_media',
    aboveFoldMediaRatio: 0.85,
    antiUniformGrid: true,
    sectionGapPx: 140,
    sections: [
      {
        id: 'sec_0',
        role: 'hero',
        layout: 'full_bleed_overlay',
        heightScreens: 1.6,
        surface: 'ground',
        headlinePx: 128,
        headline: 'Form Follows Rhythm',
        subcopy: '', // Intentionally empty to verify compiler NEVER leaks artDirection!
        hasMedia: true,
        mediaStyle: 'full_bleed',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'parallax_scrub',
      },
      {
        id: 'sec_1',
        role: 'showcase',
        layout: 'staggered_bento',
        heightScreens: 1.4,
        surface: 'surface',
        headlinePx: 64,
        headline: 'Selected Monographs',
        subcopy: 'Tactile print and digital installations.',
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
        heightScreens: 1.2,
        surface: 'inverted',
        headlinePx: 56,
        headline: 'Editorial Craft',
        subcopy: 'Restrained type systems engineered for stillness and cadence.',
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
        heightScreens: 0.8,
        surface: 'ground',
        headlinePx: 32,
        headline: 'Zurich & Tokyo',
        subcopy: 'Studio visits by appointment.',
        hasMedia: false,
        mediaStyle: 'none',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'static',
      },
    ],
  },
  kinetics: {
    paradigm: 'dom_gsap',
    motionDensity: 'expressive',
    hasMidpagePin: true,
    parallaxLayers: 2,
  },
};

const GENERIC_SAMPLE: DesignBlueprint = {
  version: 'design-intent/1.0',
  archetype: 'minimalist_saas',
  artDirection: 'Standard SaaS landing page with centered hero, blue buttons, and symmetric three-column feature cards.',
  theme: {
    surfaceMode: 'light',
    colors: {
      ground: '#ffffff',
      surface: '#f8fafc',
      ink: '#0f172a',
      muted: '#64748b',
      accent: '#2563eb',
    },
    typography: {
      displayFamily: 'Roboto',
      bodyFamily: 'Roboto',
      scalePx: [12, 13, 14, 15, 16, 18, 20, 24, 30, 36],
      scaleRatio: 2.25,
      displayWeight: 700,
      bodyWeight: 400,
      displayTrackingEm: 0.0,
    },
  },
  composition: {
    scrollDepthScreens: 2.4,
    heroStrategy: 'centered_text_cta',
    aboveFoldMediaRatio: 0.05,
    antiUniformGrid: false,
    sectionGapPx: 64,
    sections: [
      {
        id: 'sec_0',
        role: 'hero',
        layout: 'centered_stack',
        heightScreens: 0.7,
        surface: 'ground',
        headlinePx: 36,
        headline: 'Welcome to Our Platform',
        subcopy: 'All-in-one cloud solution for your growing business.',
        hasMedia: false,
        mediaStyle: 'none',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'static',
      },
      {
        id: 'sec_1',
        role: 'features',
        layout: 'uniform_three_col_grid',
        heightScreens: 0.8,
        surface: 'surface',
        headlinePx: 24,
        headline: 'Our Key Features',
        subcopy: 'Everything you need to succeed.',
        hasMedia: false,
        mediaStyle: 'none',
        cardCount: 3,
        equalRowGrid: true,
        motion: 'static',
      },
    ],
  },
  kinetics: {
    paradigm: 'dom',
    motionDensity: 'static',
    hasMidpagePin: false,
    parallaxLayers: 0,
  },
};

// Test 1: JSON extraction handles raw JSON, markdown fences, and prose wrapper
{
  const fenced = 'Here is your blueprint:\n```json\n' + JSON.stringify(CURATED_SAMPLE) + '\n```\nDone.';
  const parsed = extractJsonObject(fenced);
  const res = validateBlueprint(parsed);
  assert.equal(res.ok, true, `Expected valid blueprint, got: ${res.errors.join(', ')}`);
  assert.equal(res.blueprint?.archetype, 'editorial_studio');
}

// Test 2: Validation catches invalid schema, missing kinetics, AND leaked artDirection in headlines
{
  const bad = validateBlueprint({ version: 'wrong', theme: { colors: { ground: 'red' } } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 3);

  const leaked = JSON.parse(JSON.stringify(CURATED_SAMPLE));
  leaked.composition.sections[0].headline = leaked.artDirection;
  const leakRes = validateBlueprint(leaked);
  assert.equal(leakRes.ok, false);
  assert.ok(leakRes.errors.some((e) => e.includes('artDirection')));
  assert.equal(isMetaCopyLeak('Editorial Studio in dark palette (#0a0a0a/#f5f5f5), 7.2x display contrast'), true);
}

// Test 3: HTML compiler enforces P0/P1 quality floor (no artDirection leak, no Study 1/2/3, responsive @media, hero cap)
{
  const curatedHtml = compileBlueprintToHtml(CURATED_SAMPLE);
  const genericHtml = compileBlueprintToHtml(GENERIC_SAMPLE);

  assert.ok(curatedHtml.includes('PP Neue Montreal'));
  assert.ok(curatedHtml.includes('sec-hero-full'));
  assert.ok(curatedHtml.includes('sec-bento'));
  assert.ok(curatedHtml.includes('is-sticky'));
  assert.ok(curatedHtml.includes('overflow: clip'));
  assert.ok(curatedHtml.includes('@media (max-width: 640px)'));
  assert.ok(curatedHtml.includes('min(86svh, 760px)'));
  assert.ok(curatedHtml.includes('Kuro Studio'));
  assert.ok(curatedHtml.includes('data-display-font-requested="PP Neue Montreal"'));
  assert.ok(curatedHtml.includes('data-body-font-requested="PP Neue Montreal"'));
  // NEVER leak artDirection metadata or "— Study 1" placeholder onto the webpage
  assert.ok(!curatedHtml.includes('7.2x display contrast'));
  assert.ok(!curatedHtml.includes('scroll choreography'));
  assert.ok(!curatedHtml.includes('Study 1'));
  assert.ok(!curatedHtml.includes('class="uniform-grid"'));

  assert.ok(genericHtml.includes('Roboto'));
  assert.ok(genericHtml.includes('sec-hero-generic'));
  assert.ok(genericHtml.includes('class="uniform-grid"'));
  assert.ok(genericHtml.includes('class="extra-sizes"'));
}

// Test 4: Font resolver maps allowlisted fonts authentically and flags non-allowlisted aliases
{
  const mono = resolveFont('Kuro Studio Mono', 'display');
  assert.equal(mono.primaryInstalled, 'Geist Mono');
  assert.equal(mono.wasAliased, true);

  const serif = resolveFont('Portrait Serif', 'display');
  assert.equal(serif.primaryInstalled, 'Gloock');
  assert.equal(serif.wasAliased, true);

  const syne = resolveFont('Syne', 'display');
  assert.equal(syne.primaryInstalled, 'Syne');
  assert.equal(syne.wasAliased, false);
  assert.ok(syne.googleSpec?.startsWith('Syne:'));

  const space = resolveFont('Space Grotesk', 'display');
  assert.equal(space.primaryInstalled, 'Space Grotesk');
  assert.equal(space.wasAliased, false);
  assert.ok(space.googleSpec?.startsWith('Space+Grotesk:'));

  // Regression guard: Google Fonts family name must match requested "Big Shoulders"
  // so clean machines without a local .ttf still pass real_fonts_loaded.
  const bigShoulders = resolveFont('Big Shoulders', 'display');
  assert.equal(bigShoulders.primaryInstalled, 'Big Shoulders');
  assert.equal(bigShoulders.wasAliased, false);
  assert.ok(bigShoulders.googleSpec?.startsWith('Big+Shoulders:'));
  assert.ok(!bigShoulders.googleSpec?.includes('Big+Shoulders+Display'));

  const fakePro = resolveFont('Work Sans Pro', 'body');
  assert.equal(fakePro.requested, 'Work Sans Pro');
  assert.equal(fakePro.wasAliased, true);

  const sys = resolveFont('Roboto', 'display');
  assert.equal(sys.isGenericSystem, true);
  assert.equal(sys.googleSpec, null);
}

// Test 5: inferBrandName NEVER falls back to hero headline when brandName is omitted
{
  const noBrand = JSON.parse(JSON.stringify(CURATED_SAMPLE)) as DesignBlueprint;
  delete noBrand.brandName;
  assert.equal(inferBrandName(noBrand), 'Editorial Studio');
  assert.notEqual(inferBrandName(noBrand), 'Form Follows Rhythm');

  noBrand.composition.sections[3]!.subcopy = 'Visits by appointment — hello@kuro.studio';
  assert.equal(inferBrandName(noBrand), 'Kuro Studio');
}

// Test 6: Multi-archetype design skins, monumental hero, editorial index, and clean nav labels
{
  const edBp = JSON.parse(JSON.stringify(CURATED_SAMPLE)) as DesignBlueprint;
  edBp.theme.typography.displayFamily = 'Gloock';
  edBp.composition.heroStrategy = 'monumental_type_stage';
  edBp.composition.sections[1]!.layout = 'editorial_index';
  edBp.composition.sections[1]!.headline = 'Digital by Nature';
  edBp.composition.sections[1]!.items = [
    { title: 'Engadin Chapel', meta: '2024', description: 'Board-formed concrete and larch.' },
    { title: 'Kyoto Tea House', meta: '2023', description: 'Cedar apertures tuned to light.' },
  ];
  assert.equal(resolveArchetypeSkin(edBp), 'editorial');
  const edHtml = compileBlueprintToHtml(edBp);
  assert.ok(edHtml.includes('data-skin="editorial"'));
  assert.ok(edHtml.includes('sec-hero-monumental'));
  assert.ok(edHtml.includes('sec-index'));
  assert.ok(!edHtml.includes('>Digital by<'), 'Nav label must never end on dangling preposition "by"');
  assert.ok(edHtml.includes('>Digital by Nature<'));

  const techBp = JSON.parse(JSON.stringify(CURATED_SAMPLE)) as DesignBlueprint;
  techBp.archetype = 'technical_product';
  techBp.theme.typography.displayFamily = 'Geist Mono';
  assert.equal(resolveArchetypeSkin(techBp), 'technical');
  const techHtml = compileBlueprintToHtml(techBp);
  assert.ok(techHtml.includes('data-skin="technical"'));
}

// Test 7: ST-DIR v2 compiler emits valid metadata, theme, root tree, and kinetics
{
  const stdir = compileBlueprintToStdir(CURATED_SAMPLE) as Record<string, any>;
  assert.equal(stdir.version, '2.0');
  assert.equal(stdir.metadata.title, 'Kuro Studio');
  assert.equal(stdir.theme.typography.displayFamily, 'PP Neue Montreal');
  assert.equal(stdir.root.children.length, 4);
  assert.equal(stdir.kinetics.length, 3);
  assert.equal(stdir.kinetics[2].pin, true);
}

// Test 8: Swiss HTML business sections (pricing, faq, metrics_strip, cta_banner) render cleanly without polluting legacy pages
{
  const legacyHtml = compileBlueprintToHtml(CURATED_SAMPLE);
  assert.ok(!legacyHtml.includes('.swiss-pricing-grid'), 'Legacy non-business Swiss HTML must stay clean of business CSS');

  const bizBp = JSON.parse(JSON.stringify(CURATED_SAMPLE)) as DesignBlueprint;
  bizBp.brandName = 'Rimba Atelier';
  bizBp.composition.sections = [
    bizBp.composition.sections[0]!,
    {
      id: 'sec_1',
      role: 'pricing',
      layout: 'pricing',
      heightScreens: 0.9,
      surface: 'surface',
      headlinePx: 48,
      headline: 'Paket & Harga',
      subcopy: 'Pilihan paket arsitektur transparan.',
      hasMedia: false,
      mediaStyle: 'none',
      cardCount: 3,
      equalRowGrid: false,
      motion: 'opacity_reveal',
      items: [
        { title: 'Paket Dasar', meta: 'Rp 15 Juta', description: 'Konsep arsitektur dan denah 2D.' },
        { title: 'Paket Lengkap (Populer)', meta: 'Rp 45 Juta', description: 'Desain lengkap 3D dan RAB material.' },
        { title: 'Paket Terima Kunci', meta: 'Rp 120 Juta', description: 'Pendampingan penuh hingga serah terima.' },
      ],
    },
    {
      id: 'sec_2',
      role: 'faq',
      layout: 'faq',
      heightScreens: 0.8,
      surface: 'ground',
      headlinePx: 44,
      headline: 'Pertanyaan Umum',
      subcopy: 'Hal yang sering ditanyakan klien.',
      hasMedia: false,
      mediaStyle: 'none',
      cardCount: 0,
      equalRowGrid: false,
      motion: 'static',
      items: [
        { title: 'Apakah melayani di luar Bandung?', description: 'Ya, kami melayani seluruh Jawa dan Bali.' },
        { title: 'Berapa lama proses desain?', description: 'Tahap desain memakan waktu 4 hingga 8 minggu.' },
      ],
    },
    bizBp.composition.sections[3]!,
  ];
  const bizHtml = compileBlueprintToHtml(bizBp);
  assert.ok(bizHtml.includes('swiss-pricing-grid'), 'Pricing grid must render in Swiss HTML');
  assert.ok(bizHtml.includes('Rp 45 Juta'), 'Rupiah pricing meta must render');
  assert.ok(bizHtml.includes('swiss-plan-flag'), 'Featured badge must render on Populer tier');
  assert.ok(bizHtml.includes('swiss-faq-item'), 'Native <details> FAQ items must render in Swiss HTML');
  assert.ok(bizHtml.includes('Apakah melayani di luar Bandung?'), 'FAQ question must render');
}

console.log('blueprint-compiler.test.ts: ALL 8 SUITES PASSED');
