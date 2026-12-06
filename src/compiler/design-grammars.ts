/**
 * Compositional Design Grammars — renderers for grammars #2–#5.
 *
 *   dev_bento_spec      SaaS / devtool        floating pill nav · split hero with terminal +
 *                                            spec card · overview strip · accent-coded bento ·
 *                                            spec table · "Start building / View docs"
 *   brutalist_poster    agency / culture      bordered-grid nav · giant uppercase poster hero on
 *                                            an accent field · duotone tiles · inverted colour
 *                                            band with marquee · offset pill buttons
 *   commerce_lookbook   retail                announcement + centred masthead · campaign hero ·
 *                                            product lookbook with index badge / price slot ·
 *                                            "Shop collection / Browse categories"
 *   editorial_magazine  media / journal       double-rule masthead · lead-story hero with pull
 *                                            quote rail · numbered index · drop-cap columns
 *
 * Shared contract with the legacy renderer (so the 8-Gate QA and the probe keep working):
 *   - the header is always `<header class="topbar …">` and is `position: fixed`; its real height
 *     is what QA measures, and every hero pads below it,
 *   - page sections are direct children of `<main>` / `<footer>` with ids,
 *   - `data-display-font-requested` / `data-body-font-requested` name the faces actually loaded,
 *   - no fabricated numbers, prices, dates or policies: every string is blueprint copy, a page
 *     anchor, or a label derived from the grammar decision.
 */
import type { CompileOptions, DesignBlueprint } from './blueprint-compiler.js';
import { escHtml } from './blueprint-compiler.js';
import type {
  ActionsModel,
  BandModel,
  BentoModel,
  CampaignModel,
  ColumnsModel,
  CtaBannerModel,
  FaqModel,
  FooterModel,
  HeaderModel,
  HeadModel,
  HeadlineModel,
  HeroBrutModel,
  HeroDevModel,
  HeroMagModel,
  HeroShopModel,
  IndexModel,
  KickerModel,
  LookbookModel,
  MetricsStripModel,
  NavItemModel,
  PageModel,
  PricingModel,
  SpecSplitModel,
  StatementModel,
  TilesModel,
} from './page-model-types.js';
import type { GrammarDesign } from './design-grammar.js';
import { buildContext } from './page-model.js';
import { buildPage, motionAttr } from './page-build.js';
import type { PlateModel } from './page-model-types.js';
import { BASE_CSS, GRAMMAR_CSS, MASTHEAD_CSS, MENU_JS, MOTION_JS } from './grammar-css.js';

// ---------------------------------------------------------------------------
// Headers — 4 genuinely different DOM structures (all `<header class="topbar">`, all fixed)
// ---------------------------------------------------------------------------

const MENU_ID = 'site-menu';
const MENU_BUTTON = `<button type="button" class="menu-toggle" aria-expanded="false" aria-controls="${MENU_ID}" data-menu-toggle><span class="menu-toggle-bars" aria-hidden="true" data-open="false"></span><span class="sr-only">Open menu</span></button>`;
const menuPanel = (nav: NavItemModel[]): string => `
    <div class="menu-panel" id="${MENU_ID}" hidden><nav aria-label="Primary mobile">${navHtml(nav)}</nav></div>`;

function navHtml(nav: NavItemModel[], cls = ''): string {
  return nav.map((n) => `<a${cls ? ` class="${cls}"` : ''} href="#${escHtml(n.id)}">${escHtml(n.label)}</a>`).join('');
}

