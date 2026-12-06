/**
 * Deterministic DesignBlueprint (`design-intent/1.0`) → Production-Ready Responsive HTML + ST-DIR v2 Compiler.
 *
 * Strictly honors the blueprint's design tokens (palette, typographic scale/tracking/weights/families,
 * hero strategy, asymmetric vs uniform-row composition, spacing cadence, and scroll choreography)
 * while enforcing a real web-craft quality floor:
 *   - Hero focal content strictly above the fold (`top < 45% vh`, capped at `min(100svh, 900px)`)
 *   - Zero internal metadata leaks (never falls back to `artDirection` hex/diagnostics in page copy)
 *   - Zero placeholder card suffixes (`— Study 1/2/3`, `Feature 1`)
 *   - Full responsive CSS down to 390px mobile (`clamp()` fluid type, `min-width: 0`, `@media` stacks)
 *   - Real webfont resolution mapped to crisp local + Google Fonts typefaces
 */

import {
  DESIGN_GRAMMARS,
  HEADER_DEFAULT,
  colorContext,
  resolveColorPersonality,
  resolveDesignGrammar,
  resolveGrammarDesign,
  type DesignGrammar,
  type GrammarDesign,
} from './design-grammar.js';
import { compileWithGrammar } from './design-grammars.js';

export interface BlueprintSectionItem {
  title: string;
  meta?: string;
  description?: string;
  imageUrl?: string;
  imageAlt?: string;
}

export interface BlueprintSection {
  id: string;
  role: string;
  layout: string;
  heightScreens: number;
  surface: string;
  headlinePx: number;
  headline: string;
  subcopy?: string;
  ctaLabel?: string;
  items?: BlueprintSectionItem[];
  imageUrl?: string;
  imageAlt?: string;
  hasMedia: boolean;
  mediaStyle: string;
  cardCount: number;
  equalRowGrid: boolean;
  motion: string;
}

export interface DesignBlueprint {
  version: 'design-intent/1.0';
  brandName?: string;
  archetype: string;
  artDirection: string;
  theme: {
    surfaceMode: string;
    colors: {
      ground: string;
      surface: string;
      ink: string;
      muted: string;
      accent: string;
    };
    typography: {
      displayFamily: string;
      bodyFamily: string;
      scalePx: number[];
      scaleRatio: number;
      displayWeight: number;
      bodyWeight: number;
      displayTrackingEm: number;
    };
  };
  composition: {
    scrollDepthScreens: number;
    heroStrategy: string;
    aboveFoldMediaRatio: number;
    antiUniformGrid: boolean;
    sectionGapPx: number;
    sections: BlueprintSection[];
  };
  kinetics: {
    paradigm: string;
    motionDensity: string;
    hasMidpagePin: boolean;
    parallaxLayers: number;
  };
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  blueprint?: DesignBlueprint;
}

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const META_LEAK_RE =
  /#[0-9a-fA-F]{6}\s*\/\s*#[0-9a-fA-F]{6}|\b\d+(?:\.\d+)?x\s+display\s+contrast\b|\bscroll\s+choreography\b|\bdesign-intent\/1\.0\b|\bin\s+(?:dark|light|high[_\s]contrast)\s+palette\b|\banchoring\s+.+\s+at\s+\d/i;

export function escHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function safeHex(v: unknown, fallback: string): string {
  if (typeof v === 'string' && HEX_RE.test(v.trim())) return v.trim().toLowerCase();
  return fallback;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

/** Detect leaked internal artDirection metadata (hex pairs, "7.2x display contrast", "scroll choreography"). */
export function isMetaCopyLeak(text: string): boolean {
  return META_LEAK_RE.test(String(text ?? '').trim());
}

/** Extract JSON object even if a base model wraps it in markdown fences. */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fenced) return JSON.parse(fenced[1]!.trim());
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('No valid JSON object found');
  }
}

export function validateBlueprint(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['root must be an object'], warnings };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 'design-intent/1.0') {
    errors.push(`version must be "design-intent/1.0" (got ${String(obj.version)})`);
  }
  if (typeof obj.archetype !== 'string' || !obj.archetype.trim()) errors.push('missing archetype');
  if (typeof obj.artDirection !== 'string' || !obj.artDirection.trim()) errors.push('missing artDirection');

  const theme = obj.theme as Record<string, unknown> | undefined;
  const colors = theme?.colors as Record<string, unknown> | undefined;
  const typo = theme?.typography as Record<string, unknown> | undefined;
  if (!colors || !HEX_RE.test(String(colors.ground ?? '')) || !HEX_RE.test(String(colors.ink ?? ''))) {
    errors.push('theme.colors.ground and theme.colors.ink must be valid hex colors');
  }
  if (!typo || typeof typo.displayFamily !== 'string' || !Array.isArray(typo.scalePx) || typo.scalePx.length < 2) {
    errors.push('theme.typography requires displayFamily and scalePx[] (>=2 items)');
  }

  const comp = obj.composition as Record<string, unknown> | undefined;
  const sections = comp?.sections as Array<Record<string, unknown>> | undefined;
  if (!comp || !Array.isArray(sections) || sections.length < 2) {
    errors.push('composition.sections must contain >= 2 sections');
  } else {
    const leakedHeads = sections.filter((s) => isMetaCopyLeak(String(s?.headline ?? '')));
    if (leakedHeads.length > 0) {
      errors.push(`section headline contains leaked internal artDirection metadata (${leakedHeads.length} section(s))`);
    }
    const nonEmptySubs = sections.filter((s) => String(s?.subcopy ?? '').trim().length > 0 && !isMetaCopyLeak(String(s?.subcopy ?? '')));
    if (nonEmptySubs.length === 0) {
      warnings.push('all section subcopy fields are empty; page will render clean typographic headings without body paragraphs');
    }
  }

  const kin = obj.kinetics as Record<string, unknown> | undefined;
  if (!kin || typeof kin.paradigm !== 'string' || !kin.paradigm.trim()) {
    errors.push('missing kinetics.paradigm');
  }

  if (errors.length > 0) return { ok: false, errors, warnings };
  return { ok: true, errors: [], warnings, blueprint: obj as unknown as DesignBlueprint };
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [
    Number.parseInt(full.slice(0, 2), 16) || 0,
    Number.parseInt(full.slice(2, 4), 16) || 0,
    Number.parseInt(full.slice(4, 6), 16) || 0,
  ];
}

export function relLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relLuminance(hexA);
  const l2 = relLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function resolveSurfaceColors(
  bp: DesignBlueprint,
  surf: string,
): { bg: string; fg: string; muted: string; border: string; cardBg: string } {
  const c = bp.theme.colors;
  const ground = safeHex(c.ground, '#ffffff');
  const surface = safeHex(c.surface, '#f3f4f6');
  const ink = safeHex(c.ink, '#111111');
  const muted = safeHex(c.muted, '#6b7280');
  const accent = safeHex(c.accent, '#2563eb');

  let bg = ground;
  let fg = ink;
  let mut = muted;

  if (surf === 'inverted') {
    bg = ink;
    fg = ground;
    mut = contrastRatio(bg, surface) >= 3.2 ? surface : rgba(ground, 0.72);
  } else if (surf === 'accent') {
    bg = accent;
    fg = contrastRatio(accent, ground) >= contrastRatio(accent, ink) ? ground : ink;
    mut = rgba(fg, 0.78);
  } else if (surf === 'surface') {
    bg = surface;
    fg = ink;
    mut = contrastRatio(surface, muted) >= 3.5 ? muted : rgba(ink, 0.68);
  } else {
    mut = contrastRatio(ground, muted) >= 3.5 ? muted : rgba(ink, 0.68);
  }

  // Ensure primary foreground always meets readable contrast (>= 4.5:1)
  if (contrastRatio(bg, fg) < 4.5) {
    fg = relLuminance(bg) > 0.4 ? '#111111' : '#f5f5f5';
  }
  const isDarkBg = relLuminance(bg) < 0.35;
  const border = isDarkBg ? rgba(fg, 0.14) : rgba(fg, 0.14);
  const cardBg = isDarkBg ? rgba(fg, 0.04) : rgba(fg, 0.025);
  return { bg, fg, muted: mut, border, cardBg };
}

export interface ResolvedFont {
  requested: string;
  primaryInstalled: string;
  cssStack: string;
  googleSpec: string | null;
  wasAliased: boolean;
  isGenericSystem: boolean;
}

const SYSTEM_GENERIC_FONTS = new Set([
  'roboto', 'arial', 'helvetica', 'helvetica neue', 'open sans', 'lato',
  'montserrat', 'poppins', 'nunito', 'inter', 'sans-serif', 'serif',
  'monospace', 'system-ui', 'times new roman', 'georgia', 'source sans pro',
]);

const ALLOWLIST_FONT_SPECS: Record<string, { installed: string; fallback: string; google: string }> = {
  gloock: { installed: 'Gloock', fallback: `'Crimson Pro', Georgia, serif`, google: 'Gloock' },
  'crimson pro': { installed: 'Crimson Pro', fallback: `'Gloock', Georgia, serif`, google: 'Crimson+Pro:wght@400;500;600' },
  'young serif': { installed: 'Young Serif', fallback: `'Gloock', Georgia, serif`, google: 'Young+Serif' },
  'noto serif display': {
    installed: 'Noto Serif Display',
    fallback: `'Crimson Pro', Georgia, serif`,
    google: 'Noto+Serif+Display:wght@400;500;600',
  },
  'big shoulders': {
    installed: 'Big Shoulders',
    fallback: `'Big Shoulders Display', 'Work Sans', sans-serif`,
    google: 'Big+Shoulders:wght@500;600;700',
  },
  'big shoulders display': {
    installed: 'Big Shoulders Display',
    fallback: `'Big Shoulders', 'Work Sans', sans-serif`,
    google: 'Big+Shoulders+Display:wght@500;600;700',
  },
  'work sans': { installed: 'Work Sans', fallback: `'Liberation Sans', sans-serif`, google: 'Work+Sans:wght@400;500;600;700' },
  'space grotesk': {
    installed: 'Space Grotesk',
    fallback: `'Work Sans', sans-serif`,
    google: 'Space+Grotesk:wght@400;500;600;700',
  },
  syne: { installed: 'Syne', fallback: `'Work Sans', sans-serif`, google: 'Syne:wght@500;600;700' },
  'geist mono': {
    installed: 'Geist Mono',
    fallback: `'DM Mono', 'JetBrains Mono', ui-monospace, monospace`,
    google: 'Geist+Mono:wght@400;500',
  },
  'dm mono': {
    installed: 'DM Mono',
    fallback: `'Geist Mono', 'JetBrains Mono', ui-monospace, monospace`,
    google: 'DM+Mono:wght@400;500',
  },
  'jetbrains mono': {
    installed: 'JetBrains Mono',
    fallback: `'Geist Mono', 'DM Mono', ui-monospace, monospace`,
    google: 'JetBrains+Mono:wght@400;500',
  },
};

