/**
 * Page Model builder — the ONLY place that decides what a grammar page contains and how it is
 * coloured. The HTML renderer (`design-grammars.ts`) and the React exporter (`react-grammar.ts`)
 * read this; neither recomputes copy, truncation, spans, seeds, hero variants or inline colours
 * on its own. Any change here shows up in both renderers at once.
 */
import type { BlueprintSection, BlueprintSectionItem } from './blueprint-compiler.js';
import { cleanCopy, clamp, contrastRatio, escHtml, rgba } from './blueprint-compiler.js';
import { plateModel, renderDiagramSvg, renderPosterSvg, renderStillSvg } from './grammar-art.js';
import {
  CONTAINER_WIDTH,
  CURRENCY_RE,
  type G,
  aaColor,
  AA_NORMAL_TEXT,
  aaMutedColor,
  parseColor,
  tintCss,
  type HeadModel,
  type HeadlineModel,
  type KickerModel,
  firstShowcase,
  fluidHl,
  idx,
  itemMeta,
  monoStack,
  onColor,
  secFluid,
  surfOf,
  surfStyles,
  truncateWords,
  type ActionsModel,
  type BandModel,
  type CtaBannerModel,
  type FaqModel,
  type PricingModel,
  type BentoModel,
  type CampaignModel,
  type ColumnsModel,
  type DocModel,
  type FooterModel,
  type HeaderModel,
  type HeroBrutModel,
  type HeroDevModel,
  type HeroMagModel,
  type HeroShopModel,
  type IndexModel,
  type LookbookModel,
  type MetricsStripModel,
  type PageModel,
  type SectionModel,
  type SpecSplitModel,
  type StatementModel,
  type Surf,
  type SurfStyles,
  type TilesModel,
} from './page-model.js';

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

const dispStyle = (g: G): string => `font-family:${escHtml(g.dispFont.cssStack)};`;

function kicker(g: G, s: Surf): KickerModel {
  return { label: g.design.industryLabel, style: `color:${s.muted};`, dotStyle: `background:${g.accent};` };
}

function headline(g: G, text: string, css: string, extra = ''): HeadlineModel {
  return { text, css, style: `font-size:${css};${dispStyle(g)}`, extra };
}

/** Dev heroes colour the closing words of the H1 with the accent (Supabase: "Build in a weekend / Scale to millions"). */
/** The grammar accent for text on a surface: itself when it clears `min`, else the same hue stepped toward the foreground. */
function accentForText(g: G, fg: string, bg: string, min: number, alsoOn: readonly string[] = []): string {
  return aaColor(g.accent, bg, fg, min, alsoOn);
}

function accentHeadline(g: G, text: string, css: string, s: Surf): HeadlineModel {
  const words = text.split(/\s+/);
  const m: HeadlineModel = { text, css, style: `font-size:${css};${dispStyle(g)}`, extra: '' };
  if (words.length >= 4) {
    const n = Math.min(3, Math.ceil(words.length / 3));
    m.accentHead = words.slice(0, words.length - n).join(' ');
    m.accentTail = words.slice(words.length - n).join(' ');
    // Accent-coloured headline words: large text, so ≥ 3:1 on the hero surface.
    m.accentStyle = `color:${accentForText(g, s.fg, s.bg, 3)};`;
  }
  return m;
}

/** Poster heroes set the longest word of the H1 in a solid duotone block (Ditto: "Collaborate" on green). */
function markedHeadline(g: G, text: string, css: string, markBg: string, markFg: string): HeadlineModel {
  const words = text.split(/\s+/);
  let longest = 0;
  words.forEach((w, i) => {
    if (w.replace(/\W/g, '').length > words[longest]!.replace(/\W/g, '').length) longest = i;
  });
  return {
    text,
    css,
    style: `font-size:${css};${dispStyle(g)}`,
    extra: 'gh-brut-hl',
    words,
    markIndex: words[longest]!.replace(/\W/g, '').length >= 4 ? longest : -1,
    markStyle: `background:${markBg};color:${markFg};`,
  };
}

function head(g: G, s: Surf, hl: string, sub: string, hlPx: number, extra = '', trail?: string): HeadModel {
  return { hl, sub, style: `font-size:${secFluid(hlPx)};${dispStyle(g)}`, extra, subStyle: `color:${s.muted};`, trail };
}

function actions(
  g: G,
  s: Surf,
  primary: string,
  secondary: string,
  nextId: string,
  workId: string,
  clsPrimary: ActionsModel['primary']['cls'],
  clsGhost: ActionsModel['primary']['cls'],
): ActionsModel {
  const a: ActionsModel = { primary: { label: primary, href: `#${nextId}`, cls: clsPrimary, style: `background:${g.accent};color:${onColor(g.accent, g)};` } };
  if (secondary) a.secondary = { label: secondary, href: `#${workId}`, cls: clsGhost, style: `border-color:${s.border};color:${s.fg};` };
  return a;
}

