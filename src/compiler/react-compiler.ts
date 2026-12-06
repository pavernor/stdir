/**
 * Deterministic `DesignBlueprint` (`design-intent/1.0`) -> Production React + TypeScript + Tailwind CSS Exporter.
 *
 * Generates a self-contained, zero-runtime-dependency Vite + React 19 + Tailwind CSS v4 project:
 *   - `src/tokens.css`        (exact palette custom properties, typography stacks, fluid scale helpers)
 *   - `src/BlueprintPage.tsx` (strictly typed responsive React component honoring archetype skin,
 *                              4 hero strategies, editorial_index & staggered_bento showcases,
 *                              and real photographic `imageUrl` slots with architectural SVG fallback)
 *   - `src/App.tsx`, `src/main.tsx`, `index.html`, `package.json`
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  contrastRatio,
  formatNavLabel,
  inferBrandName,
  inspectCompile,
  isMetaCopyLeak,
  resolveArchetypeSkin,
  resolveFont,
  type CompileOptions,
  type DesignBlueprint,
} from './blueprint-compiler.js';
import { aaMutedColor, CURRENCY_RE, fluidHl, itemMeta } from './page-model.js';
import { generateGrammarReactFiles, writeGrammarReactProject } from './react-grammar.js';

export interface AssetManifest {
  hero?: string;
  sections?: Record<string, string>;
  items?: string[] | Record<string, string>;
}

/**
 * Non-destructively attach real photographic / generated `imageUrl` assets from a manifest
 * onto a `DesignBlueprint` copy (maps hero, section IDs/roles, and showcase `items[]`).
 */
export function applyAssetManifest(bp: DesignBlueprint, manifest: AssetManifest): DesignBlueprint {
  const next = JSON.parse(JSON.stringify(bp)) as DesignBlueprint;
  const secs = next.composition.sections;
  for (let i = 0; i < secs.length; i++) {
    const sec = secs[i]!;
    if ((i === 0 || sec.role === 'hero') && manifest.hero) {
      sec.imageUrl = manifest.hero;
      sec.imageAlt = `${inferBrandName(next)} — ${sec.headline}`;
      sec.hasMedia = true;
    }
    const secOverride =
      manifest.sections?.[sec.id] ?? manifest.sections?.[sec.role] ?? manifest.sections?.[String(i)];
    if (secOverride) {
      sec.imageUrl = secOverride;
      sec.imageAlt = sec.headline;
      sec.hasMedia = true;
    }
    const isBusinessSec = ['pricing', 'plans', 'faq', 'metrics_strip', 'cta_banner'].includes(sec.role) ||
      ['pricing', 'plans', 'faq', 'metrics_strip', 'cta_banner'].includes(sec.layout);
    if (!isBusinessSec && Array.isArray(sec.items) && sec.items.length > 0 && manifest.items) {
      for (let j = 0; j < sec.items.length; j++) {
        const it = sec.items[j]!;
        const img = Array.isArray(manifest.items)
          ? manifest.items[j]
          : (manifest.items[it.title] ?? manifest.items[String(j)]);
        if (img) {
          it.imageUrl = img;
          it.imageAlt = it.title;
        }
      }
    }
  }
  return next;
}

function cleanText(s: string | undefined): string {
  const t = String(s ?? '').trim();
  return !t || isMetaCopyLeak(t) ? '' : t;
}

function hexOr(v: string | undefined, fb: string): string {
  return typeof v === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim()) ? v.trim().toLowerCase() : fb;
}

function pickOnColor(bg: string, inkHex: string, groundHex: string): string {
  const candidates = [inkHex, groundHex, '#ffffff', '#111111'];
  let best = candidates[0]!;
  let bestC = -1;
  for (const cand of candidates) {
    const cr = contrastRatio(bg, cand);
    if (cr > bestC) {
      bestC = cr;
      best = cand;
    }
  }
  return best;
}

const BUSINESS_ALIASES: Record<string, 'pricing' | 'faq' | 'cta_banner' | 'metrics_strip'> = {
  pricing: 'pricing',
  plans: 'pricing',
  faq: 'faq',
  cta_banner: 'cta_banner',
  metrics_strip: 'metrics_strip',
};
const FEATURED_RE = /\b(featured|popular|populer|most popular|recommended|rekomendasi)\b/i;
const GENERIC_CTA_RE =
  /^(?:explore(?: \w+)?|learn more|view (?:work|more|all)|get started(?: today)?|read more|contact us|find out more|know more)$/i;

function stripFeaturedTag(t: string): string {
  return t.replace(FEATURED_RE, '').replace(/[\s(),·–—-]+$/, '').replace(/^[\s(),·–—-]+/, '').trim();
}

export interface ReactProjectFiles {
  'package.json': string;
  'index.html': string;
  'tsconfig.json': string;
  'vite.config.ts': string;
  'src/tokens.css': string;
  'src/BlueprintPage.tsx': string;
  'src/App.tsx': string;
  'src/main.tsx': string;
}

