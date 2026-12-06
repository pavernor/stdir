/**
 * Compositional Design Grammars — PAGE MODEL TYPES (standalone on purpose).
 *
 * No imports and no logic: this file is copied verbatim into the React/Tailwind export as
 * `src/types.ts`, so the exported project's `tsc` build doubles as the proof that the page data
 * conforms to these types. Keep it that way — put behaviour in `page-build.ts`.
 */

export type DesignGrammar = 'swiss_monograph' | 'dev_bento_spec' | 'brutalist_poster' | 'commerce_lookbook' | 'editorial_magazine';
export type HeaderStyle = 'minimal_bar' | 'centered_masthead' | 'floating_pill' | 'bordered_grid';
export type ColorPersonality = 'warm_archival' | 'chromatic_accent' | 'bold_duotone' | 'dark_technical';

/** Artwork: a real image when the blueprint/asset manifest provides one, else the grammar's SVG motif. */
export interface PlateModel {
  image?: { src: string; alt: string };
  svg?: string;
}

/** Resolved surface colours for one section (legacy resolver + grammar border weight). */
export interface Surf {
  bg: string;
  fg: string;
  muted: string;
  border: string;
  cardBg: string;
}

/** Inline style strings shared by both renderers (HTML interpolates them; React parses them into a style object). */
export interface SurfStyles {
  bg: string;
  fg: string;
  muted: string;
  borderColor: string;
  /** `background:<bg>;color:<fg>;` */
  box: string;
  mutedStyle: string;
  fgStyle: string;
  borderColorStyle: string;
  /** `background:<bg>;color:<fg>;border-bottom:1px solid <border>;` */
  boxBottom: string;
  /** `background:<bg>;color:<fg>;border-top:3px solid <fg>;border-bottom:3px solid <fg>;` */
  boxHeavy: string;
  /** `background:<bg>;color:<fg>;border-bottom:3px double <border>;` */
  boxDouble: string;
  /** `background:<cardBg>;border:1px solid <border>;` */
  card: string;
  /** `border:1px solid <border>;` */
  borderBox: string;
  /** `border-bottom:1px solid <border>;` */
  borderBottom: string;
  /** `border-top:1px solid <border>;` */
  borderTop: string;
  /** `border-left:1px solid <border>;` */
  borderLeft: string;
}

/** Item meta unless it is the dataset's index boilerplate ("01 · Portfolio", "2024 · Spatial"). */

export interface NavItemModel {
  id: string;
  label: string;
}

export interface KickerModel {
  label: string;
  idx?: string;
  style: string;
  dotStyle: string;
}

export interface ButtonModel {
  label: string;
  href: string;
  cls: 'btn-primary' | 'btn-ghost' | 'btn-shop' | 'btn-brut' | 'btn-brut-ghost' | 'gh-plan-cta';
  style: string;
}

export interface ActionsModel {
  primary: ButtonModel;
  secondary?: ButtonModel;
}

export interface HeadModel {
  hl: string;
  sub: string;
  /** `font-size:…;font-family:…;` for the `<h2>` */
  style: string;
  extra: string;
  subStyle: string;
  /** Trailing label on the right of a row head (commerce item count). */
  trail?: string;
}

/** Headline split for typographic emphasis; `text` is always the complete plain headline. */
export interface HeadlineModel {
  text: string;
  css: string;
  /** full `<h1>` inline style: `font-size:…;font-family:…;` */
  style: string;
  extra: string;
  /** dev: leading words / accent-coloured closing words (Supabase pattern). */
  accentHead?: string;
  accentTail?: string;
  accentStyle?: string;
  /** brutalist: words of the headline and the index set in a duotone block (-1 = none). */
  words?: string[];
  markIndex?: number;
  markStyle?: string;
}

export type HeaderModel =
  | { style: 'floating_pill'; brand: string; homeId: string; nav: NavItemModel[]; cta: { label: string; targetId: string } }
  | { style: 'centered_masthead'; brand: string; homeId: string; nav: NavItemModel[]; metaLeft: string; metaRight: { label: string; targetId: string } }
  | { style: 'bordered_grid'; brand: string; homeId: string; nav: NavItemModel[]; cta: { label: string; targetId: string } }
  | { style: 'minimal_bar'; brand: string; homeId: string; nav: NavItemModel[] };

interface SectionBase {
  id: string;
  /** `data-motion` value ('' = static). */
  motion: string;
  /** `<section>` inline style. */
  style: string;
  surface: SurfStyles;
}

export interface HeroDevModel extends SectionBase {
  kind: 'hero-dev';
  centered: boolean;
  reversed: boolean;
  kicker: KickerModel;
  hl: HeadlineModel;
  sub: string;
  actions: ActionsModel;
  visual:
    | { type: 'image'; plate: PlateModel }
    | { type: 'spec'; chromeTitle: string; chromeTag: string; diagram: string; rows: Array<{ i: string; title: string; desc: string }> };
}

export interface HeroBrutModel extends SectionBase {
  kind: 'hero-brut';
  split: boolean;
  /** split poster plate frame: `border-color:<field fg>;` (empty on the stacked poster) */
  plateStyle: string;
  field: SurfStyles;
  top: [string, string];
  hl: HeadlineModel;
  sub: string;
  actions: ActionsModel;
  plate: PlateModel;
}

export interface HeroShopModel extends SectionBase {
  kind: 'hero-shop';
  banner: boolean;
  /** banner copy card: `background;color;border:1px solid` (empty on the grid hero) */
  cardStyle: string;
  /** grid hero plate frame: `border:1px solid` (empty on the banner) */
  plateStyle: string;
  kicker: KickerModel;
  hl: HeadlineModel;
  sub: string;
  actions: ActionsModel;
  plate: PlateModel;
}

