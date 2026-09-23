import path from 'node:path';
import fs from 'fs-extra';
import type { STDIRSpec } from '../dsl/types.js';
import {
  inferFamilyFromUrl,
  isGenericFamily,
  isLikelyJunkFamily,
  familiesMatch,
  normalizeFamily,
} from '../dsl/font-family.js';

/**
 * Font Scaffolding v2 (Fase 4.5, Tahap 2 + 3).
 *
 * Given a probed site directory that contains `assets/manifest.json` (produced by
 * the full probe's network sniffer or by `scripts/sweep-fonts-91.mjs`), this module:
 *
 *  1. copies every captured .woff2/.woff/.otf/.ttf into the target public dir,
 *  2. emits @font-face blocks binding those binaries to the ST-DIR theme families
 *     (displayFamily / bodyFamily) with weight/style metadata inferred per file,
 *  3. emits a **metric-clone fallback** for theme families without a downloadable
 *     binary: a local(Arial) face corrected with `size-adjust`,
 *     `ascent-override` and `descent-override` measured from Canvas2D TextMetrics
 *     at sweep time (`widthRatio`, `ascentRatio`, `descentRatio`).
 *
 * The metric-clone CSS implements the classic Next.js font-fallback algebra:
 *   size-adjust      = width(target) / width(fallback)
 *   ascent-override  = ascent(target) / size-adjust
 *   descent-override = descent(target) / size-adjust
 */

export interface FontScaffoldResult {
  css: string;
  /** @font-face blocks backed by a locally downloaded binary. */
  fontCount: number;
  /** @font-face blocks synthesised as metric clones of a missing font. */
  fallbackCount: number;
  /** Families served (real captures and metric clones, de-duplicated). */
  families: string[];
  /** File names copied into `publicDir`. */
  files: string[];
}

interface ManifestFont {
  url: string;
  path: string;
  bytes?: number;
  family?: string;
  weight?: string;
  style?: string;
}

interface ManifestMetricSpec {
  weight: number;
  style: string;
  count: number;
  widthRatio: number;
  ascentRatio: number;
  descentRatio: number;
  precision?: string;
}

interface FontManifest {
  fonts?: ManifestFont[];
  models?: unknown[];
  fontMetrics?: Record<string, { available?: boolean; specs?: ManifestMetricSpec[] }>;
  fontMetricsMeta?: { measurable?: boolean; fallbackStack?: string };
}

const FORMAT_BY_EXT: Record<string, string> = {
  woff2: 'woff2',
  woff: 'woff',
  otf: 'opentype',
  ttf: 'truetype',
};

function sanitizeCssFamily(value: string): string {
  return value.replace(/["'\\]/g, '').trim().slice(0, 60);
}

function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return base.length > 0 && base !== '.' && base !== '..' ? base : 'font.woff2';
}

function pickDominantSpec(specs: ManifestMetricSpec[]): ManifestMetricSpec | null {
  if (specs.length === 0) return null;
  const regular = specs.filter((spec) => Number(spec.weight) === 400);
  const pool = regular.length > 0 ? regular : specs;
  return [...pool].sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0] ?? null;
}

function fallbackFace(family: string, spec: ManifestMetricSpec): string {
  const widthRatio = Number(spec.widthRatio);
  const ascentRatio = Number(spec.ascentRatio);
  const descentRatio = Number(spec.descentRatio);
  if (!Number.isFinite(widthRatio) || widthRatio <= 0.5 || widthRatio > 2) return '';
  const sizeAdjust = Math.round(widthRatio * 10000) / 100;
  const ascent = Math.round((ascentRatio / widthRatio) * 10000) / 100;
  const descent = Math.round((descentRatio / widthRatio) * 10000) / 100;
  const weight = Number.isFinite(spec.weight) ? spec.weight : 400;
  return [
    '@font-face {',
    `  font-family: '${family}';`,
    "  src: local('Arial'), local('Helvetica Neue'), local('Helvetica'), local('system-ui');",
    `  font-weight: ${weight};`,
    `  font-style: ${spec.style === 'italic' ? 'italic' : 'normal'};`,
    `  size-adjust: ${sizeAdjust}%;`,
    `  ascent-override: ${ascent}%;`,
    `  descent-override: ${descent}%;`,
    '  font-display: swap;',
    '}',
  ].join('\n');
}

