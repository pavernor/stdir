/**
 * Compositional Design Grammars → production React export.
 *
 * Same page model as the research renderer (`page-build.ts`), same stylesheet source
 * (`grammar-css.ts`), same SVG motifs (`grammar-art.ts`). What comes out is a buildable
 * Vite + React 19 + Tailwind CSS v4 project:
 *
 *   package.json / index.html / tsconfig.json / vite.config.ts / README.md
 *   src/main.tsx            entry: applies the page's body class, CSS variables and `data-*`
 *   src/App.tsx             page assembly (header → hero → strip → sections → footer)
 *   src/styles.css          Tailwind + `@theme` tokens (bg-ground, text-ink, font-display …)
 *                           + the grammar layer, byte-for-byte the renderer's CSS
 *   src/page.ts             the page model as typed data (PAGE: PageModel)
 *   src/types.ts            the page-model types (copied from the compiler, no logic)
 *   src/lib/style.ts        inline-style-string → React style object (shared colour strings)
 *   src/lib/motion.ts       the renderer's scroll-motion behaviour as a hook
 *   src/components/*        SiteHeader (with a real mobile menu), Hero, Sections (one component
 *                           per section kind, incl. pricing / faq / cta_banner), SiteFooter
 *
 * Why the grammar layer is shared CSS rather than re-translated Tailwind utilities: the HTML
 * preview and the React app must be the same page. Re-expressing 350 lines of grammar CSS as
 * utility classes would be a second implementation that drifts; sharing it makes parity a
 * property of the build, verified by `react-grammar.test.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CompileOptions, DesignBlueprint } from './blueprint-compiler.js';
import { inspectCompile } from './blueprint-compiler.js';
import type { GrammarDesign } from './design-grammar.js';
import { buildContext } from './page-model.js';
import { buildPage } from './page-build.js';
import type { PageModel } from './page-model-types.js';
import type { DesignBlueprint as _BP } from './blueprint-compiler.js';
import { BASE_CSS, GRAMMAR_CSS, MASTHEAD_CSS } from './grammar-css.js';

export interface GrammarReactFiles {
  [relPath: string]: string;
}

const REPO_SRC_COMPILER = path.resolve(path.dirname(new URL(import.meta.url).pathname));

// ---------------------------------------------------------------------------
// Static project sources (no interpolation except where marked) — the components are
// grammar-agnostic: everything grammar-specific arrives through PAGE / the shared stylesheet.
// ---------------------------------------------------------------------------

const TSCONFIG_JSON = `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "noEmit": true,
    "isolatedModules": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "types": ["vite/client"]
  },
  "include": ["src", "vite.config.ts"]
}
`;

const VITE_CONFIG_TS = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// \`base: './'\` lets the build deploy under any sub-path. (Serve dist/ over HTTP: Vite emits
// ES-module scripts, which browsers refuse to load from file://.)
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
});
`;

const LIB_STYLE_TS = `import type { CSSProperties } from 'react';

export type StyleObject = CSSProperties & Record<\`--\${string}\`, string | number>;

const camelize = (key: string): string => key.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

/**
 * The compiler shares colours and sizes between the HTML renderer and this project as inline
 * declaration strings ("background:#…;color:#…;"). Convert one to a React style object.
 */
export function sty(decl: string | null | undefined): StyleObject {
  const out: Record<string, string> = {};
  if (!decl) return out as StyleObject;
  for (const part of decl.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (!key || !value) continue;
    out[key.startsWith('--') ? key : camelize(key)] = value;
  }
  return out as StyleObject;
}

export const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(' ');

export const href = (id: string): string => '#' + id;

export const motionProps = (motion: string): { 'data-motion'?: string } => (motion ? { 'data-motion': motion } : {});
`;

const LIB_MOTION_TS = `import { useEffect } from 'react';
import type { DocModel } from '../types';

/** Put the page's class, CSS variables and data-* attributes on <body> before the first render. */
export function applyDocumentMeta(doc: DocModel): void {
  document.body.className = doc.bodyClass;
  for (const [key, value] of Object.entries(doc.varsMap)) document.body.style.setProperty(key, value);
  for (const [key, value] of Object.entries(doc.dataAttrs)) document.body.setAttribute(key, value);
  document.title = doc.title;
}