export function generateReactProjectFiles(bp: DesignBlueprint): ReactProjectFiles {
  const brandName = inferBrandName(bp);
  const skin = resolveArchetypeSkin(bp);
  const dispFont = resolveFont(bp.theme.typography.displayFamily || 'Work Sans', 'display');
  const bodyFont = resolveFont(bp.theme.typography.bodyFamily || bp.theme.typography.displayFamily || 'Work Sans', 'body');
  const googleSpecs = Array.from(new Set([dispFont.googleSpec, bodyFont.googleSpec].filter(Boolean))) as string[];
  const googleLinks = googleSpecs
    .map((s) => `    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${s}&display=swap" />`)
    .join('\n');

  const c = bp.theme.colors;
  const ground = hexOr(c.ground, '#ffffff');
  const surface = hexOr(c.surface, '#f3f4f6');
  const ink = hexOr(c.ink, '#111111');
  const muted = hexOr(c.muted, '#6b7280');
  const accent = hexOr(c.accent, '#2563eb');

  // WCAG 2.1 AA foreground & muted colors per surface (never drop below 4.5:1 on buttons or copy)
  const onGround = contrastRatio(ground, ink) >= 4.5 ? ink : pickOnColor(ground, ink, ground);
  const onSurface = contrastRatio(surface, ink) >= 4.5 ? ink : pickOnColor(surface, ink, ground);
  const onInverted = contrastRatio(ink, ground) >= 4.5 ? ground : pickOnColor(ink, ground, ink);
  const onAccent = pickOnColor(accent, ink, ground);
  const mutedGround = aaMutedColor(muted, ground, onGround);
  const mutedSurface = aaMutedColor(muted, surface, onSurface);
  const mutedInverted = aaMutedColor(muted, ink, onInverted);
  const mutedAccent = aaMutedColor(muted, accent, onAccent);

  const dispWeight = bp.theme.typography.displayWeight || 500;
  const bodyWeight = bp.theme.typography.bodyWeight || 400;
  const dispTrack = bp.theme.typography.displayTrackingEm ?? -0.02;
  const scale = [...(bp.theme.typography.scalePx ?? [13, 16, 28, 52, 86])].map(Number).sort((a, b) => a - b);
  const bodyPx = Math.max(15, Math.min(20, scale[1] ?? 16));
  const dispPx = Math.max(40, Math.min(120, scale[scale.length - 1] ?? 86));
  const heroHeadline = cleanText(bp.composition.sections[0]?.headline) || brandName;
  const displayFluidCss = fluidHl(heroHeadline, dispPx, 1, 0.72, 0.6).css;

  // Sanitize blueprint data embedded cleanly into TSX (zero artDirection metadata leaks!)
  const safeData = {
    brandName,
    archetype: bp.archetype,
    skin,
    heroStrategy: bp.composition.heroStrategy,
    sectionGapPx: Math.max(56, Math.min(144, Number(bp.composition.sectionGapPx ?? 108))),
    colors: { ground, surface, ink, muted: mutedGround, accent, onAccent },
    fonts: {
      displayRequested: dispFont.requested,
      bodyRequested: bodyFont.requested,
    },
    sections: bp.composition.sections.map((sec, idx) => {
      const headline = cleanText(sec.headline) || brandName;
      const rawItems = (sec.items ?? []).filter((it) => cleanText(it.title));
      const candidateKind = BUSINESS_ALIASES[sec.layout] ?? BUSINESS_ALIASES[String(sec.role ?? '')];
      const businessKind =
        candidateKind === 'faq'
          ? rawItems.some((it) => cleanText(it.description))
            ? 'faq'
            : ''
          : candidateKind === 'pricing' || candidateKind === 'metrics_strip'
            ? rawItems.length >= 1
              ? candidateKind
              : ''
            : candidateKind ?? '';

      const explicitFeatured =
        businessKind === 'pricing'
          ? rawItems.slice(0, 4).map((it) => FEATURED_RE.exec(`${cleanText(it.title)} ${cleanText(it.meta)}`)?.[1] ?? null)
          : [];
      const hasExplicitFeatured = explicitFeatured.some(Boolean);
      const featuredIndex =
        businessKind === 'pricing'
          ? hasExplicitFeatured
            ? explicitFeatured.findIndex(Boolean)
            : rawItems.length >= 3
              ? Math.floor((Math.min(rawItems.length, 4) - 1) / 2)
              : -1
          : -1;
      const secCta = cleanText(sec.ctaLabel);
      const sharedPricingCta = secCta && !GENERIC_CTA_RE.test(secCta) ? secCta : '';

      const isIdPricing =
        businessKind === 'pricing' &&
        /\b(paket|harga|biaya|juta|rp|populer)\b/i.test(
          `${headline} ${rawItems.map((it) => `${it.title} ${it.meta ?? ''}`).join(' ')}`,
        );

      const items = (businessKind === 'pricing' ? rawItems.slice(0, 4) : rawItems).map((it, i) => {
        const title = cleanText(it.title);
        const meta = cleanText(it.meta);
        const description = cleanText(it.description);
        if (businessKind === 'pricing') {
          const price = CURRENCY_RE.test(meta) ? meta : CURRENCY_RE.exec(title)?.[0] ?? '';
          const cleanName = stripFeaturedTag(title).replace(CURRENCY_RE, '').trim() || title;
          const metaNote = price && CURRENCY_RE.test(meta) ? '' : stripFeaturedTag(itemMeta(it));
          const featured = i === featuredIndex;
          return {
            title: cleanName,
            meta: metaNote,
            description,
            imageUrl: it.imageUrl || '',
            imageAlt: it.imageAlt || cleanName,
            price,
            featured,
            flag: featured ? (explicitFeatured[i] ?? (isIdPricing ? 'Populer' : 'Featured')) : '',
            ctaLabel: sharedPricingCta || `${isIdPricing ? 'Pilih' : 'Choose'} ${cleanName}`,
          };
        }
        return {
          title,
          meta,
          description,
          imageUrl: it.imageUrl || '',
          imageAlt: it.imageAlt || title,
        };
      });

      return {
        id: sec.id || `sec_${idx}`,
        role: sec.role,
        layout: sec.layout,
        businessKind,
        surface: sec.surface,
        headline,
        navLabel: formatNavLabel(headline) || headline.slice(0, 24),
        subcopy: cleanText(sec.subcopy),
        ctaLabel: secCta || 'Explore Work',
        hasMedia: Boolean(sec.hasMedia),
        imageUrl: sec.imageUrl || '',
        imageAlt: sec.imageAlt || headline,
        items,
      };
    }),
  };

  const pkgSlug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'blueprint-site';
  const radiusCls = skin === 'editorial' ? 'rounded-none' : skin === 'technical' ? 'rounded-[3px]' : 'rounded-md';
  const ctaRadiusCls = skin === 'editorial' ? 'rounded-[2px]' : skin === 'technical' ? 'rounded' : 'rounded-full';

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
      dependencies: {
        react: '^19.3.0',
        'react-dom': '^19.3.0',
      },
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
    <title>${brandName.replace(/</g, '&lt;')}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
${googleLinks}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

  const tokensCss = `@import "tailwindcss";

@theme {
  --color-ground: ${ground};
  --color-surface: ${surface};
  --color-ink: ${ink};
  --color-muted: ${mutedGround};
  --color-accent: ${accent};
  --color-on-accent: ${onAccent};
  --font-display: ${dispFont.cssStack};
  --font-body: ${bodyFont.cssStack};
}

:root {
  --ground: ${ground};
  --surface: ${surface};
  --ink: ${ink};
  --muted: ${mutedGround};
  --muted-surface: ${mutedSurface};
  --muted-inverted: ${mutedInverted};
  --muted-accent: ${mutedAccent};
  --accent: ${accent};
  --on-accent: ${onAccent};
  --on-ground: ${onGround};
  --on-surface: ${onSurface};
  --on-inverted: ${onInverted};
  --font-display: ${dispFont.cssStack};
  --font-body: ${bodyFont.cssStack};
  --display-weight: ${dispWeight};
  --body-weight: ${bodyWeight};
  --display-tracking: ${dispTrack}em;
  --body-size: ${bodyPx}px;
  --display-size: ${displayFluidCss};
}

[hidden] {
  display: none !important;
}

html {
  scroll-behavior: smooth;
  scroll-padding-top: 84px;
}

body {
  margin: 0;
  background: var(--ground);
  color: var(--on-ground);
  font-family: var(--font-body);
  font-size: var(--body-size);
  font-weight: var(--body-weight);
  -webkit-font-smoothing: antialiased;
  overflow-x: clip;
}

.font-display {
  font-family: var(--font-display);
  font-weight: var(--display-weight);
  letter-spacing: var(--display-tracking);
}
`;

  const blueprintPageTsx = `import { useEffect, useRef, useState, type CSSProperties } from 'react';

export interface BlueprintItem {
  title: string;
  meta?: string;
  description?: string;
  imageUrl?: string;
  imageAlt?: string;
  price?: string;
  featured?: boolean;
  flag?: string;
  ctaLabel?: string;
}

export interface BlueprintSectionData {
  id: string;
  role: string;
  layout: string;
  businessKind: string;
  surface: string;
  headline: string;
  navLabel: string;
  subcopy?: string;
  ctaLabel?: string;
  hasMedia: boolean;
  imageUrl?: string;
  imageAlt?: string;
  items: BlueprintItem[];
}

// Explicit non-literal types: an 'as const' object would narrow each section's role/layout to
// string literals, and TypeScript then rejects the layout comparisons below ("no overlap") for
// every blueprint that happens not to contain a given layout — so the exported project failed tsc.
export interface BlueprintData {
  brandName: string;
  archetype: string;
  skin: string;
  heroStrategy: string;
  sectionGapPx: number;
  colors: { ground: string; surface: string; ink: string; muted: string; accent: string; onAccent: string };
  fonts: { displayRequested: string; bodyRequested: string };
  sections: BlueprintSectionData[];
}

export const BLUEPRINT_DATA: BlueprintData = ${JSON.stringify(safeData, null, 2)};

interface SurfaceTokens {
  box: CSSProperties;
  muted: CSSProperties;
  cta: CSSProperties;
}

function surfaceTokens(surface: string): SurfaceTokens {
  if (surface === 'inverted') {
    return {
      box: { backgroundColor: 'var(--ink)', color: 'var(--on-inverted)' },
      muted: { color: 'var(--muted-inverted)' },
      cta: { backgroundColor: 'var(--accent)', color: 'var(--on-accent)' },
    };
  }
  if (surface === 'surface') {
    return {
      box: { backgroundColor: 'var(--surface)', color: 'var(--on-surface)' },
      muted: { color: 'var(--muted-surface)' },
      cta: { backgroundColor: 'var(--accent)', color: 'var(--on-accent)' },
    };
  }
  if (surface === 'accent') {
    return {
      box: { backgroundColor: 'var(--accent)', color: 'var(--on-accent)' },
      muted: { color: 'var(--muted-accent)' },
      cta: { backgroundColor: 'var(--on-accent)', color: 'var(--accent)' },
    };
  }
  return {
    box: { backgroundColor: 'var(--ground)', color: 'var(--on-ground)' },
    muted: { color: 'var(--muted)' },
    cta: { backgroundColor: 'var(--accent)', color: 'var(--on-accent)' },
  };
}

function VisualFrame({ imageUrl, alt, seed }: { imageUrl?: string; alt: string; seed: number }) {
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={alt}
        loading="eager"
        decoding="sync"
        className="block h-full w-full object-cover"
      />
    );
  }
  return (
    <svg
      viewBox="0 0 800 540"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      className="block h-full w-full"
    >
      <rect width="800" height="540" fill="var(--surface)" />
      <rect
        x={seed % 2 === 0 ? 64 : 112}
        y="64"
        width="360"
        height="412"
        fill="var(--ground)"
        fillOpacity="0.72"
        stroke="currentColor"
        strokeOpacity="0.18"
      />
      <rect
        x="448"
        y="120"
        width="288"
        height="356"
        fill="var(--accent)"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeOpacity="0.14"
      />
    </svg>
  );
}

function FaqSection({
  sec,
  st,
  borderStyle,
}: {
  sec: BlueprintSectionData;
  st: SurfaceTokens;
  borderStyle: CSSProperties;
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  return (
    <section id={sec.id} className="border-b py-24" style={{ ...st.box, ...borderStyle }}>
      <div className="mx-auto grid max-w-[1320px] grid-cols-1 items-start gap-12 px-5 md:px-14 lg:grid-cols-[0.85fr_1.15fr]">
        <div className="min-w-0 lg:sticky lg:top-28">
          <h2 className="font-display m-0 mb-4 text-3xl md:text-5xl">{sec.headline}</h2>
          {sec.subcopy && (
            <p className="m-0 max-w-[50ch] text-base leading-relaxed" style={st.muted}>
              {sec.subcopy}
            </p>
          )}
        </div>
        <div className="border-b" style={borderStyle}>
          {sec.items.map((it, i) => {
            const isOpen = openIndex === i;
            const panelId = \`\${sec.id}-answer-\${i}\`;
            return (
              <div key={it.title + i} className="border-t" style={borderStyle}>
                <button
                  type="button"
                  className="gh-faq-q flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-left text-base font-medium focus-visible:outline-2 focus-visible:outline-offset-2 md:text-lg"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpenIndex(isOpen ? null : i)}
                >
                  <span>{it.title}</span>
                  <span aria-hidden="true" className="shrink-0 font-mono text-xl leading-none">
                    {isOpen ? '−' : '+'}
                  </span>
                </button>
                <div id={panelId} role="region" hidden={!isOpen} className="pb-5">
                  <p className="gh-faq-a m-0 max-w-[64ch] text-sm leading-relaxed md:text-base" style={st.muted}>
                    {it.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function BlueprintPage() {
  const { brandName, archetype, heroStrategy, sections } = BLUEPRINT_DATA;
  const navSections = sections.length > 1 ? sections.slice(1, 5) : sections;
  const firstNextHref = sections[1] ? \`#\${sections[1].id}\` : '#main';
  const lastHref = sections.length > 1 ? \`#\${sections[sections.length - 1]!.id}\` : '#main';

  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        headerRef.current?.querySelector<HTMLButtonElement>('.menu-toggle')?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent): void => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [menuOpen]);

  return (
    <div className="min-h-screen w-full" data-archetype={archetype} data-skin="${skin}">
      <header
        ref={headerRef}
        className="topbar fixed inset-x-0 top-0 z-50 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--ground) 92%, transparent)',
          color: 'var(--on-ground)',
          borderColor: 'color-mix(in srgb, var(--on-ground) 14%, transparent)',
        }}
      >
        <div className="mx-auto flex h-[68px] max-w-[1320px] items-center justify-between gap-4 px-5 md:px-14">
          <a href={\`#\${sections[0]?.id ?? 'main'}\`} className="brand font-display truncate text-base no-underline">
            {brandName}
          </a>
          <nav aria-label="Primary" className="hidden shrink-0 items-center gap-7 text-sm md:flex">
            {navSections.map((sec) => (
              <a
                key={sec.id}
                href={\`#\${sec.id}\`}
                className="no-underline transition-opacity hover:underline"
              >
                {sec.navLabel}
              </a>
            ))}
          </nav>
          <button
            type="button"
            className="menu-toggle inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border md:hidden"
            style={{ borderColor: 'color-mix(in srgb, var(--on-ground) 24%, transparent)' }}
            aria-expanded={menuOpen}
            aria-controls="site-menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              {menuOpen ? (
                <path d="M4 4L14 14M14 4L4 14" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
              ) : (
                <path d="M2.5 5H15.5M2.5 9H15.5M2.5 13H15.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
              )}
            </svg>
            <span className="sr-only">{menuOpen ? 'Close menu' : 'Open menu'}</span>
          </button>
        </div>
        <div
          id="site-menu"
          hidden={!menuOpen}
          className="border-t px-5 py-4 md:hidden"
          style={{
            backgroundColor: 'var(--ground)',
            color: 'var(--on-ground)',
            borderColor: 'color-mix(in srgb, var(--on-ground) 14%, transparent)',
          }}
        >
          <nav aria-label="Primary mobile" className="flex flex-col gap-1">
            {navSections.map((sec) => (
              <a
                key={sec.id}
                href={\`#\${sec.id}\`}
                onClick={() => setMenuOpen(false)}
                className="py-2.5 text-base font-medium no-underline"
              >
                {sec.navLabel}
              </a>
            ))}
          </nav>
        </div>
      </header>

      <main id="main">
        {sections.map((sec, idx) => {
          const isHero = idx === 0 || sec.role === 'hero';
          const isFooter = sec.role === 'footer' || (idx === sections.length - 1 && sections.length >= 3);
          const st = surfaceTokens(sec.surface);
          const borderStyle: CSSProperties = { borderColor: 'color-mix(in srgb, currentColor 16%, transparent)' };

          if (isHero) {
            const isFull = heroStrategy === 'full_bleed_overlay' && sec.hasMedia;
            const isMonumental = heroStrategy === 'monumental_type_stage' || !sec.hasMedia;

            if (isFull) {
              return (
                <section
                  key={sec.id}
                  id={sec.id}
                  className="relative flex min-h-[min(86svh,760px)] items-center overflow-hidden border-b pt-28 pb-16"
                  style={{ ...st.box, ...borderStyle }}
                >
                  <div className="pointer-events-none absolute inset-0 z-0">
                    <VisualFrame imageUrl={sec.imageUrl} alt={sec.imageAlt ?? sec.headline} seed={0} />
                    <div
                      className="absolute inset-0"
                      style={{
                        background:
                          'linear-gradient(90deg, color-mix(in srgb, var(--ground) 92%, transparent) 0%, color-mix(in srgb, var(--ground) 64%, transparent) 55%, color-mix(in srgb, var(--ground) 24%, transparent) 100%)',
                      }}
                    />
                  </div>
                  <div className="relative z-10 mx-auto w-full max-w-[1320px] px-5 md:px-14">
                    <div className="max-w-4xl">
                      <span className="mb-4 inline-block text-xs uppercase tracking-[0.14em]" style={st.muted}>
                        01 — {archetype.replace(/_/g, ' ')}
                      </span>
                      <h1
                        className="font-display m-0 max-w-[15ch] leading-[0.99] break-words"
                        style={{ fontSize: 'var(--display-size)' }}
                      >
                        {sec.headline}
                      </h1>
                      <div
                        className="mt-7 grid grid-cols-1 items-center gap-6 border-t pt-6 md:grid-cols-[1fr_auto]"
                        style={borderStyle}
                      >
                        {sec.subcopy ? (
                          <p className="m-0 max-w-[56ch] text-base leading-relaxed" style={st.muted}>
                            {sec.subcopy}
                          </p>
                        ) : (
                          <span />
                        )}
                        <a
                          href={firstNextHref}
                          className="inline-flex items-center justify-center px-7 py-3.5 text-sm font-medium no-underline transition-opacity hover:opacity-90 ${ctaRadiusCls}"
                          style={st.cta}
                        >
                          {sec.ctaLabel}
                        </a>
                      </div>
                    </div>
                  </div>
                </section>
              );
            }

            if (isMonumental) {
              return (
                <section
                  key={sec.id}
                  id={sec.id}
                  className="flex min-h-[min(76svh,660px)] items-center border-b pt-28 pb-16"
                  style={{ ...st.box, ...borderStyle }}
                >
                  <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-8 px-5 md:px-14">
                    <div className="flex justify-between text-xs uppercase tracking-[0.14em]" style={st.muted}>
                      <span>01</span>
                      <span>{archetype.replace(/_/g, ' ')}</span>
                    </div>
                    <h1
                      className="font-display m-0 max-w-[14ch] leading-[0.98] break-words"
                      style={{ fontSize: 'var(--display-size)' }}
                    >
                      {sec.headline}
                    </h1>
                    <div
                      className="grid grid-cols-1 items-center gap-6 border-t pt-7 md:grid-cols-[1.3fr_auto]"
                      style={borderStyle}
                    >
                      {sec.subcopy ? (
                        <p className="m-0 max-w-[58ch] text-base leading-relaxed" style={st.muted}>
                          {sec.subcopy}
                        </p>
                      ) : (
                        <span />
                      )}
                      <a
                        href={firstNextHref}
                        className="inline-flex items-center justify-center px-7 py-3.5 text-sm font-medium no-underline transition-opacity hover:opacity-90 ${ctaRadiusCls}"
                        style={st.cta}
                      >
                        {sec.ctaLabel}
                      </a>
                    </div>
                  </div>
                </section>
              );
            }

            return (
              <section
                key={sec.id}
                id={sec.id}
                className="flex min-h-[min(86svh,760px)] items-center border-b pt-28 pb-16"
                style={{ ...st.box, ...borderStyle }}
              >
                <div className="mx-auto grid w-full max-w-[1320px] grid-cols-1 items-center gap-10 px-5 md:grid-cols-[1.15fr_0.85fr] md:px-14">
                  <div className="min-w-0">
                    <span className="mb-4 inline-block text-xs uppercase tracking-[0.14em]" style={st.muted}>
                      01 — {archetype.replace(/_/g, ' ')}
                    </span>
                    <h1
                      className="font-display m-0 mb-5 max-w-[15ch] leading-[0.99] break-words"
                      style={{ fontSize: 'var(--display-size)' }}
                    >
                      {sec.headline}
                    </h1>
                    {sec.subcopy && (
                      <p className="mb-7 max-w-[56ch] text-base leading-relaxed" style={st.muted}>
                        {sec.subcopy}
                      </p>
                    )}
                    <a
                      href={firstNextHref}
                      className="inline-flex items-center justify-center px-7 py-3.5 text-sm font-medium no-underline transition-opacity hover:opacity-90 ${ctaRadiusCls}"
                      style={st.cta}
                    >
                      {sec.ctaLabel}
                    </a>
                  </div>
                  <figure className="aspect-[4/3] max-h-[540px] overflow-hidden border ${radiusCls}" style={borderStyle}>
                    <VisualFrame imageUrl={sec.imageUrl} alt={sec.imageAlt ?? sec.headline} seed={0} />
                  </figure>
                </div>
              </section>
            );
          }

          if (isFooter) {
            return (
              <footer key={sec.id} id={sec.id} className="border-t py-20" style={{ ...st.box, ...borderStyle }}>
                <div className="mx-auto grid max-w-[1320px] grid-cols-1 items-end gap-10 px-5 md:grid-cols-[1.2fr_0.8fr] md:px-14">
                  <div>
                    <h2 className="font-display m-0 mb-3 text-3xl md:text-4xl">{sec.headline}</h2>
                    {sec.subcopy && (
                      <p className="m-0 max-w-[54ch] text-base" style={st.muted}>
                        {sec.subcopy}
                      </p>
                    )}
                  </div>
                  <div>
                    <div className="mb-5 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                      {sections.slice(0, -1).map((s) => (
                        <a key={s.id} href={\`#\${s.id}\`} className="no-underline hover:underline">
                          {s.navLabel}
                        </a>
                      ))}
                    </div>
                    <p className="m-0 text-xs" style={st.muted}>
                      {brandName} — {archetype.replace(/_/g, ' ')}
                    </p>
                  </div>
                </div>
              </footer>
            );
          }

          if (sec.businessKind === 'pricing') {
            const colsCls =
              sec.items.length >= 4
                ? 'md:grid-cols-2 xl:grid-cols-4'
                : sec.items.length === 3
                  ? 'md:grid-cols-3'
                  : 'md:grid-cols-2';
            return (
              <section key={sec.id} id={sec.id} className="border-b py-24" style={{ ...st.box, ...borderStyle }}>
                <div className="mx-auto max-w-[1320px] px-5 md:px-14">
                  <div className="mb-12 max-w-2xl">
                    <h2 className="font-display m-0 mb-4 text-3xl md:text-5xl">{sec.headline}</h2>
                    {sec.subcopy && (
                      <p className="m-0 text-base leading-relaxed" style={st.muted}>
                        {sec.subcopy}
                      </p>
                    )}
                  </div>
                  <div className={\`grid grid-cols-1 gap-6 \${colsCls}\`}>
                    {sec.items.map((it, pi) => (
                      <article
                        key={it.title + pi}
                        data-featured={Boolean(it.featured)}
                        className={\`flex min-w-0 flex-col justify-between p-7 ${radiusCls} \${it.featured ? 'border-2' : 'border'}\`}
                        style={it.featured ? { borderColor: 'var(--accent)' } : borderStyle}
                      >
                        <div>
                          {it.flag && (
                            <span
                              className="mb-4 inline-block px-2.5 py-1 text-xs font-medium uppercase tracking-[0.1em]"
                              style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
                            >
                              {it.flag}
                            </span>
                          )}
                          <h3 className="font-display m-0 text-2xl">{it.title}</h3>
                          {it.price && <p className="font-display mt-3 mb-0 text-3xl md:text-4xl">{it.price}</p>}
                          {it.meta && (
                            <p className="mt-2 mb-0 text-xs uppercase tracking-[0.08em]" style={st.muted}>
                              {it.meta}
                            </p>
                          )}
                          {it.description && (
                            <p className="mt-4 mb-0 text-sm leading-relaxed" style={st.muted}>
                              {it.description}
                            </p>
                          )}
                        </div>
                        <a
                          href={lastHref}
                          className={\`mt-8 inline-flex items-center justify-center px-5 py-3 text-sm font-medium no-underline transition-opacity hover:opacity-90 ${ctaRadiusCls} \${it.featured ? '' : 'border'}\`}
                          style={it.featured ? st.cta : borderStyle}
                        >
                          {it.ctaLabel || \`Choose \${it.title}\`}
                        </a>
                      </article>
                    ))}
                  </div>
                </div>
              </section>
            );
          }

          if (sec.businessKind === 'faq') {
            return <FaqSection key={sec.id} sec={sec} st={st} borderStyle={borderStyle} />;
          }

          if (sec.businessKind === 'metrics_strip') {
            return (
              <section key={sec.id} id={sec.id} className="border-b py-16" style={{ ...st.box, ...borderStyle }}>
                <div className="mx-auto max-w-[1320px] px-5 md:px-14">
                  {sec.headline && (
                    <div className="mb-8 max-w-2xl">
                      <h2 className="font-display m-0 mb-2 text-2xl md:text-3xl">{sec.headline}</h2>
                      {sec.subcopy && (
                        <p className="m-0 text-sm leading-relaxed md:text-base" style={st.muted}>
                          {sec.subcopy}
                        </p>
                      )}
                    </div>
                  )}
                  <div className="grid grid-cols-1 border-t border-l sm:grid-cols-2 lg:grid-cols-4" style={borderStyle}>
                    {sec.items.map((it, mi) => (
                      <div key={it.title + mi} className="min-w-0 border-r border-b p-6" style={borderStyle}>
                        <span className="mb-2 block text-xs tracking-[0.12em]" style={st.muted}>
                          {String(mi + 1).padStart(2, '0')}
                        </span>
                        <h3 className="font-display m-0 mb-1.5 text-2xl md:text-3xl">{it.title}</h3>
                        {it.meta && (
                          <span className="mb-1.5 block text-xs uppercase tracking-[0.08em]" style={st.muted}>
                            {it.meta}
                          </span>
                        )}
                        {it.description && (
                          <p className="m-0 text-sm leading-relaxed" style={st.muted}>
                            {it.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            );
          }

          if (sec.businessKind === 'cta_banner') {
            return (
              <section key={sec.id} id={sec.id} className="border-b py-20" style={{ ...st.box, ...borderStyle }}>
                <div className="mx-auto grid max-w-[1320px] grid-cols-1 items-center gap-8 px-5 md:grid-cols-[1.35fr_auto] md:px-14">
                  <div className="min-w-0">
                    <h2 className="font-display m-0 mb-3 text-3xl md:text-5xl">{sec.headline}</h2>
                    {sec.subcopy && (
                      <p className="m-0 max-w-[58ch] text-base leading-relaxed" style={st.muted}>
                        {sec.subcopy}
                      </p>
                    )}
                  </div>
                  <a
                    href={lastHref}
                    className="inline-flex items-center justify-center px-7 py-3.5 text-sm font-medium no-underline transition-opacity hover:opacity-90 ${ctaRadiusCls}"
                    style={st.cta}
                  >
                    {sec.ctaLabel || 'Get in Touch'}
                  </a>
                </div>
              </section>
            );
          }

          if (sec.role === 'showcase' || sec.role === 'gallery' || sec.layout === 'staggered_bento' || sec.layout === 'editorial_index') {
            const isIndex = sec.layout === 'editorial_index';
            return (
              <section key={sec.id} id={sec.id} className="border-b py-24" style={{ ...st.box, ...borderStyle }}>
                <div className="mx-auto max-w-[1320px] px-5 md:px-14">
                  <div className="mb-12 max-w-2xl">
                    <h2 className="font-display m-0 mb-4 text-3xl md:text-5xl">{sec.headline}</h2>
                    {sec.subcopy && (
                      <p className="m-0 text-base leading-relaxed" style={st.muted}>
                        {sec.subcopy}
                      </p>
                    )}
                  </div>
                  {isIndex ? (
                    <div className="flex flex-col border-b" style={borderStyle}>
                      {sec.items.map((it, ci) => (
                        <article
                          key={it.title + ci}
                          className="grid grid-cols-1 items-center gap-6 border-t py-8 md:grid-cols-[56px_1.35fr_0.75fr]"
                          style={borderStyle}
                        >
                          <div className="text-xs tracking-[0.1em]" style={st.muted}>
                            {String(ci + 1).padStart(2, '0')}
                          </div>
                          <div className="min-w-0">
                            {it.meta && (
                              <span className="mb-1 block text-xs tracking-wide" style={st.muted}>
                                {it.meta}
                              </span>
                            )}
                            <h3 className="font-display m-0 mb-2 text-2xl">{it.title}</h3>
                            {it.description && (
                              <p className="m-0 max-w-[52ch] text-sm leading-relaxed" style={st.muted}>
                                {it.description}
                              </p>
                            )}
                          </div>
                          <div className="aspect-[16/10] overflow-hidden border ${radiusCls}" style={borderStyle}>
                            <VisualFrame imageUrl={it.imageUrl} alt={it.imageAlt || it.title} seed={ci + 1} />
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-7 md:grid-cols-12">
                      {sec.items.map((it, ci) => {
                        const isWide = ci % 4 === 0 || ci % 4 === 3;
                        return (
                          <article
                            key={it.title + ci}
                            className={\`flex min-w-0 flex-col overflow-hidden border ${radiusCls} \${isWide ? 'md:col-span-7' : 'md:col-span-5'}\`}
                            style={borderStyle}
                          >
                            <div className={\`overflow-hidden \${isWide ? 'aspect-[16/10]' : 'aspect-[4/3]'}\`}>
                              <VisualFrame imageUrl={it.imageUrl} alt={it.imageAlt || it.title} seed={ci + 1} />
                            </div>
                            <div className="p-6">
                              {it.meta && (
                                <span className="mb-1.5 block text-xs tracking-wide" style={st.muted}>
                                  {it.meta}
                                </span>
                              )}
                              <h3 className="font-display m-0 mb-2 text-2xl">{it.title}</h3>
                              {it.description && (
                                <p className="m-0 text-sm leading-relaxed" style={st.muted}>
                                  {it.description}
                                </p>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            );
          }

          return (
            <section key={sec.id} id={sec.id} className="border-b py-24" style={{ ...st.box, ...borderStyle }}>
              <div className="mx-auto grid max-w-[1320px] grid-cols-1 items-start gap-12 px-5 md:grid-cols-[0.95fr_1.05fr] md:px-14">
                <div className="min-w-0 md:sticky md:top-28">
                  <h2 className="font-display m-0 mb-4 text-3xl md:text-5xl">{sec.headline}</h2>
                  {sec.subcopy && (
                    <p className="m-0 max-w-[54ch] text-base leading-relaxed" style={st.muted}>
                      {sec.subcopy}
                    </p>
                  )}
                </div>
                {sec.hasMedia && (
                  <figure className="aspect-[4/3] overflow-hidden border ${radiusCls}" style={borderStyle}>
                    <VisualFrame imageUrl={sec.imageUrl} alt={sec.imageAlt ?? sec.headline} seed={idx + 2} />
                  </figure>
                )}
              </div>
            </section>
          );
        })}
      </main>
    </div>
  );
}

export default BlueprintPage;
`;

  const appTsx = `import BlueprintPage from './BlueprintPage';

export default function App() {
  return <BlueprintPage />;
}
`;

  const mainTsx = `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import App from './App';
import { BLUEPRINT_DATA } from './BlueprintPage';

document.body.setAttribute('data-grammar', 'swiss_monograph');
document.body.setAttribute('data-display-font-requested', BLUEPRINT_DATA.fonts.displayRequested);
document.body.setAttribute('data-body-font-requested', BLUEPRINT_DATA.fonts.bodyRequested);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`;

  return {
    'package.json': packageJson,
    'index.html': indexHtml,
    'tsconfig.json': LEGACY_TSCONFIG_JSON,
    'vite.config.ts': LEGACY_VITE_CONFIG_TS,
    'src/tokens.css': tokensCss,
    'src/BlueprintPage.tsx': blueprintPageTsx,
    'src/App.tsx': appTsx,
    'src/main.tsx': mainTsx,
  };
}

