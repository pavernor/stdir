import assert from 'node:assert/strict';
import type { DesignBlueprint } from './blueprint-compiler.js';
import { BUSINESS, COLLINS, MAG, SHOP, SUPA, mk } from './grammar-fixtures.js';
import { compileBlueprintToHtml, compileSwissMonograph, contrastRatio, inspectCompile, type CompileOptions } from './blueprint-compiler.js';
import { DESIGN_GRAMMARS, HEADER_STYLES, resolveDesignGrammar } from './design-grammar.js';

function textOf(html: string, tag: 'h1' | 'h2' | 'h3' | 'p' | 'a' | 'summary' | 'button' | 'span'): string[] {
  // `<p(?:\\s…)>` so `<pre>` is never mistaken for a paragraph.
  return Array.from(html.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi')))
    .map((m) =>
      m[1]!
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .replace(/[“”]/g, '')
        .replace(/ →$/, '')
        .trim(),
    )
    .filter(Boolean);
}

function blueprintTexts(bp: DesignBlueprint): Set<string> {
  const out = new Set<string>();
  const add = (s: unknown): void => {
    const t = String(s ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (t) out.add(t);
    // grammar renderers may clip long descriptions; allow every prefix cut at a word boundary
    if (t.length > 90) for (let n = 96; n < t.length; n += 14) out.add(t.slice(0, n).trim());
  };
  add(bp.brandName);
  for (const s of bp.composition.sections) {
    add(s.headline);
    add(s.subcopy);
    add(s.ctaLabel);
    for (const it of s.items ?? []) {
      add(it.title);
      add(it.meta);
      add(it.description);
    }
  }
  return out;
}

/** Copy a grammar may legitimately emit that is not blueprint text (anchors, labels, terminal mock). */
const GRAMMAR_LABELS = new Set([
  'Start building',
  'View docs',
  'Start a project',
  'See the work',
  'Shop collection',
  'Browse categories',
  'Read the story',
  'Browse issues',
  'Capabilities',
  'Overview',
  'Work',
  'Selected work',
  'The collection',
  'The label',
  'In this issue',
  'Essay',
  'Capabilities',
  'Bag',
  'Subscribe',
  'Catalogue',
  'Browse',
  '1 item',
  '2 items',
  '3 items',
  '4 items',
  '5 items',
  '6 items',
  'Developer platform',
  'Creative agency',
  'Collection',
  'Culture',
  'Journal',
  'Studio',
  'Automotive',
  'Apparel',
  'Product platform',
  'AI platform',
  'Infrastructure',
  'Music & live',
  'Production',
  'Food writing',
  'Travel writing',
  'Architecture',
  'Exhibition',
  'Publishing',
  'Hospitality',
  'Objects & craft',
  'Feature',
  '01',
  '02',
  '03',
  '04',
  '05',
  '06',
]);

const stripIdx = (s: string): string => s.replace(/^(?:\d{2}|\d{2}\/\d{2})\s+(?=[A-Z])/, '').replace(/^(?:Feature|Infrastructure|Developer platform|Creative agency|Product platform|Collection|Journal|Studio)\s+(?=\S)/, '');

function assertNoFabricatedCopy(label: string, html: string, bp: DesignBlueprint): void {
  const known = blueprintTexts(bp);
  const heads = [...textOf(html, 'h1'), ...textOf(html, 'h2'), ...textOf(html, 'h3')];
  for (const h of heads) {
    const bare = stripIdx(h).replace(/\s+/g, ' ').trim();
    assert.ok(
      known.has(bare) || known.has(h) || GRAMMAR_LABELS.has(bare) || GRAMMAR_LABELS.has(h),
      `${label}: heading not from blueprint or grammar labels: "${h}"`,
    );
  }
  for (const p of textOf(html, 'p')) {
    const bare = stripIdx(p);
    const ok =
      known.has(bare) ||
      known.has(p) ||
      [...known].some((k) => bare.startsWith(k) || p.startsWith(k)) ||
      [bp.brandName, 'Supabase | The Postgres Development Platform'].some((b) => p === `${b} — ${p.split(' — ')[1]}` || p.endsWith(` — ${p.split(' — ')[1]!}`));
    assert.ok(ok, `${label}: paragraph not from blueprint: "${p}"`);
  }
  assert.ok(!/Lorem ipsum|\bFeature \d\b|\bSection \d\b|—\s*Study \d/i.test(html), `${label}: placeholder copy`);
  assert.ok(!/npx create-|localhost:3000|Project initialised/i.test(html), `${label}: fabricated terminal command must not appear`);
  assert.ok(!/\b\d{4}\b|\b\d+%|(?:free|worldwide) shipping|money-back|uptime/i.test(textOf(html, 'p').join(' ') + textOf(html, 'h2').join(' ') + textOf(html, 'h3').join(' ')), `${label}: fabricated number/policy`);
}

// 1) Every grammar renders its own DOM family and honours the shared QA contract
{
  const cases: Array<[DesignBlueprint, string, RegExp[]]> = [
    [SUPA, 'dev_bento_spec', [/class="topbar hdr-pill"/, /class="spec-card"/, /class="gh-dev-diagram-slot"/, /class="container gh-overview-grid"/, /gh-dev-cards/, /gh-spec-table/, /Start building/, /View docs/, /class="gh-accent-words"[^>]*>Scale to millions<\/span>/]],
    [COLLINS, 'brutalist_poster', [/class="topbar hdr-grid"/, /gh-brut-hl/, /class="marquee-track"/, /gh-brut-wordmark"/, /<mark class="gh-mark"[^>]*>Rewrite<\/mark> your worth\./, /Start a project/, /See the work/]],
    [SHOP, 'commerce_lookbook', [/class="topbar hdr-masthead"/, /gh-shop-prod-grid/, /gh-badge/, /Shop collection/, /Browse categories/, /\$420/, /Nightkidz/]],
    [MAG, 'editorial_magazine', [/class="topbar hdr-masthead"/, /gh-pull/, /gh-mag-body/, /columns: 2/, /Read the story/, /The Explora Journal/, /3px double/]],
  ];
  for (const [bp, grammar, markers] of cases) {
    const r = inspectCompile(bp, { domain: 'example.com' });
    assert.equal(r.design.grammar, grammar, `${grammar}: inference`);
    const html = r.html;
    for (const re of markers) assert.ok(re.test(html), `${grammar}: missing ${re}`);
    assert.ok(html.includes(`data-grammar="${grammar}"`));
    assert.ok(html.includes(`data-header-style="${r.design.headerStyle}"`));
    assert.ok(HEADER_STYLES.includes(r.design.headerStyle));
    assert.ok(html.includes('<header class="topbar'));
    assert.ok(html.includes('data-display-font-requested="') && html.includes('data-body-font-requested="'));
    assert.ok(html.includes('data-paradigm="dom"'));
    assert.ok(html.includes('data-cta-source="grammar_default"'), `${grammar}: generic "Explore Work" must be reported as overridden`);
    // dev / brutalist / commerce need a real accent colour; a monochrome journal is legitimate.
    if (grammar !== 'editorial_magazine') {
      assert.ok(html.includes('data-accent-source="grammar_default"'), `${grammar}: achromatic accent must be reported`);
      assert.notEqual(r.design.accent, '#000000');
    } else {
      assert.equal(r.design.accent, '#000000');
      assert.equal(r.design.accentSource, 'blueprint');
    }
    assert.ok(!/Explore Work/.test(html), `${grammar}: "Explore Work" leaked on a non-studio page`);
    assert.ok(!/minimalist saas|product showcase|editorial studio|interactive story/i.test(html), `${grammar}: archetype token leaked into the page`);
    assert.ok(!/01 — /.test(html), `${grammar}: legacy eyebrow leaked`);
    assert.ok(html.includes('prefers-reduced-motion'));
    assert.ok(html.includes('@media (max-width: 640px)'));
    assertNoFabricatedCopy(grammar, html, bp);
  }
  // Serif display on dev/brutalist is constrained to the grammar's sans; commerce/magazine keep it.
  assert.ok(inspectCompile(SUPA).html.includes('data-display-source="grammar_constraint"'));
  assert.ok(inspectCompile(SUPA).html.includes("data-display-font-requested=\"Space Grotesk\""));
  assert.ok(inspectCompile(COLLINS).html.includes('data-display-source="grammar_constraint"'));
  assert.equal(inspectCompile(SHOP).design.displayFamily, 'Gloock');
  assert.equal(inspectCompile(MAG).design.displayFamily, 'Gloock');
  // The overridden display face is a REAL allowlisted font (so real_fonts_loaded still passes).
  assert.ok(inspectCompile(SUPA).html.includes('family=Space+Grotesk'));
  // Determinism
  assert.equal(inspectCompile(SHOP, { domain: 'nightkidz.shop' }).html, inspectCompile(JSON.parse(JSON.stringify(SHOP)), { domain: 'nightkidz.shop' }).html);
}

// 2) Forced grammar, legacy byte-identity, and the generic-blueprint guard
{
  for (const g of DESIGN_GRAMMARS) {
    const r = inspectCompile(SUPA, { grammar: g });
    assert.equal(r.design.grammar, g === 'swiss_monograph' ? 'swiss_monograph' : g);
    if (g !== 'swiss_monograph') {
      assert.equal(r.design.grammarSource, 'override');
      assert.ok(r.html.includes(`data-grammar="${g}"`));
      assertNoFabricatedCopy(`forced:${g}`, r.html, SUPA);
    }
  }
  const kuroish = mk({ brand: 'Kuro Studio', archetype: 'editorial_studio', hero: 'Architecture of Light', sub: 'Pavilions of shadow and timber.', heads: ['Pavilions', 'Material Ethos', 'Kyoto & Tokyo'] });
  assert.equal(resolveDesignGrammar(kuroish).grammar, 'swiss_monograph');
  assert.equal(compileBlueprintToHtml(kuroish), compileSwissMonograph(kuroish), 'auto → swiss must be the legacy renderer, byte-identical');
  assert.equal(compileBlueprintToHtml(SUPA, { grammar: 'legacy' }), compileSwissMonograph(SUPA));
  assert.ok(compileSwissMonograph(SUPA).includes('Explore Work'), 'legacy renderer is untouched');

  const generic: DesignBlueprint = {
    ...SUPA,
    archetype: 'minimalist_saas',
    brandName: 'Generic',
    composition: { ...SUPA.composition, heroStrategy: 'centered_text_cta', antiUniformGrid: false, sections: SUPA.composition.sections.map((s) => ({ ...s, layout: s.role === 'hero' ? 'centered_stack' : 'uniform_three_col_grid', equalRowGrid: s.role !== 'hero' })) },
  };
  const g = inspectCompile(generic);
  assert.equal(g.html, compileSwissMonograph(generic), 'collapsed/generic specs stay on the legacy renderer (generic_input baseline)');
  assert.equal(g.design.ctaLabel, 'Explore Work');
  assert.equal(g.design.accent, '#000000');
  assert.equal(g.design.displayFamily, 'Gloock');
}

// 3) Real images are used when present; contextual fallbacks can be switched off
{
  const withImg = JSON.parse(JSON.stringify(SUPA)) as DesignBlueprint;
  withImg.composition.sections[0]!.imageUrl = 'assets/hero.jpg';
  withImg.composition.sections[0]!.imageAlt = 'Dashboard';
  const html = inspectCompile(withImg).html;
  assert.ok(html.includes('src="assets/hero.jpg"'));
  assert.ok(html.includes('alt="Dashboard"'));
  assert.ok(!html.includes('class="spec-card"'), 'a real hero image replaces the schematic spec card');

  const raw = inspectCompile(SUPA, { contextualFallbacks: false }).html;
  assert.ok(raw.includes('Explore Work'));
  assert.ok(raw.includes('data-cta-source="blueprint"'));
  assert.ok(raw.includes('data-accent-source="blueprint"'));
  assert.ok(raw.includes('data-display-source="blueprint"'));
  assert.ok(raw.includes('data-display-font-requested="Gloock"'));
}

// 4) A showcase without items[] never renders an empty grid
{
  const noItems = JSON.parse(JSON.stringify(SUPA)) as DesignBlueprint;
  delete noItems.composition.sections[1]!.items;
  const html = inspectCompile(noItems).html;
  assert.ok(!/<div class="gh-dev-cards">\s*<\/div>/.test(html));
  assert.ok(html.includes('gh-statement-plate') || html.includes('gh-spec-table'));
  const shopNo = JSON.parse(JSON.stringify(SHOP)) as DesignBlueprint;
  delete shopNo.composition.sections[1]!.items;
  const shopHtml = inspectCompile(shopNo, { domain: 'nightkidz.shop' }).html;
  assert.ok(!/<div class="gh-shop-prod-grid">\s*<\/div>/.test(shopHtml));
  assert.ok(shopHtml.includes('gh-campaign'));
}

// 5) The blueprint's heroStrategy selects a hero variant INSIDE the grammar (it finally matters)
{
  const centred = JSON.parse(JSON.stringify(SUPA)) as DesignBlueprint;
  centred.composition.heroStrategy = 'monumental_type_stage';
  centred.composition.sections[0]!.hasMedia = false;
  const html = inspectCompile(centred).html;
  assert.ok(html.includes('gh-dev-hero gh-dev-centered'), 'type-led blueprint → centred dev hero (Supabase / Clerk / Railway)');
  assert.ok(html.includes('class="spec-card"'), 'the architectural spec card still renders, below the copy');
  const split = inspectCompile(SUPA).html;
  assert.ok(/<section[^>]*class="sec sec-hero gh-dev-hero"/.test(split), 'full-bleed infrastructure blueprint → split hero with spec card');
  assert.ok(!/<section[^>]*class="[^"]*gh-dev-centered/.test(split));
  // Headline text is unchanged by the accent span and the poster mark.
  const h1 = (h: string): string => /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(h)?.[1]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() ?? '';
  assert.equal(h1(split), 'Build in a weekend Scale to millions');
  assert.equal(h1(inspectCompile(COLLINS).html), 'Rewrite your worth.');
  assert.equal(h1(inspectCompile(SHOP, { domain: 'nightkidz.shop' }).html), 'Adapters for every stance');
}

// 6) WCAG AA contrast on accent surfaces (incl. brutalist yellow #ffd21f) & word-boundary truncation
{
  const brightYellow = JSON.parse(JSON.stringify(COLLINS)) as DesignBlueprint;
  brightYellow.theme.colors.accent = '#ffd21f';
  const html = inspectCompile(brightYellow, { grammar: 'brutalist_poster' }).html;
  const onAccent = /--on-accent:(#[0-9a-f]{6})/i.exec(html)?.[1];
  assert.ok(onAccent, 'brutalist_poster must emit --on-accent CSS variable');
  assert.ok(
    contrastRatio('#ffd21f', onAccent) >= 4.5,
    `--on-accent (${onAccent}) on #ffd21f must satisfy WCAG AA >= 4.5:1`,
  );
  assert.ok(html.includes('.grid-cta') && html.includes('color: var(--on-accent)'), '.grid-cta must use --on-accent instead of --ground');

  // Long description truncates on word boundary with ellipsis, never mid-word ("applica")
  const longSpec = JSON.parse(JSON.stringify(SUPA)) as DesignBlueprint;
  longSpec.composition.sections[1]!.items![0]!.description =
    'Supabase is an open-source PostgreSQL database platform that lets you build scalable web applications quickly.';
  const devHtml = inspectCompile(longSpec).html;
  assert.ok(!devHtml.includes('web applica<'), 'spec card must not clip mid-word');
  assert.ok(devHtml.includes('scalable web…'), 'spec card should truncate cleanly at word boundary');

  // Intra-grammar hero variety: AI platform renders centered stage; long-headline brutalist uses split poster
  const aiPlat = mk({
    brand: 'Seedance 2.5',
    archetype: 'minimalist_saas',
    hero: 'Seedance 2.5 — Text, Photo, Video & Audio to Vid',
    sub: 'Generative AI video API for developers.',
    heads: ['Pricing', 'API Reference', 'Contact'],
  });
  // Assert on the <section> class, never on a bare substring: the class names also occur in the
  // CSS, so `html.includes('gh-dev-centered')` is vacuously true for every variant.
  const heroClass = (h: string): string => /<section[^>]*class="sec sec-hero([^"]*)"/.exec(h)?.[1] ?? '';
  assert.ok(/gh-dev-centered/.test(heroClass(inspectCompile(aiPlat, { domain: 'reapi.ai', heroVariants: 'content' }).html)), 'content (opt-in): AI platform uses centered dev stage');
  assert.ok(!/gh-dev-centered/.test(heroClass(inspectCompile(aiPlat, { domain: 'reapi.ai' }).html)), 'default (strategy): full_bleed blueprint keeps the split dev hero');
  assert.ok(!/gh-dev-centered/.test(heroClass(inspectCompile(aiPlat, { domain: 'reapi.ai', heroVariants: 'strategy' }).html)), 'strategy: explicit');

  const longAgency = mk({
    brand: 'Mimosa',
    archetype: 'product_showcase',
    hero: 'Branding and creative agency in Berlin for bubblier futures',
    sub: 'Creative campaigns and brand identity.',
    heads: ['Case Studies', 'Clients', 'Contact'],
  });
  assert.ok(/gh-brut-split/.test(heroClass(inspectCompile(longAgency, { heroVariants: 'content' }).html)), 'content (opt-in): long-headline brutalist agency uses split poster hero');
  assert.ok(!/gh-brut-split/.test(heroClass(inspectCompile(longAgency).html)), 'default (strategy): stacked poster regardless of headline length');
}

// 7) Business sections (pricing, faq, cta_banner, metrics_strip) in every grammar — no invented copy
{
  const bizCases: Array<[string, DesignBlueprint, CompileOptions['grammar']]> = [
    ['dev', BUSINESS, undefined],
    ['brutalist', BUSINESS, 'brutalist_poster'],
    ['commerce', BUSINESS, 'commerce_lookbook'],
    ['magazine', BUSINESS, 'editorial_magazine'],
  ];
  for (const [label, bp, forced] of bizCases) {
    const html = compileBlueprintToHtml(bp, { domain: 'cinder.dev', grammar: forced });
    assert.ok(html.includes('id="sec_metrics" class="sec gh-overview"'), `${label}: explicit metrics strip`);
    assert.ok(html.includes('class="sec gh-sec gh-business gh-pricing"'), `${label}: pricing section`);
    assert.equal((html.match(/<article class="gh-plan" data-featured="true"/g) ?? []).length, 1, `${label}: exactly one featured plan`);
    assert.ok(html.includes('<span class="gh-plan-flag" style="background:#'), `${label}: featured flag`);
    assert.ok(html.includes('>Growth</span>'), `${label}: "(Popular)" stripped from the plan name`);
    assert.ok(html.includes('>Popular</span>'), `${label}: flag uses the blueprint's own word`);
    assert.ok(html.includes('>$89/mo<'), `${label}: price from meta`);
    assert.ok(html.includes('>Choose Starter<') && html.includes('>Choose Enterprise<'), `${label}: plan CTAs derived from plan names`);
    assert.equal((html.match(/<details class="gh-faq-item"/g) ?? []).length, 2, `${label}: native details per question`);
    assert.ok(html.includes('<summary class="gh-faq-q">Can I roll back after cutover?</summary>'), `${label}: question text`);
    assert.ok(html.includes('gh-business gh-cta'), `${label}: cta banner`);
    assert.ok(html.includes('>Start your project</a>'), `${label}: the section's own CTA wins over the grammar default`);
    // No invented copy: every heading/paragraph/anchor text is blueprint text or a grammar label.
    const known = new Set<string>();
    const add = (t: unknown): void => {
      const v = String(t ?? '').replace(/\s+/g, ' ').trim();
      if (v) known.add(v);
    };
    add(bp.brandName);
    for (const sec of bp.composition.sections) {
      add(sec.headline);
      add(sec.subcopy);
      add(sec.ctaLabel);
      for (const it of sec.items ?? []) {
        add(it.title);
        add(it.description);
      }
    }
    const labels = new Set(['Open menu', 'Close menu', 'Pricing', 'FAQ', 'Get in touch', 'Bag', 'Subscribe', 'Catalogue', 'Featured', 'Popular', 'Core Capabilities', 'Infrastructure', 'Developer platform', 'AI platform', 'Product platform', 'Growth', 'Starter', 'Enterprise', 'Catalogue']);
    for (const tag of ['h1', 'h2', 'h3', 'p', 'a', 'summary', 'button'] as const) {
      for (const raw of textOf(html, tag)) {
        const t = raw.replace(/ →$/, '').trim();
        // The footer colophon is "<brand> — <grammar label>" (both parts already allowed on their own).
        const colophon = /^(.+) — (.+)$/.exec(t);
        const ok =
          known.has(t) ||
          labels.has(t) ||
          /^Choose /.test(t) ||
          /^(?:Start building|View docs|Start a project|See the work|Shop collection|Browse categories|Read the story|Browse issues)$/.test(t) ||
          Boolean(colophon && colophon[1] === bp.brandName && labels.has(colophon[2]!)) ||
          // Nav labels are the leading words of a section headline (formatNavLabel).
          [...known].some((k) => k.startsWith(t + ' ')) ||
          // Overview tiles: "<index> <section headline> <truncated subcopy>", both from the blueprint.
          (() => {
            const m = /^(\d{2}) (.+)$/.exec(t);
            if (!m) return false;
            return bp.composition.sections.some((sec) => {
              const head = String(sec.headline ?? '').trim();
              const sub = String(sec.subcopy ?? '').replace(/\s+/g, ' ').trim();
              return m![2]!.startsWith(head) && (m![2] === head || (sub.length > 0 && m![2]!.length > head.length + 1 && sub.startsWith(m![2]!.slice(head.length + 1).replace(/…$/, ''))));
            });
          })();
        assert.ok(ok, `${label}: "${t}" is neither blueprint copy nor a grammar label`);
      }
    }
    assert.ok(!/\b\d+%\b|uptime|99\.99|billed yearly|free trial/i.test(textOf(html, 'p').join(' ') + textOf(html, 'span').join(' ')), `${label}: no invented metrics or policies`);
  }
  // A pricing/faq section without the content to render falls back to the grammar's own section.
  const empty = JSON.parse(JSON.stringify(BUSINESS)) as DesignBlueprint;
  empty.composition.sections[3]!.items = [];
  assert.ok(!compileBlueprintToHtml(empty, { domain: 'cinder.dev' }).includes('gh-business gh-pricing'), 'no empty pricing grid');
  // Legacy (Swiss) pages never get the menu or the grammar gates.
  const kuro = mk({ brand: 'Kuro Studio', archetype: 'editorial_studio', hero: 'Architecture of Light', sub: 'Pavilions of shadow and timber.', heads: ['Pavilions', 'Material Ethos', 'Kyoto & Tokyo'] });
  const kuroHtml = compileBlueprintToHtml(kuro, { domain: 'kuro.studio' });
  assert.ok(!kuroHtml.includes('menu-toggle') && !kuroHtml.includes('gh-business'), 'legacy renderer untouched by grammar features');
  // Mobile menu markup on every grammar page.
  assert.equal((html0(BUSINESS, 'cinder.dev').match(/class="menu-toggle"/g) ?? []).length, 1);
  assert.ok(html0(BUSINESS, 'cinder.dev').includes('id="site-menu" hidden'));
}

function html0(bp: DesignBlueprint, domain: string): string {
  return compileBlueprintToHtml(bp, { domain });
}

console.log('design-grammars.test.ts: ALL 7 SUITES PASSED');
