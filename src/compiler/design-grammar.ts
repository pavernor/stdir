/**
 * Compositional Design Grammars — resolution layer (pure, no DOM, no side effects).
 *
 * Why this exists: the `design-lora-03/v3.1` audit showed that pages for a Postgres
 * platform and a streetwear shop rendered as the same "architecture studio" sheet. The
 * compiler had exactly one aesthetic family (Swiss hairline monograph) and the archetype
 * field never reached the DOM. Five grammars give the compiler five genuinely different
 * DOM/CSS families:
 *
 *   swiss_monograph     architecture / gallery / portfolio — the existing renderer, unchanged
 *   dev_bento_spec      SaaS / devtool — floating pill nav, split hero with a terminal/spec
 *                       card, metrics strip, accent-coded bento features, "Start building"
 *   brutalist_poster    agency / culture / music — bordered-grid nav, giant uppercase poster
 *                       hero, duotone colour bands, marquee, offset pill buttons
 *   commerce_lookbook   retail / streetwear — announcement + centred masthead, campaign hero,
 *                       product lookbook with edition/price badges, "Shop collection"
 *   editorial_magazine  media / journal — double-rule masthead, lead-story hero, pull quote,
 *                       multi-column article body
 *
 * Resolution order for every knob is `blueprint explicit field` → `inferred from content` →
 * `grammar default`. In Tahap A the model never emits the explicit field, so the compiler
 * infers; every inference and every fallback is reported in the result so an evaluation can
 * count how often the compiler had to override the model (that count is the Tahap B target).
 */

import type { DesignBlueprint } from './blueprint-compiler.js';

export type DesignGrammar =
  | 'swiss_monograph'
  | 'dev_bento_spec'
  | 'brutalist_poster'
  | 'commerce_lookbook'
  | 'editorial_magazine';

export type HeaderStyle = 'minimal_bar' | 'centered_masthead' | 'floating_pill' | 'bordered_grid';
export type ColorPersonality = 'warm_archival' | 'chromatic_accent' | 'bold_duotone' | 'dark_technical';

export const DESIGN_GRAMMARS: readonly DesignGrammar[] = [
  'swiss_monograph',
  'dev_bento_spec',
  'brutalist_poster',
  'commerce_lookbook',
  'editorial_magazine',
];
export const HEADER_STYLES: readonly HeaderStyle[] = ['minimal_bar', 'centered_masthead', 'floating_pill', 'bordered_grid'];
export const COLOR_PERSONALITIES: readonly ColorPersonality[] = [
  'warm_archival',
  'chromatic_accent',
  'bold_duotone',
  'dark_technical',
];

export type Industry = 'architecture_gallery' | 'devtool_saas' | 'agency_culture' | 'commerce' | 'editorial_media';

export interface GrammarResolution {
  grammar: DesignGrammar;
  grammarSource: 'blueprint' | 'inferred' | 'override';
  /** Winning lexicon score (archetype prior included). Low = weak evidence; see `confidence`. */
  grammarScore: number;
  runnerUp: { grammar: DesignGrammar; score: number } | null;
  /** (top − runnerUp) / top in [0,1]: 1 = unanimous, ~0 = coin flip between two grammars. */
  confidence: number;
  /** Matched lexicon terms, most heavily weighted first — the "why" of the decision. */
  signals: string[];
  industry: Industry;
  /** Human-facing eyebrow label. Never the raw archetype token ("01 — MINIMALIST SAAS"). */
  industryLabel: string;
  headerStyle: HeaderStyle;
  headerSource: 'blueprint' | 'grammar_default';
  colorPersonality: ColorPersonality;
}

export interface GrammarDesign extends GrammarResolution {
  /** Hero CTA actually rendered. */
  ctaLabel: string;
  ctaSource: 'blueprint' | 'grammar_default';
  /** Secondary (ghost) CTA label; empty string when the grammar has none. */
  secondaryCta: string;
  /** Accent actually rendered. */
  accent: string;
  accentSource: 'blueprint' | 'grammar_default';
  displayFamily: string;
  typographySource: 'blueprint' | 'grammar_constraint';
  /** Short brand for nav/masthead: "Seedance 2.5 — Text, Photo…" → "Seedance 2.5". */
  shortBrand: string;
}

// ---------------------------------------------------------------------------
// Lexicon — industry vocabulary, calibrated on the 122 TRAINING domains only.
// ---------------------------------------------------------------------------

type Lex = ReadonlyArray<readonly [RegExp, number]>;