const LEGACY_TSCONFIG_JSON = `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "skipLibCheck": true,
    "noEmit": true,
    "isolatedModules": true,
    "types": ["vite/client"]
  },
  "include": ["src", "vite.config.ts"]
}
`;

const LEGACY_VITE_CONFIG_TS = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
});
`;

/**
 * Generate an in-memory Vite + React 19 + Tailwind CSS v4 project for ANY grammar:
 * grammars #2–#5 dispatch to `generateGrammarReactFiles()`, while `swiss_monograph` uses
 * the upgraded Swiss exporter above.
 */
export function generateReactProject(
  bp: DesignBlueprint,
  opts: CompileOptions = {},
): { renderer: 'grammar' | 'legacy'; grammar: string; files: Record<string, string> } {
  const inspected = inspectCompile(bp, opts);
  if (inspected.renderer === 'grammar') {
    const { files, design } = generateGrammarReactFiles(bp, opts);
    return { renderer: 'grammar', grammar: design.grammar, files };
  }
  return {
    renderer: 'legacy',
    grammar: inspected.design.grammar,
    files: { ...generateReactProjectFiles(bp) },
  };
}

/**
 * Copy any relative local image files (e.g. `./assets/hero.jpg`) referenced in `bp` from
 * `sourceBaseDir` into `htmlOutDir/<rel>` and (when provided) `reactOutDir/public/<rel>`,
 * keeping exported HTML previews and Vite React builds 100% self-contained offline.
 */
export function syncLocalAssets(
  bp: DesignBlueprint,
  sourceBaseDir: string,
  htmlOutDir?: string | null,
  reactOutDir?: string | null,
): string[] {
  const relUrls = new Set<string>();
  for (const sec of bp.composition.sections) {
    if (sec.imageUrl) relUrls.add(sec.imageUrl.trim());
    for (const it of sec.items ?? []) {
      if (it.imageUrl) relUrls.add(it.imageUrl.trim());
    }
  }
  const copied: string[] = [];
  for (const raw of relUrls) {
    if (!raw || /^(?:https?:|data:|blob:|\/)/i.test(raw)) continue;
    const rel = raw.replace(/^\.\//, '').replace(/^\/+/, '');
    if (!rel || rel.includes('..')) continue;
    const src = path.resolve(sourceBaseDir, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;

    if (htmlOutDir) {
      const dstHtml = path.resolve(htmlOutDir, rel);
      if (dstHtml !== src) {
        fs.mkdirSync(path.dirname(dstHtml), { recursive: true });
        fs.copyFileSync(src, dstHtml);
        copied.push(dstHtml);
      }
    }
    if (reactOutDir) {
      const dstReact = path.resolve(reactOutDir, 'public', rel);
      if (dstReact !== src) {
        fs.mkdirSync(path.dirname(dstReact), { recursive: true });
        fs.copyFileSync(src, dstReact);
        copied.push(dstReact);
      }
    }
  }
  return copied;
}

/**
 * Write a React project for a blueprint. Grammars #2–#5 (`dev_bento_spec`, `brutalist_poster`,
 * `commerce_lookbook`, `editorial_magazine`) go through the grammar-aware exporter, which shares
 * the page model and stylesheet with the HTML renderer (`react-grammar.ts`). The Swiss
 * monograph uses the upgraded production Swiss component above.
 */
export function writeReactProject(bp: DesignBlueprint, reactOutDir: string, opts: CompileOptions = {}): string[] {
  if (inspectCompile(bp, opts).renderer === 'grammar') {
    return writeGrammarReactProject(bp, reactOutDir, opts).written;
  }
  const files = generateReactProjectFiles(bp);
  const written: string[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(reactOutDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf-8');
    written.push(abs);
  }
  return written;
}
