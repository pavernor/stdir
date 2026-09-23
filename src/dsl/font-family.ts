/**
 * Shared font-family heuristics (Fase 4.5).
 *
 * Used by the font scaffolder (compiler side) and by the ST-DIR theme builder
 * (sensor side) so both agree on when a captured web font matches the family
 * names that come from CSS (`dominantFontFamily`) or from a font URL.
 */

export const GENERIC_FAMILIES = new Set([
  'sansserif', 'serif', 'monospace', 'systemui', 'cursive', 'fantasy', 'arial',
  'helvetica', 'helveticaneue', 'inter', 'roboto', 'segoeui', 'tahoma', 'verdana',
  'georgia', 'timesnewroman', 'times', 'couriernew', 'courier', 'sans', 'uisansserif',
  'uiserif', 'uimonospace', 'applesystem', 'blinkmacsystemfont',
]);

export function normalizeFamily(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function significantTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);
}

/** Loose match between a CSS theme family and a family inferred from a font URL. */
export function familiesMatch(target: string, captured: string): boolean {
  const a = normalizeFamily(target);
  const b = normalizeFamily(captured);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) return true;
  const tokensA = significantTokens(target);
  const tokensB = significantTokens(captured);
  return tokensA.some((token) => tokensB.includes(token));
}

export function isGenericFamily(value: string): boolean {
  return GENERIC_FAMILIES.has(normalizeFamily(value));
}

/**
 * Heuristic for obfuscated/hash-derived family names (e.g. `R08k Xj SVGyhbc`)
 * that cannot be attributed to a real family: long and vowel-free.
 */
export function isLikelyJunkFamily(value: string): boolean {
  const norm = normalizeFamily(value);
  if (norm.length < 10) return false;
  return !/[aeiouy]/.test(norm);
}

/** Infer a family name from a font URL when no explicit metadata is available. */
export function inferFamilyFromUrl(url: string): string {
  const clean = url.split('?')[0] ?? url;
  const segments = clean.split('/').filter(Boolean);
  if (/fonts\.gstatic\.com/i.test(clean)) {
    // https://fonts.gstatic.com/s/<family-slug>/v<N>/<hash>.woff2
    const index = segments.findIndex((segment) => segment === 's');
    const slug = index >= 0 ? segments[index + 1] : '';
    if (slug) return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  const base = (segments[segments.length - 1] ?? '').replace(/\.(woff2|woff|otf|ttf)$/i, '');
  const words = base
    .replace(/[_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b(thin|hairline|extralight|ultralight|semibold|demibold|extrabold|ultrabold|black|heavy|bold|medium|light|regular|normal|book|roman|italic|oblique|variable|var|vf|wght|wdth|slnt|opsz|display|text|ui)\b/gi, ' ')
    .replace(/\b\d{3,4}\b/g, ' ')
    .replace(/[^a-zA-Z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1 && !/^[A-Za-z0-9]{14,}$/.test(word))
    .slice(0, 4);
  return words.length > 0 ? words.join(' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
}

/** Rank captured families by total byte weight (dominant first). */
export function rankCapturedFamilies(
  fonts: Array<{ family?: string; url?: string; bytes?: number }>,
): string[] {
  const weights = new Map<string, number>();
  for (const font of fonts) {
    const family = (font.family && font.family.trim().length > 0 ? font.family : inferFamilyFromUrl(font.url ?? '')) || '';
    if (!family) continue;
    weights.set(family, (weights.get(family) ?? 0) + (font.bytes ?? 1));
  }
  return [...weights.entries()].sort((a, b) => b[1] - a[1]).map(([family]) => family);
}