const LEX: Record<DesignGrammar, Lex> = {
  dev_bento_spec: [
    [/\bapis?\b/, 3],
    [/\bsdk\b/, 3],
    [/\bopen[- ]source\b/, 2.5],
    [/\bpostgres(?:ql)?\b|\bdatabases?\b|\bmigrations?\b|\breplicas?\b|\bclusters?\b/, 2.5],
    [/\bserverless\b|\binfrastructure\b|\bhosting\b/, 2.5],
    [/\bdevelopers?\b/, 2.5],
    [/\bdocs\b|\bdocumentation\b/, 2.5],
    [/\bllms?\b|\binference\b|\bfine[- ]?tun(?:e|ed|ing)\b/, 2.5],
    [/\bstatic site\b|\bsite generator\b|\bheadless\b/, 2.5],
    [/\bno[- ]code\b|\blow[- ]code\b/, 2.5],
    [/\bai[ -](?:model|models|tool|tools|platform|generator|photo|image|video|video editor|editor|engine|powered|driven)\b|\bgenerative ai\b|\bgenerative models?\b/i, 2.2],
    [/\bdeploy(?:ment|ments|ing|s)?\b/, 2],
    [/\bcli\b|\bnpm\b|\bgithub\b|\bpackages?\b/, 2],
    [/\bauth(?:entication)?\b|\bstorage\b|\bendpoints?\b/, 2],
    [/\blatency\b|\bthroughput\b|\buptime\b|\bbenchmark/, 2],
    [/\bframeworks?\b|\blibraries\b|\bruntime\b/, 2],
    [/\bsaas\b|\bcloud\b|\bpipelines?\b/, 2],
    [/\bbuild (?:in|faster|with|and|your)\b|\bship (?:faster|in|sooner)\b|\bscale to\b|\bstart building\b|\bget started\b/i, 2],
    [/\brealtime\b|\breal[- ]time\b/, 1.5],
    [/\bpricing\b|\bper (?:month|seat|request)\b/, 1.5],
    [/\bworkflows?\b|\bautomation\b|\bdashboards?\b|\banalytics\b|\bmonitoring\b/, 1.5],
    [/\bintegrations?\b|\bconnectors?\b|\bwebhooks?\b|\bsync\b/, 1.5],
    [/\bagents?\b/i, 1.2],
    [/\btokens?\b|\bcaches?\b|\bqueues?\b/, 1],
    [/\btech(?:nology)? partner\b|\bsoftware\b|\bweb development\b|\bapp development\b|\bproduct development\b|\bplatform\b/i, 1.5],
    [/\bproductivity\b|\blauncher\b|\bdesktop app\b|\bdownload for (?:mac|windows|ios|android)\b|\bkeyboard shortcuts?\b|\bplugins?\b|\bextensions?\b|\bkeyboard-driven\b/i, 1.5],
  ],
  commerce_lookbook: [
    [/\bshops?\b|\bshopify\b|\bstores?\b|\be[- ]?store\b/i, 3],
    [/\bcarts?\b|\bcheckout\b|\badd to cart\b|\bbuy now\b|\bbag\b/, 3],
    [/\blookbook\b|\bapparel\b|\bclothing\b|\bwomenswear\b|\bmenswear\b|\bstreetwear\b|\bsneakers\b|\bhoodies?\b|\bt[- ]?shirts?\b|\bjackets?\b|\bdenim\b|\btracksuits?\b/i, 3],
    [/\bshipping\b|\bin stock\b|\bsold out\b|\bpre[- ]?order\b|\bsize guide\b|\bfree returns?\b|\bmoney[- ]back guarantee\b/i, 3],
    [/\bprice[ds]?\b|\bpricing\b|[$€£¥]\s?\d|\d+\s?[$€£¥]/, 2.5],
    [/\bcollections?\b/i, 2],
    [/\bstreetwear\b|\bvintage\b|\bmerchandise\b|\baccessories\b|\bautomotive\b|\bparts\b|\bgoods\b|\blifestyle\b/i, 2],
    [/\border (?:now|online)\b|\bcheckout\b|\bbasket\b/i, 2],
    [/\bfragrances?\b|\bwatches?\b|\bjewell?ery\b|\bhandbags?\b|\bsunglasses\b|\bcosmetics\b|\bskincare\b|\bbeauty\b|\bmakeup\b|\bhaircare\b|\bsneaker\b/i, 2],
    [/\beditions?\b|\bdrops?\b|\bnew arrivals\b|\bbest[- ]sellers?\b|\bcatalog(?:ue)?\b|\bseasonal\b/i, 1.5],
    [/\bwear\b|\boutfits?\b|\bgear\b|\baccessor(?:y|ies)\b|\bsizes?\b/i, 1.5],
    [/\bshop now\b|\bshop (?:the|all|new)\b|\bbrowse\b/i, 2],
  ],
  brutalist_poster: [
    [/\bagency\b|\bagence\b|\bagentur\b/i, 2.5],
    [/\bcreative developer\b|\bcreative engineer\b/i, 2.5],
    [/\bcreative (?:agency|studio|director|partner|house|collective)\b|\bdesign agency\b|\bdigital agency\b|\bweb agency\b|\bdigitalagentur\b|\bdigital[- ]first\b|\bdesign (&|and) (?:development|technology|branding)\b/i, 2.5],
    [/\brebrand(?:ing)?\b|\bbrand (?:identity|company|design|partners?|agency)\b|\bbranding\b|\bbrand experience\b/i, 2.5],
    [/\bfestivals?\b|\bconcerts?\b|\btour\b|\balbums?\b|\bbands?\b|\bmixtape|\bsingles?\b|\bremix|\bdj\b|\brecord label|\bupcoming shows?\b|\bon tour\b|\bmerch\b|\belectronic artist\b/i, 2.5],
    [/\bawards?\b|\bof the year\b|\baward[- ]winning\b|\bgrand prix\b|\blions?\b|\bd&ad\b|\bwebby\b|\badebug\b/i, 2.5],
    [/\bmarketing\b|\bseo\b|\bgoogle ads\b|\bcampaigns?\b|\bsocial ads\b|\bwerbefilm\b|\badvertising\b|\bcopywriting\b/i, 2.2],
    [/\bmusicians?\b|\bartists?\b|\bsinger\b|\brappers?\b|\bactor\b|\bactress\b/i, 2],
    [/\bfilms?\b|\bfilm production\b|\bproduction(?:s)?\b|\bdocumentary\b|\bdirectors?\b|\bproducers?\b|\bphotographers?\b|\bcinema(?:tography|tographer)?\b|\bvideo production\b/i, 2],
    [/\bculture\b|\bcultural\b|\bunderground\b|\bclubs?\b|\bnightlife\b|\bparties\b|\blabel\b|\bmanagement\b|\btalent\b/i, 2],
    [/\bcase studies\b|\bclients?\b|\bpartners?\b|\bservices\b|\bprojects?\b|\bportfolio\b|\bselected work\b|\bthe work\b/i, 1.2],
    [/\bstudios?\b|\bcollective\b|\bcrew\b|\bteam\b/i, 1],
    [/\bhello\b|\bhi\b|\bwe are\b|\bwe're\b|\bwe work\b|\bjoin\b|\blet'?s\b/i, 0.8],
  ],
  editorial_magazine: [
    [/\bjournal\b|\bmagazine\b|\bperiodical\b|\bzine\b/i, 3],
    [/\bissues?\b|\bvolumes?\b|\bissue no\b|\bvol\.\s?\d|\bno\.\s?\d|\(\s*n[°º]\s*\d+\s*\)/i, 2],
    [/\bessays?\b|\binterviews?\b|\bprofiles?\b|\bcolumns?\b|\bopinion\b|\bop[- ]eds?\b|\banalysis\b|\bdispatch(?:es)?\b|\breport(?:s|ing)?\b|\blong[- ]reads?\b/i, 2],
    [/\bstor(?:y|ies)\b|\bfeatures?\b/i, 1.2],
    [/\bnewsletter\b|\bsubscribe\b|\bread (?:more|the|next|the full)\b|\bblog\b|\barticles?\b|\bwritings?\b|\bcontributor|\bcorrespondent\b|\beditor(?:ial)? (?:team|board|staff)\b/i, 2],
    [/\bweekly\b|\bmonthly\b|\bquarterly\b|\bdaily\b|\bpublish(?:ed|es)?\b|\bpress\b/i, 1.5],
    [/\bseason\b|\beditions?\b|\bexplora\b/i, 1],
    [/\bnotes\b|\breflections?\b|\bthoughts\b|\bdiary\b|\bjournals?\b/i, 1.2],
  ],
  swiss_monograph: [
    [/\barchitect(?:ure|ural|s)?\b|\bpavilions?\b|\bresidences?\b|\binteriors?\b|\blandscape|\burbanism\b|\bmasterplan|\bcivic\b|\btimber\b|\bconcrete\b|\bspatial\b|\bglazing\b|\bfacade|\brenovation|\bconstructor|\bbuilt environ|\bstructural engineering\b/i, 3],
    [/\bgaller(?:y|ies)\b|\bmuseum\b|\bexhibitions?\b|\barchive\b|\barchivio\b|\bmonograph|\bcollection\b|\bdrawings?\b|\bspecimens?\b/i, 2],
    [/\bpractice\b|\bselected (?:work|works|projects|exhibitions|commissions)\b|\bbuilt works\b|\bcommission|\bresidential\b|\bpublic\b|\bportfolio\b/i, 1.5],
    [/\bmaterial(?:s)?\b|\bcraft(?:s|smanship)?\b|\blight\b|\bproportion|\bobjects?\b|\btableware|\bceramics?\b|\blinen\b|\btypefaces?\b|\btypography|\bfoundry\b|\bwood\b|\bstone\b|\bclay\b|\bglaze|\bkiln\b/i, 1.5],
    [/\btea\b|\bcoffee|\brestaurant|\bhotel|\bhouse\b|\bchapel\b|\bkyoto\b|\bzen\b|\bbar\b|\bbakery|\broaster/i, 1.2],
    [/\bquiet\b|\bcalm\b|\brestraint|\bminimal|\bslow\b|\bendur/i, 1],
    [/\bstudio\b|\batelier\b|\bworks\b/i, 1],
    [/\bmachinery\b|\bindustrial\b|\bequipment\b|\binstruments?\b|\boptics?\b|\bhardware\b|\brobotics\b|\bmanufactur/i, 1.5],
  ],
};