function renderHeader(h: HeaderModel): string {
  const home = `#${escHtml(h.homeId)}`;
  const brand = escHtml(h.brand);
  switch (h.style) {
    case 'floating_pill':
      return `
  <header class="topbar hdr-pill">
    <div class="pill">
      <a class="brand" href="${home}"><span class="brand-mark" aria-hidden="true"></span>${brand}</a>
      <nav aria-label="Primary">${navHtml(h.nav)}</nav>
      <a class="pill-cta" href="#${escHtml(h.cta.targetId)}">${escHtml(h.cta.label)}</a>
      ${MENU_BUTTON}
    </div>${menuPanel(h.nav)}
  </header>`;
    case 'centered_masthead':
      return `
  <header class="topbar hdr-masthead">
    <div class="mast-meta"><span>${escHtml(h.metaLeft)}</span><a href="#${escHtml(h.metaRight.targetId)}">${escHtml(h.metaRight.label)}</a>${MENU_BUTTON}</div>
    <a class="brand mast-brand" href="${home}">${brand}</a>
    <nav class="mast-nav" aria-label="Primary">${navHtml(h.nav)}</nav>${menuPanel(h.nav)}
  </header>`;
    case 'bordered_grid':
      return `
  <header class="topbar hdr-grid">
    <a class="brand" href="${home}">${brand}</a>
    <nav aria-label="Primary">${navHtml(h.nav)}</nav>
    <a class="grid-cta" href="#${escHtml(h.cta.targetId)}">${escHtml(h.cta.label)}</a>
    ${MENU_BUTTON}${menuPanel(h.nav)}
  </header>`;
    default:
      return `
  <header class="topbar">
    <div class="container topbar-inner">
      <a class="brand" href="${home}">${brand}</a>
      <nav aria-label="Primary">${navHtml(h.nav)}</nav>
      ${MENU_BUTTON}
    </div>${menuPanel(h.nav)}
  </header>`;
  }
}

// ---------------------------------------------------------------------------
// Shared blocks — markup only; every value comes from the page model
// ---------------------------------------------------------------------------

function plateHtml(p: PlateModel): string {
  if (p.image) {
    return `<img class="art-svg art-photo" src="${escHtml(p.image.src)}" alt="${escHtml(p.image.alt)}" loading="eager" decoding="sync" />`;
  }
  return p.svg ?? '';
}

function buttonsHtml(a: ActionsModel): string {
  const p = a.primary;
  const ghost = a.secondary
    ? `
        <a class="btn ${a.secondary.cls}" href="${escHtml(a.secondary.href)}" style="${a.secondary.style}">${escHtml(a.secondary.label)}</a>`
    : '';
  return `
        <div class="actions">
          <a class="btn ${p.cls}" href="${escHtml(p.href)}" style="${p.style}">${escHtml(p.label)}</a>${a.secondary ? ghost : ''}
        </div>`;
}

/** `<div class="actions">` in the poster layout (buttons on their own lines, no ghost indentation). */
function brutActionsHtml(a: ActionsModel): string {
  const p = a.primary;
  return `<div class="actions">
                <a class="btn ${p.cls}" href="${escHtml(p.href)}" style="${p.style}">${escHtml(p.label)}</a>
                ${a.secondary ? `<a class="btn ${a.secondary.cls}" href="${escHtml(a.secondary.href)}" style="${a.secondary.style}">${escHtml(a.secondary.label)}</a>` : ''}
              </div>`;
}

function kickerHtml(k: KickerModel): string {
  return `<span class="kicker" style="${k.style}">${k.idx ? `<span class="kicker-idx">${escHtml(k.idx)}</span>` : ''}<span class="kdot" style="${k.dotStyle}"></span>${escHtml(k.label)}</span>`;
}

/** Bare kicker (label only — used for meta rows and count labels). */
function plainKicker(label: string, style: string): string {
  return `<span class="kicker" style="${style}">${escHtml(label)}</span>`;
}

/** `<h1>`: plain, accent-tailed (dev) or duotone-marked (brutalist). */
function headlineHtml(hl: HeadlineModel): string {
  let inner = escHtml(hl.text);
  if (hl.accentTail !== undefined && hl.accentHead !== undefined) {
    inner = `${escHtml(hl.accentHead)} <span class="gh-accent-words" style="${hl.accentStyle}">${escHtml(hl.accentTail)}</span>`;
  } else if (hl.words && (hl.markIndex ?? -1) >= 0) {
    inner = hl.words
      .map((w, i) => (i === hl.markIndex ? `<mark class="gh-mark" style="${hl.markStyle}">${escHtml(w)}</mark>` : escHtml(w)))
      .join(' ');
  }
  return `<h1 class="display-hl ${hl.extra}" style="${hl.style}">${inner}</h1>`;
}

