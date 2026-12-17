/**
 * Brief-Fit / Grammar-Fit — does a design blueprint fit ITS brief? (blueprint-space, pure: no DOM,
 * no GPU, no model call.)
 *
 * Why this exists: `experiments/design-lora-03/rank_probe.ts` (2026-12-04) showed that the current
 * reward (`computeAntiGoodhartReward`, craft-v1, SigLIP) is blind to the brief. Asked to pick 1 of 4
 * sampled blueprints for a held-out brief, it matches the reference's font class 24% / surface mode
 * 38% of the time (a random pick: 23% / 47%) and keeps pulling the pick back to Gloock, because
 * every term of that reward is per-page craft and none of them reads the brief.
 *
 * This module scores the one question those rewards cannot ask. Four components, each reported on
 * its own so a ranker built from them can be audited:
 *
 *   contentFidelity   the blueprint carries the brief's content: every headline and subcopy of the
 *                     outline, the role sequence, and the brand as `brandName`
 *   designFit         the blueprint's design tokens (font class, surface mode, hero strategy,
 *                     grammar) are probable for THIS brief under a prior learned from the training
 *                     corpus — P(token | category, industry, nearest training briefs). This is the
 *                     "Grammar-Fit" of the brief: the grammar dimension of the same prior.
 *   selfConsistency  the blueprint's own `artDirection` prose agrees with its own tokens
 *   grammarFit       the compiler would not throw the model's decisions away (no grammar override
 *                     of the display face, the CTA or the accent)
 *
 * Fair-comparison rules this module lives by:
 *   - the reference blueprint of the brief being ranked is NEVER an input. The prior is fitted on
 *     the training corpus only; `excludeDomain` leaves a brief's own reference out (leave-one-out).
 *   - `designFit` is a probability used to RANK candidates of one brief, not a reward to train
 *     against: a model optimised on it would learn the corpus's category clichés (Goodhart).
 *   - what the brief cannot know is not scored. The dataset's briefs are zero-leakage by
 *     construction (`build_dataset.py`: "no hex, no fonts, no px sizes") and the reference's exact
 *     face inside a class is assigned from a hash of the domain (`build_dataset_v3.py`), so the
 *     prior scores the font CLASS and reports the exact face for diagnosis only.
 */
import { relLuminance, type DesignBlueprint } from '../compiler/blueprint-compiler.js';
import { DESIGN_GRAMMARS, resolveDesignGrammar, resolveGrammarDesign, type DesignGrammar } from '../compiler/design-grammar.js';
import { blueprintDistance, fontClass, sequenceDistance, type FontClass } from './design-diversity.js';
import { CANONICAL_HERO_STRATEGIES, V3_ALLOWLIST_FONTS } from './design-reward.js';

// ---------------------------------------------------------------------------
// Design tokens — the decisions a brief can have an opinion about
// ---------------------------------------------------------------------------

export type DesignDim = 'fontClass' | 'surfaceMode' | 'heroStrategy' | 'grammar' | 'displayFont';

/** Every value a dimension can take that the corpus knows; anything else gets the floor probability. */
export const DIM_VALUES: Record<DesignDim, readonly string[]> = {
  fontClass: ['serif', 'sans', 'mono', 'condensed', 'display'],
  surfaceMode: ['light', 'dark', 'high_contrast'],
  heroStrategy: [...CANONICAL_HERO_STRATEGIES],
  grammar: [...DESIGN_GRAMMARS],
  displayFont: [...V3_ALLOWLIST_FONTS],
};

export interface DesignTokens {
  displayFont: string;
  fontClass: FontClass;
  surfaceMode: string;
  heroStrategy: string;
  grammar: DesignGrammar;
}

const norm = (s: unknown): string => String(s ?? '').trim().toLowerCase();
const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

export function designTokens(bp: DesignBlueprint, hints: { domain?: string } = {}): DesignTokens {
  const displayFont = norm(bp.theme.typography.displayFamily);
  return {
    displayFont,
    fontClass: fontClass(displayFont),
    surfaceMode: norm(bp.theme.surfaceMode) || 'light',
    heroStrategy: norm(bp.composition.heroStrategy),
    grammar: resolveDesignGrammar(bp, hints).grammar,
  };
}

// ---------------------------------------------------------------------------
// Brief parsing — both prompt formats of the v3 / v3.1 dataset
// ---------------------------------------------------------------------------

export interface BriefOutlineItem {
  role: string;
  headline: string;
  subcopy: string;
}

export interface ParsedBrief {
  /** `Brand / Page Title:` — the brand the page must carry. */
  brand: string;
  /** `Category:` as written ("product showcase"). */
  category: string;
  /** The same category as an archetype token ("product_showcase"). */
  archetype: string;
  outline: BriefOutlineItem[];
  designGoal: string;
  /** The `--upgrade` prompt (a generic-blueprint summary and a critique follow the design goal). */
  upgrade: boolean;
  /** Brand + outline copy: the part of the prompt that says what the site is about. */
  text: string;
}