const ARCHETYPE_PRIOR: Record<string, Partial<Record<DesignGrammar, number>>> = {
  minimalist_saas: { dev_bento_spec: 1.5 },
  technical_product: { dev_bento_spec: 0.5, swiss_monograph: 0.3 },
  interactive_story: { brutalist_poster: 1.2 },
  editorial_studio: { swiss_monograph: 0.6, brutalist_poster: 0.3 },
  luxury_brand: { swiss_monograph: 0.5, commerce_lookbook: 0.5 },
  portfolio: { swiss_monograph: 1.0 },
  product_showcase: { dev_bento_spec: 0.3, commerce_lookbook: 0.3, swiss_monograph: 0.2 },
};

const ARCHETYPE_FALLBACK: Record<string, DesignGrammar> = {
  minimalist_saas: 'dev_bento_spec',
  technical_product: 'swiss_monograph',
  interactive_story: 'brutalist_poster',
  editorial_studio: 'swiss_monograph',
  luxury_brand: 'swiss_monograph',
  portfolio: 'swiss_monograph',
  product_showcase: 'swiss_monograph',
};

const GRAMMAR_INDUSTRY: Record<DesignGrammar, Industry> = {
  swiss_monograph: 'architecture_gallery',
  dev_bento_spec: 'devtool_saas',
  brutalist_poster: 'agency_culture',
  commerce_lookbook: 'commerce',
  editorial_magazine: 'editorial_media',
};

