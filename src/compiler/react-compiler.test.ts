import assert from 'node:assert/strict';
import { contrastRatio, type DesignBlueprint } from './blueprint-compiler.js';
import { SUPA } from './grammar-fixtures.js';
import { applyAssetManifest, generateReactProject, generateReactProjectFiles } from './react-compiler.js';

const SAMPLE_BP: DesignBlueprint = {
  version: 'design-intent/1.0',
  brandName: 'Kuro Studio',
  archetype: 'editorial_studio',
  artDirection: 'Editorial Studio in dark palette (#0a0a0a/#f5f5f5), 7.2x display contrast',
  theme: {
    surfaceMode: 'light',
    colors: { ground: '#f8f5ef', surface: '#ebe7e0', ink: '#1a1a1a', muted: '#6b655d', accent: '#1a1a1a' },
    typography: {
      displayFamily: 'Space Grotesk',
      bodyFamily: 'Work Sans',
      scalePx: [13, 16, 28, 52, 86],
      scaleRatio: 6.62,
      displayWeight: 600,
      bodyWeight: 400,
      displayTrackingEm: -0.02,
    },
  },
  composition: {
    scrollDepthScreens: 4.4,
    heroStrategy: 'full_bleed_overlay',
    aboveFoldMediaRatio: 0.85,
    antiUniformGrid: true,
    sectionGapPx: 108,
    sections: [
      {
        id: 'sec_0',
        role: 'hero',
        layout: 'full_bleed_overlay',
        heightScreens: 0.9,
        surface: 'ground',
        headlinePx: 86,
        headline: 'Architecture of Light',
        subcopy: 'Shaping quiet buildings around daylight, mass, and material.',
        ctaLabel: 'Selected Pavilions',
        hasMedia: true,
        mediaStyle: 'full_bleed',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'opacity_reveal',
      },
      {
        id: 'sec_1',
        role: 'showcase',
        layout: 'staggered_bento',
        heightScreens: 1.05,
        surface: 'surface',
        headlinePx: 52,
        headline: 'Selected Pavilions',
        subcopy: 'Concrete, timber, and glass pavilion studies.',
        items: [
          { title: 'Takayama Pavilion', meta: '2024 · Kyoto', description: 'Timber lattice and concrete.' },
          { title: 'Alpine Pavilion', meta: '2023 · Zermatt', description: 'Charred larch and limestone.' },
        ],
        hasMedia: true,
        mediaStyle: 'asymmetric_frame',
        cardCount: 2,
        equalRowGrid: false,
        motion: 'opacity_reveal',
      },
      {
        id: 'sec_2',
        role: 'footer',
        layout: 'editorial_stack',
        heightScreens: 0.65,
        surface: 'inverted',
        headlinePx: 28,
        headline: 'Zurich & Kyoto',
        subcopy: 'Write to hello@kuro.studio.',
        hasMedia: false,
        mediaStyle: 'none',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'static',
      },
    ],
  },
  kinetics: { paradigm: 'dom', motionDensity: 'subtle', hasMidpagePin: false, parallaxLayers: 1 },
};

// Test 1: Asset manifest attaches real image URLs cleanly
const enriched = applyAssetManifest(SAMPLE_BP, {
  hero: './assets/hero.png',
  items: ['./assets/pavilion-1.png', './assets/pavilion-2.png'],
});
assert.equal(enriched.composition.sections[0]!.imageUrl, './assets/hero.png');
assert.equal(enriched.composition.sections[1]!.items![0]!.imageUrl, './assets/pavilion-1.png');
assert.equal(enriched.composition.sections[1]!.items![1]!.imageUrl, './assets/pavilion-2.png');

// Test 2: React + Tailwind project generation emits complete valid files with real images & zero meta-leak
const files = generateReactProjectFiles(enriched);
assert.ok(files['package.json'].includes('tailwindcss'));
assert.ok(files['index.html'].includes('Space+Grotesk'));
assert.ok(files['src/tokens.css'].includes('--ground: #f8f5ef'));
assert.ok(files['src/BlueprintPage.tsx'].includes('./assets/hero.png'));
assert.ok(files['src/BlueprintPage.tsx'].includes('Takayama Pavilion'));
assert.ok(!files['src/BlueprintPage.tsx'].includes('7.2x display contrast'));