/**
 * Resolve any blueprint font name to a real high-craft typeface stack.
 * Every allowlisted open-source font resolves to its exact real Google Font + local family.
 * Generic system baselines stay untouched for unbiased evaluation; non-allowlisted / hallucinated
 * names keep `requested` intact (so runtime QA detects missing fonts) while providing safe fallbacks.
 */
export function resolveFont(familyRaw: string, role: 'display' | 'body'): ResolvedFont {
  const req = (familyRaw || '').split(',')[0]!.trim().replace(/^['"]|['"]$/g, '') || 'Work Sans';
  const low = req.toLowerCase();

  // 1) Exact match against allowlisted open-source editorial fonts (zero aliasing!)
  const exact = ALLOWLIST_FONT_SPECS[low];
  if (exact) {
    return {
      requested: req,
      primaryInstalled: exact.installed,
      cssStack: `'${escHtml(exact.installed)}', ${exact.fallback}`,
      googleSpec: exact.google,
      wasAliased: false,
      isGenericSystem: false,
    };
  }

  // 2) Preserve generic/system template fonts faithfully (critical for unbiased Base vs DPO evaluation!)
  if (SYSTEM_GENERIC_FONTS.has(low)) {
    return {
      requested: req,
      primaryInstalled: req,
      cssStack: `'${escHtml(req)}', 'Liberation Sans', sans-serif`,
      googleSpec: null,
      wasAliased: false,
      isGenericSystem: true,
    };
  }

  // 3) Fallback alias for non-allowlisted / hallucinated font names (flagged by wasAliased=true & QA real_fonts_loaded)
  if (/mono|code|console|terminal|jetbrains|dm mono|geist mono|space mono|ibm plex mono/.test(low)) {
    const installed = role === 'display' ? 'Geist Mono' : 'DM Mono';
    const google = role === 'display' ? 'Geist+Mono:wght@400;500' : 'DM+Mono:wght@400;500';
    return {
      requested: req,
      primaryInstalled: installed,
      cssStack: `'${escHtml(req)}', '${installed}', 'DM Mono', 'JetBrains Mono', ui-monospace, monospace`,
      googleSpec: google,
      wasAliased: true,
      isGenericSystem: false,
    };
  }

  if (/condensed|narrow|compressed|big shoulders|founders|druk|anton|bebas|oswald/.test(low)) {
    return {
      requested: req,
      primaryInstalled: 'Big Shoulders',
      cssStack: `'${escHtml(req)}', 'Big Shoulders', 'Work Sans', sans-serif`,
      googleSpec: 'Big+Shoulders:wght@500;600;700',
      wasAliased: true,
      isGenericSystem: false,
    };
  }

  if (/serif|gloock|crimson|playfair|editorial|garamond|cormorant|merriweather|canela|portrait|instrument|didot|bodoni|reckless|newsreader|young serif/.test(low)) {
    const installed = role === 'display' ? 'Gloock' : 'Crimson Pro';
    const google = role === 'display' ? 'Gloock' : 'Crimson+Pro:wght@400;500;600';
    return {
      requested: req,
      primaryInstalled: installed,
      cssStack: `'${escHtml(req)}', '${installed}', 'Crimson Pro', 'Noto Serif Display', Georgia, serif`,
      googleSpec: google,
      wasAliased: true,
      isGenericSystem: false,
    };
  }

  return {
    requested: req,
    primaryInstalled: 'Work Sans',
    cssStack: `'${escHtml(req)}', 'Work Sans', 'Adwaita Sans', 'Liberation Sans', sans-serif`,
    googleSpec: 'Work+Sans:wght@400;500;600;700',
    wasAliased: true,
    isGenericSystem: false,
  };
}

type ArchetypeSkin = 'editorial' | 'technical' | 'expressive';

export function resolveArchetypeSkin(bp: DesignBlueprint): ArchetypeSkin {
  const arch = String(bp.archetype ?? '').toLowerCase();
  const disp = String(bp.theme?.typography?.displayFamily ?? '').toLowerCase();
  if (
    /mono|code|geist|jetbrains|dm mono/.test(disp) ||
    /technical|developer|devtools|minimalist_saas|fintech|system|protocol/.test(arch)
  ) {
    return 'technical';
  }
  if (
    /gloock|crimson|young serif|noto serif|serif|garamond|playfair/.test(disp) ||
    /editorial|luxury|architect|museum|monograph|gallery|archive|fashion|hospitality/.test(arch)
  ) {
    return 'editorial';
  }
  return 'expressive';
}

const NAV_DANGLING_RE = /^(?:&|and|or|of|in|on|at|the|a|an|for|to|by|with|from|that|which|as)$/i;

export function formatNavLabel(headline: string): string {
  const words = cleanCopy(headline).split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  let take = Math.min(3, words.length);
  if (take === 3 && words.slice(0, 2).join(' ').length >= 12 && !NAV_DANGLING_RE.test(words[1]!)) {
    take = 2;
  }
  while (take > 1 && NAV_DANGLING_RE.test(words[take - 1]!)) {
    take -= 1;
  }
  return words.slice(0, take).join(' ');
}

/**
 * Multi-idiom architectural / technical / graphic vector compositions (pure inline SVG, offline-safe).
 * Varies distinctly across archetype skin (`editorial` | `technical` | `expressive`), section seed,
 * and media style — breaking the single-template look while deriving every tone strictly from
 * the blueprint's palette.
 */
export function renderArtworkSvg(
  bp: DesignBlueprint,
  seed: number,
  style: string,
  surfaceBg?: string,
  skin: ArchetypeSkin = 'editorial',
): string {
  const c = bp.theme.colors;
  const g = safeHex(surfaceBg || c.ground, '#111111');
  const s = safeHex(c.surface, '#1e1e1e');
  const ink = safeHex(c.ink, '#f5f5f5');
  const acc = safeHex(c.accent, '#c84b31');
  const uid = `art_${seed}_${skin}_${style.replace(/[^a-z0-9]/gi, '')}`;
  const lineCol = ink;
  const variant = seed % 3;

  // Full-bleed hero backdrops tailored distinctly by archetype skin
  if (style === 'canvas_3d' || style === 'full_bleed') {
    if (skin === 'editorial') {
      // Quiet tectonic shadow-aperture & stone horizon study (no diagonal SaaS stripe)
      return `
        <svg class="art-svg" viewBox="0 0 1440 820" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <linearGradient id="${uid}_bg" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="${g}"/>
              <stop offset="52%" stop-color="${s}"/>
              <stop offset="100%" stop-color="${g}"/>
            </linearGradient>
            <linearGradient id="${uid}_slit" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="${acc}" stop-opacity="0.28"/>
              <stop offset="65%" stop-color="${s}" stop-opacity="0.06"/>
              <stop offset="100%" stop-color="${g}" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <rect width="1440" height="820" fill="url(#${uid}_bg)"/>
          <rect x="860" y="0" width="380" height="820" fill="${s}" fill-opacity="0.55"/>
          <rect x="920" y="96" width="260" height="520" fill="url(#${uid}_slit)" stroke="${lineCol}" stroke-opacity="0.16" stroke-width="1"/>
          <rect x="970" y="156" width="160" height="340" fill="none" stroke="${acc}" stroke-opacity="0.38" stroke-width="1"/>
          <line x1="0" y1="616" x2="1440" y2="616" stroke="${lineCol}" stroke-opacity="0.14" stroke-width="1"/>
          <line x1="860" y1="0" x2="860" y2="820" stroke="${lineCol}" stroke-opacity="0.12" stroke-width="1"/>
          <line x1="1240" y1="0" x2="1240" y2="820" stroke="${lineCol}" stroke-opacity="0.08" stroke-width="1"/>
        </svg>`;
    }

    if (skin === 'technical') {
      // Precision coordinate lattice & concentric telemetry aperture
      const gridLines = Array.from({ length: 11 }, (_, i) => {
        const x = 120 * (i + 1);
        return `<line x1="${x}" y1="0" x2="${x}" y2="820" stroke="${lineCol}" stroke-opacity="0.06" stroke-width="1"/>`;
      }).join('');
      const hLines = Array.from({ length: 6 }, (_, i) => {
        const y = 120 * (i + 1);
        return `<line x1="0" y1="${y}" x2="1440" y2="${y}" stroke="${lineCol}" stroke-opacity="0.06" stroke-width="1"/>`;
      }).join('');
      return `
        <svg class="art-svg" viewBox="0 0 1440 820" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <radialGradient id="${uid}_rad" cx="76%" cy="46%" r="48%">
              <stop offset="0%" stop-color="${acc}" stop-opacity="0.24"/>
              <stop offset="55%" stop-color="${s}" stop-opacity="0.12"/>
              <stop offset="100%" stop-color="${g}" stop-opacity="0"/>
            </radialGradient>
          </defs>
          <rect width="1440" height="820" fill="${g}"/>
          ${gridLines}
          ${hLines}
          <rect width="1440" height="820" fill="url(#${uid}_rad)"/>
          <circle cx="1080" cy="390" r="240" fill="none" stroke="${lineCol}" stroke-opacity="0.16" stroke-width="1"/>
          <circle cx="1080" cy="390" r="156" fill="none" stroke="${acc}" stroke-opacity="0.34" stroke-width="1" stroke-dasharray="6 6"/>
          <circle cx="1080" cy="390" r="64" fill="${s}" fill-opacity="0.65" stroke="${lineCol}" stroke-opacity="0.24" stroke-width="1"/>
          <line x1="800" y1="390" x2="1360" y2="390" stroke="${lineCol}" stroke-opacity="0.18" stroke-width="1"/>
          <line x1="1080" y1="110" x2="1080" y2="670" stroke="${lineCol}" stroke-opacity="0.18" stroke-width="1"/>
        </svg>`;
    }

    // Expressive graphic poster stage: layered kinetic forms & duotone focal plane
    const shiftX = 24 + ((seed * 19) % 44);
    return `
      <svg class="art-svg" viewBox="0 0 1440 820" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="${uid}_bg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${s}"/>
            <stop offset="58%" stop-color="${g}"/>
            <stop offset="100%" stop-color="${s}"/>
          </linearGradient>
          <linearGradient id="${uid}_beam" x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stop-color="${acc}" stop-opacity="0.34"/>
            <stop offset="55%" stop-color="${ink}" stop-opacity="0.08"/>
            <stop offset="100%" stop-color="${g}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <rect width="1440" height="820" fill="url(#${uid}_bg)"/>
        <polygon points="${shiftX * 10 + 460},0 ${shiftX * 10 + 960},0 ${shiftX * 10 + 680},820 ${shiftX * 10 + 260},820" fill="url(#${uid}_beam)"/>
        <circle cx="1120" cy="280" r="210" fill="${acc}" fill-opacity="0.14"/>
        <rect x="860" y="160" width="420" height="420" fill="none" stroke="${lineCol}" stroke-opacity="0.18" stroke-width="1"/>
        <line x1="860" y1="580" x2="1280" y2="160" stroke="${lineCol}" stroke-opacity="0.16" stroke-width="1"/>
      </svg>`;
  }

  // Technical interior plate
  if (skin === 'technical' && variant === 1) {
    return `
      <svg class="art-svg" viewBox="0 0 800 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="800" height="540" fill="${g}"/>
        <rect x="48" y="48" width="704" height="444" fill="${s}" fill-opacity="0.45" stroke="${lineCol}" stroke-opacity="0.16"/>
        <line x1="48" y1="160" x2="752" y2="160" stroke="${lineCol}" stroke-opacity="0.12"/>
        <line x1="48" y1="340" x2="752" y2="340" stroke="${lineCol}" stroke-opacity="0.12"/>
        <line x1="280" y1="48" x2="280" y2="492" stroke="${lineCol}" stroke-opacity="0.12"/>
        <line x1="520" y1="48" x2="520" y2="492" stroke="${lineCol}" stroke-opacity="0.12"/>
        <path d="M 96 390 Q 260 150, 420 260 T 704 128" fill="none" stroke="${acc}" stroke-width="2" stroke-opacity="0.72"/>
        <circle cx="420" cy="260" r="7" fill="${acc}"/>
        <circle cx="420" cy="260" r="24" fill="none" stroke="${acc}" stroke-opacity="0.4"/>
      </svg>`;
  }

  if (variant === 0) {
    // Architectural elevation: light aperture & monolithic concrete planes
    return `
      <svg class="art-svg" viewBox="0 0 800 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="${uid}_p" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${s}"/>
            <stop offset="100%" stop-color="${g}"/>
          </linearGradient>
          <linearGradient id="${uid}_l" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="${acc}" stop-opacity="0.42"/>
            <stop offset="100%" stop-color="${g}" stop-opacity="0.04"/>
          </linearGradient>
        </defs>
        <rect width="800" height="540" fill="url(#${uid}_p)"/>
        <rect x="72" y="64" width="290" height="412" fill="${g}" fill-opacity="0.72" stroke="${lineCol}" stroke-opacity="0.18"/>
        <rect x="362" y="120" width="366" height="356" fill="url(#${uid}_l)" stroke="${lineCol}" stroke-opacity="0.14"/>
        <rect x="132" y="128" width="170" height="240" fill="none" stroke="${acc}" stroke-opacity="0.45" stroke-width="1.2"/>
        <line x1="72" y1="410" x2="728" y2="410" stroke="${lineCol}" stroke-opacity="0.22" stroke-width="1"/>
        <line x1="545" y1="120" x2="545" y2="476" stroke="${lineCol}" stroke-opacity="0.14" stroke-width="1"/>
      </svg>`;
  }

  if (variant === 1) {
    // Cantilevered horizon & calibrated daylight shadow study
    return `
      <svg class="art-svg" viewBox="0 0 800 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="${uid}_s" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${g}"/>
            <stop offset="60%" stop-color="${s}"/>
            <stop offset="100%" stop-color="${acc}" stop-opacity="0.26"/>
          </linearGradient>
        </defs>
        <rect width="800" height="540" fill="url(#${uid}_s)"/>
        <polygon points="0,540 340,80 560,80 280,540" fill="${lineCol}" fill-opacity="0.06"/>
        <polygon points="420,540 610,140 800,140 800,540" fill="${acc}" fill-opacity="0.16"/>
        <rect x="56" y="56" width="688" height="428" fill="none" stroke="${lineCol}" stroke-opacity="0.16" stroke-width="1"/>
        <line x1="56" y1="270" x2="744" y2="270" stroke="${lineCol}" stroke-opacity="0.12" stroke-width="1"/>
        <line x1="400" y1="56" x2="400" y2="484" stroke="${lineCol}" stroke-opacity="0.12" stroke-width="1"/>
      </svg>`;
  }

  // Variant 2: Modular golden-section drafting study
  return `
    <svg class="art-svg" viewBox="0 0 800 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="800" height="540" fill="${s}"/>
      <rect x="64" y="64" width="416" height="412" fill="${g}" fill-opacity="0.78" stroke="${lineCol}" stroke-opacity="0.18"/>
      <rect x="480" y="64" width="256" height="254" fill="${acc}" fill-opacity="0.22" stroke="${lineCol}" stroke-opacity="0.18"/>
      <rect x="480" y="318" width="158" height="158" fill="none" stroke="${lineCol}" stroke-opacity="0.24"/>
      <rect x="638" y="318" width="98" height="98" fill="${lineCol}" fill-opacity="0.08"/>
      <line x1="64" y1="476" x2="480" y2="64" stroke="${acc}" stroke-opacity="0.35" stroke-width="1"/>
    </svg>`;
}

export function cleanCopy(text: string | undefined): string {
  const s = String(text ?? '').trim();
  if (!s || isMetaCopyLeak(s)) return '';
  return s;
}

function inferBrandFromContact(bp: DesignBlueprint): string | null {
  const genericTlds = new Set([
    'com', 'net', 'org', 'io', 'co', 'ai', 'dev', 'app', 'de', 'uk', 'jp', 'ch', 'fr', 'id',
  ]);
  for (const sec of bp.composition.sections) {
    const text = `${sec.subcopy ?? ''} ${sec.headline ?? ''}`;
    const m = /\b[\w.+-]+@([a-z0-9-]+)\.([a-z]{2,12})\b/i.exec(text);
    if (m) {
      const domainStem = m[1]!.replace(/[-_]+/g, ' ');
      const tld = m[2]!.toLowerCase();
      const words = genericTlds.has(tld) ? [domainStem] : [domainStem, tld];
      return words.join(' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
    }
  }
  return null;
}

export function inferBrandName(bp: DesignBlueprint): string {
  if (bp.brandName && bp.brandName.trim() && !isMetaCopyLeak(bp.brandName)) {
    return bp.brandName.trim();
  }
  const fromContact = inferBrandFromContact(bp);
  if (fromContact) return fromContact;
  return bp.archetype.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

export function renderVisualSlot(
  bp: DesignBlueprint,
  seed: number,
  style: string,
  surfaceBg: string | undefined,
  skin: ArchetypeSkin,
  imageUrl?: string,
  imageAlt?: string,
): string {
  const src = String(imageUrl ?? '').trim();
  if (src) {
    const alt = escHtml(imageAlt || bp.brandName || 'Architectural visual');
    return `<img class="art-svg art-photo" src="${escHtml(src)}" alt="${alt}" loading="eager" decoding="sync" />`;
  }
  return renderArtworkSvg(bp, seed, style, surfaceBg, skin);
}

export interface CompileTokens {
  ground: string;
  ink: string;
  accent: string;
  isDarkGround: boolean;
  scaleSorted: number[];
  bodyPx: number;
  smallPx: number;
  subPx: number;
  dispPx: number;
  gapPx: number;
  dispTrack: number;
  dispW: number;
  bodyW: number;
  dispFont: ResolvedFont;
  bodyFont: ResolvedFont;
  googleSpecs: string[];
  googleLink: string;
  /** Size chips kept ONLY for deliberately generic/collapsed specs (evaluation neutrality). */
  extraSizeSpans: string;
  brandName: string;
  skin: ArchetypeSkin;
  isGenericBlueprint: boolean;
  ctaRadius: string;
  cardRadius: string;
  navLinks: string;
  topbarBg: string;
  topbarBorder: string;
}

/**
 * Every design token the HTML renderers derive from a blueprint. Shared by the legacy
 * Swiss renderer and the Compositional Design Grammars so both honour the same tokens.
 */
export function resolveCompileTokens(bp: DesignBlueprint): CompileTokens {
  const c = bp.theme.colors;
  const t = bp.theme.typography;
  const comp = bp.composition;
  const ground = safeHex(c.ground, '#ffffff');
  const ink = safeHex(c.ink, '#111111');
  const accent = safeHex(c.accent, '#2563eb');
  const isDarkGround = relLuminance(ground) < 0.4;

  const scaleSorted = [...(t.scalePx ?? [14, 16, 32, 64])]
    .map(Number)
    .filter((x) => Number.isFinite(x) && x > 0)
    .sort((a, b) => a - b);
  const bodyPx = clamp(scaleSorted[Math.min(1, scaleSorted.length - 1)] ?? 16, 15, 20);
  const smallPx = clamp(scaleSorted[0] ?? 13, 12, 15);
  const subPx = clamp(scaleSorted[Math.max(0, scaleSorted.length - 2)] ?? Math.max(26, bodyPx * 1.75), 22, 56);
  const dispPx = clamp(scaleSorted[scaleSorted.length - 1] ?? 72, 34, 136);
  const gapPx = clamp(Number(comp.sectionGapPx ?? 112), 48, 160);
  const dispTrack = clamp(Number(t.displayTrackingEm ?? -0.02), -0.06, 0.04);
  const dispW = clamp(Number(t.displayWeight ?? 500), 300, 800);
  const bodyW = clamp(Number(t.bodyWeight ?? 400), 300, 600);

  const dispFont = resolveFont(t.displayFamily || 'Work Sans', 'display');
  const bodyFont = resolveFont(t.bodyFamily || t.displayFamily || 'Work Sans', 'body');
  const googleSpecs = Array.from(new Set([dispFont.googleSpec, bodyFont.googleSpec].filter(Boolean))) as string[];
  const googleLink =
    googleSpecs.length > 0
      ? [
          `<link rel="preconnect" href="https://fonts.googleapis.com" />`,
          `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />`,
          ...googleSpecs.map(
            (s) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${s}&display=swap" />`,
          ),
        ].join('\n  ')
      : '';

  const brandName = inferBrandName(bp);
  const skin = resolveArchetypeSkin(bp);
  const isGenericBlueprint = !comp.antiUniformGrid || comp.sections.some((s) => s.equalRowGrid);
  const ctaRadius = skin === 'editorial' ? '2px' : skin === 'technical' ? '4px' : '999px';
  const cardRadius = skin === 'editorial' ? '0px' : skin === 'technical' ? '3px' : '6px';

  // Preserve messy size chips ONLY for deliberately generic/collapsed specs (neutrality for evaluation!)
  const extraSizeSpans =
    isGenericBlueprint && scaleSorted.length >= 8
      ? scaleSorted
          .map(
            (sz, i) =>
              `<span class="meta-chip" style="font-size:${sz}px;font-weight:${[300, 400, 500, 600, 700, 800][i % 6]}">Tag ${i + 1}</span>`,
          )
          .join('')
      : '';

  // Navigation derived from real sections (skip hero, limit to 4 crisp anchor links; never leave dangling prepositions!)
  const navLinks = comp.sections
    .filter((s, idx) => idx > 0 && cleanCopy(s.headline))
    .slice(0, 4)
    .map((s) => {
      const label = formatNavLabel(s.headline);
      return label ? `<a href="#${escHtml(s.id)}">${escHtml(label)}</a>` : '';
    })
    .filter(Boolean)
    .join('');

  const topbarBg = isDarkGround ? rgba(ground, 0.84) : rgba(ground, 0.88);
  const topbarBorder = rgba(ink, 0.12);
  return {
    ground, ink, accent, isDarkGround, scaleSorted, bodyPx, smallPx, subPx, dispPx, gapPx, dispTrack, dispW, bodyW,
    dispFont, bodyFont, googleSpecs, googleLink, extraSizeSpans, brandName, skin, isGenericBlueprint, ctaRadius, cardRadius, navLinks, topbarBg, topbarBorder,
  };
}

/**
 * `grammar` (default `'auto'`) picks the Compositional Design Grammar. `'legacy'` forces the
 * original Swiss hairline monograph for every page (the pre-grammar renderer, byte-identical,
 * used to reproduce the `design-lora-03` baselines); an explicit grammar name forces one.
 */
export interface CompileOptions {
  grammar?: DesignGrammar | 'auto' | 'legacy';
  /** Domain of the brief; only used as an inference hint (`.shop`, `.dev` TLDs). */
  domain?: string;
  /**
   * Let the grammar supply a contextual CTA / chromatic accent / non-serif display face when
   * the model's choice is generic or contradicts the grammar. Every override is reported in
   * `data-*-source` attributes on `<body>` and via `inspectCompile()`. Default `true`.
   */
  contextualFallbacks?: boolean;
  /**
   * Intra-grammar hero variants. Default `'strategy'`: the hero variant follows ONLY the
   * blueprint's own `heroStrategy`. `'content'` is an opt-in ablation that also switches the
   * hero on inferred sub-industry / surface (dev: centred stage for AI platforms, reversed
   * light product stage; brutalist: split poster for long H1) — those rules were chosen after
   * inspecting held-out renders, measured neutral-to-negative in aggregate (REPORT §7.5.1),
   * and must never be the default the reward loop is evaluated against.
   */
  heroVariants?: 'strategy' | 'content';
}

export interface CompileInspection {
  html: string;
  design: GrammarDesign;
  /** What actually rendered: `legacy` (Swiss monograph or a generic/collapsed spec) or a `grammar`. */
  renderer: 'legacy' | 'grammar';
}

/** Compile and return the grammar resolution alongside the HTML (for evaluation metadata). */
export function inspectCompile(bp: DesignBlueprint, opts: CompileOptions = {}): CompileInspection {
  if (opts.grammar === 'legacy') {
    const design = resolveGrammarDesign(bp, resolveDesignGrammar(bp, { domain: opts.domain }), { contextualFallbacks: false });
    return {
      html: compileSwissMonograph(bp),
      design: { ...design, grammar: 'swiss_monograph', grammarSource: 'blueprint', headerStyle: 'minimal_bar', headerSource: 'blueprint' },
      renderer: 'legacy',
    };
  }
  // A collapsed/generic spec (uniform rows, no antiUniformGrid) is the `generic_input` baseline:
  // it stays on the plain legacy renderer so that arm keeps measuring what it measured.
  const isGeneric = resolveCompileTokens(bp).isGenericBlueprint;
  const res = resolveDesignGrammar(bp, { domain: opts.domain });
  // An explicit grammar name in the options is a deliberate override (CLI `--grammar`, tests).
  const requested: string | undefined = opts.grammar;
  const forced = requested && requested !== 'auto' && requested !== 'legacy' && (DESIGN_GRAMMARS as readonly string[]).includes(requested)
    ? (requested as DesignGrammar)
    : null;
  const design = resolveGrammarDesign(
    bp,
    forced ? { ...res, grammar: forced, grammarSource: 'override', headerStyle: res.headerStyle === HEADER_DEFAULT[res.grammar] ? HEADER_DEFAULT[forced] : res.headerStyle, colorPersonality: resolveColorPersonality(forced, colorContext(bp)) } : res,
    { contextualFallbacks: opts.contextualFallbacks !== false && !isGeneric },
  );
  if (isGeneric || design.grammar === 'swiss_monograph') return { html: compileSwissMonograph(bp), design, renderer: 'legacy' };
  return { html: compileWithGrammar(bp, design, opts), design, renderer: 'grammar' };
}

export function compileBlueprintToHtml(bp: DesignBlueprint, opts: CompileOptions = {}): string {
  return inspectCompile(bp, opts).html;
}

/**
 * Grammar #1 — `swiss_monograph`: architecture / gallery / portfolio. The original renderer,
 * kept byte-identical. Every other grammar lives in `design-grammars.ts`.
 */
export function compileSwissMonograph(bp: DesignBlueprint): string {
  const {
    ground, ink, accent, isDarkGround, bodyPx, smallPx, subPx, dispPx, gapPx, dispTrack, dispW, bodyW,
    dispFont, bodyFont, googleSpecs, googleLink, extraSizeSpans, brandName, skin, isGenericBlueprint, ctaRadius, cardRadius, navLinks, topbarBg, topbarBorder,
  } = resolveCompileTokens(bp);
  const comp = bp.composition;
  const t = bp.theme.typography;
  const sectionHtml = comp.sections
    .map((sec, idx) => {
      const { bg, fg, muted, border, cardBg } = resolveSurfaceColors(bp, sec.surface);
      const hlPx = clamp(Number(sec.headlinePx ?? (idx === 0 ? dispPx : subPx)), 24, 140);
      const isHero = idx === 0 || sec.role === 'hero';
      const isFooter = sec.role === 'footer' || (idx === comp.sections.length - 1 && comp.sections.length >= 3);
      const motionAttr = sec.motion && sec.motion !== 'static' ? `data-motion="${escHtml(sec.motion)}"` : '';
      const hl = escHtml(cleanCopy(sec.headline) || brandName);
      // NEVER fall back to bp.artDirection (prevents leaking internal hex/contrast metadata!)
      const subClean = cleanCopy(sec.subcopy);
      const sub = escHtml(subClean);
      const ctaText = escHtml(cleanCopy(sec.ctaLabel) || (comp.sections[1] ? cleanCopy(comp.sections[1].headline) || 'View Work' : 'Explore'));
      const nextTarget = comp.sections[1] ? `#${escHtml(comp.sections[1].id)}` : '#main';
      const ctaFg = contrastRatio(accent, bg) >= 4.2 ? bg : relLuminance(accent) > 0.45 ? '#111111' : '#ffffff';

      // Fluid headline sizing so desktop honors blueprint px while long H1s & 390px mobile NEVER overflow or drop below fold
      const hlCleanRaw = cleanCopy(sec.headline) || brandName;
      const maxHeroPx = hlCleanRaw.length > 28 ? Math.min(hlPx, 86) : hlCleanRaw.length > 18 ? Math.min(hlPx, 108) : Math.min(hlPx, 124);
      const heroFluidSize = `clamp(${Math.round(clamp(maxHeroPx * 0.44, 34, 46))}px, ${(maxHeroPx / 14.4).toFixed(2)}vw, ${Math.round(maxHeroPx)}px)`;
      const secFluidSize = `clamp(${Math.round(clamp(hlPx * 0.56, 26, 36))}px, ${(hlPx / 14.4).toFixed(2)}vw, ${Math.round(hlPx)}px)`;

      // 1) HERO SECTION — 4 distinct architectural compositions honoring heroStrategy & skin
      if (isHero) {
        const mediaRatio = clamp(Number(comp.aboveFoldMediaRatio ?? (sec.hasMedia ? 0.65 : 0.0)), 0, 1);
        const isGenericHero =
          sec.layout === 'centered_stack' || comp.heroStrategy === 'centered_text_cta' || comp.heroStrategy === 'boxed_header';
        const isMonumentalStage =
          !isGenericHero &&
          (comp.heroStrategy === 'monumental_type_stage' ||
            comp.heroStrategy === 'editorial_index' ||
            sec.layout === 'monumental_type_stage' ||
            (!sec.hasMedia && !isGenericBlueprint));
        const isFullBleed =
          !isGenericHero &&
          !isMonumentalStage &&
          sec.hasMedia &&
          (comp.heroStrategy === 'full_bleed_overlay' ||
            comp.heroStrategy === 'full_bleed_media' ||
            sec.layout === 'full_bleed_overlay' ||
            sec.mediaStyle === 'full_bleed' ||
            sec.mediaStyle === 'canvas_3d' ||
            mediaRatio >= 0.72);

        if (isGenericHero) {
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-hero sec-hero-generic" ${motionAttr} style="background:${bg};color:${fg};border-bottom:1px solid ${border};">
            <div class="container generic-hero-box">
              <h1 class="display-hl" style="font-size:${heroFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h1>
              ${sub ? `<p class="hero-sub centered-sub" style="color:${muted};">${sub}</p>` : ''}
              <div class="btn-row">
                <a class="cta-btn" href="${nextTarget}" style="background:${accent};color:${ctaFg};">Get Started</a>
                <a class="cta-outline" href="${nextTarget}" style="border-color:${border};color:${fg};">Learn More</a>
              </div>
              ${sec.hasMedia ? `<div class="small-thumb">${renderVisualSlot(bp, idx + 1, 'small_thumbnail', bg, skin, sec.imageUrl, sec.imageAlt || sec.headline)}</div>` : ''}
            </div>
          </section>`;
        }

        if (isMonumentalStage) {
          // Architectural Swiss typographic stage: full-width monumental H1 + datum rule + structured bottom editorial strip
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-hero sec-hero-monumental" ${motionAttr} style="background:${bg};color:${fg};border-bottom:1px solid ${border};">
            <div class="container monumental-inner">
              <div class="hero-kicker" style="color:${muted};">
                <span>01</span>
                <span>${escHtml(bp.archetype.replace(/_/g, ' '))}</span>
              </div>
              <h1 class="display-hl monumental-hl" style="font-size:${heroFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h1>
              <div class="monumental-foot" style="border-top:1px solid ${border};">
                <div class="monumental-lead">
                  ${sub ? `<p class="hero-sub" style="color:${muted};margin:0;">${sub}</p>` : ''}
                </div>
                <div class="monumental-action">
                  <a class="cta-btn" href="${nextTarget}" style="background:${accent};color:${ctaFg};">${ctaText}</a>
                </div>
              </div>
            </div>
          </section>`;
        }

        if (isFullBleed) {
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-hero sec-hero-full" ${motionAttr} style="background:${bg};color:${fg};border-bottom:1px solid ${border};">
            <div class="hero-media-bg">${renderVisualSlot(bp, idx + 1, sec.mediaStyle || 'full_bleed', bg, skin, sec.imageUrl, sec.imageAlt || sec.headline)}</div>
            <div class="container hero-overlay-inner">
              <div class="hero-copy">
                <span class="hero-eyebrow" style="color:${muted};">01 — ${escHtml(bp.archetype.replace(/_/g, ' '))}</span>
                <h1 class="display-hl" style="font-size:${heroFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h1>
                <div class="hero-overlay-foot" style="border-top:1px solid ${border};">
                  ${sub ? `<p class="hero-sub" style="color:${muted};margin:0;">${sub}</p>` : '<span></span>'}
                  <div class="hero-actions">
                    <a class="cta-btn" href="${nextTarget}" style="background:${accent};color:${ctaFg};">${ctaText}</a>
                  </div>
                </div>
              </div>
            </div>
          </section>`;
        }

        // Asymmetric split dossier hero — balanced 12-col editorial grid with framed specimen plate
        const showHeroPlate = sec.hasMedia || !isGenericBlueprint;
        return `
        <section id="${escHtml(sec.id)}" class="sec sec-hero sec-hero-split ${showHeroPlate ? '' : 'sec-hero-text-only'}" ${motionAttr} style="background:${bg};color:${fg};border-bottom:1px solid ${border};">
          <div class="container hero-split-grid">
            <div class="split-left">
              <span class="hero-eyebrow" style="color:${muted};">01 — ${escHtml(bp.archetype.replace(/_/g, ' '))}</span>
              <h1 class="display-hl" style="font-size:${heroFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h1>
              ${sub ? `<p class="hero-sub" style="color:${muted};">${sub}</p>` : ''}
              <div class="hero-actions">
                <a class="cta-btn" href="${nextTarget}" style="background:${accent};color:${ctaFg};">${ctaText}</a>
              </div>
            </div>
            ${
              showHeroPlate
                ? `<figure class="split-media" style="border:1px solid ${border};">${renderVisualSlot(bp, idx + 1, sec.mediaStyle || 'asymmetric_frame', bg, skin, sec.imageUrl, sec.imageAlt || sec.headline)}</figure>`
                : ''
            }
          </div>
        </section>`;
      }

      // 2) STRUCTURED ARCHITECTURAL FOOTER — compact, legible, zero overlap with fixed topbar
      if (isFooter) {
        const footerLinks = comp.sections
          .slice(0, -1)
          .map((s) => `<a href="#${escHtml(s.id)}" style="color:${fg};">${escHtml(cleanCopy(s.headline) || s.role)}</a>`)
          .join('');
        return `
        <footer id="${escHtml(sec.id)}" class="sec sec-footer" ${motionAttr} style="background:${bg};color:${fg};border-top:1px solid ${border};">
          <div class="container footer-grid">
            <div class="footer-primary">
              <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
              ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
            </div>
            <div class="footer-meta">
              <div class="footer-nav">${footerLinks}</div>
              <p class="footer-colophon" style="color:${muted};">${escHtml(brandName)} — ${escHtml(bp.archetype.replace(/_/g, ' '))}</p>
            </div>
          </div>
        </footer>`;
      }

      // 3) UNIFORM 3-COLUMN GRID (honored strictly when blueprint explicitly asks for equalRowGrid)
      if (sec.equalRowGrid || sec.layout === 'uniform_three_col_grid') {
        const items =
          sec.items && sec.items.length > 0
            ? sec.items
            : Array.from({ length: Math.max(3, sec.cardCount || 3) }, (_, ci) => ({
                title: `${cleanCopy(sec.headline) || 'Capability'} ${ci + 1}`,
                description: subClean || '',
              }));
        const cards = items
          .map(
            (it) => `
          <article class="uniform-card" style="background:${cardBg};border:1px solid ${border};">
            <h3 style="font-size:${Math.max(18, Math.round(hlPx * 0.72))}px;font-weight:${dispW};margin:0 0 10px;font-family:${dispFont.cssStack};">${escHtml(it.title)}</h3>
            ${it.description ? `<p style="color:${muted};margin:0;">${escHtml(it.description)}</p>` : ''}
          </article>`,
          )
          .join('');
        return `
        <section id="${escHtml(sec.id)}" class="sec sec-uniform" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
          <div class="container">
            <h2 class="sec-hl centered" style="font-size:${secFluidSize};font-weight:${dispW};font-family:${dispFont.cssStack};">${hl}</h2>
            ${sub ? `<p class="sec-sub centered-sub" style="color:${muted};">${sub}</p>` : ''}
            <div class="uniform-grid">${cards}</div>
            ${idx === 1 && extraSizeSpans ? `<div class="extra-sizes">${extraSizeSpans}</div>` : ''}
          </div>
        </section>`;
      }

      // 3.5) BUSINESS SECTIONS (pricing | plans | faq | metrics_strip | cta_banner)
      // Triggered ONLY when blueprint explicitly asks for them — zero diff on legacy Swiss pages.
      const bizKind =
        sec.layout === 'pricing' || sec.layout === 'plans' || sec.role === 'pricing' || sec.role === 'plans'
          ? 'pricing'
          : sec.layout === 'faq' || sec.role === 'faq'
            ? 'faq'
            : sec.layout === 'metrics_strip' || sec.role === 'metrics_strip'
              ? 'metrics_strip'
              : sec.layout === 'cta_banner' || sec.role === 'cta_banner'
                ? 'cta_banner'
                : '';

      if (bizKind === 'pricing' && sec.items && sec.items.length > 0) {
        const plans = sec.items.filter((it) => cleanCopy(it.title)).slice(0, 4);
        if (plans.length > 0) {
          const featRe = /\b(featured|popular|populer|most popular|recommended|rekomendasi)\b/i;
          const explicitFeat = plans.map((it) => featRe.exec(`${cleanCopy(it.title)} ${cleanCopy(it.meta)}`)?.[1] ?? null);
          const featIdx = explicitFeat.some(Boolean)
            ? explicitFeat.findIndex(Boolean)
            : plans.length >= 3
              ? Math.floor((plans.length - 1) / 2)
              : -1;
          const lastSecId = comp.sections[comp.sections.length - 1]?.id ?? 'main';
          const bestOnAcc = contrastRatio(accent, ink) >= contrastRatio(accent, ground) ? ink : ground;
          const onAccent =
            contrastRatio(accent, bestOnAcc) >= 4.5
              ? bestOnAcc
              : contrastRatio(accent, '#ffffff') >= contrastRatio(accent, '#111111')
                ? '#ffffff'
                : '#111111';
          const isIndonesianPricing = /\b(paket|harga|biaya|juta|rp|populer)\b/i.test(
            `${sec.headline ?? ''} ${plans.map((p) => `${p.title} ${p.meta ?? ''}`).join(' ')}`,
          );
          const cards = plans
            .map((it, pi) => {
              const rawTitle = cleanCopy(it.title);
              const meta = cleanCopy(it.meta);
              const cleanName = rawTitle.replace(featRe, '').replace(/[\s(),·–—-]+$/, '').replace(/^[\s(),·–—-]+/, '').trim() || rawTitle;
              const isFeat = pi === featIdx;
              const flag = isFeat ? (explicitFeat[pi] ?? (isIndonesianPricing ? 'Populer' : 'Featured')) : '';
              const btnStyle = isFeat
                ? `background:${accent};color:${onAccent};border:1px solid ${accent};`
                : `background:transparent;color:${fg};border:1px solid ${border};`;
              return `
              <article class="swiss-plan${isFeat ? ' is-featured' : ''}" style="background:${cardBg};border:${isFeat ? `2px solid ${accent}` : `1px solid ${border}`};">
                <div>
                  ${flag ? `<span class="swiss-plan-flag" style="background:${accent};color:${onAccent};">${escHtml(flag)}</span>` : ''}
                  <h3 class="swiss-plan-name" style="font-family:${dispFont.cssStack};font-weight:${dispW};">${escHtml(cleanName)}</h3>
                  ${meta ? `<div class="swiss-plan-price" style="font-family:${dispFont.cssStack};font-weight:${dispW};">${escHtml(meta)}</div>` : ''}
                  ${it.description ? `<p class="swiss-plan-desc" style="color:${muted};">${escHtml(cleanCopy(it.description))}</p>` : ''}
                </div>
                <a class="swiss-plan-cta" href="#${escHtml(lastSecId)}" style="${btnStyle}">${escHtml(cleanName)}</a>
              </article>`;
            })
            .join('');
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-biz sec-pricing" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
            <div class="container">
              <div class="sec-head-asym">
                <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
                ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
              </div>
              <div class="swiss-pricing-grid" style="grid-template-columns:repeat(${Math.min(plans.length, 4)}, minmax(0, 1fr));">${cards}</div>
            </div>
          </section>`;
        }
      }

      if (bizKind === 'faq' && sec.items && sec.items.length > 0) {
        const qaItems = sec.items.filter((it) => cleanCopy(it.title) && cleanCopy(it.description));
        if (qaItems.length > 0) {
          const rows = qaItems
            .map(
              (it, qi) => `
              <details class="swiss-faq-item" style="border-top:1px solid ${border};"${qi === 0 ? ' open' : ''}>
                <summary class="swiss-faq-q"><span>${escHtml(cleanCopy(it.title))}</span><span class="swiss-faq-plus" aria-hidden="true">+</span></summary>
                <p class="swiss-faq-a" style="color:${muted};">${escHtml(cleanCopy(it.description))}</p>
              </details>`,
            )
            .join('');
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-biz sec-faq" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
            <div class="container swiss-faq-grid">
              <div class="asym-left">
                <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
                ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
              </div>
              <div class="swiss-faq-list" style="border-bottom:1px solid ${border};">${rows}</div>
            </div>
          </section>`;
        }
      }

      if (bizKind === 'metrics_strip' && sec.items && sec.items.length > 0) {
        const kpis = sec.items.filter((it) => cleanCopy(it.title)).slice(0, 4);
        if (kpis.length > 0) {
          const cells = kpis
            .map(
              (it, mi) => `
              <div class="swiss-metric-cell" style="border-right:1px solid ${border};border-bottom:1px solid ${border};">
                <span class="item-meta" style="color:${muted};">${String(mi + 1).padStart(2, '0')}</span>
                <h3 style="margin:6px 0 4px;font-size:clamp(22px, 2.2vw, 30px);font-weight:${dispW};font-family:${dispFont.cssStack};">${escHtml(cleanCopy(it.title))}</h3>
                ${it.meta ? `<span class="item-meta" style="color:${muted};">${escHtml(cleanCopy(it.meta))}</span>` : ''}
                ${it.description ? `<p style="margin:8px 0 0;font-size:14px;line-height:1.55;color:${muted};">${escHtml(cleanCopy(it.description))}</p>` : ''}
              </div>`,
            )
            .join('');
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-biz sec-metrics" ${motionAttr} style="background:${bg};color:${fg};padding-block:${Math.round(gapPx * 0.7)}px;border-bottom:1px solid ${border};">
            <div class="container">
              ${hl ? `<h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};margin-bottom:24px;">${hl}</h2>` : ''}
              <div class="swiss-metrics-grid" style="border-top:1px solid ${border};border-left:1px solid ${border};grid-template-columns:repeat(${kpis.length}, minmax(0, 1fr));">${cells}</div>
            </div>
          </section>`;
        }
      }

      if (bizKind === 'cta_banner') {
        const lastSecId = comp.sections[comp.sections.length - 1]?.id ?? 'main';
        const isAcc = sec.surface === 'accent';
        const bestOnAcc = contrastRatio(accent, ink) >= contrastRatio(accent, ground) ? ink : ground;
        const onAccent =
          contrastRatio(accent, bestOnAcc) >= 4.5
            ? bestOnAcc
            : contrastRatio(accent, '#ffffff') >= contrastRatio(accent, '#111111')
              ? '#ffffff'
              : '#111111';
        const bandBg = isAcc ? accent : bg;
        const bandFg = isAcc ? onAccent : fg;
        const bandMuted = isAcc ? onAccent : muted;
        const btnBg = isAcc ? onAccent : accent;
        const btnFg = isAcc ? accent : onAccent;
        const ctaText = escHtml(cleanCopy(sec.ctaLabel) || 'Get in Touch');
        return `
        <section id="${escHtml(sec.id)}" class="sec sec-biz sec-cta" ${motionAttr} style="background:${bandBg};color:${bandFg};padding-block:${Math.round(gapPx * 0.75)}px;border-bottom:1px solid ${border};">
          <div class="container swiss-cta-inner">
            <div>
              <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
              ${sub ? `<p class="sec-sub" style="color:${bandMuted};margin-bottom:0;">${sub}</p>` : ''}
            </div>
            <a class="cta-btn" href="#${escHtml(lastSecId)}" style="background:${btnBg};color:${btnFg};border-radius:${ctaRadius};">${ctaText}</a>
          </div>
        </section>`;
      }

      // 4) SHOWCASE / GALLERY / EDITORIAL INDEX (supports Architectural Index Dossier AND Alternating Bento Spread!)
      if (sec.layout === 'editorial_index' || sec.layout === 'staggered_bento' || sec.role === 'gallery' || sec.role === 'showcase') {
        const explicitItems = sec.items && sec.items.length > 0 ? sec.items : null;
        const useEditorialIndex =
          explicitItems &&
          (sec.layout === 'editorial_index' || (skin === 'editorial' && sec.layout !== 'staggered_bento' && explicitItems.length >= 2));

        if (explicitItems && useEditorialIndex) {
          const rows = explicitItems
            .map((it, ci) => {
              const num = String(ci + 1).padStart(2, '0');
              return `
              <article class="index-row" style="border-top:1px solid ${border};">
                <div class="index-num" style="color:${muted};">${num}</div>
                <div class="index-body">
                  ${it.meta ? `<span class="item-meta" style="color:${muted};">${escHtml(it.meta)}</span>` : ''}
                  <h3 style="font-size:clamp(22px, 2.2vw, ${Math.max(24, Math.round(subPx * 0.88))}px);font-weight:${dispW};letter-spacing:${(dispTrack * 0.5).toFixed(3)}em;font-family:${dispFont.cssStack};">${escHtml(it.title)}</h3>
                  ${it.description ? `<p style="color:${muted};">${escHtml(it.description)}</p>` : ''}
                </div>
                <div class="index-plate" style="border:1px solid ${border};">${renderVisualSlot(bp, idx * 10 + ci + 2, ci % 2 === 0 ? 'asymmetric_frame' : 'tall_portrait', bg, skin, it.imageUrl, it.imageAlt || it.title)}</div>
              </article>`;
            })
            .join('');
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-index" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
            <div class="container">
              <div class="sec-head-split">
                <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
                ${sub ? `<p class="sec-sub" style="color:${muted};margin:0;">${sub}</p>` : ''}
              </div>
              <div class="index-list" style="border-bottom:1px solid ${border};">${rows}</div>
            </div>
          </section>`;
        }

        if (explicitItems) {
          const cards = explicitItems
            .map((it, ci) => {
              // Alternate 7/5 and 5/7 rhythm with varied aspect ratios for real magazine cadence
              const isWide = ci % 4 === 0 || ci % 4 === 3;
              const spanClass = isWide ? 'bento-wide' : 'bento-narrow';
              const mediaCls = isWide ? 'bento-media-wide' : 'bento-media-tall';
              return `
              <article class="bento-card ${spanClass}" style="background:${cardBg};border:1px solid ${border};">
                <div class="bento-media ${mediaCls}">${renderVisualSlot(bp, idx * 10 + ci + 2, isWide ? 'asymmetric_frame' : 'tall_portrait', bg, skin, it.imageUrl, it.imageAlt || it.title)}</div>
                <div class="bento-caption">
                  ${it.meta ? `<span class="item-meta" style="color:${muted};">${escHtml(it.meta)}</span>` : ''}
                  <h3 style="font-size:clamp(20px, 2vw, ${Math.max(22, Math.round(subPx * 0.82))}px);font-weight:${dispW};letter-spacing:${(dispTrack * 0.6).toFixed(3)}em;font-family:${dispFont.cssStack};">${escHtml(it.title)}</h3>
                  ${it.description ? `<p style="color:${muted};">${escHtml(it.description)}</p>` : ''}
                </div>
              </article>`;
            })
            .join('');
          return `
          <section id="${escHtml(sec.id)}" class="sec sec-bento" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
            <div class="container">
              <div class="sec-head-asym">
                <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
                ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
              </div>
              <div class="bento-grid">${cards}</div>
            </div>
          </section>`;
        }

        // Clean architectural asymmetric exhibition spread when blueprint specifies showcase without individual items[]
        return `
        <section id="${escHtml(sec.id)}" class="sec sec-bento" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
          <div class="container">
            <div class="sec-head-asym">
              <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
              ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
            </div>
            <div class="exhibit-spread">
              <figure class="exhibit-primary" style="border:1px solid ${border};">${renderArtworkSvg(bp, idx * 10 + 2, 'asymmetric_frame', bg, skin)}</figure>
              <figure class="exhibit-secondary" style="border:1px solid ${border};">${renderArtworkSvg(bp, idx * 10 + 3, 'tall_portrait', bg, skin)}</figure>
            </div>
          </div>
        </section>`;
      }

      // 5) ASYMMETRIC SPLIT / STICKY NARRATIVE
      if (sec.layout === 'asymmetric_split' || sec.layout === 'sticky_narrative') {
        const isSticky = sec.layout === 'sticky_narrative' || sec.motion === 'sticky_pin';
        return `
        <section id="${escHtml(sec.id)}" class="sec sec-asym" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
          <div class="container asym-grid">
            <div class="asym-left ${isSticky ? 'is-sticky' : ''}">
              <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
              ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
            </div>
            <div class="asym-right">
              <figure class="asym-media" style="border:1px solid ${border};">${renderVisualSlot(bp, idx * 7 + 3, sec.mediaStyle || 'asymmetric_frame', bg, skin, sec.imageUrl, sec.imageAlt || sec.headline)}</figure>
            </div>
          </div>
        </section>`;
      }

      // 6) EDITORIAL STACK (compact, structured 2-column typographic cadence — zero 1440px black void!)
      return `
      <section id="${escHtml(sec.id)}" class="sec sec-editorial" ${motionAttr} style="background:${bg};color:${fg};padding-block:${gapPx}px;border-bottom:1px solid ${border};">
        <div class="container editorial-grid">
          <div class="editorial-lead">
            <h2 class="sec-hl" style="font-size:${secFluidSize};font-weight:${dispW};letter-spacing:${dispTrack}em;font-family:${dispFont.cssStack};">${hl}</h2>
            ${sub ? `<p class="sec-sub" style="color:${muted};">${sub}</p>` : ''}
          </div>
          ${
            sec.hasMedia
              ? `<figure class="editorial-media" style="border:1px solid ${border};">${renderVisualSlot(bp, idx * 5 + 4, sec.mediaStyle || 'asymmetric_frame', bg, skin, sec.imageUrl, sec.imageAlt || sec.headline)}</figure>`
              : ''
          }
        </div>
      </section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(brandName)}</title>
  ${googleLink}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html { scroll-behavior: smooth; scroll-padding-top: 84px; }
    html, body {
      margin: 0;
      padding: 0;
      background: ${ground};
      color: ${ink};
      font-family: ${bodyFont.cssStack};
      font-size: ${bodyPx}px;
      font-weight: ${bodyW};
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
      overflow-x: clip;
    }
    img, svg, figure { max-width: 100%; }
    figure { margin: 0; }
    a { color: inherit; }

    .container {
      width: 100%;
      max-width: 1320px;
      margin: 0 auto;
      padding-inline: clamp(20px, 5vw, 72px);
    }

    /* Fixed editorial topbar — legible backdrop, zero overlap with section anchors */
    .topbar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 68px;
      z-index: 50;
      background: ${topbarBg};
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-bottom: 1px solid ${topbarBorder};
      color: ${ink};
    }
    .topbar-inner {
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .topbar .brand {
      font-family: ${dispFont.cssStack};
      font-weight: ${dispW};
      font-size: clamp(14px, 1.3vw, 17px);
      letter-spacing: -0.02em;
      text-decoration: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .topbar nav {
      display: flex;
      align-items: center;
      gap: clamp(14px, 2.2vw, 32px);
      font-size: ${smallPx}px;
      flex-shrink: 0;
    }
    .topbar nav a {
      text-decoration: none;
      opacity: 0.78;
      white-space: nowrap;
      transition: opacity 150ms ease;
    }
    .topbar nav a:hover, .topbar nav a:focus-visible { opacity: 1; text-decoration: underline; text-underline-offset: 4px; }

    .sec { position: relative; width: 100%; overflow: clip; }
    .art-svg { width: 100%; height: 100%; display: block; object-fit: cover; }

    /* Hero: capped cleanly inside initial viewport so H1 ALWAYS sits above the fold */
    .sec-hero {
      min-height: min(86svh, 760px);
      padding-top: clamp(104px, 11vh, 128px);
      padding-bottom: clamp(52px, 6.5vh, 84px);
      display: flex;
      align-items: center;
    }
    .sec-hero-monumental { min-height: min(76svh, 660px); align-items: center; }
    .monumental-inner { display: flex; flex-direction: column; gap: clamp(24px, 3.5vw, 44px); }
    .hero-kicker {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: ${Math.max(12, smallPx)}px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .hero-eyebrow {
      display: inline-block;
      margin-bottom: 18px;
      font-size: ${Math.max(12, smallPx)}px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .monumental-hl { max-width: 14ch !important; margin-bottom: 0 !important; }
    .monumental-foot {
      padding-top: 28px;
      display: grid;
      grid-template-columns: minmax(0, 1.3fr) auto;
      gap: 24px 48px;
      align-items: center;
    }
    .sec-hero-full { align-items: center; }
    .hero-media-bg { position: absolute; inset: 0; z-index: 0; }
    .hero-media-bg::after {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(90deg, ${rgba(ground, 0.86)} 0%, ${rgba(ground, 0.56)} 52%, ${rgba(ground, 0.22)} 100%);
    }
    .hero-overlay-inner { position: relative; z-index: 2; }
    .hero-copy { max-width: 960px; }
    .hero-overlay-foot {
      margin-top: 28px;
      padding-top: 24px;
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 20px 40px;
      align-items: center;
    }

    .hero-split-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
      gap: clamp(28px, 4.5vw, 64px);
      align-items: center;
    }
    .sec-hero-text-only .hero-split-grid { grid-template-columns: minmax(0, 1fr); }
    .split-left, .split-media, .asym-left, .asym-right, .editorial-lead, .footer-primary, .footer-meta, .monumental-lead, .index-body { min-width: 0; }
    .split-media {
      aspect-ratio: 4 / 3;
      max-height: 540px;
      border-radius: ${cardRadius};
      overflow: hidden;
    }

    .display-hl {
      margin: 0 0 22px;
      line-height: 0.99;
      overflow-wrap: break-word;
      word-break: normal;
      max-width: 16ch;
    }
    .sec-hl {
      margin: 0 0 18px;
      line-height: 1.08;
      overflow-wrap: break-word;
      max-width: 24ch;
    }
    .sec-hl.centered { margin-inline: auto; text-align: center; }
    .hero-sub, .sec-sub {
      font-size: clamp(15px, 1.25vw, ${Math.min(bodyPx + 2, 20)}px);
      line-height: 1.65;
      max-width: 58ch;
      margin: 0 0 28px;
      overflow-wrap: break-word;
    }
    .centered-sub { margin-inline: auto; text-align: center; }

    .hero-actions { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
    .cta-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 13px 28px;
      text-decoration: none;
      font-size: ${Math.max(14, smallPx + 1)}px;
      font-weight: 500;
      letter-spacing: ${skin === 'editorial' ? '0.04em' : '0'};
      border-radius: ${ctaRadius};
      transition: transform 150ms ease, opacity 150ms ease;
    }
    .cta-btn:hover { opacity: 0.9; transform: translateY(-1px); }
    .cta-outline {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 13px 26px;
      text-decoration: none;
      font-size: ${Math.max(14, smallPx + 1)}px;
      border: 1px solid;
      border-radius: 8px;
    }

    /* Generic centered hero & uniform 3-col grid (for generic blueprints only) */
    .sec-hero-generic { text-align: center; justify-content: center; }
    .generic-hero-box { max-width: 760px; margin: 0 auto; }
    .generic-hero-box .display-hl { margin-inline: auto; max-width: 22ch; }
    .btn-row { display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; margin-bottom: 24px; }
    .small-thumb { width: min(360px, 100%); aspect-ratio: 16 / 9; margin: 24px auto 0; border-radius: 8px; overflow: hidden; }
    .uniform-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 24px;
      margin-top: 32px;
    }
    .uniform-card { padding: 28px; border-radius: 10px; min-width: 0; }
    .extra-sizes { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; margin-top: 24px; opacity: 0.8; }

    /* Architectural Editorial Index & Asymmetric Bento Spread */
    .sec-head-asym { max-width: 720px; margin-bottom: clamp(32px, 4.5vw, 56px); }
    .sec-head-split {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: clamp(20px, 4vw, 56px);
      align-items: end;
      margin-bottom: clamp(36px, 4.5vw, 60px);
    }
    .index-list { display: flex; flex-direction: column; }
    .index-row {
      display: grid;
      grid-template-columns: 56px minmax(0, 1.35fr) minmax(0, 0.75fr);
      gap: clamp(16px, 3vw, 40px);
      align-items: center;
      padding-block: clamp(24px, 3vw, 36px);
    }
    .index-num { font-size: ${smallPx}px; letter-spacing: 0.1em; font-variant-numeric: tabular-nums; }
    .index-body h3 { margin: 4px 0 10px; line-height: 1.15; overflow-wrap: break-word; }
    .index-body p { margin: 0; font-size: ${Math.max(14, bodyPx - 1)}px; line-height: 1.6; max-width: 52ch; }
    .index-plate { aspect-ratio: 16 / 10; border-radius: ${cardRadius}; overflow: hidden; }

    .bento-grid {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      gap: clamp(20px, 2.5vw, 32px);
      align-items: start;
    }
    .bento-wide { grid-column: span 7; }
    .bento-narrow { grid-column: span 5; }
    .bento-card { border-radius: ${cardRadius}; overflow: hidden; display: flex; flex-direction: column; min-width: 0; }
    .bento-media { aspect-ratio: 16 / 10; overflow: hidden; }
    .bento-media-wide { aspect-ratio: 16 / 10; }
    .bento-media-tall { aspect-ratio: 4 / 3; }
    .bento-caption { padding: clamp(18px, 2.2vw, 28px); }
    .bento-caption h3 { margin: 4px 0 8px; line-height: 1.2; overflow-wrap: break-word; }
    .bento-caption p { margin: 0; font-size: ${Math.max(14, bodyPx - 1)}px; line-height: 1.55; }
    .item-meta { display: block; font-size: ${smallPx}px; letter-spacing: 0.04em; margin-bottom: 6px; }

    .exhibit-spread {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(0, 0.85fr);
      gap: clamp(20px, 3vw, 40px);
      align-items: start;
    }
    .exhibit-primary { aspect-ratio: 16 / 10; border-radius: ${cardRadius}; overflow: hidden; }
    .exhibit-secondary { aspect-ratio: 4 / 5; border-radius: ${cardRadius}; overflow: hidden; }

    /* Asymmetric split & editorial sections */
    .asym-grid {
      display: grid;
      grid-template-columns: minmax(0, 0.92fr) minmax(0, 1.08fr);
      gap: clamp(28px, 5vw, 72px);
      align-items: start;
    }
    .is-sticky { position: sticky; top: 100px; }
    .asym-media { aspect-ratio: 4 / 3; border-radius: ${cardRadius}; overflow: hidden; }

    .editorial-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: clamp(24px, 4vw, 48px);
    }
    .editorial-media { aspect-ratio: 21 / 9; border-radius: ${cardRadius}; overflow: hidden; }

    /* Structured footer */
    .sec-footer { padding-block: clamp(56px, 7vw, 96px); }
    .footer-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
      gap: clamp(28px, 4vw, 64px);
      align-items: end;
    }
    .footer-nav {
      display: flex;
      flex-wrap: wrap;
      gap: 12px 24px;
      margin-bottom: 20px;
      font-size: ${Math.max(14, smallPx + 1)}px;
    }
    .footer-nav a { text-decoration: none; opacity: 0.82; }
    .footer-nav a:hover { opacity: 1; text-decoration: underline; text-underline-offset: 4px; }
    .footer-colophon { margin: 0; font-size: ${smallPx}px; }

    /* Responsive Tablet & Mobile breakpoints (768px & 390px verified) */
    @media (max-width: 900px) {
      .hero-split-grid,
      .monumental-foot,
      .hero-overlay-foot,
      .sec-head-split,
      .index-row,
      .asym-grid,
      .exhibit-spread,
      .footer-grid,
      .uniform-grid {
        grid-template-columns: minmax(0, 1fr);
      }
      .bento-wide, .bento-narrow { grid-column: span 12; }
      .is-sticky { position: static; }
      .split-media { max-height: 380px; }
      .exhibit-secondary { aspect-ratio: 16 / 10; }
      .editorial-media { aspect-ratio: 16 / 10; }
    }

    @media (max-width: 640px) {
      .topbar { height: 58px; }
      .topbar-inner { gap: 12px; }
      .topbar .brand { max-width: 48%; }
      .topbar nav { gap: 10px; font-size: 12px; min-width: 0; max-width: 52%; }
      .topbar nav a { max-width: 92px; overflow: hidden; text-overflow: ellipsis; }
      .topbar nav a:nth-child(n+3) { display: none; }
      .sec-hero {
        min-height: auto;
        padding-top: 88px;
        padding-bottom: 48px;
      }
      .hero-media-bg::after {
        background: linear-gradient(180deg, ${rgba(ground, 0.84)} 0%, ${rgba(ground, 0.90)} 100%);
      }
      .display-hl { max-width: 100%; }
      .sec-hl { max-width: 100%; }
      .sec-uniform, .sec-bento, .sec-asym, .sec-editorial {
        padding-block: 52px !important;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; scroll-behavior: auto !important; }
    }${
      comp.sections.some((s) => ['pricing', 'plans', 'faq', 'metrics_strip', 'cta_banner'].includes(String(s.layout)) || ['pricing', 'plans', 'faq', 'metrics_strip', 'cta_banner'].includes(String(s.role)))
        ? `

    /* Swiss Business Sections (pricing, faq, metrics_strip, cta_banner) */
    .swiss-pricing-grid { display: grid; gap: 24px; align-items: stretch; }
    .swiss-plan { display: flex; flex-direction: column; justify-content: space-between; padding: 28px; border-radius: ${cardRadius}; min-width: 0; }
    .swiss-plan-flag { display: inline-block; margin-bottom: 14px; padding: 4px 10px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; }
    .swiss-plan-name { margin: 0; font-size: 22px; line-height: 1.2; }
    .swiss-plan-price { margin-top: 12px; font-size: clamp(24px, 2.4vw, 34px); line-height: 1.1; }
    .swiss-plan-desc { margin: 14px 0 0; font-size: 14px; line-height: 1.6; }
    .swiss-plan-cta { margin-top: 28px; display: inline-flex; align-items: center; justify-content: center; padding: 11px 18px; border-radius: ${ctaRadius}; text-decoration: none; font-size: 14px; font-weight: 500; }
    .swiss-faq-grid { display: grid; grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr); gap: clamp(28px, 4vw, 64px); align-items: start; }
    .swiss-faq-q { list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 20px 0; font-size: 17px; font-weight: 500; }
    .swiss-faq-q::-webkit-details-marker { display: none; }
    .swiss-faq-plus { font-size: 20px; line-height: 1; flex-shrink: 0; transition: transform 150ms ease; }
    .swiss-faq-item[open] .swiss-faq-plus { transform: rotate(45deg); }
    .swiss-faq-a { margin: 0 0 20px; font-size: 15px; line-height: 1.65; max-width: 64ch; }
    .swiss-metrics-grid { display: grid; }
    .swiss-metric-cell { padding: 22px; min-width: 0; }
    .swiss-cta-inner { display: grid; grid-template-columns: minmax(0, 1.35fr) auto; gap: 28px; align-items: center; }
    @media (max-width: 900px) {
      .swiss-pricing-grid, .swiss-faq-grid, .swiss-metrics-grid, .swiss-cta-inner { grid-template-columns: minmax(0, 1fr) !important; }
    }
    @media (max-width: 640px) {
      .sec-biz { padding-block: 52px !important; }
    }`
        : ''
    }
  </style>
</head>
<body data-archetype="${escHtml(bp.archetype)}" data-skin="${skin}" data-paradigm="${escHtml(bp.kinetics.paradigm)}" data-motion-density="${escHtml(bp.kinetics.motionDensity)}" data-display-font-requested="${escHtml(dispFont.requested)}" data-body-font-requested="${escHtml(bodyFont.requested)}" data-display-font-resolved="${escHtml(dispFont.primaryInstalled)}" data-body-font-resolved="${escHtml(bodyFont.primaryInstalled)}">
  <header class="topbar">
    <div class="container topbar-inner">
      <a class="brand" href="#${escHtml(comp.sections[0]?.id || 'main')}">${escHtml(brandName)}</a>
      <nav aria-label="Primary">${navLinks}</nav>
    </div>
  </header>
  <main id="main">
    ${sectionHtml}
  </main>
  <script>
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const motionEls = reduceMotion ? [] : Array.from(document.querySelectorAll('[data-motion]'));
    function onScroll() {
      const vh = window.innerHeight || 900;
      for (const el of motionEls) {
        const kind = el.getAttribute('data-motion');
        const rect = el.getBoundingClientRect();
        const prog = Math.max(0, Math.min(1, (vh - rect.top) / (vh + rect.height)));
        if (kind === 'parallax_scrub') {
          const target = el.querySelector('.art-svg');
          if (target) target.style.transform = 'translateY(' + ((prog - 0.5) * -32).toFixed(1) + 'px)';
        } else if (kind === 'opacity_reveal') {
          el.style.opacity = (0.72 + 0.28 * Math.min(1, prog * 2.2)).toFixed(3);
        } else if (kind === 'transform_enter') {
          el.style.transform = 'translateY(' + ((1 - Math.min(1, prog * 1.9)) * 20).toFixed(1) + 'px)';
        }
      }
    }
    if (motionEls.length > 0) {
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }
  </script>
</body>
</html>`;
}

/**
 * Compile a `DesignBlueprint` into a valid ST-DIR v2 spec (`stdir.json`).
 */
export function compileBlueprintToStdir(bp: DesignBlueprint): Record<string, unknown> {
  const totalHeight = Math.round(clamp(Number(bp.composition.scrollDepthScreens ?? 4), 2, 12) * 900);
  const scale = [...(bp.theme.typography.scalePx ?? [14, 16, 48, 96])].map(Number).sort((a, b) => a - b);
  const ratio = scale.length >= 2 ? scale[scale.length - 1]! / Math.max(scale[0]!, 1) : 1;

  const kinetics = bp.composition.sections
    .filter((s) => s.motion && s.motion !== 'static')
    .map((s, idx) => ({
      id: `tl_${idx}_${s.id}`,
      triggerId: s.id,
      start: 'top bottom',
      end: 'bottom top',
      pin: s.motion === 'sticky_pin',
      scrub: s.motion === 'parallax_scrub' || s.motion === 'sticky_pin',
      tracks: [
        {
          targetId: s.id,
          property: s.motion === 'opacity_reveal' ? 'opacity' : 'translateY',
          pivots:
            s.motion === 'opacity_reveal'
              ? [
                  { progress: 0, value: 0.72 },
                  { progress: 0.4, value: 1.0 },
                ]
              : [
                  { progress: 0, value: 20 },
                  { progress: 1, value: -20 },
                ],
        },
      ],
    }));

  return {
    version: '2.0',
    metadata: {
      title: inferBrandName(bp),
      viewport: [1440, 900],
      totalScrollHeight: totalHeight,
      renderingParadigm: bp.kinetics.paradigm || 'dom',
      generatedBy: 'llm',
    },
    theme: {
      colors: {
        ground: bp.theme.colors.ground,
        ink: bp.theme.colors.ink,
        accent: bp.theme.colors.accent,
      },
      typography: {
        displayFamily: bp.theme.typography.displayFamily,
        bodyFamily: bp.theme.typography.bodyFamily,
        typeScale: scale,
      },
      scaleRange: Math.round(ratio * 100) / 100,
    },
    root: {
      id: 'sec_page',
      kind: 'container',
      role: 'section',
      layout: { display: 'flex', direction: 'col', align: 'stretch', gap: `${bp.composition.sectionGapPx}px` },
      sizing: { width: '100%' },
      children: bp.composition.sections.map((s) => ({
        id: s.id,
        kind: 'container',
        role: s.role === 'hero' ? 'hero' : s.role === 'gallery' ? 'grid' : 'section',
        layout: {
          display: s.equalRowGrid ? 'grid' : 'flex',
          direction: s.layout.includes('split') ? 'row' : 'col',
        },
        sizing: { width: '100%', minHeight: `${Math.round(clamp(s.heightScreens, 0.5, 1.0) * 900)}px` },
        content: cleanCopy(s.headline),
        children: [],
      })),
    },
    kinetics,
  };
}