const BRAND_RE = /^Brand \/ Page Title:\s*(.+)$/;
const CATEGORY_RE = /^Category:\s*(.+)$/;
const OUTLINE_HEAD_RE = /^Content Outline \((\d+) sections\):/;
const OUTLINE_ITEM_RE = /^\s*-\s*([a-z_]+):\s*"(.*)"\s*(?:\((.*)\))?$/i;
const DESIGN_GOAL_RE = /^Design Goal:\s*(.*)$/;

export function parseBrief(text: string): ParsedBrief {
  const lines = String(text ?? '').split(/\r?\n/);
  const find = (re: RegExp): string => lines.map((l) => re.exec(l)?.[1]).find((m) => m !== undefined)?.trim() ?? '';
  const brand = find(BRAND_RE);
  const category = find(CATEGORY_RE).toLowerCase();
  const designGoal = find(DESIGN_GOAL_RE);
  const outline: BriefOutlineItem[] = [];
  let inOutline = false;
  for (const line of lines) {
    if (OUTLINE_HEAD_RE.test(line)) {
      inOutline = true;
      continue;
    }
    if (!inOutline) continue;
    const m = OUTLINE_ITEM_RE.exec(line);
    if (!m) {
      if (line.trim()) inOutline = false; // the outline ends at the first non-empty, non-item line
      continue;
    }
    outline.push({ role: norm(m[1]), headline: m[2]!.trim(), subcopy: (m[3] ?? '').trim() });
  }
  return {
    brand,
    category,
    archetype: category.replace(/\s+/g, '_'),
    outline,
    designGoal,
    upgrade: /CURRENT GENERIC BLUEPRINT SUMMARY/.test(text),
    text: [brand, ...outline.map((o) => `${o.headline} ${o.subcopy}`)].join('\n'),
  };
}

const words = (s: string): string[] =>
  s
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

/** True when both copies are equal, or the shorter one is the start of the longer one. */
function copyMatch(a: string, b: string, minPrefixTokens: number): boolean {
  const wa = words(a);
  const wb = words(b);
  if (!wa.length || !wb.length) return false;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (short.length === long.length) return short.every((w, i) => w === long[i]);
  return short.length >= minPrefixTokens && short.every((w, i) => w === long[i]);
}

/** The industry the brief itself announces, read with the compiler's lexicon (no model, no reference). */
export function briefIndustry(brief: ParsedBrief, hints: { domain?: string } = {}): DesignGrammar {
  const pseudo: DesignBlueprint = {
    version: 'design-intent/1.0',
    brandName: brief.brand,
    archetype: brief.archetype,
    artDirection: '',
    theme: {
      surfaceMode: 'light',
      colors: { ground: '#ffffff', surface: '#f5f5f5', ink: '#111111', muted: '#666666', accent: '#1a1a1a' },
      typography: { displayFamily: 'Work Sans', bodyFamily: 'Work Sans', scalePx: [16, 88], scaleRatio: 5.5, displayWeight: 500, bodyWeight: 400, displayTrackingEm: -0.02 },
    },
    composition: {
      scrollDepthScreens: 4,
      heroStrategy: 'full_bleed_overlay',
      aboveFoldMediaRatio: 0,
      antiUniformGrid: true,
      sectionGapPx: 112,
      sections: brief.outline.map((o, i) => ({
        id: `brief_${i}`,
        role: o.role,
        layout: 'editorial_stack',
        heightScreens: 1,
        surface: 'ground',
        headlinePx: 48,
        headline: o.headline,
        subcopy: o.subcopy,
        hasMedia: false,
        mediaStyle: 'none',
        cardCount: 0,
        equalRowGrid: false,
        motion: 'static',
      })),
    },
    kinetics: { paradigm: 'dom', motionDensity: 'minimal', hasMidpagePin: false, parallaxLayers: 0 },
  };
  return resolveDesignGrammar(pseudo, hints).grammar;
}

// ---------------------------------------------------------------------------
// 1) Content fidelity — does the blueprint deliver the brief's content?
// ---------------------------------------------------------------------------

export interface ContentFidelity {
  /** Mean of the four sub-scores that apply (0..1). */
  score: number;
  headlineCoverage: number;
  subcopyCoverage: number;
  /** 1 − sequence distance between the outline's roles and the blueprint's section roles. */
  roleFidelity: number;
  /** 1 when `brandName` is the brief's brand and not the hero headline; null when the brief names none. */
  brand: number | null;
  missingHeadlines: string[];
  missingSubcopy: string[];
}

const BRAND_SPLIT_RE = /\s*[|—–·]\s*|\s+-\s+/;

/** The name is the brand (or one of its parts, or how the truncated title starts). */
function isBrandOf(name: string, brand: string): boolean {
  const wn = words(name);
  const wb = words(brand);
  if (!wn.length || !wb.length) return false;
  if (wn.join(' ') === wb.join(' ')) return true;
  const isPrefix = (a: string[], b: string[]): boolean => a.length >= Math.min(2, b.length) && a.every((w, i) => w === b[i]);
  if (isPrefix(wn, wb) || isPrefix(wb, wn)) return true;
  return brand
    .split(BRAND_SPLIT_RE)
    .some((seg) => {
      const ws = words(seg);
      return ws.length > 0 && ws.join(' ') === wn.join(' ');
    });
}

