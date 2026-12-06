/**
 * Synthetic blueprints used by the compiler tests: one per grammar family, with the shape of the
 * real v3.1 held-out briefs (collapsed fonts, generic "Explore Work", achromatic accents) so the
 * tests exercise the same contextual fallbacks the audited pages did.
 */
import type { DesignBlueprint } from './blueprint-compiler.js';

interface Spec {
  brand: string;
  archetype: string;
  hero: string;
  sub: string;
  heads: string[];
  items?: Array<[string, string, string]>;
  imageUrl?: string;
}

export function mk(sp: Spec): DesignBlueprint {
  const sections: DesignBlueprint['composition']['sections'] = [
    {
      id: 'sec_0',
      role: 'hero',
      layout: 'full_bleed_overlay',
      heightScreens: 0.9,
      surface: 'ground',
      headlinePx: 88,
      headline: sp.hero,
      subcopy: sp.sub,
      ctaLabel: 'Explore Work',
      imageUrl: sp.imageUrl,
      hasMedia: true,
      mediaStyle: 'full_bleed',
      cardCount: 0,
      equalRowGrid: false,
      motion: 'static',
    },
    ...sp.heads.map((h, i) => ({
      id: `sec_${i + 1}`,
      role: i === sp.heads.length - 1 ? 'footer' : i === 0 ? 'showcase' : 'feature_split',
      layout: i === sp.heads.length - 1 ? 'editorial_stack' : i === 0 ? 'staggered_bento' : 'asymmetric_split',
      heightScreens: 0.9,
      surface: 'ground',
      headlinePx: 40,
      headline: h,
      subcopy: `${h} — a sentence of supporting copy that is long enough to be used.`,
      hasMedia: true,
      mediaStyle: 'asymmetric_frame',
      cardCount: 3,
      equalRowGrid: false,
      motion: 'static',
      items: i === 0 && sp.items ? sp.items.map(([title, meta, description]) => ({ title, meta, description })) : undefined,
    })),
  ];
  return {
    version: 'design-intent/1.0',
    brandName: sp.brand,
    archetype: sp.archetype,
    artDirection: 'x',
    theme: {
      surfaceMode: 'light',
      colors: { ground: '#ffffff', surface: '#f3f3f3', ink: '#000000', muted: '#666666', accent: '#000000' },
      typography: {
        displayFamily: 'Gloock',
        bodyFamily: 'Work Sans',
        scalePx: [13, 16, 28, 52, 88],
        scaleRatio: 6.77,
        displayWeight: 400,
        bodyWeight: 400,
        displayTrackingEm: -0.02,
      },
    },
    composition: {
      scrollDepthScreens: 4,
      heroStrategy: 'full_bleed_overlay',
      aboveFoldMediaRatio: 0.6,
      antiUniformGrid: true,
      sectionGapPx: 100,
      sections,
    },
    kinetics: { paradigm: 'dom', motionDensity: 'minimal', hasMidpagePin: false, parallaxLayers: 0 },
  };
}