function headHtml(h: HeadModel): string {
  return `
        <div class="sec-head ${h.extra}">
          <h2 class="sec-hl" style="${h.style}">${escHtml(h.hl)}</h2>
          ${h.sub ? `<p class="sec-sub" style="${h.subStyle}">${escHtml(h.sub)}</p>` : ''}
        </div>`;
}

const itemTitle = (disp: string): string => `font-family:${disp};`;

// ---------------------------------------------------------------------------
// ---- HEROES ----
// ---------------------------------------------------------------------------

function heroDev(m: HeroDevModel): string {
  const visual =
    m.visual.type === 'image'
      ? `<figure class="gh-plate gh-dev-plate">${plateHtml(m.visual.plate)}</figure>`
      : `
          <div class="spec-card">
            <div class="spec-chrome">
              <span class="spec-dots" aria-hidden="true"><span class="term-dot"></span><span class="term-dot"></span><span class="term-dot"></span></span>
              <span class="spec-title">${escHtml(m.visual.chromeTitle)}</span>
              <span class="spec-tag">${escHtml(m.visual.chromeTag)}</span>
            </div>
            <figure class="gh-dev-diagram-slot" aria-hidden="true">${m.visual.diagram}</figure>
            ${m.visual.rows.length ? `<dl class="spec-mini">${m.visual.rows.map((r) => `<div class="spec-row"><dt><span class="card-idx">${r.i}</span>${escHtml(r.title)}</dt><dd>${escHtml(r.desc)}</dd></div>`).join('')}</dl>` : ''}
          </div>`;
  return `
        <section id="${escHtml(m.id)}" class="sec sec-hero gh-dev-hero${m.centered ? ' gh-dev-centered' : ''}${m.reversed ? ' gh-dev-reversed' : ''}" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-dev-grid">
            <div class="gh-dev-copy">
              ${kickerHtml(m.kicker)}
              ${headlineHtml(m.hl)}
              ${m.sub ? `<p class="hero-sub" style="${m.surface.mutedStyle}">${escHtml(m.sub)}</p>` : ''}
              ${buttonsHtml(m.actions)}
            </div>
            <div class="gh-dev-visual">
              ${visual}
            </div>
          </div>
        </section>`;
}

function metricsStrip(m: MetricsStripModel): string {
  return `
        <section id="${escHtml(m.id)}" class="sec gh-overview" style="${m.style}">
          <div class="container gh-overview-grid" style="--n:${m.tiles.length};">
            ${m.tiles
              .map(
                (x) => `
              <${x.targetId ? 'a' : 'div'} ${x.targetId ? `href="#${escHtml(x.targetId)}"` : ''} class="ov-tile" style="${x.style}">
                <span class="ov-idx">${x.i}</span>
                <span class="ov-t">${escHtml(x.title)}</span>
                <span class="ov-d" style="${m.surface.mutedStyle}">${escHtml(x.desc)}</span>
              </${x.targetId ? 'a' : 'div'}>`,
              )
              .join('')}
          </div>
        </section>`;
}