export function contentFidelity(brief: ParsedBrief, bp: DesignBlueprint): ContentFidelity {
  const sections = bp.composition?.sections ?? [];
  const missingHeadlines = brief.outline.filter((o) => !sections.some((s) => copyMatch(o.headline, s.headline ?? '', 3))).map((o) => o.headline);
  const withSub = brief.outline.filter((o) => words(o.subcopy).length > 0);
  const missingSubcopy = withSub.filter((o) => !sections.some((s) => copyMatch(o.subcopy, s.subcopy ?? '', 4))).map((o) => o.subcopy);
  const headlineCoverage = brief.outline.length ? 1 - missingHeadlines.length / brief.outline.length : 1;
  const subcopyCoverage = withSub.length ? 1 - missingSubcopy.length / withSub.length : 1;

  let brand: number | null = null;
  if (brief.brand) {
    const name = String(bp.brandName ?? '').trim();
    const heroHeadline = (sections.find((s) => s.role === 'hero') ?? sections[0])?.headline ?? '';
    const copiesHero = words(heroHeadline).length > 0 && words(name).join(' ') === words(heroHeadline).join(' ') && words(brief.brand).join(' ') !== words(name).join(' ');
    brand = name && !copiesHero && isBrandOf(name, brief.brand) ? 1 : 0;
  }

  const roleFidelity = clamp01(1 - sequenceDistance(brief.outline.map((o) => o.role), sections.map((s) => norm(s.role))));
  const parts = [headlineCoverage, subcopyCoverage, roleFidelity, ...(brand === null ? [] : [brand])];
  return {
    score: parts.reduce((a, b) => a + b, 0) / Math.max(1, parts.length),
    headlineCoverage,
    subcopyCoverage,
    roleFidelity,
    brand,
    missingHeadlines,
    missingSubcopy,
  };
}

// ---------------------------------------------------------------------------
// 2) Self-consistency — does the blueprint's own artDirection agree with its tokens?
// ---------------------------------------------------------------------------

export interface ConsistencyCheck {
  id: string;
  /** 1 = agrees, 0.5 = same class but not the named face, 0 = contradicts; null = nothing to check. */
  value: number | null;
  note: string;
}

export interface SelfConsistency {
  /** Mean over the checks that apply; null when the artDirection says nothing checkable. */
  score: number | null;
  checks: ConsistencyCheck[];
}

/** Every allowlisted face the text names, lower-cased (word match, any capitalisation). */
function fontsMentioned(text: string): string[] {
  return [...V3_ALLOWLIST_FONTS].filter((low) => new RegExp(`\\b${low.replace(/ /g, '\\s+')}\\b`, 'i').test(text));
}

function fontCheck(id: string, art: string, family: string): ConsistencyCheck {
  const mentioned = fontsMentioned(art);
  if (!mentioned.length) return { id, value: null, note: 'no face named' };
  const target = norm(family);
  if (mentioned.includes(target)) return { id, value: 1, note: `names ${target}` };
  const sameClass = mentioned.some((m) => fontClass(m) === fontClass(target));
  return sameClass
    ? { id, value: 0.5, note: `names ${mentioned.join('/')} — same class as ${target}` }
    : { id, value: 0, note: `names ${mentioned.join('/')} but uses ${target}` };
}

function toneCheck(id: string, art: string, ground: string): ConsistencyCheck {
  const dark = /\bdark\b|low-key|nocturnal/.test(art);
  const light = /\blight\b|bright|paper/.test(art);
  if (dark === light) return { id, value: null, note: dark ? 'says both dark and light' : 'no tone named' };
  const isDark = relLuminance(ground) < 0.4;
  return { id, value: isDark === dark ? 1 : 0, note: `says ${dark ? 'dark' : 'light'}, ground is ${isDark ? 'dark' : 'light'}` };
}

function surfaceCheck(ground: string, surfaceMode: string): ConsistencyCheck {
  const isDark = relLuminance(ground) < 0.4;
  if (surfaceMode === 'dark') return { id: 'surfaceMode', value: isDark ? 1 : 0, note: `declares dark, ground is ${isDark ? 'dark' : 'light'}` };
  if (surfaceMode === 'light') return { id: 'surfaceMode', value: isDark ? 0 : 1, note: `declares light, ground is ${isDark ? 'dark' : 'light'}` };
  return { id: 'surfaceMode', value: null, note: 'high_contrast declares no single tone' };
}

function heroCheck(art: string, heroStrategy: string): ConsistencyCheck {
  const says: Array<[RegExp, string]> = [
    [/\bmonumental\b/, 'monumental_type_stage'],
    [/\bfull[- ]bleed\b/, 'full_bleed_overlay'],
    [/\b(?:asymmetric[ -]split|split[- ]screen|split hero)\b/, 'asymmetric_split'],
  ];
  const named = says.filter(([re]) => re.test(art)).map(([, s]) => s);
  if (!named.length) return { id: 'heroStrategy', value: null, note: 'no hero named' };
  if (named.includes(heroStrategy)) return { id: 'heroStrategy', value: 1, note: `names ${heroStrategy}` };
  return { id: 'heroStrategy', value: 0, note: `names ${named.join('/')} but uses ${heroStrategy}` };
}