export async function buildFontScaffold(options: {
  spec: STDIRSpec;
  /** Directory containing `assets/manifest.json` (the probe output dir). */
  slugDir: string;
  /** Directory the binaries are copied into. */
  publicDir: string;
  urlPrefix?: string;
  /** Emit metric-clone fallbacks for theme families without a binary (default true). */
  includeFallbacks?: boolean;
  /** Empty `publicDir` before copying (only safe for a dedicated fonts dir). */
  clean?: boolean;
}): Promise<FontScaffoldResult> {
  const empty: FontScaffoldResult = { css: '', fontCount: 0, fallbackCount: 0, families: [], files: [] };
  const manifestPath = path.join(options.slugDir, 'assets', 'manifest.json');
  if (!(await fs.pathExists(manifestPath))) return empty;

  let manifest: FontManifest;
  try {
    manifest = (await fs.readJson(manifestPath)) as FontManifest;
  } catch {
    return empty;
  }

  const urlPrefix = (options.urlPrefix ?? '/fonts').replace(/\/+$/, '');
  const fonts = (manifest.fonts ?? []).filter((font) => font && typeof font.path === 'string');
  const metrics = manifest.fontMetrics ?? {};
  const includeFallbacks = options.includeFallbacks !== false;

  // Group captured files by inferred family.
  const groups = new Map<string, ManifestFont[]>();
  for (const font of fonts) {
    const family = (font.family && font.family.trim().length > 0 ? font.family : inferFamilyFromUrl(font.url)) || '';
    if (!family) continue;
    const bucket = groups.get(family) ?? [];
    bucket.push(font);
    groups.set(family, bucket);
  }

  const displayFamily = sanitizeCssFamily(options.spec.theme.typography.displayFamily ?? '');
  const bodyFamily = sanitizeCssFamily(options.spec.theme.typography.bodyFamily ?? '');
  const targets = [...new Set([displayFamily, bodyFamily].filter((family) => family.length > 0))];

  if (groups.size === 0 && targets.length === 0) return empty;

  await fs.ensureDir(options.publicDir);
  if (options.clean) await fs.emptyDir(options.publicDir);

  const copied: string[] = [];
  const copiedNames = new Set<string>();
  const copyFont = (font: ManifestFont): string | null => {
    const source = path.join(options.slugDir, font.path);
    if (!fs.existsSync(source)) return null;
    let file = sanitizeFileName(font.path);
    if (copiedNames.has(file)) {
      const stem = file.replace(/\.[^.]+$/, '');
      const ext = path.extname(file);
      file = `${stem}_${copiedNames.size}${ext}`;
    }
    copiedNames.add(file);
    fs.copyFileSync(source, path.join(options.publicDir, file));
    copied.push(file);
    return file;
  };

  const blocks: string[] = [];
  const servedFamilies = new Set<string>();
  const usedGroups = new Set<string>();
  let fontCount = 0;
  let fallbackCount = 0;

  for (const target of targets) {
    const matched = [...groups.entries()].filter(([family]) => familiesMatch(target, family));
    if (matched.length > 0) {
      // Prefer an exact normalized match, then the group with the most bytes.
      matched.sort((a, b) => {
        const exactA = normalizeFamily(a[0]) === normalizeFamily(target) ? 1 : 0;
        const exactB = normalizeFamily(b[0]) === normalizeFamily(target) ? 1 : 0;
        if (exactA !== exactB) return exactB - exactA;
        const bytesA = a[1].reduce((sum, font) => sum + (font.bytes ?? 0), 0);
        const bytesB = b[1].reduce((sum, font) => sum + (font.bytes ?? 0), 0);
        return bytesB - bytesA;
      });
      const [groupName, groupFonts] = matched[0]!;
      usedGroups.add(groupName);
      let emitted = 0;
      for (const font of groupFonts) {
        const file = copyFont(font);
        if (!file) continue;
        const ext = path.extname(file).replace('.', '').toLowerCase();
        const format = FORMAT_BY_EXT[ext] ?? 'woff2';
        const weight = font.weight && font.weight.length > 0 ? font.weight : '100 900';
        const style = font.style === 'italic' ? 'italic' : 'normal';
        if (emitted === 0) {
          blocks.push(`/* font-scaffold: captured "${groupName}" -> theme family "${target}" */`);
        }
        blocks.push(
          [
            '@font-face {',
            `  font-family: '${target}';`,
            `  src: url('${urlPrefix}/${file}') format('${format}');`,
            `  font-weight: ${weight};`,
            `  font-style: ${style};`,
            '  font-display: swap;',
            '}',
          ].join('\n'),
        );
        emitted += 1;
        fontCount += 1;
      }
      if (emitted > 0) {
        servedFamilies.add(target);
        continue;
      }
    }

    // No downloadable binary for this theme family -> metric-clone insurance.
    if (!includeFallbacks) continue;
    if (isGenericFamily(target)) continue;
    const familyMetrics = metrics[target] ?? metrics[
      Object.keys(metrics).find((family) => familiesMatch(target, family)) ?? ''
    ];
    const spec = pickDominantSpec(familyMetrics?.specs ?? []);
    if (!spec) continue;
    const face = fallbackFace(target, spec);
    if (!face) continue;
    blocks.push(`/* font-scaffold: metric clone for "${target}" (no downloadable binary) */`);
    blocks.push(face);
    fallbackCount += 1;
    servedFamilies.add(target);
  }

  // Serve any remaining captured groups under their own inferred family name.
  for (const [family, groupFonts] of groups) {
    if (usedGroups.has(family)) continue;
    const safeFamily = sanitizeCssFamily(family);
    if (!safeFamily || isGenericFamily(safeFamily) || isLikelyJunkFamily(safeFamily)) continue;
    let emitted = 0;
    for (const font of groupFonts) {
      const file = copyFont(font);
      if (!file) continue;
      const ext = path.extname(file).replace('.', '').toLowerCase();
      const format = FORMAT_BY_EXT[ext] ?? 'woff2';
      blocks.push(
        [
          '@font-face {',
          `  font-family: '${safeFamily}';`,
          `  src: url('${urlPrefix}/${file}') format('${format}');`,
          `  font-weight: ${font.weight && font.weight.length > 0 ? font.weight : '100 900'};`,
          `  font-style: ${font.style === 'italic' ? 'italic' : 'normal'};`,
          '  font-display: swap;',
          '}',
        ].join('\n'),
      );
      emitted += 1;
      fontCount += 1;
    }
    if (emitted > 0) servedFamilies.add(safeFamily);
  }

  return {
    css: blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '',
    fontCount,
    fallbackCount,
    families: [...servedFamilies],
    files: copied,
  };
}