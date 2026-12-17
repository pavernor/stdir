/**
 * Compositional Design Grammars — PAGE MODEL (single source of truth for every renderer).
 *
 * The research renderer (`design-grammars.ts` → HTML string) and the production exporter
 * (`react-grammar.ts` → Vite + React + Tailwind) MUST produce the same page. They do it by
 * construction: this module owns (1) the compile context and token derivation, (2) every content
 * decision (which copy, which items, truncation, spans, indices, hero variant) and (3) the inline
 * style strings (colours, sizes) that both renderers attach to the same class names. Renderers
 * only decide markup. Parity is enforced by `react-grammar.test.ts` (same DOM text, ids and
 * inline styles) and by the byte-identity check of the HTML output after each refactor.
 *
 * No fabricated copy: every string here is blueprint text, a page anchor, or a grammar label.
 */
import type { BlueprintSection, BlueprintSectionItem, CompileTokens, DesignBlueprint } from './blueprint-compiler.js';
import {
  cleanCopy,
  clamp,
  contrastRatio,
  formatNavLabel,
  inferBrandName,
  relLuminance,
  resolveCompileTokens,
  resolveFont,
  resolveSurfaceColors,
  rgba,
  safeHex,
  type ResolvedFont,
} from './blueprint-compiler.js';
import type { GrammarDesign } from './design-grammar.js';
import type { Surf, SurfStyles } from './page-model-types.js';

// ---------------------------------------------------------------------------
// Context (tokens + grammar decision) — exported so renderers never re-derive anything
// ---------------------------------------------------------------------------

export interface NavItem {
  id: string;
  label: string;
}

export interface G {
  bp: DesignBlueprint;
  design: GrammarDesign;
  t: CompileTokens;
  ground: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  dispFont: ResolvedFont;
  bodyFont: ResolvedFont;
  monoFont: ResolvedFont | null;
  googleSpecs: string[];
  brand: string;
  shortBrand: string;
  nav: NavItem[];
  /** Fixed header height (px) at desktop; mirrored as --hdr-h in CSS. */
  headerHeight: number;
  isDark: boolean;
  warm: boolean;
  grammar: GrammarDesign['grammar'];
  color: GrammarDesign['colorPersonality'];
  heroVariants: 'strategy' | 'content';
}

export const HEADER_HEIGHT: Record<GrammarDesign['headerStyle'], number> = {
  minimal_bar: 68,
  floating_pill: 76,
  centered_masthead: 136,
  bordered_grid: 72,
};

export const CONTAINER_WIDTH: Record<GrammarDesign['grammar'], number> = {
  swiss_monograph: 1320,
  dev_bento_spec: 1240,
  brutalist_poster: 1280,
  commerce_lookbook: 1200,
  editorial_magazine: 1180,
};

export function buildContext(bp: DesignBlueprint, design: GrammarDesign, heroVariants: 'strategy' | 'content' = 'content'): G {
  // The grammar's resolved tokens replace the model's generic ones BEFORE any token is derived,
  // so surfaces, contrast and the font request all agree on what is actually rendered.
  const bp2: DesignBlueprint = {
    ...bp,
    theme: {
      ...bp.theme,
      colors: { ...bp.theme.colors, accent: safeHex(design.accent, bp.theme.colors.accent) },
      typography: { ...bp.theme.typography, displayFamily: design.displayFamily || bp.theme.typography.displayFamily },
    },
  };
  const t = resolveCompileTokens(bp2);
  const monoFont = design.grammar === 'dev_bento_spec' ? resolveFont('Geist Mono', 'display') : null;
  const googleSpecs = Array.from(new Set([t.dispFont.googleSpec, t.bodyFont.googleSpec, monoFont?.googleSpec].filter(Boolean))) as string[];
  const nav: NavItem[] = [];
  for (const s of bp.composition.sections.slice(1)) {
    const label = formatNavLabel(String(s.headline ?? ''));
    if (label) nav.push({ id: s.id, label });
    if (nav.length >= 4) break;
  }
  const ground = safeHex(bp2.theme.colors.ground, '#ffffff');
  return {
    bp: bp2,
    design,
    t,
    ground,
    surface: safeHex(bp2.theme.colors.surface, '#f3f4f6'),
    ink: safeHex(bp2.theme.colors.ink, '#111111'),
    muted: safeHex(bp2.theme.colors.muted, '#6b7280'),
    accent: t.accent,
    dispFont: t.dispFont,
    bodyFont: t.bodyFont,
    monoFont,
    googleSpecs,
    brand: inferBrandName(bp2),
    shortBrand: design.shortBrand || inferBrandName(bp2),
    nav,
    headerHeight: HEADER_HEIGHT[design.headerStyle],
    isDark: relLuminance(ground) < 0.4,
    warm: labB(ground) >= 5,
    grammar: design.grammar,
    color: design.colorPersonality,
    heroVariants,
  };
}