function archetypeCheck(art: string, archetype: string): ConsistencyCheck {
  const phrase = archetype.replace(/_/g, ' ');
  if (!phrase || !art.toLowerCase().includes(phrase)) {
    const m = /\b(editorial studio|product showcase|minimalist saas|interactive story|luxury brand|technical product|portfolio)\b/i.exec(art);
    return m ? { id: 'archetype', value: norm(m[1]) === phrase ? 1 : 0, note: `calls it "${m[1]}"` } : { id: 'archetype', value: null, note: 'no archetype named' };
  }
  return { id: 'archetype', value: 1, note: `calls it ${phrase}` };
}

export function selfConsistency(bp: DesignBlueprint): SelfConsistency {
  const art = String(bp.artDirection ?? '');
  const mentioned = fontsMentioned(art);
  const bodyFamily = bp.theme.typography.bodyFamily || bp.theme.typography.displayFamily;
  const checks: ConsistencyCheck[] = [
    fontCheck('displayFamily', art, bp.theme.typography.displayFamily),
    // Most blueprints name only the display face in `artDirection` ("anchoring Gloock at 6.8x…").
    // Checking `bodyFamily` against a single named display face falsely penalises every serif+sans pair.
    mentioned.length >= 2
      ? fontCheck('bodyFamily', art, bodyFamily)
      : { id: 'bodyFamily', value: null, note: 'only one face named in artDirection' },
    toneCheck('tone', art, bp.theme.colors.ground),
    surfaceCheck(bp.theme.colors.ground, norm(bp.theme.surfaceMode) || 'light'),
    heroCheck(art, norm(bp.composition.heroStrategy)),
    archetypeCheck(art, norm(bp.archetype)),
  ];
  const applied = checks.filter((c): c is ConsistencyCheck & { value: number } => c.value !== null);
  return { score: applied.length ? applied.reduce((a, c) => a + c.value, 0) / applied.length : null, checks };
}

// ---------------------------------------------------------------------------
// 3) Grammar fit — would the compiler keep the model's decisions?
// ---------------------------------------------------------------------------

export interface GrammarFit {
  /** 1 − (0.5·font + 0.25·CTA + 0.25·accent) override flags (0..1). */
  score: number;
  grammar: DesignGrammar;
  /** What the compiler would replace: `displayFamily`, `ctaLabel`, `accent`. */
  overrides: string[];
}

/**
 * `resolveGrammarDesign()` reports every token the grammar has to supply because the model's
 * choice is generic or contradicts the grammar (a text serif on a dev platform, "Explore Work" on
 * every page, a grey accent on a poster). A blueprint that needs those overrides does not fit the
 * grammar it resolves to — and the rendered page is no longer the model's design.
 */
export function grammarFit(bp: DesignBlueprint, hints: { domain?: string } = {}): GrammarFit {
  const res = resolveDesignGrammar(bp, hints);
  const design = resolveGrammarDesign(bp, res, { contextualFallbacks: true });
  const overrides: string[] = [];
  if (design.typographySource === 'grammar_constraint') overrides.push('displayFamily');
  if (design.ctaSource === 'grammar_default') overrides.push('ctaLabel');
  if (design.accentSource === 'grammar_default') overrides.push('accent');
  const penalty = 0.5 * Number(overrides.includes('displayFamily')) + 0.25 * Number(overrides.includes('ctaLabel')) + 0.25 * Number(overrides.includes('accent'));
  return { score: clamp01(1 - penalty), grammar: res.grammar, overrides };
}

// ---------------------------------------------------------------------------
// 4) Brief-conditional design prior — P(design token | brief), learned from the training corpus
// ---------------------------------------------------------------------------

export interface BriefFitExample {
  domain: string;
  /** The brief text (either prompt format). */
  brief: string;
  /** The curated blueprint that brief was taught with. */
  blueprint: DesignBlueprint;
}

export interface BriefDesignPriorOptions {
  /**
   * Dimensions summed into `designFit.logProb`. Default: `['grammar', 'fontClass']`.
   * Leave-one-out on the 122 training briefs showed only `grammar` (91.8% vs 58.2% category baseline)
   * and `fontClass` (51.6% vs 41.4%) carry signal above the prior on zero-leakage briefs;
   * `surfaceMode` (45.9% vs 50.0%) and `heroStrategy` (43.4% vs 46.7%) are artistic degrees of
   * freedom not dictated by text-only outlines, so they stay in `perDim` for diagnostics only.
   */
  dims?: readonly DesignDim[];
  /** Kernel weight of a training brief with the same `Category:` line. Default 1. */
  wCategory?: number;
  /** Kernel weight of TF-IDF cosine similarity of the brief copy (0..1). Default 1. */
  wText?: number;
  /** Kernel weight of a training brief in the same lexicon industry. Default 1. */
  wIndustry?: number;
  /** Neighbours kept per brief. Default 10. */
  neighbors?: number;
  /** Pseudo-count of the corpus-wide distribution mixed into every estimate. Default 2. */
  smoothing?: number;
  /** A word enters the vocabulary when this many training briefs contain it. Default 2. */
  minDocFreq?: number;
  /** Probability mass spread uniformly over the values the corpus never showed. Default 0.02. */
  floor?: number;
}