const motionOf = (sec: BlueprintSection): string => (sec.motion && sec.motion !== 'static' ? String(sec.motion) : '');

/** `data-motion` attribute value as the HTML renderer writes it (`data-motion="x"` or nothing). */
export const motionAttr = (motion: string): string => (motion ? `data-motion="${escHtml(motion)}"` : '');

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

function buildHeader(g: G): HeaderModel {
  const secs = g.bp.composition.sections;
  const homeId = secs[0]?.id || 'main';
  const lastId = secs[secs.length - 1]?.id || 'main';
  const nav = g.nav.map((n) => ({ id: n.id, label: n.label }));
  switch (g.design.headerStyle) {
    case 'floating_pill':
      return { style: 'floating_pill', brand: g.shortBrand, homeId, nav, cta: { label: g.design.ctaLabel, targetId: g.nav[0]?.id || 'main' } };
    case 'centered_masthead':
      return {
        style: 'centered_masthead',
        brand: g.shortBrand,
        homeId,
        nav,
        metaLeft: g.grammar === 'commerce_lookbook' ? 'Catalogue' : g.design.industryLabel,
        metaRight: { label: g.grammar === 'commerce_lookbook' ? 'Bag' : 'Subscribe', targetId: lastId },
      };
    case 'bordered_grid':
      return { style: 'bordered_grid', brand: g.shortBrand, homeId, nav, cta: { label: g.design.ctaLabel, targetId: lastId } };
    default:
      return { style: 'minimal_bar', brand: g.brand, homeId, nav };
  }
}

// ---------------------------------------------------------------------------
// Heroes
// ---------------------------------------------------------------------------

function heroDev(g: G, sec: BlueprintSection, nextId: string, workId: string): HeroDevModel {
  const T = g.t;
  const s = surfOf(g, sec.surface);
  const st = surfStyles(s);
  const hl = cleanCopy(sec.headline) || g.brand;
  const sub = cleanCopy(sec.subcopy);
  const { css } = fluidHl(hl, clamp(Number(sec.headlinePx ?? T.dispPx), 24, 140), 1, 0.36, 0.6);
  const items = firstShowcase(g.bp)?.items ?? [];
  const specSource = items.filter((it) => cleanCopy(it.title)).slice(0, 3);
  const fallbackSecs = g.bp.composition.sections.filter((x) => x.role !== 'hero' && x.role !== 'footer' && cleanCopy(x.headline)).slice(0, 3);
  const rows = (specSource.length
    ? specSource.map((it, i) => ({ i, title: cleanCopy(it.title), desc: truncateWords(cleanCopy(it.description) || '', 96) }))
    : fallbackSecs.map((x, i) => ({ i, title: cleanCopy(x.headline), desc: truncateWords(cleanCopy(x.subcopy) || '', 96) }))
  ).map((r) => ({ i: idx(r.i), title: r.title, desc: r.desc }));

  // Default (`strategy`): the hero variant follows only the blueprint's heroStrategy. The
  // sub-industry / surface clauses are the opt-in `content` ablation.
  const contentVariants = g.heroVariants === 'content';
  const centered =
    g.bp.composition.heroStrategy === 'monumental_type_stage' ||
    (contentVariants &&
      g.bp.composition.heroStrategy !== 'asymmetric_split' &&
      (g.design.industryLabel === 'AI platform' || (g.isDark && g.design.industryLabel === 'Product platform'))) ||
    (g.bp.composition.heroStrategy !== 'asymmetric_split' && g.bp.composition.heroStrategy !== 'full_bleed_overlay');
  const reversed = contentVariants && !centered && !g.isDark && g.design.industryLabel === 'Product platform';
  const diagramSeed = 3 + (centered ? 2 : reversed ? 1 : 0);

  return {
    kind: 'hero-dev',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    centered,
    reversed,
    kicker: kicker(g, s),
    hl: accentHeadline(g, hl, css, s),
    sub,
    actions: actions(g, s, g.design.ctaLabel, g.design.secondaryCta, nextId, workId, 'btn-primary', 'btn-ghost'),
    visual: sec.imageUrl
      ? { type: 'image', plate: plateModel(g, sec, diagramSeed, hl) }
      : {
          type: 'spec',
          chromeTitle: g.shortBrand,
          chromeTag: g.design.industryLabel,
          diagram: renderDiagramSvg(g, diagramSeed, centered ? 960 : 800, centered ? 340 : 380),
          rows,
        },
  };
}

function metricsStrip(g: G, s: Surf): MetricsStripModel | undefined {
  const st = surfStyles(s);
  const rows = g.bp.composition.sections.filter((x) => x.role !== 'hero' && x.role !== 'footer' && cleanCopy(x.headline) && cleanCopy(x.subcopy)).slice(0, 4);
  const tiles = rows.length >= 2
    ? rows
    : (firstShowcase(g.bp)?.items ?? []).filter((it) => cleanCopy(it.title)).slice(0, 4).map((it) => ({ id: '', headline: it.title, subcopy: it.description ?? '' }));
  if (tiles.length < 2) return undefined;
  return {
    kind: 'metrics_strip',
    id: 'sec_overview',
    motion: '',
    style: st.boxBottom,
    surface: st,
    tiles: tiles.map((x, i) => ({ targetId: x.id, i: idx(i), title: cleanCopy(x.headline), desc: truncateWords(cleanCopy(x.subcopy), 110), style: st.borderColorStyle })),
  };
}