export const HEADER_DEFAULT: Record<DesignGrammar, HeaderStyle> = {
  swiss_monograph: 'minimal_bar',
  dev_bento_spec: 'floating_pill',
  brutalist_poster: 'bordered_grid',
  commerce_lookbook: 'centered_masthead',
  editorial_magazine: 'centered_masthead',
};

/** Minimum winning score before the decision is trusted over the archetype fallback. */
const MIN_TRUSTED_SCORE = 2;

function upperShare(bp: DesignBlueprint): number {
  let letters = 0;
  let upper = 0;
  for (const s of bp.composition.sections) {
    for (const ch of String(s.headline ?? '')) {
      if (/[a-z]/i.test(ch)) {
        letters++;
        if (ch !== ch.toLowerCase()) upper++;
      }
    }
  }
  return letters >= 8 ? upper / letters : 0;
}

export interface GrammarCandidate {
  grammar: DesignGrammar;
  score: number;
  hits: string[];
}

/**
 * How much each blueprint field counts toward industry evidence. Brand + hero copy are
 * the brief's voice; far section headlines are mostly navigation furniture ("Journal",
 * "Contact", "Practice & Method") that every discipline shares, so they count ~1/3.
 */
const FIELD_WEIGHT: Record<string, number> = {
  title: 1,
  heroHeadline: 1,
  heroSub: 0.9,
  heroCta: 0.8,
  secHeadline: 0.35,
  secSub: 0.5,
  secCta: 0.5,
  itemTitle: 0.7,
  itemMeta: 0.3,
  itemDesc: 0.45,
};

/**
 * Boilerplate the dataset builder inserts into almost every brief (`build_dataset_v3.py`:
 * `["Selected Work", "Practice & Method", "Journal", "Contact"]`, the "Selected commission
 * exploring craft, proportion…" fallback, and `items[].meta = "01 · <archetype>"`). None of
 * it is site content; left in, it matches the architecture lexicon and the archetype's own
 * words, which would make the decision circular. Removed before matching.
 */
const TEMPLATE_FIELD_RE =
  /^(?:selected work|practice & method|journal|contact|get in touch|home|menu)\.?$/i;
const TEMPLATE_PREFIX_RE =
  /^(?:selected commission exploring|measured system design balancing|tactile material and interaction research|spatial and typographic architecture developed)/i;
const META_INDEX_RE = /^\d{1,2}\s*[·.]\s*\S+/;
const META_YEAR_RE = /^\d{4}\s*[·.]\s*(?:primary study|editorial|spatial)$/i;
const FALLBACK_TITLE_RE = /\s(?:monograph i|archive edition|field specimen)$/i;