function heroBrut(m: HeroBrutModel): string {
  const top = `<div class="gh-brut-top">${plainKicker(m.top[0], m.field.mutedStyle)}${plainKicker(m.top[1], m.field.mutedStyle)}</div>`;
  const sub = m.sub ? `<p class="hero-sub" style="${m.field.mutedStyle}">${escHtml(m.sub)}</p>` : '';
  if (m.split) {
    return `
        <section id="${escHtml(m.id)}" class="sec sec-hero gh-brut-hero gh-brut-split" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-brut-split-grid">
            <div class="gh-brut-split-copy">
              ${top}
              ${headlineHtml(m.hl)}
              ${sub}
              ${brutActionsHtml(m.actions)}
            </div>
            <figure class="gh-plate gh-brut-split-plate" style="${m.plateStyle}">${plateHtml(m.plate)}</figure>
          </div>
        </section>`;
  }
  return `
        <section id="${escHtml(m.id)}" class="sec sec-hero gh-brut-hero" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            ${top}
            ${headlineHtml(m.hl)}
            <div class="gh-brut-grid">
              ${m.sub ? sub : '<span></span>'}
              ${brutActionsHtml(m.actions)}
            </div>
            <figure class="gh-plate gh-brut-plate">${plateHtml(m.plate)}</figure>
          </div>
        </section>`;
}

function heroShop(m: HeroShopModel): string {
  const copy = `${kickerHtml(m.kicker)}
              ${headlineHtml(m.hl)}
              ${m.sub ? `<p class="hero-sub" style="${m.surface.mutedStyle}">${escHtml(m.sub)}</p>` : ''}
              ${buttonsHtml(m.actions)}`;
  if (m.banner) {
    return `
        <section id="${escHtml(m.id)}" class="sec sec-hero gh-shop-banner" ${motionAttr(m.motion)}>
          <figure class="gh-banner-media">${plateHtml(m.plate)}</figure>
          <div class="container gh-banner-card" style="${m.cardStyle}">
            ${copy}
          </div>
        </section>`;
  }
  return `
        <section id="${escHtml(m.id)}" class="sec sec-hero gh-shop-hero" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-shop-grid">
            <div class="gh-shop-copy">
              ${copy}
            </div>
            <figure class="gh-plate gh-shop-plate" style="${m.plateStyle}">${plateHtml(m.plate)}</figure>
          </div>
        </section>`;
}

function heroMag(m: HeroMagModel): string {
  return `
        <section id="${escHtml(m.id)}" class="sec sec-hero gh-mag-hero" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-mag-grid">
            <div class="gh-mag-lead">
              ${kickerHtml(m.kicker)}
              ${headlineHtml(m.hl)}
              ${m.sub ? `<p class="hero-sub gh-mag-deck" style="${m.surface.mutedStyle}">${escHtml(m.sub)}</p>` : ''}
              <a class="gh-mag-byline" href="#${escHtml(m.byline.targetId)}" style="${m.byline.style}">${escHtml(m.byline.label)}<span aria-hidden="true"> →</span></a>
            </div>
            <figure class="gh-plate gh-mag-plate" style="${m.plateStyle}">${plateHtml(m.plate)}</figure>
            ${m.pull ? `<aside class="gh-mag-rail" style="${m.railStyle}"><blockquote class="gh-pull" style="${m.pullStyle}"><p>“${escHtml(m.pull)}”</p></blockquote></aside>` : ''}
          </div>
        </section>`;
}

// ---------------------------------------------------------------------------
// ---- SECTIONS ----
// ---------------------------------------------------------------------------

function bento(m: BentoModel, disp: string): string {
  const cards = m.cards
    .map(
      (c) => `
              <article class="gh-dev-card ${c.span}" style="${c.style}">
                <div class="gh-dev-card-top" style="${c.topStyle}"><span class="card-idx" style="${c.idxStyle}">${c.i}</span><span class="card-bar" style="${c.barStyle}"></span></div>
                <div class="gh-dev-media">${plateHtml(c.plate)}</div>
                <div class="gh-dev-cap">
                  ${c.meta ? `<span class="card-meta" style="${m.surface.mutedStyle}">${escHtml(c.meta)}</span>` : ''}
                  <h3 style="${itemTitle(disp)}">${escHtml(c.title)}</h3>
                  ${c.desc ? `<p style="${m.surface.mutedStyle}">${escHtml(c.desc)}</p>` : ''}
                </div>
              </article>`,
    )
    .join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-dev-bento" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            ${headHtml(m.head)}
            <div class="gh-dev-cards">${cards}
            </div>
          </div>
        </section>`;
}

function statement(m: StatementModel): string {
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-statement" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            ${kickerHtml(m.kicker)}
            <h2 class="sec-hl gh-statement-hl" style="${m.hlStyle}">${escHtml(m.hl)}</h2>
            ${m.sub ? `<p class="sec-sub" style="${m.surface.mutedStyle}">${escHtml(m.sub)}</p>` : ''}
            <figure class="gh-plate gh-statement-plate" style="${m.plateStyle}">${plateHtml(m.plate)}</figure>
          </div>
        </section>`;
}