function heroBrut(g: G, sec: BlueprintSection, nextId: string, workId: string): HeroBrutModel {
  const T = g.t;
  const s = surfOf(g, sec.surface);
  const hl = cleanCopy(sec.headline) || g.brand;
  const sub = cleanCopy(sec.subcopy);
  const split = g.heroVariants === 'content' && hl.length > 26;
  const base = clamp(Number(sec.headlinePx ?? T.dispPx), 24, 140);
  const longest = Math.max(1, ...hl.split(/\s+/).map((w) => w.length));
  const wanted = hl.length <= 12 ? Math.min(184, base * 2) : hl.length <= 24 ? Math.min(132, base * 1.4) : Math.min(base, hl.length > 28 ? 78 : 100);
  const colShare = split ? 0.48 : 0.84;
  const px = Math.round(clamp(Math.min(wanted, (1440 * colShare) / (0.7 * longest)), 36, 184));
  const css = `clamp(${Math.round(clamp(Math.min(px * 0.42, 350 / (0.7 * longest)), 28, 54))}px, ${(px / 14.4).toFixed(2)}vw, ${px}px)`;
  const on = onColor(g.accent, g);
  const field: Surf = split
    ? { bg: s.bg, fg: s.fg, muted: s.muted, border: rgba(s.fg, 0.9), cardBg: s.cardBg }
    : { bg: g.accent, fg: on, muted: contrastRatio(g.accent, g.ground) >= 4.5 ? g.ground : on, border: rgba(on, 0.9), cardBg: rgba(on, 0.08) };
  const markBg = split ? g.accent : field.fg;
  const markFg = split ? on : field.bg;
  return {
    kind: 'hero-brut',
    id: sec.id,
    motion: motionOf(sec),
    style: split ? `background:${field.bg};color:${field.fg};border-bottom:3px solid ${field.fg};` : `background:${field.bg};color:${field.fg};`,
    surface: surfStyles(s),
    split,
    field: surfStyles(field),
    plateStyle: split ? `border-color:${field.fg};` : '',
    top: [g.design.industryLabel, g.shortBrand],
    hl: markedHeadline(g, hl, css, markBg, markFg),
    sub,
    actions: {
      primary: {
        label: g.design.ctaLabel,
        href: `#${nextId}`,
        cls: 'btn-brut',
        style: split ? `background:${g.accent};color:${on};border-color:${field.fg};` : `background:${field.fg};color:${field.bg};border-color:${field.fg};`,
      },
      secondary: g.design.secondaryCta
        ? { label: g.design.secondaryCta, href: `#${workId}`, cls: 'btn-brut-ghost', style: `border-color:${field.fg};color:${field.fg};` }
        : undefined,
    },
    plate: split ? plateModel(g, sec, 6, hl, 720, 860) : plateModel(g, sec, 5, hl),
  };
}

function heroShop(g: G, sec: BlueprintSection, nextId: string, shopId: string): HeroShopModel {
  const T = g.t;
  const s = surfOf(g, sec.surface);
  const st = surfStyles(s);
  const hl = cleanCopy(sec.headline) || g.brand;
  const sub = cleanCopy(sec.subcopy);
  const { css } = fluidHl(hl, clamp(Number(sec.headlinePx ?? T.dispPx), 24, 140), 0.92, 0.4, 0.6);
  const banner = Boolean(sec.imageUrl);
  return {
    kind: 'hero-shop',
    id: sec.id,
    motion: motionOf(sec),
    style: banner ? '' : st.box,
    surface: st,
    banner,
    cardStyle: banner ? `${st.box}border:1px solid ${s.border};` : '',
    plateStyle: banner ? '' : st.borderBox,
    kicker: kicker(g, s),
    hl: headline(g, hl, css),
    sub,
    actions: actions(g, s, g.design.ctaLabel, g.design.secondaryCta, nextId, shopId, 'btn-shop', 'btn-ghost'),
    plate: banner ? plateModel(g, sec, 7, hl) : { svg: renderStillSvg(g, 2) },
  };
}

