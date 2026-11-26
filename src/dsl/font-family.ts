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

/**
 * STAGE114 — kualifikasi generik gaya/bobot/format yang boleh berbeda antara
 * nama CSS dan nama berkas tertangkap tanpa mengubah identitas keluarga
 * (`Inter Variable` ≡ `Inter`, `Inter Bold` ≡ `Inter`). Pembeda SUB-KELUARGA
 * (mono, condensed, tight, blueline, roman, display, text, pro…) sengaja TIDAK
 * ada di sini: metrik glyph-nya berbeda jauh.
 */
export const GENERIC_QUALIFIERS = new Set([
  // format variabel
  'variable', 'var', 'vf', 'variablefont', 'webfont',
  // gaya
  'regular', 'normal', 'book', 'italic', 'oblique', 'slanted', 'upright',
  // bobot
  'thin', 'hairline', 'extralight', 'ultralight', 'light', 'medium', 'semibold', 'demibold',
  'bold', 'extrabold', 'ultrabold', 'black', 'heavy',
  // sumbu variabel
  'wght', 'wdth', 'slnt', 'opsz',
]);

export function normalizeFamily(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function qualifierTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/** Token nama tanpa kualifikasi generik = identitas inti keluarga. */
function coreTokens(value: string): string[] {
  return qualifierTokens(value).filter((token) => !GENERIC_QUALIFIERS.has(token));
}

/**
 * True when `longer` is `shorter` plus nothing but generic style/weight/format
 * qualifiers (`Inter Variable` vs `Inter`, `InterBold` vs `Inter`). A
 * sub-family distinguisher (`Roboto Mono` vs `Roboto`, `Inter Tight` vs `Inter`,
 * `KTF Metro Blueline` vs `KTF Metro Roman`) makes this false.
 */
function differsOnlyByQualifiers(shorter: string, longer: string): boolean {
  const fewer = qualifierTokens(shorter);
  const more = qualifierTokens(longer);
  const remaining = [...more];
  for (const token of fewer) {
    const at = remaining.indexOf(token);
    if (at < 0) return false;
    remaining.splice(at, 1);
  }
  return remaining.every((token) => GENERIC_QUALIFIERS.has(token));
}

/**
 * Loose match between a CSS theme family and a family inferred from a font URL.
 *
 * STAGE114 — aturan diperketat setelah terukur di sondaven: "KTF Metro Blueline"
 * (font piksel warisan halaman, 566/600 elemen) dicocokkan dengan "KTF Metro
 * Roman" karena berbagi token "metro", sehingga seluruh teks dirender dengan
 * metrik glyph keluarga yang salah. Kecocokan kini HANYA bila identitas inti
 * sama: (1) identik ternormalisasi, (2) rangkaian token sama setelah kualifikasi
 * generik dibuang, (3) kontainmen ternormalisasi bila sisanya satu kualifikasi
 * generik (`InterBold` ≡ `Inter`). Token sub-keluarga non-generik di salah
 * satu sisi (mono, tight, blueline, dark, website↔latin) membatalkan kecocokan.
 */
export function familiesMatch(target: string, captured: string): boolean {
  const a = normalizeFamily(target);
  const b = normalizeFamily(captured);
  if (!a || !b) return false;
  if (a === b) return true;
  const coreA = coreTokens(target);
  const coreB = coreTokens(captured);
  if (coreA.length > 0 && coreB.length > 0) {
    // Sub-set token: semua token inti nama yang lebih pendek hadir di nama yang
    // lebih panjang, dan kelebihnya HANYA kualifikasi generik.
    if (differsOnlyByQualifiers(target, captured) || differsOnlyByQualifiers(captured, target)) return true;
    if (coreA.length === coreB.length && coreA.every((token, index) => token === coreB[index])) return true;
  }
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) {
    const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
    const extra = longer.replace(shorter, '');
    return extra.length > 0 && GENERIC_QUALIFIERS.has(extra);
  }
  return false;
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

/**
 * STAGE114 — pilih keluarga tertangkap untuk sebuah nama CSS. Keluarga yang
 * IDENTIK (ternormalisasi) selalu menang atas kecocokan longgar: dengan urutan
 * peringkat byte, "NeueMontreal-Bold" jangan pernah jatuh ke "NeueMontreal-Regular"
 * hanya karena yang terakhir lebih dulu muncul di daftar.
 */
export function resolveCapturedFamily(name: string, capturedFamilies: string[]): string | undefined {
  const norm = normalizeFamily(name);
  if (!norm) return undefined;
  return capturedFamilies.find((family) => normalizeFamily(family) === norm)
    ?? capturedFamilies.find((family) => familiesMatch(name, family));
}