function specSplit(m: SpecSplitModel): string {
  const rows = m.rows
    .map(
      (r) => `
                <div class="spec-row" style="${m.rowStyle}">
                  <dt><span class="card-idx" style="${m.surface.mutedStyle}">${r.i}</span>${escHtml(r.title)}</dt>
                  <dd style="${m.surface.mutedStyle}">${escHtml(r.desc)}</dd>
                </div>`,
    )
    .join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-spec" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-spec-grid">
            ${headHtml(m.head)}
            <dl class="gh-spec-table" style="${m.tableStyle}">${rows}
            </dl>
          </div>
        </section>`;
}

function tiles(m: TilesModel, disp: string): string {
  // A showcase without items[] renders as a poster spread (plates only, no captions).
  const inner = m.tiles.every((t) => !t.title)
    ? m.tiles
        .map((t) => `
              <article class="gh-tile ${t.span}" style="${m.tileStyle}"><div class="gh-tile-media">${plateHtml(t.plate)}</div></article>`)
        .join('')
    : m.tiles
        .map(
          (t) => `
              <article class="gh-tile ${t.span}" style="${m.tileStyle}">
                <div class="gh-tile-media">${plateHtml(t.plate)}</div>
                <div class="gh-tile-cap" style="${m.capStyle}">
                  <span class="card-idx" style="${m.surface.mutedStyle}">${t.i}</span>
                  <h3 style="font-family:${disp};">${escHtml(t.title)}</h3>
                  ${t.desc ? `<p style="${m.surface.mutedStyle}">${escHtml(t.desc)}</p>` : ''}
                </div>
              </article>`,
        )
        .join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-brut-tiles" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            ${headHtml(m.head)}
            <div class="gh-tiles">${inner}
            </div>
          </div>
        </section>`;
}

function band(m: BandModel): string {
  const run = Array.from({ length: 6 }, () => `<span>${escHtml(m.text)}</span><span class="mq-star" aria-hidden="true">✺</span>`).join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-brut-band" ${motionAttr(m.motion)} style="${m.style}">
          <div class="marquee" aria-hidden="true"><div class="marquee-track" style="${m.marqueeStyle}">${run}${run}</div></div>
          <div class="container gh-band-grid">
            <h2 class="sec-hl" style="${m.hlStyle}">${escHtml(m.hl)}</h2>
            ${m.sub ? `<p class="sec-sub" style="${m.subStyle}">${escHtml(m.sub)}</p>` : ''}
          </div>
          <div class="marquee" aria-hidden="true"><div class="marquee-track mq-rev" style="${m.marqueeStyle}">${run}${run}</div></div>
        </section>`;
}

function lookbook(m: LookbookModel, disp: string): string {
  const cards = m.products
    .map(
      (p) => `
              <article class="gh-product ${p.span}">
                <div class="gh-product-media" style="${m.mediaStyle}">
                  ${plateHtml(p.plate)}
                  <span class="gh-badge" style="${m.badgeStyle}">${p.badge}</span>
                </div>
                <div class="gh-product-cap">
                  <div class="gh-product-row"><h3 style="${itemTitle(disp)}">${escHtml(p.title)}</h3>${p.price ? `<span class="gh-price" style="${m.priceStyle}">${escHtml(p.price)}</span>` : ''}</div>
                  ${p.meta ? `<span class="card-meta" style="${m.surface.mutedStyle}">${escHtml(p.meta)}</span>` : ''}
                  ${p.desc ? `<p style="${m.surface.mutedStyle}">${escHtml(p.desc)}</p>` : ''}
                </div>
              </article>`,
    )
    .join('');
  const h = m.head;
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-shop-grid-sec" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            <div class="sec-head sec-head-row">
              <h2 class="sec-hl" style="${h.style}">${escHtml(h.hl)}</h2>
              ${h.trail ? plainKicker(h.trail, h.subStyle) : ''}
            </div>
            <div class="gh-shop-prod-grid">${cards}
            </div>
          </div>
        </section>`;
}