function heroMag(g: G, sec: BlueprintSection, nextId: string): HeroMagModel {
  const T = g.t;
  const s = surfOf(g, sec.surface);
  const st = surfStyles(s);
  const hl = cleanCopy(sec.headline) || g.brand;
  const sub = cleanCopy(sec.subcopy);
  const { css } = fluidHl(hl, clamp(Number(sec.headlinePx ?? T.dispPx), 24, 140), 0.95, 0.46, 0.58);
  const pullRaw =
    (firstShowcase(g.bp)?.items ?? []).find((it) => cleanCopy(it.description) && !/^Selected commission/i.test(String(it.description)))?.description ??
    g.bp.composition.sections.find((x) => x.role !== 'hero' && cleanCopy(x.subcopy) && cleanCopy(x.subcopy).length >= 40)?.subcopy ??
    '';
  return {
    kind: 'hero-mag',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxDouble,
    surface: st,
    plateStyle: st.borderBox,
    pullStyle: st.fgStyle,
    kicker: { ...kicker(g, s), idx: 'Feature' },
    hl: headline(g, hl, css, 'gh-mag-hl'),
    sub,
    byline: { label: g.design.ctaLabel, targetId: nextId, style: `color:${s.fg};border-bottom:1px solid ${g.accent};` },
    plate: plateModel(g, sec, 4, hl),
    pull: pullRaw ? truncateWords(cleanCopy(pullRaw), 150) : '',
    railStyle: `border-left:3px solid ${g.accent};`,
  };
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function bento(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, sectionIdx: number): BentoModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title));
  const palette = [g.accent, g.ink, g.surface, g.accent];
  const three = ['span7', 'span5', 'span12'];
  return {
    kind: 'bento',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    head: head(g, s, cleanCopy(sec.headline) || 'Capabilities', cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80), 'sec-head-row'),
    cards: items.slice(0, 6).map((it, ci) => ({
      span: items.length === 3 ? (three[ci] ?? 'span6') : ci % 4 === 0 || ci % 4 === 3 ? 'span7' : 'span5',
      style: st.card,
      topStyle: st.borderBottom,
      i: idx(ci),
      idxStyle: st.mutedStyle,
      barStyle: `background:${palette[ci % palette.length]};`,
      plate: plateModel(g, it, sectionIdx * 10 + ci + 11, it.title || ''),
      meta: itemMeta(it),
      title: cleanCopy(it.title),
      desc: cleanCopy(it.description),
    })),
  };
}

function statement(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, sectionIdx: number): StatementModel {
  return {
    kind: 'statement',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    kicker: { ...kicker(g, s), idx: idx(sectionIdx) },
    hl: cleanCopy(sec.headline) || 'Overview',
    hlStyle: `font-size:clamp(30px, 4.4vw, 64px);${dispStyle(g)}`,
    sub: cleanCopy(sec.subcopy),
    plate: { svg: renderDiagramSvg(g, sectionIdx * 9 + 7, 1200, 460) },
    plateStyle: `${st.borderBox}border-radius:var(--radius);`,
  };
}

function specSplit(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles): SpecSplitModel {
  const own = (sec.items ?? []).filter((it) => cleanCopy(it.title));
  const rows = (own.length >= 2 ? own : g.bp.composition.sections.filter((x) => x.role !== 'hero' && cleanCopy(x.headline) && x.id !== sec.id))
    .slice(0, 5)
    .map(
      (r, i) =>
        ({
          i: idx(i),
          title: cleanCopy((r as BlueprintSectionItem).title ?? (r as BlueprintSection).headline),
          desc: truncateWords(cleanCopy((r as BlueprintSectionItem).description ?? (r as BlueprintSection).subcopy), 140),
        }) as SpecSplitModel['rows'][number],
    );
  return {
    kind: 'spec_split',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    head: head(g, s, cleanCopy(sec.headline) || 'Overview', cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80)),
    tableStyle: st.card,
    rowStyle: st.borderTop,
    rows,
  };
}

function tiles(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, sectionIdx: number): TilesModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title));
  const spans = ['span7', 'span5', 'span12', 'span5', 'span7', 'span12'];
  const list: TilesModel['tiles'] = items.length
    ? items.slice(0, 6).map((it, ci) => ({
        span: spans[ci % spans.length]!,
        plate: plateModel(g, it, sectionIdx * 10 + ci + 13, it.title || ''),
        i: idx(ci),
        title: cleanCopy(it.title),
        desc: cleanCopy(it.description),
      }))
    : [
        { span: 'span7', plate: { svg: renderPosterSvg(g, sectionIdx * 7 + 3, s.bg) }, i: '', title: '', desc: '' },
        { span: 'span5', plate: { svg: renderPosterSvg(g, sectionIdx * 7 + 5, s.bg) }, i: '', title: '', desc: '' },
      ];
  return {
    kind: 'tiles',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxHeavy,
    surface: st,
    tileStyle: `border:2px solid ${s.fg};`,
    capStyle: `border-top:2px solid ${s.fg};`,
    head: head(g, s, cleanCopy(sec.headline) || (items.length ? 'Selected work' : 'Work'), cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80)),
    tiles: list,
  };
}