interface PriorRow {
  domain: string;
  category: string;
  industry: DesignGrammar;
  tokens: DesignTokens;
  vec: ReadonlyMap<string, number>;
}

export interface BriefDesignPrior {
  readonly dims: readonly DesignDim[];
  readonly options: Required<BriefDesignPriorOptions>;
  readonly rows: ReadonlyArray<PriorRow>;
  /** A word → smoothed inverse document frequency over the training briefs. */
  readonly idf: ReadonlyMap<string, number>;
  readonly global: Record<DesignDim, Readonly<Record<string, number>>>;
}

/**
 * On-disk form of a fitted prior. The 122 training rows are deliberately NOT serialized: they
 * carry third-party page copy. Everything `designFit` actually reads (dims, hyper-parameters,
 * idf, marginals, and the per-row category/industry/tokens/TF-IDF vector) is kept, so a fresh
 * clone ranks with the same prior the paper evaluated instead of silently falling back to
 * `fitBriefDesignPrior([])` (trainCount = 0 → uniform `designFit`).
 */
export interface SerializedBriefDesignPrior {
  readonly version: 'brief-fit-prior/1.0';
  readonly trainCount: number;
  readonly dims: readonly DesignDim[];
  readonly options: Required<BriefDesignPriorOptions>;
  readonly idf: Record<string, number>;
  readonly global: Record<DesignDim, Record<string, number>>;
  /** Provenance only (source file, corpus hash, date); never read by the ranker. */
  readonly meta?: Record<string, unknown>;
  readonly rows: ReadonlyArray<{
    readonly domain: string;
    readonly category: string;
    readonly industry: DesignGrammar;
    readonly tokens: DesignTokens;
    readonly vec: Record<string, number>;
  }>;
}

export function serializeBriefDesignPrior(prior: BriefDesignPrior, meta: Record<string, unknown> = {}): SerializedBriefDesignPrior {
  return {
    version: 'brief-fit-prior/1.0',
    trainCount: prior.rows.length,
    dims: prior.dims,
    options: prior.options,
    idf: Object.fromEntries(prior.idf),
    global: prior.global,
    meta,
    rows: prior.rows.map((r) => ({
      domain: r.domain,
      category: r.category,
      industry: r.industry,
      tokens: r.tokens,
      vec: Object.fromEntries(r.vec),
    })),
  };
}

export function deserializeBriefDesignPrior(json: SerializedBriefDesignPrior): BriefDesignPrior {
  return {
    dims: json.dims,
    options: json.options,
    rows: json.rows.map((r) => ({
      domain: r.domain,
      category: r.category,
      industry: r.industry,
      tokens: r.tokens,
      vec: new Map(Object.entries(r.vec)),
    })),
    idf: new Map(Object.entries(json.idf)),
    global: json.global,
  };
}

function briefWords(brief: ParsedBrief): string[] {
  // The category line is its own feature, so its words are not repeated as text.
  return words(brief.text).filter((w) => w.length >= 3);
}

function vectorize(ws: readonly string[], idf: ReadonlyMap<string, number>): Map<string, number> {
  const tf = new Map<string, number>();
  for (const w of ws) if (idf.has(w)) tf.set(w, (tf.get(w) ?? 0) + 1);
  const vec = new Map<string, number>();
  let norm2 = 0;
  for (const [w, c] of tf) {
    const x = (1 + Math.log(c)) * idf.get(w)!;
    vec.set(w, x);
    norm2 += x * x;
  }
  if (norm2 > 0) for (const [w, x] of vec) vec.set(w, x / Math.sqrt(norm2));
  return vec;
}

function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [w, x] of small) dot += x * (large.get(w) ?? 0);
  return clamp01(dot);
}

export function fitBriefDesignPrior(examples: ReadonlyArray<BriefFitExample>, options: BriefDesignPriorOptions = {}): BriefDesignPrior {
  const opts: Required<BriefDesignPriorOptions> = {
    dims: options.dims ?? ['grammar', 'fontClass'],
    wCategory: options.wCategory ?? 1,
    wText: options.wText ?? 1,
    wIndustry: options.wIndustry ?? 1,
    neighbors: options.neighbors ?? 10,
    smoothing: options.smoothing ?? 2,
    minDocFreq: options.minDocFreq ?? 2,
    floor: options.floor ?? 0.02,
  };
  const parsed = examples.map((e) => parseBrief(e.brief));
  const texts = parsed.map(briefWords);
  const df = new Map<string, number>();
  for (const ws of texts) for (const w of new Set(ws)) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [w, d] of df) if (d >= opts.minDocFreq) idf.set(w, Math.log((1 + texts.length) / (1 + d)) + 1);
  const rows: PriorRow[] = examples.map((e, i) => ({
    domain: e.domain,
    category: parsed[i]!.category,
    industry: resolveDesignGrammar(e.blueprint, { domain: e.domain }).grammar,
    tokens: designTokens(e.blueprint, { domain: e.domain }),
    vec: vectorize(texts[i]!, idf),
  }));
  const global = {} as Record<DesignDim, Record<string, number>>;
  for (const dim of Object.keys(DIM_VALUES) as DesignDim[]) {
    const counts: Record<string, number> = {};
    for (const v of DIM_VALUES[dim]) counts[v] = 0;
    for (const r of rows) counts[r.tokens[dim]] = (counts[r.tokens[dim]] ?? 0) + 1;
    for (const v of Object.keys(counts)) counts[v] = counts[v]! / Math.max(1, rows.length);
    global[dim] = counts;
  }
  return { dims: opts.dims, options: opts, rows, idf, global };
}