function campaign(m: CampaignModel): string {
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-campaign" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-campaign-grid">
            <figure class="gh-plate gh-campaign-plate" style="${m.surface.borderBox}">${plateHtml(m.plate)}</figure>
            <div class="gh-campaign-copy">
              ${kickerHtml(m.kicker)}
              ${headHtml(m.head)}
              <a class="gh-link" href="#${escHtml(m.link.targetId)}" style="${m.link.style}">${escHtml(m.link.label)}<span aria-hidden="true"> →</span></a>
            </div>
          </div>
        </section>`;
}

function magIndex(m: IndexModel, disp: string): string {
  const rows = m.rows
    .map(
      (r) => `
                <article class="gh-index-row" style="${m.rowStyle}">
                  <span class="gh-index-num" style="${m.surface.mutedStyle}">${r.num}</span>
                  <div class="gh-index-body">
                    ${r.meta ? `<span class="card-meta" style="${m.surface.mutedStyle}">${escHtml(r.meta)}</span>` : ''}
                    <h3 style="font-family:${disp};">${escHtml(r.title)}</h3>
                    ${r.desc ? `<p style="${m.surface.mutedStyle}">${escHtml(r.desc)}</p>` : ''}
                  </div>
                  <div class="gh-index-plate" style="${m.plateStyle}">${plateHtml(r.plate)}</div>
                </article>`,
    )
    .join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-mag-index" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            ${headHtml(m.head)}
            <div class="gh-index" style="${m.listStyle}">${rows}
            </div>
          </div>
        </section>`;
}

function columns(m: ColumnsModel): string {
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-mag-cols" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-mag-cols-grid">
            ${headHtml(m.head)}
            ${m.pull ? `<blockquote class="gh-pull gh-pull-lg" style="${m.pullStyle}"><p>“${escHtml(m.pull)}”</p></blockquote>` : ''}
            <div class="gh-mag-body" style="${m.bodyStyle}">
              ${m.body.map((p) => `<p>${escHtml(p)}</p>`).join('')}
            </div>
          </div>
        </section>`;
}

// ---------------------------------------------------------------------------
// ---- BUSINESS SECTIONS (available in every grammar) ----
// ---------------------------------------------------------------------------

function pricing(m: PricingModel): string {
  const plans = m.plans
    .map(
      (p) => `
              <article class="gh-plan" data-featured="${p.featured}" style="${p.featured ? m.planFeaturedStyle : m.planStyle}">
                ${p.flag ? `<span class="gh-plan-flag" style="${m.flagStyle}">${escHtml(p.flag)}</span>` : ''}
                <span class="gh-plan-name">${escHtml(p.name)}</span>
                ${p.price ? `<span class="gh-plan-price" style="${m.priceStyle}">${escHtml(p.price)}</span>` : ''}
                ${p.meta ? `<span class="gh-plan-meta">${escHtml(p.meta)}</span>` : ''}
                ${p.desc ? `<p class="gh-plan-desc">${escHtml(p.desc)}</p>` : ''}
                <a class="${p.cta.cls}" href="${escHtml(p.cta.href)}" style="${p.cta.style}">${escHtml(p.cta.label)}</a>
              </article>`,
    )
    .join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-business gh-pricing" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container">
            ${headHtml(m.head)}
            <div class="gh-pricing-grid">${plans}
            </div>
          </div>
        </section>`;
}