export interface HeroMagModel extends SectionBase {
  kind: 'hero-mag';
  plateStyle: string;
  pullStyle: string;
  kicker: KickerModel;
  hl: HeadlineModel;
  sub: string;
  byline: { label: string; targetId: string; style: string };
  plate: PlateModel;
  pull: string;
  railStyle: string;
}

export type HeroModel = HeroDevModel | HeroBrutModel | HeroShopModel | HeroMagModel;

export interface MetricsStripModel extends SectionBase {
  kind: 'metrics_strip';
  tiles: Array<{ targetId: string; i: string; title: string; desc: string; style: string }>;
}

export interface CardModel {
  span: string;
  style: string;
  topStyle: string;
  i: string;
  idxStyle: string;
  barStyle?: string;
  plate: PlateModel;
  meta: string;
  title: string;
  desc: string;
}

export interface BentoModel extends SectionBase {
  kind: 'bento';
  head: HeadModel;
  cards: CardModel[];
}

export interface StatementModel extends SectionBase {
  kind: 'statement';
  kicker: KickerModel;
  hl: string;
  hlStyle: string;
  sub: string;
  plate: PlateModel;
  plateStyle: string;
}

export interface SpecSplitModel extends SectionBase {
  kind: 'spec_split';
  head: HeadModel;
  tableStyle: string;
  rowStyle: string;
  rows: Array<{ i: string; title: string; desc: string }>;
}

export interface TilesModel extends SectionBase {
  kind: 'tiles';
  head: HeadModel;
  tileStyle: string;
  capStyle: string;
  tiles: Array<{ span: string; plate: PlateModel; i: string; title: string; desc: string }>;
}

export interface BandModel extends SectionBase {
  kind: 'band';
  text: string;
  hl: string;
  hlStyle: string;
  sub: string;
  subStyle: string;
  marqueeStyle: string;
}

export interface ProductModel {
  span: string;
  plate: PlateModel;
  badge: string;
  title: string;
  price: string;
  meta: string;
  desc: string;
}

export interface LookbookModel extends SectionBase {
  kind: 'lookbook';
  head: HeadModel;
  products: ProductModel[];
  mediaStyle: string;
  badgeStyle: string;
  priceStyle: string;
}

export interface CampaignModel extends SectionBase {
  kind: 'campaign';
  plate: PlateModel;
  kicker: KickerModel;
  head: HeadModel;
  link: { label: string; targetId: string; style: string };
}

export interface IndexModel extends SectionBase {
  kind: 'index';
  head: HeadModel;
  listStyle: string;
  rowStyle: string;
  plateStyle: string;
  rows: Array<{ num: string; meta: string; title: string; desc: string; plate: PlateModel }>;
}

export interface ColumnsModel extends SectionBase {
  kind: 'columns';
  head: HeadModel;
  pull: string;
  pullStyle: string;
  bodyStyle: string;
  body: string[];
}

/** Pricing plans from the blueprint's own items[] (name, price when a currency is present, meta, summary). */
export interface PricingModel extends SectionBase {
  kind: 'pricing';
  head: HeadModel;
  planStyle: string;
  planFeaturedStyle: string;
  priceStyle: string;
  flagStyle: string;
  plans: Array<{ name: string; price: string; meta: string; desc: string; featured: boolean; flag: string; cta: ButtonModel }>;
}

/** FAQ from the blueprint's items[] (question = title, answer = description). */
export interface FaqModel extends SectionBase {
  kind: 'faq';
  head: HeadModel;
  listStyle: string;
  itemStyle: string;
  items: Array<{ q: string; a: string }>;
}

/** Call-to-action banner on the section's own surface (use surface "accent" or "inverted" for a band). */
export interface CtaBannerModel extends SectionBase {
  kind: 'cta_banner';
  kicker: KickerModel;
  hl: string;
  hlStyle: string;
  sub: string;
  actions: ActionsModel;
}

export type SectionModel =
  | PricingModel
  | FaqModel
  | CtaBannerModel
  | MetricsStripModel
  | BentoModel
  | StatementModel
  | SpecSplitModel
  | TilesModel
  | BandModel
  | LookbookModel
  | CampaignModel
  | IndexModel
  | ColumnsModel;

export type FooterModel = SectionBase & {
  kind: 'footer-dev' | 'footer-brut' | 'footer-shop' | 'footer-mag';
  brand: string;
  homeId: string;
  nav: NavItemModel[];
  hl: string;
  hlStyle: string;
  sub: string;
  colophon: string;
  colophonStyle: string;
  wordmark: string;
  wordmarkStyle: string;
};

/** Document-level values both renderers must expose identically (QA reads the body `data-*`). */
export interface DocModel {
  title: string;
  bodyClass: string;
  dataAttrs: Record<string, string>;
  /** CSS custom properties for `:root`, as a declaration string (`--ground:#…;…`). */
  vars: string;
  /** The same variables parsed, for Tailwind `@theme` tokens. */
  varsMap: Record<string, string>;
}

export interface PageModel {
  grammar: DesignGrammar;
  doc: DocModel;
  /** Google Fonts specs actually requested by the page (display, body, mono when used). */
  googleSpecs: string[];
  headerStyle: HeaderStyle;
  colorPersonality: ColorPersonality;
  industryLabel: string;
  heroVariants: 'strategy' | 'content';
  /** Document title and full brand. */
  brand: string;
  /** Resolved display-face CSS stack (raw, unescaped) for `<h3>`s and footer wordmarks. */
  displayFont: string;
  header: HeaderModel;
  hero: HeroModel;
  /** Dev grammar only. */
  strip?: MetricsStripModel;
  sections: SectionModel[];
  footer?: FooterModel;
}