function band(g: G, sec: BlueprintSection): BandModel {
  const hl = cleanCopy(sec.headline) || g.design.industryLabel;
  const sub = cleanCopy(sec.subcopy);
  const bg = g.isDark ? (g.ink === g.ground ? g.surface : g.ground) : g.ink;
  const fg = onColor(bg, g);
  const box = `background:${bg};color:${fg};`;
  return {
    kind: 'band',
    id: sec.id,
    motion: motionOf(sec),
    style: box,
    surface: { bg, fg, muted: fg, borderColor: fg, box, mutedStyle: `color:${fg};`, fgStyle: `color:${fg};`, borderColorStyle: `border-color:${fg};`, boxBottom: box, boxHeavy: box, boxDouble: box, card: box, borderBox: '', borderBottom: '', borderTop: '', borderLeft: '' },
    text: hl.toUpperCase(),
    hl,
    hlStyle: `font-size:${secFluid(clamp(Number(sec.headlinePx), 24, 80))};${dispStyle(g)}`,
    sub,
    subStyle: `color:${fg};opacity:0.82;`,
    marqueeStyle: `${dispStyle(g)}color:${accentForText(g, fg, bg, 3)};`,
  };
}

function lookbook(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, sectionIdx: number): LookbookModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title));
  const count = items.length;
  // 3 items close the row with a wide card instead of leaving half a row empty.
  const spans = items.length === 3 ? ['span7', 'span5', 'span12'] : ['span7', 'span5', 'span5', 'span7', 'span6', 'span6'];
  return {
    kind: 'lookbook',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    head: head(g, s, cleanCopy(sec.headline) || 'The collection', '', clamp(Number(sec.headlinePx), 24, 80), 'sec-head-row', `${count} ${count === 1 ? 'item' : 'items'}`),
    mediaStyle: st.borderBox,
    badgeStyle: `${st.box}border:1px solid ${s.border};`,
    priceStyle: st.fgStyle,
    products: items.slice(0, 6).map((it, ci) => {
      const title = cleanCopy(it.title);
      const price = CURRENCY_RE.exec(`${title} ${cleanCopy(it.meta)}`)?.[0] ?? '';
      const span = spans[ci % spans.length]!;
      return {
        span,
        plate: plateModel(g, it, sectionIdx * 10 + ci + 17, title, span === 'span12' ? 1200 : 800, span === 'span12' ? 520 : 1000),
        badge: idx(ci),
        title: title.replace(CURRENCY_RE, '').trim() || title,
        price,
        meta: itemMeta(it),
        desc: cleanCopy(it.description),
      };
    }),
  };
}

function campaign(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, sectionIdx: number): CampaignModel {
  return {
    kind: 'campaign',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    plate: plateModel(g, sec, sectionIdx * 5 + 9, cleanCopy(sec.headline) || 'The label'),
    kicker: kicker(g, s),
    head: head(g, s, cleanCopy(sec.headline) || 'The label', cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80)),
    link: { label: g.design.secondaryCta || 'Browse', targetId: g.nav[0]?.id || 'main', style: `color:${s.fg};border-bottom:1px solid ${g.accent};` },
  };
}

function magIndex(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles): IndexModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title));
  return {
    kind: 'index',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxDouble,
    surface: st,
    listStyle: st.borderBottom,
    rowStyle: st.borderTop,
    plateStyle: st.borderBox,
    head: head(g, s, cleanCopy(sec.headline) || 'In this issue', cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80)),
    rows: items.slice(0, 6).map((it, ci) => ({
      num: String(ci + 1).padStart(2, '0'),
      meta: itemMeta(it),
      title: cleanCopy(it.title),
      desc: cleanCopy(it.description),
      plate: plateModel(g, it, ci + 21, cleanCopy(it.title)),
    })),
  };
}

function columns(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles): ColumnsModel {
  const paras = [cleanCopy(sec.subcopy), ...(sec.items ?? []).map((it) => cleanCopy(it.description)).filter((d) => d && !/^Selected commission/i.test(d))].filter(
    (p): p is string => Boolean(p && p.length >= 24),
  );
  const pull = paras.length >= 2 ? paras[1]! : '';
  const body = (pull ? [paras[0]!, ...paras.slice(2)] : paras).slice(0, 4);
  return {
    kind: 'columns',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    head: head(g, s, cleanCopy(sec.headline) || 'Essay', '', clamp(Number(sec.headlinePx), 24, 80)),
    pull: pull ? truncateWords(pull, 180) : '',
    pullStyle: `${st.fgStyle}border-top:3px double ${s.border};border-bottom:3px double ${s.border};`,
    bodyStyle: st.fgStyle,
    body,
  };
}

// ---------------------------------------------------------------------------
// Business sections — available in every grammar, triggered by the blueprint itself
// (`layout` or `role` = pricing | plans | faq | cta_banner | metrics_strip). Nothing is invented:
// plan names/prices/summaries and questions/answers all come from the section's items[].
// ---------------------------------------------------------------------------