/** Native <details>/<summary>: accessible and keyboard-operable with zero JavaScript. */
function faq(m: FaqModel): string {
  const items = m.items
    .map(
      (it) => `
              <details class="gh-faq-item" style="${m.itemStyle}"><summary class="gh-faq-q">${escHtml(it.q)}</summary><div class="gh-faq-a">${escHtml(it.a)}</div></details>`,
    )
    .join('');
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-business gh-faq-sec" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-faq-grid">
            ${headHtml(m.head)}
            <div class="gh-faq" style="${m.listStyle}">${items}
            </div>
          </div>
        </section>`;
}

function ctaBanner(m: CtaBannerModel): string {
  return `
        <section id="${escHtml(m.id)}" class="sec gh-sec gh-business gh-cta" ${motionAttr(m.motion)} style="${m.style}">
          <div class="container gh-cta-inner">
            <div>
              ${kickerHtml(m.kicker)}
              <h2 class="sec-hl" style="${m.hlStyle}">${escHtml(m.hl)}</h2>
              ${m.sub ? `<p class="sec-sub" style="${m.surface.mutedStyle}">${escHtml(m.sub)}</p>` : ''}
            </div>
            ${buttonsHtml(m.actions)}
          </div>
        </section>`;
}

// ---------------------------------------------------------------------------
// ---- FOOTERS ----
// ---------------------------------------------------------------------------

function footer(f: FooterModel, disp: string): string {
  const motion = motionAttr(f.motion);
  const brandHref = `#${escHtml(f.homeId)}`;
  const brandStyle = `${f.surface.fgStyle}font-family:${disp};`;
  switch (f.kind) {
    case 'footer-dev':
      return `
        <footer id="${escHtml(f.id)}" class="sec gh-foot gh-dev-foot" ${motion} style="${f.style}">
          <div class="container gh-dev-foot-grid">
            <div class="gh-foot-brand">
              <a class="brand" href="${brandHref}" style="${brandStyle}">${escHtml(f.brand)}</a>
              <p class="sec-sub" style="${f.surface.mutedStyle}">${escHtml(f.sub)}</p>
            </div>
            <nav class="gh-foot-nav" aria-label="Footer" style="${f.surface.borderLeft}">${navHtml(f.nav)}</nav>
            <p class="gh-colophon" style="${f.colophonStyle}">${escHtml(f.colophon)}</p>
          </div>
        </footer>`;
    case 'footer-brut':
      return `
        <footer id="${escHtml(f.id)}" class="sec gh-foot gh-brut-foot" ${motion} style="${f.style}">
          <div class="gh-brut-wordmark" aria-hidden="true" style="${f.wordmarkStyle}">${escHtml(f.wordmark)}</div>
          <div class="container gh-brut-foot-grid">
            ${f.hl ? `<h2 class="sec-hl" style="${f.hlStyle}">${escHtml(f.hl)}</h2>` : ''}
            <nav class="gh-foot-nav gh-foot-nav-row" aria-label="Footer" style="border-color:${f.surface.fg};">${navHtml(f.nav)}</nav>
            <p class="gh-colophon" style="${f.colophonStyle}">${escHtml(f.colophon)}</p>
          </div>
        </footer>`;
    case 'footer-shop':
      return `
        <footer id="${escHtml(f.id)}" class="sec gh-foot gh-shop-foot" ${motion} style="${f.style}">
          <div class="container gh-shop-foot-grid">
            <div class="gh-foot-brand">
              <a class="brand gh-foot-wordmark" href="${brandHref}" style="${brandStyle}">${escHtml(f.brand)}</a>
              ${f.sub ? `<p class="sec-sub" style="${f.surface.mutedStyle}">${escHtml(f.sub)}</p>` : ''}
            </div>
            <nav class="gh-foot-nav gh-foot-nav-cols" aria-label="Footer" style="${f.surface.borderColorStyle}">${navHtml(f.nav)}</nav>
            <p class="gh-colophon" style="${f.colophonStyle}">${escHtml(f.colophon)}</p>
          </div>
        </footer>`;
    default:
      return `
        <footer id="${escHtml(f.id)}" class="sec gh-foot gh-mag-foot" ${motion} style="${f.style}">
          <div class="container gh-mag-foot">
            <a class="brand gh-foot-wordmark" href="${brandHref}" style="${brandStyle}">${escHtml(f.brand)}</a>
            <div class="gh-rule" style="${f.surface.borderTop}"></div>
            <nav class="gh-foot-nav gh-foot-nav-row" aria-label="Footer" style="${f.surface.borderColorStyle}">${navHtml(f.nav)}</nav>
            ${f.sub ? `<p class="sec-sub gh-mag-foot-sub" style="${f.surface.mutedStyle}">${escHtml(f.sub)}</p>` : ''}
            <p class="gh-colophon" style="${f.colophonStyle}">${escHtml(f.colophon)}</p>
          </div>
        </footer>`;
  }
}

