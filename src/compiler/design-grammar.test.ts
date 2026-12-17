import assert from 'node:assert/strict';
import type { DesignBlueprint } from './blueprint-compiler.js';
import {
  DESIGN_GRAMMARS,
  HEADER_STYLES,
  colorContext,
  resolveDesignGrammar,
  resolveGrammarDesign,
  shortBrand,
} from './design-grammar.js';

function mk(over: Partial<{
  brand: string;
  archetype: string;
  hero: string;
  sub: string;
  cta: string;
  display: string;
  accent: string;
  ground: string;
  extra: string[];
  designGrammar?: unknown;
}> = {}): DesignBlueprint {
  const heads = over.extra ?? [];
  const sections: DesignBlueprint['composition']['sections'] = [
    {
      id: 'sec_0',
      role: 'hero',
      layout: 'full_bleed_overlay',
      heightScreens: 0.9,
      surface: 'ground',
      headlinePx: 88,
      headline: over.hero ?? 'Headline',
      subcopy: over.sub ?? '',
      ctaLabel: over.cta ?? 'Explore Work',
      hasMedia: true,
      mediaStyle: 'full_bleed',
      cardCount: 0,
      equalRowGrid: false,
      motion: 'static',
    },
    ...heads.map((h, i) => ({
      id: `sec_${i + 1}`,
      role: 'showcase',
      layout: 'staggered_bento',
      heightScreens: 0.9,
      surface: 'ground',
      headlinePx: 40,
      headline: h,
      subcopy: '',
      hasMedia: true,
      mediaStyle: 'asymmetric_frame',
      cardCount: 3,
      equalRowGrid: false,
      motion: 'static',
    })),
  ];
  const bp: DesignBlueprint = {
    version: 'design-intent/1.0',
    brandName: over.brand ?? 'Brand',
    archetype: over.archetype ?? 'editorial_studio',
    artDirection: 'x',
    theme: {
      surfaceMode: /#0a0a0a|#111/.test(over.ground ?? '') ? 'dark' : 'light',
      colors: {
        ground: over.ground ?? '#ffffff',
        surface: '#f3f3f3',
        ink: /#0a0a0a|#111/.test(over.ground ?? '') ? '#f5f5f5' : '#000000',
        muted: '#666666',
        accent: over.accent ?? '#000000',
      },
      typography: {
        displayFamily: over.display ?? 'Gloock',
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
  if (over.designGrammar !== undefined) (bp as unknown as Record<string, unknown>).designGrammar = over.designGrammar;
  return bp;
}

// 1) The four audited v3.1 twins resolve to four different grammars from their own copy
{
  const supabase = resolveDesignGrammar(
    mk({
      brand: 'Supabase The Postgres Development Platform',
      archetype: 'minimalist_saas',
      hero: 'Build in a weekend Scale to millions',
      sub: 'Start your project.',
      extra: ['Stay productive', 'Use Supabase', 'Open source', 'Pricing', 'Docs'],
    }),
    { domain: 'supabase.com' },
  );
  assert.equal(supabase.grammar, 'dev_bento_spec');
  assert.equal(supabase.headerStyle, 'floating_pill');
  assert.equal(supabase.colorPersonality, 'chromatic_accent');

  const reapi = resolveDesignGrammar(
    mk({
      brand: 'Seedance 2.5 — Text, Photo,Video & Audio to Vid',
      archetype: 'minimalist_saas',
      hero: 'Seedance 2.5 — Text, Photo, Video & Audio to Vid',
      sub: 'AI video generation API for developers.',
      extra: ['Pricing', 'What you can', 'API reference'],
      ground: '#0a0a0a',
      accent: '#f4f3ef',
    }),
    { domain: 'reapi.ai' },
  );
  assert.equal(reapi.grammar, 'dev_bento_spec');
  assert.equal(reapi.colorPersonality, 'dark_technical');

  const collins = resolveDesignGrammar(
    mk({
      brand: 'wearecollins.com',
      archetype: 'product_showcase',
      hero: 'Rewrite your worth.',
      sub: '8x Agency of the Year.',
      extra: ['Eleven ways we', 'Case Studies', 'Target: up&up'],
    }),
    { domain: 'wearecollins.com' },
  );
  assert.equal(collins.grammar, 'brutalist_poster');
  assert.equal(collins.headerStyle, 'bordered_grid');
  assert.equal(collins.colorPersonality, 'bold_duotone');

  const nightkidz = resolveDesignGrammar(
    mk({
      brand: 'Nightkidz - Authentic JDM Parts & Lifestyle | Nightkidz',
      archetype: 'portfolio',
      hero: 'ADAPTERS',
      sub: 'Background slide 3.',
      extra: ['Wheels', 'Apparel', 'Get in Touch'],
      display: 'Young Serif',
    }),
    { domain: 'nightkidz.shop' },
  );
  assert.equal(nightkidz.grammar, 'commerce_lookbook');
  assert.equal(nightkidz.headerStyle, 'centered_masthead');

  // Architecture studio stays on the legacy renderer, and Kuro keeps Gloock.
  const kuro = resolveDesignGrammar(
    mk({ brand: 'Kuro Studio', archetype: 'editorial_studio', hero: 'Architecture of Light', extra: ['Pavilions', 'Selected Works', 'Material Ethos'] }),
    { domain: 'kuro.studio' },
  );
  assert.equal(kuro.grammar, 'swiss_monograph');
  assert.equal(kuro.headerStyle, 'minimal_bar');

  const journal = resolveDesignGrammar(
    mk({ brand: 'The Explora Journal', archetype: 'interactive_story', hero: 'Art and Tradition Across the Mediterranean', sub: 'Essays and interviews.', extra: ['Issue No. 12', 'Contributors'] }),
  );
  assert.equal(journal.grammar, 'editorial_magazine');
  assert.equal(journal.industryLabel, 'Culture'); // hero is "Art and Tradition…"
  assert.equal(journal.colorPersonality, 'warm_archival');
}

// 2) A serif display on a dev grammar is constrained; contextual CTA and accent are reported
{
  const res = resolveDesignGrammar(
    mk({ brand: 'Supabase', archetype: 'minimalist_saas', hero: 'Build in a weekend', sub: 'Open source Postgres.', extra: ['Docs', 'API'] }),
  );
  const d = resolveGrammarDesign(
    mk({ brand: 'Supabase', archetype: 'minimalist_saas', hero: 'Build in a weekend', sub: 'Open source Postgres.', extra: ['Docs', 'API'] }),
    res,
  );
  assert.equal(d.ctaLabel, 'Start building');
  assert.equal(d.ctaSource, 'grammar_default');
  assert.equal(d.secondaryCta, 'View docs');
  assert.equal(d.accentSource, 'grammar_default');
  assert.match(d.accent, /^#[0-9a-f]{6}$/);
  assert.notEqual(d.accent, '#000000');
  assert.equal(d.displayFamily, 'Space Grotesk');
  assert.equal(d.typographySource, 'grammar_constraint');
  assert.ok(!('bodyFamily' in d)); // body font is never overridden

  // A specific CTA and a chromatic accent from the model are kept verbatim.
  const kept = resolveGrammarDesign(
    mk({
      brand: 'Supabase',
      archetype: 'minimalist_saas',
      hero: 'Build in a weekend',
      sub: 'Open source Postgres.',
      cta: 'Start your project',
      accent: '#3ecf8e',
      display: 'Space Grotesk',
      extra: ['Docs'],
    }),
    res,
  );
  assert.equal(kept.ctaLabel, 'Start your project');
  assert.equal(kept.ctaSource, 'blueprint');
  assert.equal(kept.secondaryCta, '');
  assert.equal(kept.accent, '#3ecf8e');
  assert.equal(kept.accentSource, 'blueprint');
  assert.equal(kept.typographySource, 'blueprint');

  // `contextualFallbacks: false` = pure blueprint fidelity (ablation switch).
  const raw = resolveGrammarDesign(
    mk({ brand: 'Supabase', archetype: 'minimalist_saas', hero: 'Build in a weekend', sub: 'Postgres.', cta: 'Explore Work' }),
    res,
    { contextualFallbacks: false },
  );
  assert.equal(raw.ctaLabel, 'Explore Work');
  assert.equal(raw.accent, '#000000');
  assert.equal(raw.displayFamily, 'Gloock');

  // Swiss never constrains type or colour: "Explore Work" is right for a studio.
  const swiss = resolveDesignGrammar(mk({ brand: 'Kuro Studio', hero: 'Pavilions of light' }));
  const sd = resolveGrammarDesign(mk({ brand: 'Kuro Studio', hero: 'Pavilions of light' }), swiss);
  assert.equal(sd.ctaLabel, 'Explore Work');
  assert.equal(sd.ctaSource, 'blueprint');
  assert.equal(sd.displayFamily, 'Gloock');
}

// 3) Determinism, explicit blueprint choice, and never leaking the archetype token as a label
{
  const bp = mk({ brand: 'Locomotive', archetype: 'editorial_studio', hero: 'Digital-first creative agency', extra: ['Selected Work', 'Contact'] });
  const a = resolveDesignGrammar(bp);
  const b = resolveDesignGrammar(JSON.parse(JSON.stringify(bp)));
  assert.deepEqual(a, b);
  assert.equal(a.grammar, 'brutalist_poster');
  assert.ok(a.confidence > 0 && a.confidence <= 1);
  assert.ok(DESIGN_GRAMMARS.includes(a.grammar));
  assert.ok(HEADER_STYLES.includes(a.headerStyle));

  const forced = resolveDesignGrammar(mk({ brand: 'Kuro Studio', hero: 'Pavilions', designGrammar: 'brutalist_poster' }));
  assert.equal(forced.grammar, 'brutalist_poster');
  assert.equal(forced.grammarSource, 'blueprint');

  const forcedHeader = resolveDesignGrammar(mk({ brand: 'Kuro Studio', hero: 'Pavilions', designGrammar: { headerStyle: 'bordered_grid' } }));
  assert.equal(forcedHeader.grammar, 'swiss_monograph');
  assert.equal(forcedHeader.headerStyle, 'bordered_grid');
  assert.equal(forcedHeader.headerSource, 'blueprint');

  const bad = resolveDesignGrammar(mk({ brand: 'Kuro Studio', hero: 'Pavilions', designGrammar: 'vaporwave' }));
  assert.equal(bad.grammar, 'swiss_monograph');
  for (const g of DESIGN_GRAMMARS) {
    const r = resolveDesignGrammar(mk({ brand: 'X', hero: g, designGrammar: g }));
    assert.ok(!/minimalist saas|product showcase|editorial studio|interactive story|portfolio|luxury brand/i.test(r.industryLabel));
    assert.ok(r.industryLabel.length > 0);
  }
}

// 4) shortBrand never relies on CSS truncation
{
  assert.equal(shortBrand('Seedance 2.5 — Text, Photo,Video & Audio to Vid'), 'Seedance 2.5');
  assert.equal(shortBrand('Nightkidz - Authentic JDM Parts & Lifestyle | Ni'), 'Nightkidz');
  assert.equal(shortBrand('Supabase The Postgres Development Platform', 26), 'Supabase The Postgres Dev…');
  assert.equal(shortBrand('Kuro Studio'), 'Kuro Studio');
  assert.equal(shortBrand(''), '');
  assert.equal(shortBrand('   '), '');
}

// 5) The warm/cool classifier reads the yellow-blue axis (b*), never a* + b*
{
  // Saturated magenta: a* = +98, b* = -61. Summing both axes returned +37 and called it warm.
  assert.equal(colorContext(mk({ ground: '#ff00ff' })).warm, false);
  assert.equal(colorContext(mk({ ground: '#7c3aed' })).warm, false, 'violet is cool');
  assert.equal(colorContext(mk({ ground: '#06b6d4' })).warm, false, 'cyan is cool');
  assert.equal(colorContext(mk({ ground: '#f7f0e4' })).warm, true, 'cream is warm');
  assert.equal(colorContext(mk({ ground: '#d9b98c' })).warm, true, 'ochre is warm');
  assert.equal(colorContext(mk({ ground: '#1a202c' })).warm, false, 'near-black slate is neutral-cool');
}

console.log('design-grammar.test.ts: ALL 5 SUITES PASSED');