export const SUPA = mk({
  brand: 'Supabase | The Postgres Development Platform',
  archetype: 'minimalist_saas',
  hero: 'Build in a weekend Scale to millions',
  sub: 'Start your project.',
  heads: ['Stay productive and manage your app', 'Use Supabase with React', 'Get in Touch'],
  items: [
    ['Database', 'Built-in', 'Postgres database with REST APIs.'],
    ['Auth', 'Built-in', 'User management out of the box.'],
    ['Storage', 'Built-in', 'Serverless storage for files.'],
  ],
});
export const COLLINS = mk({
  brand: 'wearecollins.com',
  archetype: 'product_showcase',
  hero: 'Rewrite your worth.',
  sub: '8x Agency of the Year.',
  heads: ['Case Studies', 'Eleven ways we help brands', 'Contact'],
  items: [
    ['Target: up&up', '2024', 'A brand refresh for a retailer.'],
    ['Spotify Wrapped', '2023', 'A campaign seen worldwide.'],
  ],
});
export const SHOP = mk({
  brand: 'Nightkidz - Authentic JDM Parts & Lifestyle | Nightkidz',
  archetype: 'portfolio',
  hero: 'Adapters for every stance',
  sub: 'Precision engineered wheel adapters.',
  heads: ['Wheels', 'Apparel', 'Get in Touch'],
  items: [
    ['Wide Rims 18"', '$420', 'Lightweight aluminium rims.'],
    ['Front Bumper', '$390', 'Carbon fibre front bumper.'],
    ['Adapters', '25mm', 'Forged aluminium adapters.'],
  ],
});
export const MAG = mk({
  brand: 'The Explora Journal',
  archetype: 'interactive_story',
  hero: 'Art and Tradition Across the Mediterranean',
  sub: 'Essays and interviews from the coast.',
  heads: ['Issue No. 12', 'Contributors', 'Subscribe'],
  items: [
    ['Jannik Sinner: Our Global Hero', 'Interview', 'A long conversation about training and travel.'],
    ['Journeying Through the Heat', 'Essay', 'What the coast teaches us about time and patience.'],
  ],
});

/**
 * Every business section kind, on a dev-tool page: pricing (items = plans), faq (items = Q/A),
 * cta_banner and an explicit metrics_strip. Triggered by `layout` only — the schema is unchanged.
 */
export const BUSINESS = (() => {
  const base = mk({
    brand: 'Cinder Foundry',
    archetype: 'minimalist_saas',
    hero: 'Zero-downtime migrations',
    sub: 'Declarative schema orchestration for Postgres fleets.',
    heads: ['Core Capabilities'],
    items: [
      ['Migrations', 'Built-in', 'Shadow-traffic verification for every migration.'],
      ['Rollbacks', 'Built-in', 'One-command rollback to any verified checkpoint.'],
    ],
  });
  // items: [title, meta, description] plans/metrics, or [question, answer] for the FAQ.
  const mkSection = (
    id: string,
    role: string,
    layout: string,
    headline: string,
    subcopy: string,
    items: Array<[string, string, string] | [string, string]>,
    ctaLabel = '',
  ) => ({
    id,
    role,
    layout,
    heightScreens: 0.9,
    surface: 'ground',
    headlinePx: 40,
    headline,
    subcopy,
    ctaLabel,
    hasMedia: false,
    mediaStyle: 'none',
    cardCount: items.length,
    equalRowGrid: false,
    motion: 'static',
    items: items.map((it) => ({ title: it[0], meta: it.length > 2 ? it[2 - 1] : undefined, description: it[it.length - 1] })),
  });
  const footer = base.composition.sections[base.composition.sections.length - 1]!;
  base.composition.sections = [
    base.composition.sections[0]!,
    base.composition.sections[1]!,
    mkSection('sec_metrics', 'metrics', 'metrics_strip', 'By the numbers', '', [
      ['Migrations run', '', 'Verified against live read replicas before cutover.'],
      ['Fleets managed', '', 'Multi-terabyte clusters across three regions.'],
    ]),
    mkSection('sec_pricing', 'pricing', 'pricing', 'Plans for every fleet', 'All plans include verified rollbacks.', [
      ['Starter', '$0/mo', 'One fleet, up to three databases.'],
      ['Growth (Popular)', '$89/mo', 'Unlimited fleets and shadow-traffic verification.'],
      ['Enterprise', 'Custom', 'Dedicated infrastructure and audit trails.'],
    ]),
    mkSection('sec_faq', 'faq', 'faq', 'Frequently asked questions', '', [
      ['What is a verified migration?', 'A migration whose schema change has been replayed against live read replicas and compared row by row before cutover.'],
      ['Can I roll back after cutover?', 'Yes. Every migration keeps a verified checkpoint that a one-command rollback restores.'],
    ]),
    mkSection('sec_cta', 'cta', 'cta_banner', 'Ready to migrate without downtime?', 'Bring your Postgres fleet and run your first verified migration today.', [], 'Start your project'),
    footer,
  ];
  return base;
})();