export function labB(hex: string): number {
  const [r, g, b] = ['r', 'g', 'b'].map((_, i) => parseInt(hex.replace('#', '').slice(i * 2, i * 2 + 2), 16) / 255) as [number, number, number];
  const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [R, G, B] = [lin(r), lin(g), lin(b)] as [number, number, number];
  const y = f(R * 0.2126729 + G * 0.7151522 + B * 0.072175);
  const z = f((R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883);
  // CIE L*a*b* b* (yellow-blue axis). This must not include a* = 500(f_x - f_y): the previous
  // expression returned a* + b*, which classified a saturated magenta (#FF00FF: a* = +98,
  // b* = -61) as a warm ground because its red-green axis outweighed its cold blue one.
  return 200 * (y - z);
}

/** Most legible text colour on `bg` among the palette's own colours (never a foreign hue). */
export function onColor(bg: string, g: G): string {
  const candidates = [g.ink, g.ground, '#ffffff', '#111111'];
  let best = candidates[0]!;
  let bestC = -1;
  for (const c of candidates) {
    const cr = contrastRatio(bg, c);
    if (cr > bestC) {
      bestC = cr;
      best = c;
    }
  }
  return best;
}

export const monoStack = (g: G): string => g.monoFont?.cssStack ?? g.bodyFont.cssStack;

export function hashStr(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Truncate cleanly on a word boundary (never mid-word like "applica"). */
export function truncateWords(text: string, max: number): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const slice = s.slice(0, max);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = (lastSpace >= Math.floor(max * 0.55) ? slice.slice(0, lastSpace) : slice).replace(/[\s,;:\-–—]+$/, '');
  return `${cut}…`;
}

export function firstShowcase(bp: DesignBlueprint): BlueprintSection | undefined {
  return bp.composition.sections.find(
    (s) => s.role !== 'hero' && Array.isArray(s.items) && s.items.length >= 2 && s.items.some((it) => cleanCopy(it.title)),
  );
}

/**
 * Fluid H1 size that can never split a word: the cap and the mobile floor are both bounded by
 * the longest word's rendered width in the column (`emWidth` ≈ average glyph advance in em,
 * `colShare` ≈ column width as a share of the 1440px viewport; mobile content width is 350px).
 */
export function fluidHl(hl: string, hlPx: number, scale = 1, colShare = 0.8, emWidth = 0.6): { css: string; px: number } {
  const base = hl.length > 28 ? Math.min(hlPx, 86) : hl.length > 18 ? Math.min(hlPx, 108) : Math.min(hlPx, 124);
  const longest = Math.max(1, ...hl.split(/\s+/).map((w) => w.length));
  const fitDesktop = Math.floor((1440 * colShare) / (emWidth * longest));
  const fitMobile = Math.floor(350 / (emWidth * longest));
  const px = Math.round(clamp(Math.min(base * scale, fitDesktop), 30, 184));
  const minPx = Math.round(clamp(Math.min(px * 0.44, fitMobile), 22, 52));
  return { css: `clamp(${minPx}px, ${(px / 14.4).toFixed(2)}vw, ${px}px)`, px };
}

export function secFluid(hlPx: number): string {
  return `clamp(${Math.round(clamp(hlPx * 0.56, 24, 36))}px, ${(hlPx / 14.4).toFixed(2)}vw, ${Math.round(hlPx)}px)`;
}

// ---------------------------------------------------------------------------
// Page Model types — everything both renderers need, nothing they should re-derive
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Surface logic (the types themselves live in page-model-types.ts)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Colour maths for WCAG AA: the legacy resolver only guarantees muted text ≥ 3.5:1, which
// fails AA (4.5:1) for body copy on dark grounds. Grammar pages hold 4.5:1.
// ---------------------------------------------------------------------------

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseColor(css: string): Rgba {
  const t = String(css ?? '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(t);
  if (hex) {
    let h = hex[1]!;
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  const fn = /rgba?\(([^)]+)\)/i.exec(t);
  if (fn) {
    const p = fn[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0] ?? 0, g: p[1] ?? 0, b: p[2] ?? 0, a: p.length > 3 ? (p[3] ?? 1) : 1 };
  }
  return { r: 0, g: 0, b: 0, a: 0 };
}

export function relativeLuminance(c: Rgba): number {
  const f = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

export function contrastRatioRgba(a: Rgba, b: Rgba): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** Composite a semi-transparent foreground over an opaque background. */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

export const AA_NORMAL_TEXT = 4.5;

/** `rgb(r, g, b)` for a foreground at `alpha` over an opaque background. */
export function tintCss(fg: Rgba, alpha: number, bg: Rgba): string {
  const c = composite({ ...fg, a: alpha }, bg);
  return `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
}

/**
 * The blueprint's muted colour when it already meets AA on this surface AND on every other
 * background the grammar layer puts muted text on (tinted cards, the page surface), else the
 * page's own foreground mixed into the background at the lightest alpha that does. Never a
 * foreign hue. A colour is only accepted if it clears AA on all of them.
 */
export function aaMutedColor(mutedCss: string, bgCss: string, fgCss: string, alsoOn: readonly string[] = []): string {
  const fg = parseColor(fgCss);
  for (const alpha of [0, 0.6, 0.68, 0.74, 0.8, 0.86, 0.92]) {
    const cand = alpha === 0 ? parseColor(mutedCss) : { r: fg.r, g: fg.g, b: fg.b, a: alpha };
    const css = alpha === 0 ? mutedCss : `rgba(${fg.r}, ${fg.g}, ${fg.b}, ${alpha})`;
    if (meetsContrast(cand, bgCss, AA_NORMAL_TEXT, alsoOn)) return css;
  }
  return fgCss;
}

/**
 * `color` itself when it already clears `min` on the background (and every background in
 * `alsoOn`), else `color` blended toward the page's foreground in 10% steps until it does — same
 * hue family, never a foreign colour. Used for accent-coloured text, since no single accent can
 * be AA for small text on both a white and a near-black ground.
 */
export function aaColor(colorCss: string, bgCss: string, fgCss: string, min: number, alsoOn: readonly string[] = []): string {
  if (meetsContrast(parseColor(colorCss), bgCss, min, alsoOn)) return colorCss;
  const c = parseColor(colorCss);
  const fg = parseColor(fgCss);
  for (const t of [0.12, 0.22, 0.32, 0.42, 0.52, 0.62, 0.72, 0.82]) {
    const cand: Rgba = { r: c.r + (fg.r - c.r) * t, g: c.g + (fg.g - c.g) * t, b: c.b + (fg.b - c.b) * t, a: 1 };
    if (meetsContrast(cand, bgCss, min, alsoOn)) return `rgb(${Math.round(cand.r)}, ${Math.round(cand.g)}, ${Math.round(cand.b)})`;
  }
  return fgCss;
}

function meetsContrast(c: Rgba, bgCss: string, min: number, alsoOn: readonly string[]): boolean {
  const bgs = [bgCss, ...alsoOn].map(parseColor);
  return bgs.every((b) => contrastRatioRgba(composite(c, b), b) + 1e-6 >= min);
}

/** Backgrounds muted text also sits on inside a section: the 4–6% foreground-tinted cards. */
function cardTints(bgCss: string, fgCss: string): string[] {
  const bg = parseColor(bgCss);
  const fg = parseColor(fgCss);
  return [tintCss(fg, 0.06, bg), tintCss(fg, 0.04, bg)];
}

export function surfOf(g: G, s: string): Surf {
  const r = resolveSurfaceColors(g.bp, s);
  // Grammars use visible 1px rules instead of the legacy 14%-alpha hairline in some families.
  return {
    bg: r.bg,
    fg: r.fg,
    muted: aaMutedColor(r.muted, r.bg, r.fg, [...cardTints(r.bg, r.fg), safeHex(g.bp.theme.colors.surface, '#f3f4f6')]),
    border: rgba(r.fg, g.grammar === 'brutalist_poster' ? 0.9 : 0.16),
    cardBg: r.cardBg,
  };
}

export function surfStyles(s: Surf): SurfStyles {
  return {
    bg: s.bg,
    fg: s.fg,
    muted: s.muted,
    borderColor: s.border,
    box: `background:${s.bg};color:${s.fg};`,
    mutedStyle: `color:${s.muted};`,
    fgStyle: `color:${s.fg};`,
    borderColorStyle: `border-color:${s.border};`,
    boxBottom: `background:${s.bg};color:${s.fg};border-bottom:1px solid ${s.border};`,
    boxHeavy: `background:${s.bg};color:${s.fg};border-top:3px solid ${s.fg};border-bottom:3px solid ${s.fg};`,
    boxDouble: `background:${s.bg};color:${s.fg};border-bottom:3px double ${s.border};`,
    card: `background:${s.cardBg};border:1px solid ${s.border};`,
    borderBox: `border:1px solid ${s.border};`,
    borderBottom: `border-bottom:1px solid ${s.border};`,
    borderTop: `border-top:1px solid ${s.border};`,
    borderLeft: `border-left:1px solid ${s.border};`,
  };
}

export const idx = (i: number): string => String(i + 1).padStart(2, '0');

export const CURRENCY_RE = /(?:[$€£¥]|Rp\.?|IDR)\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$€£¥]|IDR)/i;
const JUNK_META_RE = /^\d{1,2}\s*[·.]\s*\S+|^\d{4}\s*[·.]\s*\S+$/;

/** Item meta unless it is the dataset's index boilerplate ("01 · Portfolio", "2024 · Spatial"). */
export function itemMeta(it: BlueprintSectionItem): string {
  const m = cleanCopy(it.meta);
  return m && !JUNK_META_RE.test(m) ? m : '';
}

export type * from './page-model-types.js';