export const BUSINESS_KINDS = ['pricing', 'faq', 'cta_banner', 'metrics_strip'] as const;
const BUSINESS_ALIASES: Record<string, (typeof BUSINESS_KINDS)[number]> = { pricing: 'pricing', plans: 'pricing', faq: 'faq', cta_banner: 'cta_banner', metrics_strip: 'metrics_strip' };
const FEATURED_RE = /\b(featured|popular|populer|most popular|recommended|rekomendasi)\b/i;
const GENERIC_CTA_RE = /^(?:explore(?: \w+)?|learn more|view (?:work|more|all)|get started(?: today)?|read more|contact us|find out more|know more)$/i;

/** Which business section a blueprint section asks for, if any and if it has the content to render. */
function businessKind(sec: BlueprintSection): (typeof BUSINESS_KINDS)[number] | undefined {
  const kind = BUSINESS_ALIASES[sec.layout] ?? BUSINESS_ALIASES[String(sec.role ?? '')];
  if (!kind) return undefined;
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title));
  if (kind === 'faq') return items.some((it) => cleanCopy(it.description)) ? 'faq' : undefined;
  if (kind === 'pricing' || kind === 'metrics_strip') return items.length >= 1 ? kind : undefined;
  return kind;
}

function pricing(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, targetId: string): PricingModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title)).slice(0, 4);
  const explicit = items.map((it) => FEATURED_RE.exec(`${cleanCopy(it.title)} ${cleanCopy(it.meta)}`)?.[1] ?? null);
  const hasExplicit = explicit.some(Boolean);
  const featuredIndex = hasExplicit ? explicit.findIndex(Boolean) : items.length >= 3 ? Math.floor((items.length - 1) / 2) : -1;
  const sectionCta = cleanCopy(sec.ctaLabel);
  const sharedCta = sectionCta && !GENERIC_CTA_RE.test(sectionCta) ? sectionCta : '';
  const isIdPricing = /\b(paket|harga|biaya|juta|rp|populer)\b/i.test(
    `${sec.headline ?? ''} ${items.map((it) => `${it.title} ${it.meta ?? ''}`).join(' ')}`,
  );
  const fgStyle = st.fgStyle;
  return {
    kind: 'pricing',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    head: head(g, s, cleanCopy(sec.headline) || 'Pricing', cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80)),
    planStyle: st.card,
    planFeaturedStyle: `background:${s.cardBg};border:2px solid ${g.accent};`,
    priceStyle: fgStyle,
    flagStyle: `background:${g.accent};color:${onColor(g.accent, g)};`,
    plans: items.map((it, i) => {
      const rawName = cleanCopy(it.title);
      const meta = cleanCopy(it.meta);
      const price = CURRENCY_RE.test(meta) ? meta : '';
      const metaNote = price ? '' : itemMeta(it);
      const strip = (t: string): string => t.replace(FEATURED_RE, '').replace(/[\s(),·–—-]+$/, '').replace(/^[\s(),·–—-]+/, '').trim();
      const planName = strip(rawName).replace(CURRENCY_RE, '').trim() || rawName;
      return {
        name: planName,
        price,
        meta: strip(metaNote),
        desc: cleanCopy(it.description),
        featured: i === featuredIndex,
        flag: i === featuredIndex ? (explicit[i] ?? (isIdPricing ? 'Populer' : 'Featured')) : '',
        cta: {
          label: sharedCta || `${isIdPricing ? 'Pilih' : 'Choose'} ${planName}`,
          href: `#${targetId}`,
          cls: 'gh-plan-cta',
          style: `${st.borderColorStyle}${fgStyle}`,
        },
      };
    }),
  };
}

function faq(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles): FaqModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title) && cleanCopy(it.description));
  return {
    kind: 'faq',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    head: head(g, s, cleanCopy(sec.headline) || 'FAQ', cleanCopy(sec.subcopy), clamp(Number(sec.headlinePx), 24, 80)),
    listStyle: st.borderTop,
    itemStyle: st.borderBottom,
    items: items.map((it) => ({ q: cleanCopy(it.title), a: cleanCopy(it.description) })),
  };
}

function ctaBanner(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles, targetId: string, workId: string): CtaBannerModel {
  const own = cleanCopy(sec.ctaLabel);
  const primary = own && !GENERIC_CTA_RE.test(own) ? own : g.design.ctaLabel;
  const a: ActionsModel = { primary: { label: primary, href: `#${targetId}`, cls: 'btn-primary', style: `background:${g.accent};color:${onColor(g.accent, g)};` } };
  if (g.design.secondaryCta) a.secondary = { label: g.design.secondaryCta, href: `#${workId}`, cls: 'btn-ghost', style: `border-color:${s.border};color:${s.fg};` };
  return {
    kind: 'cta_banner',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    kicker: kicker(g, s),
    hl: cleanCopy(sec.headline) || 'Get in touch',
    hlStyle: `font-size:${secFluid(clamp(Number(sec.headlinePx) || 56, 24, 80))};${dispStyle(g)}`,
    sub: cleanCopy(sec.subcopy),
    actions: a,
  };
}