function sanitizeField(text: string, archetype: string, key: string): string {
  let t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (TEMPLATE_FIELD_RE.test(t)) return '';
  if (TEMPLATE_PREFIX_RE.test(t)) return '';
  if (key === 'itemMeta' && (META_INDEX_RE.test(t) || META_YEAR_RE.test(t))) return '';
  if (key === 'itemTitle' && FALLBACK_TITLE_RE.test(t)) return '';
  if (archetype) {
    const phrase = archetype.replace(/_/g, ' ');
    t = t.replace(new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ');
  }
  return t.trim();
}

function blueprintFields(bp: DesignBlueprint): Array<{ key: string; text: string; weight: number }> {
  const out: Array<{ key: string; text: string; weight: number }> = [];
  const archetype = String(bp.archetype ?? '');
  const push = (key: string, text: unknown): void => {
    const t = sanitizeField(String(text ?? ''), archetype, key);
    if (t) out.push({ key, text: t, weight: FIELD_WEIGHT[key] ?? 0.5 });
  };
  push('title', bp.brandName);
  const hero = bp.composition.sections.find((s) => s.role === 'hero') ?? bp.composition.sections[0];
  if (hero) {
    push('heroHeadline', hero.headline);
    push('heroSub', hero.subcopy);
    push('heroCta', hero.ctaLabel);
  }
  for (const s of bp.composition.sections) {
    if (s === hero) continue;
    push('secHeadline', s.headline);
    push('secSub', s.subcopy);
    push('secCta', s.ctaLabel);
  }
  for (const s of bp.composition.sections) {
    for (const it of s.items ?? []) {
      push('itemTitle', it.title);
      push('itemMeta', it.meta);
      push('itemDesc', it.description);
    }
  }
  return out;
}

/** Whole blueprint as one text blob (used only for sub-industry labelling). */
function blueprintText(bp: DesignBlueprint): string {
  return [String(bp.brandName ?? ''), ...blueprintFields(bp).map((f) => f.text)].join('\n');
}

/** Score every grammar against the blueprint's own copy. Deterministic; no model call. */
export function scoreGrammars(
  bp: DesignBlueprint,
  hints: { domain?: string } = {},
): Record<DesignGrammar, GrammarCandidate> {
  const fields = blueprintFields(bp);
  const domain = String(hints.domain ?? '').toLowerCase();
  const out = {} as Record<DesignGrammar, GrammarCandidate>;
  for (const g of DESIGN_GRAMMARS) {
    let score = 0;
    const hits: string[] = [];
    for (const [re, w] of LEX[g]) {
      let term = 0;
      let example = '';
      // Always case-insensitive: briefs capitalise ("Database Safety", "Developers").
      const gx = new RegExp(re.source, 'gi');
      for (const f of fields) {
        // Cap each field at 2 matches so one repeated word cannot dominate.
        const m = f.text.match(gx) ?? [];
        const n = Math.min(2, m.length);
        if (n > 0) {
          term += n * w * f.weight;
          if (!example) example = m[0]!;
        }
      }
      if (term > 0) {
        score += term;
        hits.push(`"${example}"(+${Math.round(term * 10) / 10})`);
      }
    }
    const prior = ARCHETYPE_PRIOR[String(bp.archetype ?? '').toLowerCase()]?.[g] ?? 0;
    if (prior) {
      score += prior;
      hits.push(`archetype:${bp.archetype}(+${prior})`);
    }
    out[g] = { grammar: g, score: Math.round(score * 100) / 100, hits };
  }
  // Poster culture announces itself in caps: "LEGACY IN MOTION TOUR", "JOIN THE LOOP".
  if (upperShare(bp) >= 0.6) {
    out.brutalist_poster.score += 1.5;
    out.brutalist_poster.hits.push('caps-headlines(+1.5)');
  }
  if (domain) {
    if (/\.(?:shop|store)$/.test(domain)) {
      out.commerce_lookbook.score += 3;
      out.commerce_lookbook.hits.push(`tld:${domain}(+3)`);
    } else if (/\.(?:dev|app)$/.test(domain)) {
      out.dev_bento_spec.score += 1;
      out.dev_bento_spec.hits.push(`tld:${domain}(+1)`);
    }
  }
  return out;
}

const SUB_INDUSTRY: Record<DesignGrammar, ReadonlyArray<readonly [RegExp, string]>> = {
  swiss_monograph: [
    [/\btypeface|\btypography|\bfoundry|\btype design|\bbooks?\b|\bpublish|\bprint(?:ed)?\b|\bpress\b|\beditions?\b|\bcartograph|\bmaps?\b/i, 'Publishing'],
    [/\btea\b|\bcoffee|\broaster|\brestaurant|\bhotel|\bbakery|\bbar\b|\bchef\b/i, 'Hospitality'],
    [/\bgaller|\bmuseum|\bexhibit|\barchive|\bdrawings?\b|\bcollection\b/i, 'Exhibition'],
    [/\bceramic|\blinen|\btextile|\bwatch(?:making)?\b|\bglass\b|\bfurniture|\btableware|\bobjects?\b|\blight(?:ing)?\b|\bsound\b|\baudio|\boptics?\b|\blenses?\b|\binstruments?\b|\brobotics\b|\bmachinery\b/i, 'Objects & craft'],
    [/\barchitect|\bpavilion|\binterior|\burbanism|\blandscape|\bcivic\b|\bresidence|\btimber|\bconcrete|\bspatial|\bmasterplan|\bconstructor|\bbuilt\b/i, 'Architecture'],
    [/./, 'Studio'],
  ],
  dev_bento_spec: [
    [/\bai[ -]|generative|\bllms?\b|\binference|\bmodel/i, 'AI platform'],
    [/\bpostgres|\bdatabase|\bmigration|\bstorage|\bhosting/i, 'Infrastructure'],
    [/\bstatic site|\bsite generator|\bheadless|\bframework|\bruntime|\bopen[- ]source\b|\bcli\b|\bsdk\b|\bapi/i, 'Developer tools'],
    [/./, 'Product platform'],
  ],
  brutalist_poster: [
    [/\btour\b|\balbum|\bband\b|\bmixtape|\bdj\b|\brecord label|\belectronic|\bsinger|\brapper|\bupcoming shows?\b|\bmerch\b|\bmusic|\bfestival|\bconcert|\bclub|\bnightlife|\bep\b/i, 'Music & live'],
    [/\bfilm\b|\bdirector|\bproducer|\bphotograph|\bcinema|\bvideo production|\bwerbefilm|\bdocumentary/i, 'Production'],
    [/\bagency|\bagence|\bagentur|\bstudio|\bcollective|\bcreative|\bdesign|\bbrand|\bcampaign|\brebrand|\badvertising|\bmarketing/i, 'Creative agency'],
    [/./, 'Studio'],
  ],
  commerce_lookbook: [
    [/\bautomotive|\bparts\b|\bwheels?\b|\bgarage|\bmotoring/i, 'Automotive'],
    [/\bapparel|\bstreetwear|\bclothing|\bwear\b|\bhoodie|\bt[- ]?shirt|\bjacket|\bsneaker|\bdenim|\boutfit/i, 'Apparel'],
    [/./, 'Collection'],
  ],
  editorial_magazine: [
    [/\bfood|\brecipe|\bcuisine|\bculinary/i, 'Food writing'],
    [/\btravel|\bjourney|\btrip|\bdispatch|\babroad|\btour\b/i, 'Travel writing'],
    [/\bdesign|\barchitect|\bart\b|\bculture|\bphotograph|\bfilm\b/i, 'Culture'],
    [/./, 'Journal'],
  ],
};

const GRAMMAR_CTA: Record<DesignGrammar, readonly [string, string]> = {
  swiss_monograph: ['Explore Work', ''],
  dev_bento_spec: ['Start building', 'View docs'],
  brutalist_poster: ['Start a project', 'See the work'],
  commerce_lookbook: ['Shop collection', 'Browse categories'],
  editorial_magazine: ['Read the story', 'Browse issues'],
};

/** CTAs that say nothing about the industry — the model's "safe average" (19/21 in v3.1). */
const GENERIC_CTA_RE =
  /^(?:explore(?: \w+)?|learn more|view (?:work|more|all)|get started(?: today)?|read more|discover(?: \w+)?|see (?:our|all|more)\b.*|contact us|shop now|find out more|know more|go|start)$/i;

const GRAMMAR_ACCENT_PALETTE: Record<DesignGrammar, readonly string[]> = {
  swiss_monograph: ['#c84b31', '#2f5d50', '#7a5c2e', '#3b4a8c', '#8a3b5e', '#2d6a8f'],
  dev_bento_spec: ['#0f9d7a', '#6e5bef', '#e0533d', '#2f7df6', '#d98a1f', '#c23d8f'],
  brutalist_poster: ['#ff4d1c', '#1d5cff', '#ffd21f', '#19c37d', '#ff5fa2', '#7b3ff2'],
  commerce_lookbook: ['#c8102e', '#1f6f5b', '#b45309', '#2436a8', '#8b1e5b', '#2b6cb0'],
  editorial_magazine: ['#b4261a', '#1f4e79', '#6b4f1d', '#2d6a4f'],
};

/** Grammars whose display face must not be a text serif (a serif dev platform was the monoculture symptom). */
const DISPLAY_CLASS_CONSTRAINT: Partial<Record<DesignGrammar, readonly string[]>> = {
  dev_bento_spec: ['Space Grotesk'],
  brutalist_poster: ['Syne', 'Big Shoulders'],
};

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const SERIF_RE = /serif|garamond|playfair|didot|bodoni|caslon|georgia|times|gloock|crimson/i;

function isSerif(family: string): boolean {
  return SERIF_RE.test(String(family ?? '').toLowerCase());
}

// ---------------------------------------------------------------------------
// Public resolution API
// ---------------------------------------------------------------------------

export interface ResolveHints {
  domain?: string;
}

/** Read an explicit grammar choice the model may emit in Tahap B (`designGrammar`, string or object). */
function explicitGrammar(bp: DesignBlueprint): { grammar?: DesignGrammar; header?: HeaderStyle } {
  const raw = (bp as unknown as Record<string, unknown>).designGrammar;
  if (typeof raw === 'string' && (DESIGN_GRAMMARS as readonly string[]).includes(raw)) return { grammar: raw as DesignGrammar };
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    return {
      grammar: typeof o.grammar === 'string' && (DESIGN_GRAMMARS as readonly string[]).includes(o.grammar) ? (o.grammar as DesignGrammar) : undefined,
      header: typeof o.headerStyle === 'string' && (HEADER_STYLES as readonly string[]).includes(o.headerStyle) ? (o.headerStyle as HeaderStyle) : undefined,
    };
  }
  const comp = bp.composition as unknown as Record<string, unknown>;
  if (typeof comp.headerStyle === 'string' && (HEADER_STYLES as readonly string[]).includes(comp.headerStyle)) {
    return { header: comp.headerStyle as HeaderStyle };
  }
  return {};
}