/** The renderer's scroll behaviour (parallax / opacity reveal / transform enter), honouring reduced motion. */
export function useScrollMotion(): void {
  useEffect(() => {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const els = Array.from(document.querySelectorAll<HTMLElement>('[data-motion]'));
    if (els.length === 0) return;
    const onScroll = (): void => {
      const vh = window.innerHeight || 900;
      for (const el of els) {
        const kind = el.getAttribute('data-motion') ?? '';
        const rect = el.getBoundingClientRect();
        const prog = Math.max(0, Math.min(1, (vh - rect.top) / (vh + rect.height)));
        if (kind === 'parallax_scrub') {
          const target = el.querySelector<HTMLElement | SVGElement>('.art-svg');
          if (target) target.style.transform = 'translateY(' + ((prog - 0.5) * -32).toFixed(1) + 'px)';
        } else if (kind === 'opacity_reveal') {
          el.style.opacity = (0.72 + 0.28 * Math.min(1, prog * 2.2)).toFixed(3);
        } else if (kind === 'transform_enter') {
          el.style.transform = 'translateY(' + ((1 - Math.min(1, prog * 1.9)) * 20).toFixed(1) + 'px)';
        }
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
}
`;

const ART_TSX = `import type { ReactNode } from 'react';
import type { PlateModel } from '../types';

export type PlateProps = { children?: ReactNode; dangerouslySetInnerHTML?: { __html: string } };

/**
 * Spread onto the sized frame element (<figure>/<div>). The compiler's SVG motif is injected raw
 * so the <svg> stays a direct child of its frame and keeps the cover-fit sizing of the HTML
 * renderer. The markup is compiler output, never user input.
 */
export function plateProps(plate: PlateModel): PlateProps {
  if (plate.image) {
    return {
      children: <img className="art-svg art-photo" src={plate.image.src} alt={plate.image.alt} loading="eager" decoding="sync" />,
    };
  }
  return { dangerouslySetInnerHTML: { __html: plate.svg ?? '' } };
}
`;

const UI_TSX = `import { Fragment, type ReactNode } from 'react';
import type { ActionsModel, HeadModel, HeadlineModel, KickerModel } from '../types';
import { cx, href, sty } from '../lib/style';

export function Kicker({ k }: { k: KickerModel }) {
  return (
    <span className="kicker" style={sty(k.style)}>
      {k.idx ? <span className="kicker-idx">{k.idx}</span> : null}
      <span className="kdot" style={sty(k.dotStyle)} />
      {k.label}
    </span>
  );
}

export function PlainKicker({ label, style }: { label: string; style: string | null | undefined }) {
  return <span className="kicker" style={sty(style)}>{label}</span>;
}

/** <h1>: plain, accent-tailed (dev grammar) or duotone-marked (brutist poster). */
export function Headline({ hl }: { hl: HeadlineModel }) {
  let inner: ReactNode = hl.text;
  if (hl.accentHead != null && hl.accentTail != null) {
    inner = (
      <>
        {hl.accentHead} <span className="gh-accent-words" style={sty(hl.accentStyle)}>{hl.accentTail}</span>
      </>
    );
  } else if (hl.words && (hl.markIndex ?? -1) >= 0) {
    const last = hl.words.length - 1;
    inner = hl.words.map((word, i) => (
      <Fragment key={i}>
        {i === hl.markIndex ? <mark className="gh-mark" style={sty(hl.markStyle)}>{word}</mark> : word}
        {i < last ? ' ' : null}
      </Fragment>
    ));
  }
  return <h1 className={cx('display-hl', hl.extra)} style={sty(hl.style)}>{inner}</h1>;
}

export function Head({ h }: { h: HeadModel }) {
  return (
    <div className={cx('sec-head', h.extra)}>
      <h2 className="sec-hl" style={sty(h.style)}>{h.hl}</h2>
      {h.sub ? <p className="sec-sub" style={sty(h.subStyle)}>{h.sub}</p> : null}
    </div>
  );
}

export function Actions({ a }: { a: ActionsModel }) {
  return (
    <div className="actions">
      <a className={cx('btn', a.primary.cls)} href={a.primary.href} style={sty(a.primary.style)}>{a.primary.label}</a>
      {a.secondary ? <a className={cx('btn', a.secondary.cls)} href={a.secondary.href} style={sty(a.secondary.style)}>{a.secondary.label}</a> : null}
    </div>
  );
}

export const navLinks = (nav: ReadonlyArray<{ id: string; label: string }>, onClick?: () => void): ReactNode =>
  nav.map((n) => <a key={n.id} href={href(n.id)} onClick={onClick}>{n.label}</a>);
`;

const SITE_HEADER_TSX = `import { useEffect, useRef, useState } from 'react';
import type { HeaderModel } from '../types';
import { href } from '../lib/style';
import { navLinks } from './ui';

/**
 * Four genuinely different header structures, all \`position: fixed\` (the QA harness measures the
 * real height of \`header.topbar\`). On narrow screens the links collapse into a real menu:
 * a button with an accessible name, aria-expanded/aria-controls, Escape and click-outside to
 * close, focus returned to the button.
 */
export function SiteHeader({ h }: { h: HeaderModel }) {
  const [open, setOpen] = useState(false);
  const panelId = 'site-menu';
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false);
        rootRef.current?.querySelector<HTMLButtonElement>('.menu-toggle')?.focus();
      }
    };
    const onPointer = (e: PointerEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const toggle = (
    <button
      type="button"
      className="menu-toggle"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={() => setOpen((v) => !v)}
    >
      <span className="menu-toggle-bars" aria-hidden="true" data-open={open} />
      <span className="sr-only">{open ? 'Close menu' : 'Open menu'}</span>
    </button>
  );

  const links = <nav aria-label="Primary">{navLinks(h.nav)}</nav>;

  if (h.style === 'floating_pill') {
    return (
      <header className={open ? 'topbar hdr-pill is-open' : 'topbar hdr-pill'} ref={rootRef}>
        <div className="pill">
          <a className="brand" href={href(h.homeId)}><span className="brand-mark" aria-hidden="true" />{h.brand}</a>
          {links}
          <a className="pill-cta" href={href(h.cta.targetId)}>{h.cta.label}</a>
          {toggle}
        </div>
        <div className="menu-panel" id={panelId} hidden={!open}>
          <nav aria-label="Primary mobile">{navLinks(h.nav, () => setOpen(false))}</nav>
        </div>
      </header>
    );
  }
  if (h.style === 'centered_masthead') {
    return (
      <header className={open ? 'topbar hdr-masthead is-open' : 'topbar hdr-masthead'} ref={rootRef}>
        <div className="mast-meta">
          <span>{h.metaLeft}</span>
          <a href={href(h.metaRight.targetId)}>{h.metaRight.label}</a>
          {toggle}
        </div>
        <a className="brand mast-brand" href={href(h.homeId)}>{h.brand}</a>
        <nav className="mast-nav" aria-label="Primary">{navLinks(h.nav)}</nav>
        <div className="menu-panel" id={panelId} hidden={!open}>
          <nav aria-label="Primary mobile">{navLinks(h.nav, () => setOpen(false))}</nav>
        </div>
      </header>
    );
  }
  if (h.style === 'bordered_grid') {
    return (
      <header className={open ? 'topbar hdr-grid is-open' : 'topbar hdr-grid'} ref={rootRef}>
        <a className="brand" href={href(h.homeId)}>{h.brand}</a>
        {links}
        <a className="grid-cta" href={href(h.cta.targetId)}>{h.cta.label}</a>
        {toggle}
        <div className="menu-panel" id={panelId} hidden={!open}>
          <nav aria-label="Primary mobile">{navLinks(h.nav, () => setOpen(false))}</nav>
        </div>
      </header>
    );
  }
  return (
    <header className={open ? 'topbar is-open' : 'topbar'} ref={rootRef}>
      <div className="container topbar-inner">
        <a className="brand" href={href(h.homeId)}>{h.brand}</a>
        {links}
        {toggle}
      </div>
      <div className="menu-panel" id={panelId} hidden={!open}>
        <nav aria-label="Primary mobile">{navLinks(h.nav, () => setOpen(false))}</nav>
      </div>
    </header>
  );
}
`;

const HERO_TSX = `import type { HeroBrutModel, HeroDevModel, HeroMagModel, HeroShopModel, PageModel } from '../types';
import { plateProps } from './Art';
import { Actions, Headline, Kicker } from './ui';
import { cx, href, motionProps, sty } from '../lib/style';

function HeroDev({ m }: { m: HeroDevModel }) {
  const v = m.visual;
  const visual =
    v.type === 'image' ? (
      <figure className="gh-plate gh-dev-plate" {...plateProps(v.plate)} />
    ) : (
      <div className="spec-card">
        <div className="spec-chrome">
          <span className="spec-dots" aria-hidden="true"><span className="term-dot" /><span className="term-dot" /><span className="term-dot" /></span>
          <span className="spec-title">{v.chromeTitle}</span>
          <span className="spec-tag">{v.chromeTag}</span>
        </div>
        <figure className="gh-dev-diagram-slot" aria-hidden="true" dangerouslySetInnerHTML={{ __html: v.diagram }} />
        {v.rows.length > 0 ? (
          <dl className="spec-mini">
            {v.rows.map((r) => (
              <div className="spec-row" key={r.i}>
                <dt><span className="card-idx">{r.i}</span>{r.title}</dt>
                <dd>{r.desc}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    );
  return (
    <section
      id={m.id}
      className={cx('sec', 'sec-hero', 'gh-dev-hero', m.centered && 'gh-dev-centered', m.reversed && 'gh-dev-reversed')}
      {...motionProps(m.motion)}
      style={sty(m.style)}
    >
      <div className="container gh-dev-grid">
        <div className="gh-dev-copy">
          <Kicker k={m.kicker} />
          <Headline hl={m.hl} />
          {m.sub ? <p className="hero-sub" style={sty(m.surface.mutedStyle)}>{m.sub}</p> : null}
          <Actions a={m.actions} />
        </div>
        <div className="gh-dev-visual">{visual}</div>
      </div>
    </section>
  );
}

function HeroBrut({ m }: { m: HeroBrutModel }) {
  const top = (
    <div className="gh-brut-top">
      <span className="kicker" style={sty(m.field.mutedStyle)}>{m.top[0]}</span>
      <span className="kicker" style={sty(m.field.mutedStyle)}>{m.top[1]}</span>
    </div>
  );
  const sub = m.sub ? <p className="hero-sub" style={sty(m.field.mutedStyle)}>{m.sub}</p> : null;
  if (m.split) {
    return (
      <section id={m.id} className="sec sec-hero gh-brut-hero gh-brut-split" {...motionProps(m.motion)} style={sty(m.style)}>
        <div className="container gh-brut-split-grid">
          <div className="gh-brut-split-copy">
            {top}
            <Headline hl={m.hl} />
            {sub}
            <Actions a={m.actions} />
          </div>
          <figure className="gh-plate gh-brut-split-plate" style={sty(m.plateStyle)} {...plateProps(m.plate)} />
        </div>
      </section>
    );
  }
  return (
    <section id={m.id} className="sec sec-hero gh-brut-hero" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        {top}
        <Headline hl={m.hl} />
        <div className="gh-brut-grid">
          {m.sub ? sub : <span />}
          <Actions a={m.actions} />
        </div>
        <figure className="gh-plate gh-brut-plate" {...plateProps(m.plate)} />
      </div>
    </section>
  );
}

function HeroShop({ m }: { m: HeroShopModel }) {
  const copy = (
    <>
      <Kicker k={m.kicker} />
      <Headline hl={m.hl} />
      {m.sub ? <p className="hero-sub" style={sty(m.surface.mutedStyle)}>{m.sub}</p> : null}
      <Actions a={m.actions} />
    </>
  );
  if (m.banner) {
    return (
      <section id={m.id} className="sec sec-hero gh-shop-banner" {...motionProps(m.motion)}>
        <figure className="gh-banner-media" {...plateProps(m.plate)} />
        <div className="container gh-banner-card" style={sty(m.cardStyle)}>{copy}</div>
      </section>
    );
  }
  return (
    <section id={m.id} className="sec sec-hero gh-shop-hero" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-shop-grid">
        <div className="gh-shop-copy">{copy}</div>
        <figure className="gh-plate gh-shop-plate" style={sty(m.plateStyle)} {...plateProps(m.plate)} />
      </div>
    </section>
  );
}

function HeroMag({ m }: { m: HeroMagModel }) {
  return (
    <section id={m.id} className="sec sec-hero gh-mag-hero" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-mag-grid">
        <div className="gh-mag-lead">
          <Kicker k={m.kicker} />
          <Headline hl={m.hl} />
          {m.sub ? <p className="hero-sub gh-mag-deck" style={sty(m.surface.mutedStyle)}>{m.sub}</p> : null}
          <a className="gh-mag-byline" href={href(m.byline.targetId)} style={sty(m.byline.style)}>
            {m.byline.label}
            <span aria-hidden="true"> →</span>
          </a>
        </div>
        <figure className="gh-plate gh-mag-plate" style={sty(m.plateStyle)} {...plateProps(m.plate)} />
        {m.pull ? (
          <aside className="gh-mag-rail" style={sty(m.railStyle)}>
            <blockquote className="gh-pull" style={sty(m.pullStyle)}>
              <p>“{m.pull}”</p>
            </blockquote>
          </aside>
        ) : null}
      </div>
    </section>
  );
}

export function Hero({ h }: { h: PageModel['hero'] }) {
  switch (h.kind) {
    case 'hero-dev':
      return <HeroDev m={h} />;
    case 'hero-brut':
      return <HeroBrut m={h} />;
    case 'hero-shop':
      return <HeroShop m={h} />;
    default:
      return <HeroMag m={h} />;
  }
}
`;

const SECTIONS_TSX = `import { Fragment, useState } from 'react';
import type {
  BandModel,
  BentoModel,
  CampaignModel,
  CtaBannerModel,
  ColumnsModel,
  FaqModel,
  PricingModel,
  IndexModel,
  LookbookModel,
  MetricsStripModel,
  SectionModel,
  SpecSplitModel,
  StatementModel,
  TilesModel,
} from '../types';
import { DISPLAY_FONT } from '../page';
import { plateProps } from './Art';
import { Actions, Head, Kicker } from './ui';
import { motionProps, sty } from '../lib/style';

const itemTitle = { fontFamily: DISPLAY_FONT };

/** Dev grammar: the page's own sections as jump tiles (no invented metrics). */
export function MetricsStrip({ m }: { m: MetricsStripModel }) {
  const body = (x: MetricsStripModel['tiles'][number]) => (
    <>
      <span className="ov-idx">{x.i}</span>
      <span className="ov-t">{x.title}</span>
      <span className="ov-d" style={sty(m.surface.mutedStyle)}>{x.desc}</span>
    </>
  );
  return (
    <section id={m.id} className="sec gh-overview" style={sty(m.style)}>
      <div className="container gh-overview-grid" style={sty('--n:' + m.tiles.length + ';')}>
        {m.tiles.map((x) =>
          x.targetId ? (
            <a key={x.i} href={'#' + x.targetId} className="ov-tile" style={sty(x.style)}>{body(x)}</a>
          ) : (
            <div key={x.i} className="ov-tile" style={sty(x.style)}>{body(x)}</div>
          ),
        )}
      </div>
    </section>
  );
}

/** Accent-coded feature grid (cards span 7/5 or 7/5/12 of a 12-column grid). */
export function Bento({ m }: { m: BentoModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-dev-bento" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        <Head h={m.head} />
        <div className="gh-dev-cards">
          {m.cards.map((c) => (
            <article key={c.i} className={'gh-dev-card ' + c.span} style={sty(c.style)}>
              <div className="gh-dev-card-top" style={sty(c.topStyle)}>
                <span className="card-idx" style={sty(c.idxStyle)}>{c.i}</span>
                <span className="card-bar" style={sty(c.barStyle)} />
              </div>
              <div className="gh-dev-media" {...plateProps(c.plate)} />
              <div className="gh-dev-cap">
                {c.meta ? <span className="card-meta" style={sty(m.surface.mutedStyle)}>{c.meta}</span> : null}
                <h3 style={itemTitle}>{c.title}</h3>
                {c.desc ? <p style={sty(m.surface.mutedStyle)}>{c.desc}</p> : null}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

/** A showcase the model left without items[]: wide schematic statement instead of an empty grid. */
export function Statement({ m }: { m: StatementModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-statement" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        <Kicker k={m.kicker} />
        <h2 className="sec-hl gh-statement-hl" style={sty(m.hlStyle)}>{m.hl}</h2>
        {m.sub ? <p className="sec-sub" style={sty(m.surface.mutedStyle)}>{m.sub}</p> : null}
        <figure className="gh-plate gh-statement-plate" style={sty(m.plateStyle)} {...plateProps(m.plate)} />
      </div>
    </section>
  );
}

/** Blueprint spec rows: the page's own items or sections as a table of contents. */
export function SpecSplit({ m }: { m: SpecSplitModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-spec" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-spec-grid">
        <Head h={m.head} />
        <dl className="gh-spec-table" style={sty(m.tableStyle)}>
          {m.rows.map((r) => (
            <div className="spec-row" key={r.i} style={sty(m.rowStyle)}>
              <dt><span className="card-idx" style={sty(m.surface.mutedStyle)}>{r.i}</span>{r.title}</dt>
              <dd style={sty(m.surface.mutedStyle)}>{r.desc}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** Poster tiles with duotone plates (plates only when the section has no items[]). */
export function Tiles({ m }: { m: TilesModel }) {
  const spread = m.tiles.every((t) => !t.title);
  return (
    <section id={m.id} className="sec gh-sec gh-brut-tiles" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        <Head h={m.head} />
        <div className="gh-tiles">
          {m.tiles.map((t) =>
            spread ? (
              <article key={t.span} className={'gh-tile ' + t.span} style={sty(m.tileStyle)}>
                <div className="gh-tile-media" {...plateProps(t.plate)} />
              </article>
            ) : (
              <article key={t.i} className={'gh-tile ' + t.span} style={sty(m.tileStyle)}>
                <div className="gh-tile-media" {...plateProps(t.plate)} />
                <div className="gh-tile-cap" style={sty(m.capStyle)}>
                  <span className="card-idx" style={sty(m.surface.mutedStyle)}>{t.i}</span>
                  <h3 style={itemTitle}>{t.title}</h3>
                  {t.desc ? <p style={sty(m.surface.mutedStyle)}>{t.desc}</p> : null}
                </div>
              </article>
            ),
          )}
        </div>
      </div>
    </section>
  );
}

/** Inverted colour band with a marquee of the section headline (aria-hidden, reduced-motion safe). */
export function Band({ m }: { m: BandModel }) {
  const run = Array.from({ length: 12 }, (_, i) => (
    <Fragment key={i}>
      <span>{m.text}</span>
      <span className="mq-star" aria-hidden="true">✺</span>
    </Fragment>
  ));
  return (
    <section id={m.id} className="sec gh-sec gh-brut-band" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="marquee" aria-hidden="true"><div className="marquee-track" style={sty(m.marqueeStyle)}>{run}</div></div>
      <div className="container gh-band-grid">
        <h2 className="sec-hl" style={sty(m.hlStyle)}>{m.hl}</h2>
        {m.sub ? <p className="sec-sub" style={sty(m.subStyle)}>{m.sub}</p> : null}
      </div>
      <div className="marquee" aria-hidden="true"><div className="marquee-track mq-rev" style={sty(m.marqueeStyle)}>{run}</div></div>
    </section>
  );
}

/** Product lookbook: index badge, title, price when the blueprint carries one, meta, description. */
export function Lookbook({ m }: { m: LookbookModel }) {
  const h = m.head;
  return (
    <section id={m.id} className="sec gh-sec gh-shop-grid-sec" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        <div className="sec-head sec-head-row">
          <h2 className="sec-hl" style={sty(h.style)}>{h.hl}</h2>
          {h.trail ? <span className="kicker" style={sty(h.subStyle)}>{h.trail}</span> : null}
        </div>
        <div className="gh-shop-prod-grid">
          {m.products.map((p) => (
            <article key={p.badge} className={'gh-product ' + p.span}>
              <div className="gh-product-media" style={sty(m.mediaStyle)}>
                <div className="gh-plate-fill" {...plateProps(p.plate)} />
                <span className="gh-badge" style={sty(m.badgeStyle)}>{p.badge}</span>
              </div>
              <div className="gh-product-cap">
                <div className="gh-product-row">
                  <h3 style={itemTitle}>{p.title}</h3>
                  {p.price ? <span className="gh-price" style={sty(m.priceStyle)}>{p.price}</span> : null}
                </div>
                {p.meta ? <span className="card-meta" style={sty(m.surface.mutedStyle)}>{p.meta}</span> : null}
                {p.desc ? <p style={sty(m.surface.mutedStyle)}>{p.desc}</p> : null}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Campaign({ m }: { m: CampaignModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-campaign" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-campaign-grid">
        <figure className="gh-plate gh-campaign-plate" style={sty(m.surface.borderBox)} {...plateProps(m.plate)} />
        <div className="gh-campaign-copy">
          <Kicker k={m.kicker} />
          <Head h={m.head} />
          <a className="gh-link" href={'#' + m.link.targetId} style={sty(m.link.style)}>
            {m.link.label}
            <span aria-hidden="true"> →</span>
          </a>
        </div>
      </div>
    </section>
  );
}

/** Numbered editorial index with plate thumbnails. */
export function Index({ m }: { m: IndexModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-mag-index" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        <Head h={m.head} />
        <div className="gh-index" style={sty(m.listStyle)}>
          {m.rows.map((r) => (
            <article className="gh-index-row" key={r.num} style={sty(m.rowStyle)}>
              <span className="gh-index-num" style={sty(m.surface.mutedStyle)}>{r.num}</span>
              <div className="gh-index-body">
                {r.meta ? <span className="card-meta" style={sty(m.surface.mutedStyle)}>{r.meta}</span> : null}
                <h3 style={itemTitle}>{r.title}</h3>
                {r.desc ? <p style={sty(m.surface.mutedStyle)}>{r.desc}</p> : null}
              </div>
              <div className="gh-index-plate" style={sty(m.plateStyle)} {...plateProps(r.plate)} />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Pull quote + multi-column body with a drop cap. */
export function Columns({ m }: { m: ColumnsModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-mag-cols" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-mag-cols-grid">
        <Head h={m.head} />
        {m.pull ? (
          <blockquote className="gh-pull gh-pull-lg" style={sty(m.pullStyle)}>
            <p>“{m.pull}”</p>
          </blockquote>
        ) : null}
        <div className="gh-mag-body" style={sty(m.bodyStyle)}>
          {m.body.map((p) => <p key={p}>{p}</p>)}
        </div>
      </div>
    </section>
  );
}

/** Pricing plans: name, price (when the blueprint carries a currency), meta, summary, CTA. */
export function Pricing({ m }: { m: PricingModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-business gh-pricing" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container">
        <Head h={m.head} />
        <div className="gh-pricing-grid">
          {m.plans.map((p) => (
            <article key={p.name} className="gh-plan" data-featured={p.featured} style={sty(p.featured ? m.planFeaturedStyle : m.planStyle)}>
              {p.flag ? <span className="gh-plan-flag" style={sty(m.flagStyle)}>{p.flag}</span> : null}
              <span className="gh-plan-name">{p.name}</span>
              {p.price ? <span className="gh-plan-price" style={sty(m.priceStyle)}>{p.price}</span> : null}
              {p.meta ? <span className="gh-plan-meta">{p.meta}</span> : null}
              {p.desc ? <p className="gh-plan-desc">{p.desc}</p> : null}
              <a className="gh-plan-cta" href={p.cta.href} style={sty(p.cta.style)}>{p.cta.label}</a>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * Accessible accordion: one panel open at a time, button + aria-expanded/aria-controls, animated
 * with grid-template-rows. (The HTML preview uses native <details>/<summary> — zero JS.)
 */
export function Faq({ m }: { m: FaqModel }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  return (
    <section id={m.id} className="sec gh-sec gh-business gh-faq-sec" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-faq-grid">
        <Head h={m.head} />
        <div className="gh-faq" style={sty(m.listStyle)}>
          {m.items.map((it, i) => {
            const open = openIndex === i;
            const panelId = m.id + '-answer-' + i;
            return (
              <div className="gh-faq-item" key={it.q} style={sty(m.itemStyle)}>
                <button type="button" className="gh-faq-q" aria-expanded={open} aria-controls={panelId} onClick={() => setOpenIndex(open ? null : i)}>
                  <span>{it.q}</span>
                </button>
                <div className="gh-faq-a-wrap" id={panelId} data-open={open} role="region" aria-hidden={!open}>
                  <div>
                    <p className="gh-faq-a">{it.a}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** Call-to-action banner on the section's own surface. */
export function CtaBanner({ m }: { m: CtaBannerModel }) {
  return (
    <section id={m.id} className="sec gh-sec gh-business gh-cta" {...motionProps(m.motion)} style={sty(m.style)}>
      <div className="container gh-cta-inner">
        <div>
          <Kicker k={m.kicker} />
          <h2 className="sec-hl" style={sty(m.hlStyle)}>{m.hl}</h2>
          {m.sub ? <p className="sec-sub" style={sty(m.surface.mutedStyle)}>{m.sub}</p> : null}
        </div>
        <Actions a={m.actions} />
      </div>
    </section>
  );
}

export function Section({ s }: { s: SectionModel }) {
  switch (s.kind) {
    case 'metrics_strip':
      return <MetricsStrip m={s} />;
    case 'bento':
      return <Bento m={s} />;
    case 'statement':
      return <Statement m={s} />;
    case 'spec_split':
      return <SpecSplit m={s} />;
    case 'tiles':
      return <Tiles m={s} />;
    case 'band':
      return <Band m={s} />;
    case 'lookbook':
      return <Lookbook m={s} />;
    case 'campaign':
      return <Campaign m={s} />;
    case 'index':
      return <Index m={s} />;
    case 'pricing':
      return <Pricing m={s} />;
    case 'faq':
      return <Faq m={s} />;
    case 'cta_banner':
      return <CtaBanner m={s} />;
    default:
      return <Columns m={s} />;
  }
}
`;

const SITE_FOOTER_TSX = `import type { FooterModel } from '../types';
import { DISPLAY_FONT } from '../page';
import { navLinks } from './ui';
import { motionProps, sty } from '../lib/style';

export function SiteFooter({ f }: { f: FooterModel }) {
  const motion = motionProps(f.motion);
  const brandStyle = { ...sty(f.surface.fgStyle), fontFamily: DISPLAY_FONT };
  if (f.kind === 'footer-dev') {
    return (
      <footer id={f.id} className="sec gh-foot gh-dev-foot" {...motion} style={sty(f.style)}>
        <div className="container gh-dev-foot-grid">
          <div className="gh-foot-brand">
            <a className="brand" href={'#' + f.homeId} style={brandStyle}>{f.brand}</a>
            <p className="sec-sub" style={sty(f.surface.mutedStyle)}>{f.sub}</p>
          </div>
          <nav className="gh-foot-nav" aria-label="Footer" style={sty(f.surface.borderLeft)}>{navLinks(f.nav)}</nav>
          <p className="gh-colophon" style={sty(f.colophonStyle)}>{f.colophon}</p>
        </div>
      </footer>
    );
  }
  if (f.kind === 'footer-brut') {
    return (
      <footer id={f.id} className="sec gh-foot gh-brut-foot" {...motion} style={sty(f.style)}>
        <div className="gh-brut-wordmark" aria-hidden="true" style={sty(f.wordmarkStyle)}>{f.wordmark}</div>
        <div className="container gh-brut-foot-grid">
          {f.hl ? <h2 className="sec-hl" style={sty(f.hlStyle)}>{f.hl}</h2> : null}
          <nav className="gh-foot-nav gh-foot-nav-row" aria-label="Footer" style={{ borderColor: f.surface.fg }}>{navLinks(f.nav)}</nav>
          <p className="gh-colophon" style={sty(f.colophonStyle)}>{f.colophon}</p>
        </div>
      </footer>
    );
  }
  if (f.kind === 'footer-shop') {
    return (
      <footer id={f.id} className="sec gh-foot gh-shop-foot" {...motion} style={sty(f.style)}>
        <div className="container gh-shop-foot-grid">
          <div className="gh-foot-brand">
            <a className="brand gh-foot-wordmark" href={'#' + f.homeId} style={brandStyle}>{f.brand}</a>
            {f.sub ? <p className="sec-sub" style={sty(f.surface.mutedStyle)}>{f.sub}</p> : null}
          </div>
          <nav className="gh-foot-nav gh-foot-nav-cols" aria-label="Footer" style={sty(f.surface.borderColorStyle)}>{navLinks(f.nav)}</nav>
          <p className="gh-colophon" style={sty(f.colophonStyle)}>{f.colophon}</p>
        </div>
      </footer>
    );
  }
  return (
    <footer id={f.id} className="sec gh-foot gh-mag-foot" {...motion} style={sty(f.style)}>
      <div className="container gh-mag-foot">
        <a className="brand gh-foot-wordmark" href={'#' + f.homeId} style={brandStyle}>{f.brand}</a>
        <div className="gh-rule" style={sty(f.surface.borderTop)} />
        <nav className="gh-foot-nav gh-foot-nav-row" aria-label="Footer" style={sty(f.surface.borderColorStyle)}>{navLinks(f.nav)}</nav>
        {f.sub ? <p className="sec-sub gh-mag-foot-sub" style={sty(f.surface.mutedStyle)}>{f.sub}</p> : null}
        <p className="gh-colophon" style={sty(f.colophonStyle)}>{f.colophon}</p>
      </div>
    </footer>
  );
}
`;

const APP_TSX = `import { PAGE } from './page';
import { SiteHeader } from './components/SiteHeader';
import { Hero } from './components/Hero';
import { Section } from './components/Sections';
import { SiteFooter } from './components/SiteFooter';
import { useScrollMotion } from './lib/motion';

/**
 * Page assembly mirrors the research renderer: header → hero → (metrics strip) → sections →
 * footer. Every value comes from PAGE (src/page.ts); the look comes from the grammar layer in
 * src/styles.css. To change the design, change the blueprint and re-export.
 */
export default function App() {
  useScrollMotion();
  return (
    <>
      <SiteHeader h={PAGE.header} />
      <main id="main">
        <Hero h={PAGE.hero} />
        {PAGE.strip ? <Section s={PAGE.strip} /> : null}
        {PAGE.sections.map((s) => (
          <Section key={s.id} s={s} />
        ))}
        {PAGE.footer ? <SiteFooter f={PAGE.footer} /> : null}
      </main>
    </>
  );
}
`;

const MAIN_TSX = `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import { PAGE } from './page';
import { applyDocumentMeta } from './lib/motion';

// Body class, CSS variables and data-* attributes are what the design-intent QA harness reads;
// apply them synchronously before the first render.
applyDocumentMeta(PAGE.doc);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`;

const README_MD = `# Blueprint site (React 19 + Tailwind CSS v4)

Generated from a \`design-intent/1.0\` blueprint by the Compositional Design Grammar compiler.

\`\`\`bash
npm install
npm run dev       # Vite dev server
npm run build     # type-check + production build (dist/)
npm run preview
\`\`\`

## Layout

- \`src/page.ts\` — the page model: every headline, section, item, colour string and SVG motif.
  Edit copy here. Re-export from the blueprint to regenerate.
- \`src/styles.css\` — Tailwind, design tokens (\`@theme\`: use \`bg-accent\`, \`text-ink\`,
  \`font-display\`, \`text-muted\` …) and the grammar layer. The grammar layer is the same
  stylesheet the HTML preview uses; changing it changes parity with the preview.
- \`src/components/\` — \`SiteHeader\` (with the mobile menu), \`Hero\`, \`Sections\` (one component per
  section kind), \`SiteFooter\`. Grammar-agnostic: they only read the page model.

## Interactivity already wired

- Mobile menu: accessible button, \`aria-expanded\` / \`aria-controls\`, Escape and click-outside.
- Scroll motion (\`data-motion\` sections) with \`prefers-reduced-motion\` respected.
- FAQ/pricing/CTA components appear when the blueprint contains those sections.
`;

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

function slugify(s: string): string {
  return (
    String(s ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'blueprint-site'
  );
}

function escHtml(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * UA-default parity, measured (not guessed) on the HTML preview with
 * `getComputedStyle(a).textDecorationLine` across the four grammars: exactly these two links
 * render underlined by browser default there, and Tailwind's preflight removes that default.
 */
const UA_PARITY_CSS = `
/* UA-default parity (measured on the HTML preview; preflight removes these defaults) */
.gh-foot-brand .brand, .gh-mag-foot .gh-foot-wordmark { text-decoration: underline; }
`;

export function generateGrammarReactFiles(bp: DesignBlueprint, opts: CompileOptions = {}): { files: GrammarReactFiles; design: GrammarDesign; page: PageModel } {
  const inspected = inspectCompile(bp, opts);
  if (inspected.renderer !== 'grammar') {
    throw new Error('generateGrammarReactFiles: this blueprint renders with the legacy renderer — use generateReactProjectFiles() for it');
  }
  const g = buildContext(bp, inspected.design, opts.heroVariants ?? 'strategy');
  const page = buildPage(g);
  const v = page.doc.varsMap;
  const pkgSlug = slugify(page.brand);
  const fonts = page.googleSpecs
    .map((spec) => `    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${spec}&display=swap" />`)
    .join('\n');

  const packageJson = JSON.stringify(
    {
      name: pkgSlug,
      private: true,
      version: '1.0.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'tsc --noEmit -p tsconfig.json && vite build',
        typecheck: 'tsc --noEmit -p tsconfig.json',
        preview: 'vite preview',
      },
      dependencies: { react: '^19.3.0', 'react-dom': '^19.3.0' },
      devDependencies: {
        '@tailwindcss/vite': '^4.3.0',
        '@types/react': '^19.3.0',
        '@types/react-dom': '^19.3.0',
        '@vitejs/plugin-react': '^6.0.0',
        tailwindcss: '^4.3.0',
        typescript: '^5.9.0',
        vite: '^8.0.0',
      },
    },
    null,
    2,
  );

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escHtml(page.doc.title)}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
${fonts}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

  const stylesCss = `@import "tailwindcss";

/* Design tokens → Tailwind utilities (bg-ground, bg-accent, text-ink, text-muted, font-display …) */
@theme {
${['ground', 'surface', 'ink', 'muted', 'accent', 'on-accent'].map((k) => `  --color-${k}: ${v[`--${k}`] ?? 'transparent'};`).join('\n')}
  --font-display: ${v['--disp'] ?? 'sans-serif'};
  --font-body: ${v['--body'] ?? 'sans-serif'};
  --font-mono: ${v['--mono'] ?? 'monospace'};
}

/* Grammar custom properties — the same values the HTML renderer puts on <body> */
:root {
${Object.entries(v)
  .map(([k, val]) => `  ${k}: ${val};`)
  .join('\n')}
}

/* ---------------------------------------------------------------------------
   Grammar layer: identical to the research renderer's stylesheet
   (src/compiler/grammar-css.ts). Do not edit here if you want parity with the HTML preview.
   --------------------------------------------------------------------------- */
${BASE_CSS}
${GRAMMAR_CSS[page.grammar]}
${page.headerStyle === 'centered_masthead' ? MASTHEAD_CSS : ''}
${UA_PARITY_CSS}
`;

  const typesTs = fs.readFileSync(path.join(REPO_SRC_COMPILER, 'page-model-types.ts'), 'utf-8');

  const files: GrammarReactFiles = {
    'package.json': packageJson,
    'index.html': indexHtml,
    'tsconfig.json': TSCONFIG_JSON,
    'vite.config.ts': VITE_CONFIG_TS,
    'README.md': README_MD,
    'src/main.tsx': MAIN_TSX,
    'src/App.tsx': APP_TSX,
    'src/styles.css': stylesCss,
    'src/types.ts': typesTs,
    'src/page.ts': `import type { PageModel } from './types';\n\n/** The page model: every value the components render. Generated — edit copy here, re-export to regenerate. */\nexport const PAGE: PageModel = ${JSON.stringify(page, null, 2)};\n\n/** Resolved display-face stack for <h3>s and footer wordmarks. */\nexport const DISPLAY_FONT = ${JSON.stringify(page.displayFont)};\n`,
    'src/lib/style.ts': LIB_STYLE_TS,
    'src/lib/motion.ts': LIB_MOTION_TS,
    'src/components/Art.tsx': ART_TSX,
    'src/components/ui.tsx': UI_TSX,
    'src/components/SiteHeader.tsx': SITE_HEADER_TSX,
    'src/components/Hero.tsx': HERO_TSX,
    'src/components/Sections.tsx': SECTIONS_TSX,
    'src/components/SiteFooter.tsx': SITE_FOOTER_TSX,
  };
  return { files, design: inspected.design, page };
}

/** Write the project; returns the written paths. */
export function writeGrammarReactProject(bp: DesignBlueprint, outDir: string, opts: CompileOptions = {}): { written: string[]; design: GrammarDesign } {
  const { files, design } = generateGrammarReactFiles(bp, opts);
  const written: string[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf-8');
    written.push(abs);
  }
  return { written, design };
}