function metricsFromItems(g: G, sec: BlueprintSection, s: Surf, st: SurfStyles): MetricsStripModel {
  const items = (sec.items ?? []).filter((it) => cleanCopy(it.title)).slice(0, 4);
  return {
    kind: 'metrics_strip',
    id: sec.id,
    motion: motionOf(sec),
    style: st.boxBottom,
    surface: st,
    tiles: items.map((it, i) => ({ targetId: '', i: idx(i), title: cleanCopy(it.title), desc: truncateWords(cleanCopy(it.description), 110), style: st.borderColorStyle })),
  };
}

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

function footer(g: G, sec: BlueprintSection): FooterModel | undefined {
  const s = surfOf(g, sec.surface);
  const st = surfStyles(s);
  const hl = cleanCopy(sec.headline);
  const sub = cleanCopy(sec.subcopy);
  const colophon = `${g.brand} — ${g.design.industryLabel}`;
  const base = {
    id: sec.id,
    motion: motionOf(sec),
    surface: st,
    brand: g.shortBrand,
    homeId: g.bp.composition.sections[0]?.id || 'main',
    nav: g.nav.map((n) => ({ id: n.id, label: n.label })),
    hl,
    hlStyle: `font-size:${secFluid(clamp(Number(sec.headlinePx), 24, 60))};${dispStyle(g)}`,
    sub: '',
    colophon,
    colophonStyle: st.mutedStyle,
    wordmark: '',
    wordmarkStyle: '',
  };
  switch (g.grammar) {
    case 'dev_bento_spec':
      return { ...base, kind: 'footer-dev', style: `${st.box}border-top:1px solid ${s.border};`, sub: sub || cleanCopy(g.bp.composition.sections[0]?.subcopy) || colophon };
    case 'brutalist_poster':
      return {
        ...base,
        kind: 'footer-brut',
        style: `${st.box}border-top:3px solid ${s.fg};`,
        wordmark: g.shortBrand.toUpperCase(),
        wordmarkStyle: `color:${g.accent};${dispStyle(g)}font-size:min(${(92 / (Math.max(4, g.shortBrand.length) * 0.64)).toFixed(1)}vw, clamp(72px, 16.5vw, 250px));`,
      };
    case 'commerce_lookbook':
      return { ...base, kind: 'footer-shop', style: `${st.box}border-top:1px solid ${s.border};`, sub: hl ? sub || hl : '' };
    case 'editorial_magazine':
      return { ...base, kind: 'footer-mag', style: `${st.box}border-top:3px double ${s.fg};`, sub: hl ? sub || hl : '' };
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Document (title, body class, data-* attributes, :root custom properties)
// ---------------------------------------------------------------------------

function buildDocument(g: G): DocModel {
  const d = g.design;
  const bp = g.bp;
  const dataAttrs: Record<string, string> = {
    'data-grammar': d.grammar,
    'data-header-style': d.headerStyle,
    'data-color-personality': d.colorPersonality,
    'data-grammar-source': d.grammarSource,
    'data-display-source': d.typographySource,
    'data-cta-source': d.ctaSource,
    'data-accent-source': d.accentSource,
    'data-archetype': String(bp.archetype ?? ''),
    'data-skin': g.t.skin,
    'data-paradigm': String(bp.kinetics.paradigm ?? ''),
    'data-motion-density': String(bp.kinetics.motionDensity ?? ''),
    'data-display-font-requested': g.dispFont.requested,
    'data-body-font-requested': g.bodyFont.requested,
    'data-display-font-resolved': g.dispFont.primaryInstalled,
    'data-body-font-resolved': g.bodyFont.primaryInstalled,
  };
  const s = surfOf(g, 'ground');
  const g_ground = parseColor(g.ground);
  const g_ink = parseColor(g.ink);
  const varsMap: Record<string, string> = {
    '--ground': g.ground,
    '--surface': g.surface,
    '--ink': g.ink,
    // `var(--muted)` is used on tinted cards too (spec rows, plan meta): AA on ground AND there.
    '--muted': aaMutedColor(s.muted, g.ground, g.ink, [
      tintCss(g_ink, 0.06, g_ground),
      tintCss(g_ink, 0.04, g_ground),
      g.surface,
    ]),
    '--accent': g.accent,
    '--on-accent': onColor(g.accent, g),
    // Accent-coloured small text (indices, tags): AA on the ground AND on tinted cards/surface.
    '--accent-text': accentForText(g, g.ink, g.ground, AA_NORMAL_TEXT, [tintCss(g_ink, 0.06, g_ground), tintCss(g_ink, 0.04, g_ground), g.surface]),
    '--border': s.border,
    '--card': s.cardBg,
    '--disp': g.dispFont.cssStack.replace(/"/g, "'"),
    '--body': g.bodyFont.cssStack.replace(/"/g, "'"),
    '--mono': monoStack(g).replace(/"/g, "'"),
    '--small': `${g.t.smallPx}px`,
    '--body-px': `${g.t.bodyPx}px`,
    '--disp-w': String(g.t.dispW),
    '--body-w': String(g.t.bodyW),
    '--track': `${g.t.dispTrack}em`,
    '--gap': `${g.t.gapPx}px`,
    '--hdr-h': `${g.headerHeight}px`,
    '--maxw': `${CONTAINER_WIDTH[g.grammar]}px`,
    '--radius': g.grammar === 'brutalist_poster' ? '0px' : g.grammar === 'dev_bento_spec' ? '10px' : g.grammar === 'commerce_lookbook' ? '4px' : '0px',
  };
  return {
    title: g.brand,
    bodyClass: `g g-${g.grammar.split('_')[0]}`,
    dataAttrs,
    vars: Object.entries(varsMap)
      .map(([k, v]) => `${k}:${v}`)
      .join(';'),
    varsMap,
  };
}

// ---------------------------------------------------------------------------
// Page assembly (same order, same section→kind mapping for every renderer)
// ---------------------------------------------------------------------------

export function buildPage(g: G): PageModel {
  const secs = g.bp.composition.sections;
  const heroIdx = secs.findIndex((s) => s.role === 'hero');
  const firstSec = secs[0];
  if (heroIdx < 0 && firstSec) firstSec.role = 'hero';
  const h = secs[heroIdx < 0 ? 0 : heroIdx]!;
  const body = secs.slice((heroIdx < 0 ? 0 : heroIdx) + 1);
  const foot = body.length >= 1 && (body[body.length - 1]!.role === 'footer' || (body.length >= 2 && body[body.length - 1]!.role !== 'hero')) ? body[body.length - 1]! : undefined;
  const mids = foot ? body.slice(0, -1) : body;
  const firstWork = mids.find((x) => x.role !== 'footer' && (x.items?.length || x.layout.includes('bento') || x.layout.includes('index') || x.role === 'showcase' || x.role === 'gallery')) ?? mids[0] ?? foot;
  const next = mids[0] ?? foot;
  const nextId = (next ?? h).id;
  const workId = (firstWork ?? next ?? h).id;

  let hero: PageModel['hero'];
  let strip: MetricsStripModel | undefined;
  switch (g.grammar) {
    case 'dev_bento_spec':
      hero = heroDev(g, h, nextId, workId);
      strip = metricsStrip(g, surfOf(g, h.surface));
      break;
    case 'brutalist_poster':
      hero = heroBrut(g, h, nextId, workId);
      break;
    case 'commerce_lookbook':
      hero = heroShop(g, h, nextId, workId);
      break;
    default:
      hero = heroMag(g, h, nextId);
  }

  const sections: SectionModel[] = [];
  const contactId = foot?.id ?? nextId;
  mids.forEach((sec, i) => {
    const s = surfOf(g, sec.surface);
    const st = surfStyles(s);
    // Business sections first: the blueprint asks for them explicitly and they render the same in
    // every grammar.
    const biz = businessKind(sec);
    if (biz === 'pricing') return sections.push(pricing(g, sec, s, st, contactId));
    if (biz === 'faq') return sections.push(faq(g, sec, s, st));
    if (biz === 'cta_banner') return sections.push(ctaBanner(g, sec, s, st, contactId, workId));
    if (biz === 'metrics_strip') return sections.push(metricsFromItems(g, sec, s, st));
    const isShow = (sec.items?.length ?? 0) >= 2 || ['staggered_bento', 'editorial_index'].includes(sec.layout) || sec.role === 'showcase' || sec.role === 'gallery';
    // A showcase the model left without items[] must never render an empty grid: each grammar
    // has a text+plate fallback (statement / poster tiles / campaign / columns).
    const hasItems = (sec.items?.length ?? 0) >= 2;
    switch (g.grammar) {
      case 'dev_bento_spec':
        sections.push(hasItems ? bento(g, sec, s, st, i) : isShow ? statement(g, sec, s, st, i) : specSplit(g, sec, s, st));
        break;
      case 'brutalist_poster':
        sections.push(isShow ? tiles(g, sec, s, st, i) : band(g, sec));
        break;
      case 'commerce_lookbook':
        sections.push(hasItems ? lookbook(g, sec, s, st, i) : campaign(g, sec, s, st, i));
        break;
      default:
        sections.push(hasItems ? magIndex(g, sec, s, st) : columns(g, sec, s, st));
    }
  });

  const page: PageModel = {
    grammar: g.grammar,
    doc: buildDocument(g),
    googleSpecs: [...g.googleSpecs],
    headerStyle: g.design.headerStyle,
    colorPersonality: g.design.colorPersonality,
    industryLabel: g.design.industryLabel,
    heroVariants: g.heroVariants,
    brand: g.brand,
    displayFont: g.dispFont.cssStack,
    header: buildHeader(g),
    hero,
    sections,
  };
  if (strip) page.strip = strip;
  const f = foot ? footer(g, foot) : undefined;
  if (f) page.footer = f;
  return page;
}