/** Decide which grammar, header and colour personality a blueprint realises as. */
export function resolveDesignGrammar(bp: DesignBlueprint, hints: ResolveHints = {}): GrammarResolution {
  const explicit = explicitGrammar(bp);
  const scored = scoreGrammars(bp, hints);
  const ranked = DESIGN_GRAMMARS.map((g) => scored[g]).sort((a, b) => b.score - a.score || DESIGN_GRAMMARS.indexOf(a.grammar) - DESIGN_GRAMMARS.indexOf(b.grammar));
  const top = ranked[0]!;
  const runner = ranked[1]!;
  const archetype = String(bp.archetype ?? '').toLowerCase();

  let grammar: DesignGrammar;
  let source: GrammarResolution['grammarSource'];
  if (explicit.grammar) {
    grammar = explicit.grammar;
    source = 'blueprint';
  } else if (top.score >= MIN_TRUSTED_SCORE) {
    grammar = top.grammar;
    source = 'inferred';
  } else {
    grammar = ARCHETYPE_FALLBACK[archetype] ?? 'swiss_monograph';
    source = 'inferred';
  }
  const chosen = scored[grammar];
  const bestOther = DESIGN_GRAMMARS.filter((g) => g !== grammar)
    .map((g) => scored[g])
    .sort((a, b) => b.score - a.score)[0]!;
  const confidence = chosen.score > 0 ? Math.max(0, Math.min(1, (chosen.score - bestOther.score) / chosen.score)) : 0;

  const table = SUB_INDUSTRY[grammar];
  // Label from brand + hero only: far sections are template furniture (see FIELD_WEIGHT).
  const heroForLabel = bp.composition.sections.find((s) => s.role === 'hero') ?? bp.composition.sections[0];
  const text = [String(bp.brandName ?? ''), String(heroForLabel?.headline ?? ''), String(heroForLabel?.subcopy ?? '')].join('\n')
    || blueprintText(bp);
  const label = (table.find(([re]) => re.test(text)) ?? table[table.length - 1]!)[1];

  const dark = /dark|high_contrast/.test(String(bp.theme.surfaceMode ?? '').toLowerCase()) || isDark(bp.theme.colors.ground);
  const warm = labB(bp.theme.colors.ground) >= 5;
  const colorPersonality: ColorPersonality = resolveColorPersonality(grammar, { dark, warm, chromatic: isChromatic(bp.theme.colors.accent) });

  return {
    grammar,
    grammarSource: source,
    grammarScore: chosen.score,
    runnerUp: { grammar: bestOther.grammar, score: bestOther.score },
    confidence: Math.round(confidence * 1000) / 1000,
    signals: [...chosen.hits].sort((a, b) => Number(/\((\+[\d.]+)\)$/.exec(b)?.[1]?.slice(1) ?? 0) - Number(/\((\+[\d.]+)\)$/.exec(a)?.[1]?.slice(1) ?? 0)),
    industry: GRAMMAR_INDUSTRY[grammar],
    industryLabel: label,
    headerStyle: explicit.header ?? HEADER_DEFAULT[grammar],
    headerSource: explicit.header ? 'blueprint' : 'grammar_default',
    colorPersonality,
  };
}