export interface DesignProbsOptions {
  /** Domain of the brief; only the `.shop` / `.dev` TLD hints of the lexicon use it. */
  domain?: string;
  /** Leave this brief's own training row out (leave-one-out evaluation). */
  excludeDomain?: string;
}

/** P(design token | brief) for every value of every dimension of the prior. */
export function briefDesignProbs(prior: BriefDesignPrior, briefText: string, options: DesignProbsOptions = {}): Record<DesignDim, Record<string, number>> {
  const { wCategory, wText, wIndustry, neighbors, smoothing, floor } = prior.options;
  const parsed = parseBrief(briefText);
  const hints = { domain: options.domain };
  const industry = briefIndustry(parsed, hints);
  const query = vectorize(briefWords(parsed), prior.idf);
  const weights = prior.rows
    .filter((r) => r.domain !== options.excludeDomain)
    .map((r) => ({
      row: r,
      w: wCategory * Number(r.category === parsed.category) + wText * cosine(query, r.vec) + wIndustry * Number(r.industry === industry),
    }))
    .filter((n) => n.w > 1e-9)
    .sort((a, b) => b.w - a.w)
    .slice(0, neighbors);
  const total = weights.reduce((s, n) => s + n.w, 0);

  const out = {} as Record<DesignDim, Record<string, number>>;
  for (const dim of Object.keys(DIM_VALUES) as DesignDim[]) {
    const values = DIM_VALUES[dim];
    const estimate: Record<string, number> = {};
    for (const v of values) {
      const seen = weights.reduce((s, n) => s + (n.row.tokens[dim] === v ? n.w : 0), 0);
      estimate[v] = (seen + smoothing * (prior.global[dim][v] ?? 0)) / (total + smoothing);
    }
    // A value the neighbours never showed keeps a little mass, so a ranker can still order two
    // unlikely candidates instead of scoring both at zero.
    const mixed: Record<string, number> = {};
    for (const v of values) mixed[v] = (1 - floor) * (estimate[v] ?? 0) + floor / values.length;
    out[dim] = mixed;
  }
  return out;
}

export interface DesignFitDim {
  value: string;
  p: number;
  logP: number;
}

export interface DesignFit {
  /** Σ log P(token) over the prior's dimensions (higher = the tokens fit this brief better). */
  logProb: number;
  perDim: Record<DesignDim, DesignFitDim>;
  tokens: DesignTokens;
}

export function designFit(prior: BriefDesignPrior, briefText: string, bp: DesignBlueprint, options: DesignProbsOptions = {}): DesignFit {
  const probs = briefDesignProbs(prior, briefText, options);
  const tokens = designTokens(bp, { domain: options.domain });
  const perDim = {} as Record<DesignDim, DesignFitDim>;
  let logProb = 0;
  for (const dim of Object.keys(DIM_VALUES) as DesignDim[]) {
    const values = DIM_VALUES[dim];
    // A value outside the known set (a hallucinated face, a non-canonical hero) gets only the floor.
    const p = values.includes(tokens[dim]) ? probs[dim][tokens[dim]]! : prior.options.floor / values.length;
    perDim[dim] = { value: tokens[dim], p, logP: Math.log(p) };
    if (prior.dims.includes(dim)) logProb += Math.log(p);
  }
  return { logProb, perDim, tokens };
}

// ---------------------------------------------------------------------------
// 4b) Explicit user prompt preferences — honours real tool prompts ("dark mode", "serif", "brutalist")
//     Returns null on zero-leakage dataset briefs that deliberately omit style keywords.
// ---------------------------------------------------------------------------

export interface ExplicitPreferences {
  /** Mean over explicit constraints found in the prompt (0..1), or null when none were stated. */
  score: number | null;
  checks: ConsistencyCheck[];
}