// 3) The legacy project is buildable: config files exist, the build script does not rely on a
//    missing tsconfig, and the embedded data is typed (not `as const`, which made tsc reject
//    every blueprint lacking a given layout).
{
  const files = generateReactProjectFiles(SAMPLE_BP);
  assert.ok(files['tsconfig.json'] && files['vite.config.ts'], 'legacy export needs tsconfig + vite config');
  assert.match(files['vite.config.ts']!, /tailwindcss\(\)/, 'Tailwind must be registered as a Vite plugin');
  const pkg = JSON.parse(files['package.json']!) as { scripts: Record<string, string> };
  assert.match(pkg.scripts.build!, /tsc --noEmit -p tsconfig\.json && vite build/);
  assert.doesNotMatch(pkg.scripts.build!, /tsc -b/);
  assert.match(files['src/BlueprintPage.tsx']!, /export const BLUEPRINT_DATA: BlueprintData =/);
  assert.doesNotMatch(files['src/BlueprintPage.tsx']!, /\} as const;/);
  assert.doesNotMatch(files['src/BlueprintPage.tsx']!, /alt=\{sec\.imageAlt\} /);
}

// 4) WCAG 2.1 AA --on-accent on bright yellow accent (#ffd21f on white ground) + Tailwind @theme tokens
{
  const brightBp: DesignBlueprint = JSON.parse(JSON.stringify(SAMPLE_BP)) as DesignBlueprint;
  brightBp.theme.colors = {
    ground: '#ffffff',
    surface: '#f5f5f5',
    ink: '#111111',
    muted: '#9ca3af', // deliberately too light on white -> must be stepped to >= 4.5:1 AA!
    accent: '#ffd21f',
  };
  const files = generateReactProjectFiles(brightBp);
  const css = files['src/tokens.css']!;
  const onAccentMatch = /--on-accent:\s*(#[0-9a-f]{6})/i.exec(css);
  assert.ok(onAccentMatch, 'tokens.css must define --on-accent hex');
  assert.ok(
    contrastRatio('#ffd21f', onAccentMatch[1]!) >= 4.5,
    `--on-accent (${onAccentMatch[1]}) must meet WCAG AA >= 4.5:1 on #ffd21f`,
  );
  assert.match(css, /@theme\s*\{/, 'tokens.css should expose Tailwind v4 @theme tokens');
  assert.match(css, /--color-on-accent:/, '@theme should expose --color-on-accent');
  assert.doesNotMatch(files['src/BlueprintPage.tsx']!, /color:\s*'var\(--ground\)'/, 'CTA buttons must not hardcode var(--ground) on --accent');
}

// 5) Accessible mobile navigation drawer + real font request metadata
{
  const files = generateReactProjectFiles(SAMPLE_BP);
  const page = files['src/BlueprintPage.tsx']!;
  assert.match(page, /className="topbar /, 'Swiss header must expose header.topbar');
  assert.match(page, /className="menu-toggle /, 'Swiss header must include mobile .menu-toggle button');
  assert.match(page, /aria-expanded=\{menuOpen\}/, 'mobile toggle must expose aria-expanded');
  assert.match(page, /aria-controls="site-menu"/, 'mobile toggle must control #site-menu');
  assert.match(page, /e\.key === 'Escape'/, 'mobile menu must close on Escape and return focus');
  assert.match(page, /id="site-menu"/, 'mobile drawer panel #site-menu must exist');
  assert.match(files['src/main.tsx']!, /data-display-font-requested/, 'main.tsx must tag requested display font for QA');
  assert.match(files['src/main.tsx']!, /data-body-font-requested/, 'main.tsx must tag requested body font for QA');
}

// 6) Business sections in Swiss React: pricing, interactive FAQ accordion, metrics_strip, cta_banner
{
  const bizBp: DesignBlueprint = JSON.parse(JSON.stringify(SAMPLE_BP)) as DesignBlueprint;
  bizBp.composition.sections = [
    bizBp.composition.sections[0]!,
    {
      id: 'sec_metrics',
      role: 'metrics_strip',
      layout: 'metrics_strip',
      heightScreens: 0.4,
      surface: 'surface',
      headlinePx: 36,
      headline: 'By the Numbers',
      subcopy: 'Measured across completed cultural buildings.',
      items: [
        { title: '42 Projects', meta: 'Completed', description: 'Civic museums and timber pavilions.' },
        { title: '18 Years', meta: 'Practice', description: 'Zurich and Kyoto architectural studios.' },
      ],
      hasMedia: false,
      mediaStyle: 'none',
      cardCount: 2,
      equalRowGrid: false,
      motion: 'static',
    },
    {
      id: 'sec_pricing',
      role: 'pricing',
      layout: 'pricing',
      heightScreens: 0.9,
      surface: 'ground',
      headlinePx: 48,
      headline: 'Commission Tiers',
      subcopy: 'Fixed-scope engagements for cultural and residential briefs.',
      items: [
        { title: 'Feasibility', meta: '$12,000', description: 'Site survey, zoning envelope, and massing model.' },
        { title: 'Full Concept (Popular)', meta: '$48,000', description: 'Architectural concept, material boards, and cost plan.' },
        { title: 'Turnkey Delivery', meta: '$140,000', description: 'Complete drawings through site supervision.' },
      ],
      hasMedia: false,
      mediaStyle: 'none',
      cardCount: 3,
      equalRowGrid: false,
      motion: 'static',
    },
    {
      id: 'sec_faq',
      role: 'faq',
      layout: 'faq',
      heightScreens: 0.8,
      surface: 'surface',
      headlinePx: 44,
      headline: 'Frequently Asked Questions',
      subcopy: 'Practical answers before commissioning.',
      items: [
        { title: 'Do you work internationally?', description: 'Yes, we collaborate with local architects of record worldwide.' },
        { title: 'How long does concept design take?', description: 'Typical concept packages complete in eight to twelve weeks.' },
      ],
      hasMedia: false,
      mediaStyle: 'none',
      cardCount: 2,
      equalRowGrid: false,
      motion: 'static',
    },
    {
      id: 'sec_cta',
      role: 'cta_banner',
      layout: 'cta_banner',
      heightScreens: 0.5,
      surface: 'accent',
      headlinePx: 48,
      headline: 'Commission a Pavilion',
      subcopy: 'Share your site brief and timeline with our partners.',
      ctaLabel: 'Book Consultation',
      hasMedia: false,
      mediaStyle: 'none',
      cardCount: 0,
      equalRowGrid: false,
      motion: 'static',
    },
    bizBp.composition.sections[2]!,
  ];

  const files = generateReactProjectFiles(bizBp);
  const page = files['src/BlueprintPage.tsx']!;
  assert.match(page, /"businessKind": "pricing"/);
  assert.match(page, /"price": "\$48,000"/);
  assert.match(page, /"featured": true/);
  assert.match(page, /"businessKind": "faq"/);
  assert.match(page, /className="gh-faq-q /);
  assert.match(page, /className="gh-faq-a /);
  assert.match(page, /"businessKind": "metrics_strip"/);
  assert.match(page, /42 Projects/);
  assert.match(page, /"businessKind": "cta_banner"/);
  assert.match(page, /Book Consultation/);
}

// 7) Unified generateReactProject() dispatches grammars #2-#5 vs swiss_monograph cleanly
{
  const devProj = generateReactProject(SUPA, { domain: 'supabase.com' });
  assert.equal(devProj.renderer, 'grammar');
  assert.equal(devProj.grammar, 'dev_bento_spec');
  assert.ok(devProj.files['src/page.ts'] && devProj.files['src/components/SiteHeader.tsx']);

  const swissProj = generateReactProject(SAMPLE_BP, { grammar: 'swiss_monograph' });
  assert.equal(swissProj.renderer, 'legacy');
  assert.equal(swissProj.grammar, 'swiss_monograph');
  assert.ok(swissProj.files['src/BlueprintPage.tsx'] && swissProj.files['src/tokens.css']);
}

console.log('react-compiler.test.ts: ALL 7 SUITES PASSED');