function labB(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return 0;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16) / 255) as [number, number, number];
  const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [R, G, B] = [lin(r), lin(g), lin(b)] as [number, number, number];
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const y = f(R * 0.2126729 + G * 0.7151522 + B * 0.072175);
  const x = f((R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047);
  const z = f((R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883);
  // CIE L*a*b*: a* = 500(f_x - f_y) is the red-green axis, b* = 200(f_y - f_z) the yellow-blue one.
  // Only b* says warm/cool (higher = yellower); summing both let a saturated magenta (a* = +98,
  // b* = -61) pass as "warm" on the strength of its red-green axis alone.
  return 200 * (y - z);
}

function isDark(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16) / 255) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.4;
}

function isChromatic(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16) / 255) as [number, number, number];
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const s = mx === 0 ? 0 : (mx - mn) / mx;
  return s >= 0.2 && mx >= 0.18;
}

/** Surface facts the colour personality is derived from. */
export function colorContext(bp: DesignBlueprint): { dark: boolean; warm: boolean; chromatic: boolean } {
  return {
    dark: /dark|high_contrast/.test(String(bp.theme.surfaceMode ?? '').toLowerCase()) || isDark(bp.theme.colors.ground),
    warm: labB(bp.theme.colors.ground) >= 5,
    chromatic: isChromatic(bp.theme.colors.accent),
  };
}