// ---------------------------------------------------------------------------
// ---- Page assembly (order only — the model already decided every section's kind) ----
// ---------------------------------------------------------------------------

function renderSections(page: PageModel): string {
  const disp = escHtml(page.displayFont);
  const out: string[] = [renderHero(page.hero)];
  if (page.strip) out.push(metricsStrip(page.strip));
  for (const s of page.sections) {
    switch (s.kind) {
      case 'metrics_strip':
        out.push(metricsStrip(s));
        break;
      case 'bento':
        out.push(bento(s, disp));
        break;
      case 'statement':
        out.push(statement(s));
        break;
      case 'spec_split':
        out.push(specSplit(s));
        break;
      case 'tiles':
        out.push(tiles(s, disp));
        break;
      case 'band':
        out.push(band(s));
        break;
      case 'lookbook':
        out.push(lookbook(s, disp));
        break;
      case 'campaign':
        out.push(campaign(s));
        break;
      case 'index':
        out.push(magIndex(s, disp));
        break;
      case 'columns':
        out.push(columns(s));
        break;
      case 'pricing':
        out.push(pricing(s));
        break;
      case 'faq':
        out.push(faq(s));
        break;
      case 'cta_banner':
        out.push(ctaBanner(s));
        break;
      default:
        break;
    }
  }
  if (page.footer) out.push(footer(page.footer, disp));
  return out.join('\n');
}

function renderHero(h: PageModel['hero']): string {
  switch (h.kind) {
    case 'hero-dev':
      return heroDev(h);
    case 'hero-brut':
      return heroBrut(h);
    case 'hero-shop':
      return heroShop(h);
    default:
      return heroMag(h);
  }
}



export function compileWithGrammar(bp: DesignBlueprint, design: GrammarDesign, opts: CompileOptions = {}): string {
  const g = buildContext(bp, design, opts.heroVariants ?? 'strategy');
  const page = buildPage(g);
  const sections = renderSections(page);
  const attrs = Object.entries(page.doc.dataAttrs)
    .map(([k, v]) => `${k}="${escHtml(v)}"`)
    .join(' ');
  const fonts = page.googleSpecs.length
    ? [
        `<link rel="preconnect" href="https://fonts.googleapis.com" />`,
        `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />`,
        ...page.googleSpecs.map((s) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${s}&display=swap" />`),
      ].join('\n  ')
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(page.doc.title)}</title>
  ${fonts}
  <style>
    ${BASE_CSS}
    ${GRAMMAR_CSS[page.grammar]}
    ${page.headerStyle === 'centered_masthead' ? MASTHEAD_CSS : ''}
  </style>
</head>
<body class="${page.doc.bodyClass}" style="${page.doc.vars}" ${attrs}>
${renderHeader(page.header)}
  <main id="main">
${sections}
  </main>
  <script>
    ${MOTION_JS}
    ${MENU_JS}
  </script>
</body>
</html>
`;
}