export function explicitPreferences(
  briefText: string,
  bp: DesignBlueprint,
  hints: { domain?: string } = {},
): ExplicitPreferences {
  const raw = String(briefText ?? '');
  // Ignore dataset template boilerplate ("no hex, no fonts, no px sizes") and generic upgrade critiques.
  const cleaned = raw
    .replace(/CURRENT GENERIC BLUEPRINT SUMMARY[\s\S]*$/i, '')
    .replace(/\bno\s+(?:hex|fonts?|px\s+sizes?|dark|light)\b/gi, '');
  const checks: ConsistencyCheck[] = [];

  const wantsDark = /\b(?:dark\s+(?:mode|theme|palette|background|surface|ui)|mode\s+gelap|tema\s+gelap)\b/i.test(cleaned);
  const wantsLight = /\b(?:light\s+(?:mode|theme|palette|background|surface|ui)|mode\s+terang|tema\s+terang)\b/i.test(cleaned);
  if (wantsDark !== wantsLight) {
    const isDark = relLuminance(bp.theme.colors.ground) < 0.4 || norm(bp.theme.surfaceMode) === 'dark';
    checks.push({
      id: 'explicitSurface',
      value: isDark === wantsDark ? 1 : 0,
      note: `prompt asks ${wantsDark ? 'dark' : 'light'}, blueprint is ${isDark ? 'dark' : 'light'}`,
    });
  }

  const wantsSans = /\b(?:use\s+sans(?:[- ]serif)?|sans[- ]serif\s+(?:typography|font|display|headline)|grotesk|grotesque)\b/i.test(cleaned);
  const withoutSans = cleaned.replace(/\bsans[- ]serif\b/gi, '');
  const wantsSerif = /\b(?:use\s+serif|serif\s+(?:typography|font|display|headline)|tipografi\s+serif)\b/i.test(withoutSans);
  const wantsMono = /\b(?:monospace\s+(?:display|typography|font)|mono\s+font)\b/i.test(cleaned);
  const fontReqs = [wantsSerif && 'serif', wantsSans && 'sans', wantsMono && 'mono'].filter(Boolean) as FontClass[];
  if (fontReqs.length === 1) {
    const actual = fontClass(bp.theme.typography.displayFamily);
    checks.push({
      id: 'explicitFontClass',
      value: actual === fontReqs[0] ? 1 : 0,
      note: `prompt asks ${fontReqs[0]}, blueprint uses ${actual} (${bp.theme.typography.displayFamily})`,
    });
  }

  const grammarPatterns: Array<[RegExp, DesignGrammar]> = [
    [/\b(?:brutalist(?:\s+poster)?|neo[- ]brutalist)\b/i, 'brutalist_poster'],
    [/\b(?:swiss\s+monograph|swiss\s+grid\s+editorial)\b/i, 'swiss_monograph'],
    [/\b(?:dev\s+bento|bento\s+spec)\b/i, 'dev_bento_spec'],
    [/\b(?:commerce\s+lookbook|product\s+lookbook)\b/i, 'commerce_lookbook'],
    [/\b(?:editorial\s+magazine|magazine\s+layout)\b/i, 'editorial_magazine'],
  ];
  const matchedGrammars = grammarPatterns.filter(([re]) => re.test(cleaned)).map(([, g]) => g);
  if (matchedGrammars.length === 1) {
    const resolved = resolveDesignGrammar(bp, hints).grammar;
    checks.push({
      id: 'explicitGrammar',
      value: resolved === matchedGrammars[0] ? 1 : 0,
      note: `prompt asks ${matchedGrammars[0]}, blueprint resolves to ${resolved}`,
    });
  }

  const applied = checks.filter((c): c is ConsistencyCheck & { value: number } => c.value !== null);
  return {
    score: applied.length ? applied.reduce((a, c) => a + c.value, 0) / applied.length : null,
    checks,
  };
}

// ---------------------------------------------------------------------------
// 5) Everything together, and the pool rule a Best-of-N ranker applies
// ---------------------------------------------------------------------------

export interface BriefFitInput {
  brief: string;
  blueprint: DesignBlueprint;
  prior: BriefDesignPrior;
  domain?: string;
  excludeDomain?: string;
}

export type BriefFitComponent = 'designFit' | 'content' | 'consistency' | 'grammar' | 'explicit';

export const BRIEF_FIT_COMPONENTS: readonly BriefFitComponent[] = ['designFit', 'content', 'consistency', 'grammar', 'explicit'];

export interface BriefFitBreakdown {
  tokens: DesignTokens;
  /** P(token | brief) of every dimension, with the diagnostics (the exact face is reported, not scored). */
  design: DesignFit;
  content: ContentFidelity;
  consistency: SelfConsistency;
  grammar: GrammarFit;
  explicit: ExplicitPreferences;
}

export function evaluateBriefFit(input: BriefFitInput): BriefFitBreakdown {
  return {
    tokens: designTokens(input.blueprint, { domain: input.domain }),
    design: designFit(input.prior, input.brief, input.blueprint, { domain: input.domain, excludeDomain: input.excludeDomain }),
    content: contentFidelity(parseBrief(input.brief), input.blueprint),
    consistency: selfConsistency(input.blueprint),
    grammar: grammarFit(input.blueprint, { domain: input.domain }),
    explicit: explicitPreferences(input.brief, input.blueprint, { domain: input.domain }),
  };
}

/** One component's value, or null when it does not apply (e.g. an artDirection that names nothing). */
export function briefFitComponentValue(b: BriefFitBreakdown, component: BriefFitComponent): number | null {
  switch (component) {
    case 'designFit':
      return b.design.logProb;
    case 'content':
      return b.content.score;
    case 'consistency':
      return b.consistency.score;
    case 'grammar':
      return b.grammar.score;
    case 'explicit':
      return b.explicit.score;
  }
}

/**
 * Standardise one component WITHIN the candidate pool of a single brief (mean 0, sd 1), so terms on
 * different scales (a log-probability, a 0..1 score, a reward) can be added with unit weights.
 * A component that is null or identical for every candidate carries no order and scores 0 for all.
 */