export function resolveColorPersonality(
  grammar: DesignGrammar,
  ctx: { dark: boolean; warm: boolean; chromatic: boolean },
): ColorPersonality {
  if (grammar === 'brutalist_poster') return 'bold_duotone';
  if (ctx.dark) return 'dark_technical';
  if (grammar === 'dev_bento_spec') return 'chromatic_accent';
  if (grammar === 'commerce_lookbook') return ctx.warm ? 'warm_archival' : 'chromatic_accent';
  if (grammar === 'editorial_magazine') return 'warm_archival';
  return ctx.chromatic ? 'chromatic_accent' : 'warm_archival';
}

/** Shorten a page-title brand for nav use without CSS truncation ("Nightkidz - Authentic JDM Parts… | Ni"). */
export function shortBrand(brand: string, max = 26): string {
  const first = String(brand ?? '')
    .split(/\s+[—–|]\s+|\s+-\s+|\s*[|·]\s*/)[0]
    ?.trim() ?? '';
  const s = (first || String(brand ?? '').trim()).replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/**
 * Finalise the few design tokens the grammar may have to supply because the model's
 * choice was generic or contradicts the grammar. Every override is reported.
 * `contextualFallbacks: false` turns all of it off (pure blueprint fidelity).
 */
export function resolveGrammarDesign(
  bp: DesignBlueprint,
  res: GrammarResolution,
  opts: { contextualFallbacks?: boolean } = {},
): GrammarDesign {
  const on = opts.contextualFallbacks !== false;
  const brand = String(bp.brandName ?? '').trim();
  const hero = bp.composition.sections.find((s) => s.role === 'hero') ?? bp.composition.sections[0];
  const rawCta = String(hero?.ctaLabel ?? '').trim();
  const [defaultCta, secondary] = GRAMMAR_CTA[res.grammar];

  let ctaLabel = rawCta;
  let ctaSource: GrammarDesign['ctaSource'] = 'blueprint';
  const differsFromDefault = rawCta.toLowerCase() !== defaultCta.toLowerCase();
  if (!rawCta || (on && differsFromDefault && GENERIC_CTA_RE.test(rawCta))) {
    // Only report an override when the rendered label really changes ("Explore Work" on a
    // studio IS the grammar default — nothing was overridden).
    ctaLabel = defaultCta;
    ctaSource = 'grammar_default';
  }

  const rawAccent = String(bp.theme.colors.accent ?? '').trim();
  let accent = rawAccent;
  let accentSource: GrammarDesign['accentSource'] = 'blueprint';
  const needsChroma = res.grammar === 'brutalist_poster' || (res.colorPersonality !== 'warm_archival' && res.grammar !== 'swiss_monograph' && res.grammar !== 'editorial_magazine');
  if (on && needsChroma && rawAccent && !isChromatic(rawAccent)) {
    const pal = GRAMMAR_ACCENT_PALETTE[res.grammar];
    accent = pal[fnv1a(brand || res.grammar) % pal.length]!;
    accentSource = 'grammar_default';
  }

  const rawDisplay = String(bp.theme.typography.displayFamily ?? '').trim();
  let displayFamily = rawDisplay;
  let typographySource: GrammarDesign['typographySource'] = 'blueprint';
  const allowed = DISPLAY_CLASS_CONSTRAINT[res.grammar];
  if (on && allowed && rawDisplay && isSerif(rawDisplay)) {
    displayFamily = allowed[fnv1a(brand || res.grammar) % allowed.length]!;
    typographySource = 'grammar_constraint';
  }

  return {
    ...res,
    ctaLabel,
    ctaSource,
    secondaryCta: ctaSource === 'grammar_default' ? secondary : '',
    accent,
    accentSource,
    displayFamily,
    typographySource,
    shortBrand: shortBrand(brand),
  };
}