export function standardizeWithinPool(values: ReadonlyArray<number | null>): number[] {
  const xs = values.filter((x): x is number => x !== null && Number.isFinite(x));
  if (xs.length < 2) return values.map(() => 0);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  if (sd < 1e-12) return values.map(() => 0);
  return values.map((x) => (x === null || !Number.isFinite(x) ? 0 : (x - mean) / sd));
}

/** Σ weight · z(component) over the pool; the Best-of-N pick is the candidate with the highest score. */
export function combineWithinPool(
  pool: ReadonlyArray<Record<string, number | null>>,
  weights: Readonly<Record<string, number>>,
): number[] {
  const out = new Array<number>(pool.length).fill(0);
  for (const [name, weight] of Object.entries(weights)) {
    if (weight === 0) continue;
    const z = standardizeWithinPool(pool.map((c) => c[name] ?? null));
    out.forEach((_, i) => {
      out[i] = (out[i] ?? 0) + weight * (z[i] ?? 0);
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 6) Product-ready Best-of-N ranking & diverse variant selection (`--variants K`)
// ---------------------------------------------------------------------------

export const DEFAULT_BRIEF_FIT_WEIGHTS: Readonly<Record<string, number>> = {
  grammar: 1.5,
  designFit: 1.0,
  content: 1.0,
  consistency: 0.5,
  explicit: 2.0,
  antiGoodhart: 0.35,
};

export interface RankCandidateInput {
  id: string;
  blueprint: DesignBlueprint;
  /** Hard gate: QA-passing candidates always rank ahead of QA-failing ones. Default true if omitted. */
  qaPassed?: boolean;
  /** Optional extra scalar signals (e.g. `antiGoodhart`, `siglipFull`). */
  extras?: Readonly<Record<string, number | null>>;
}

export interface RankedCandidate {
  id: string;
  blueprint: DesignBlueprint;
  qaPassed: boolean;
  score: number;
  briefFit: BriefFitBreakdown;
  components: Record<string, number | null>;
}

/**
 * Rank N candidates for a single brief: hard QA gate first, then standardised Brief-Fit + optional
 * craft tie-breaker within the QA-passing pool.
 */
export function rankCandidates(
  brief: string,
  candidates: ReadonlyArray<RankCandidateInput>,
  prior: BriefDesignPrior,
  options: {
    domain?: string;
    excludeDomain?: string;
    weights?: Readonly<Record<string, number>>;
  } = {},
): RankedCandidate[] {
  const weights = options.weights ?? DEFAULT_BRIEF_FIT_WEIGHTS;
  const evaluated = candidates.map((c) => {
    const briefFit = evaluateBriefFit({
      brief,
      blueprint: c.blueprint,
      prior,
      domain: options.domain,
      excludeDomain: options.excludeDomain,
    });
    const components: Record<string, number | null> = {
      ...(c.extras ?? {}),
      designFit: briefFitComponentValue(briefFit, 'designFit'),
      content: briefFitComponentValue(briefFit, 'content'),
      consistency: briefFitComponentValue(briefFit, 'consistency'),
      grammar: briefFitComponentValue(briefFit, 'grammar'),
      explicit: briefFitComponentValue(briefFit, 'explicit'),
    };
    return {
      id: c.id,
      blueprint: c.blueprint,
      qaPassed: c.qaPassed ?? true,
      briefFit,
      components,
    };
  });

  const rawScores = combineWithinPool(
    evaluated.map((e) => e.components),
    weights,
  );
  return evaluated
    .map((e, i) => ({ ...e, score: rawScores[i] ?? 0 }))
    .sort((a, b) => Number(b.qaPassed) - Number(a.qaPassed) || b.score - a.score);
}

/**
 * Pick `k` genuinely distinct designs from a ranked candidate list (for `--variants 3`):
 * always takes the #1 ranked pick first, then greedily prefers candidates at least `minDistance`
 * away in blueprint-space so users see meaningfully different surface/hero/font options.
 */
export function selectDiverseTopK(
  ranked: ReadonlyArray<RankedCandidate>,
  k: number,
  minDistance = 0.15,
): RankedCandidate[] {
  if (k <= 0 || ranked.length === 0) return [];
  const chosen: RankedCandidate[] = [ranked[0]!];
  const remaining = ranked.slice(1);
  while (chosen.length < k && remaining.length > 0) {
    // First try candidates that pass QA and clear minDistance from all chosen picks.
    const distinctIdx = remaining.findIndex(
      (cand) => cand.qaPassed && chosen.every((sel) => blueprintDistance(cand.blueprint, sel.blueprint).total >= minDistance),
    );
    if (distinctIdx >= 0) {
      chosen.push(remaining.splice(distinctIdx, 1)[0]!);
      continue;
    }
    // Otherwise pick whichever remaining candidate maximizes (min distance to chosen) with QA priority.
    let bestIdx = 0;
    let bestKey = -Infinity;
    remaining.forEach((cand, idx) => {
      const minDist = Math.min(...chosen.map((sel) => blueprintDistance(cand.blueprint, sel.blueprint).total));
      const key = (cand.qaPassed ? 10 : 0) + minDist;
      if (key > bestKey) {
        bestKey = key;
        bestIdx = idx;
      }
    });
    chosen.push(remaining.splice(bestIdx, 1)[0]!);
  }
  return chosen;
}
