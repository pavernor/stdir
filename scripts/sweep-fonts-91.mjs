#!/usr/bin/env node
/**
 * Fast font asset sweep over the Bench-93 cohort (Fase 4.5, Tahap 1 + 3).
 *
 * Unlike the full Playwright probe, this script only:
 *   1. opens each target for a few seconds until `document.fonts.ready`,
 *   2. intercepts every .woff2/.woff/.otf/.ttf network response and persists the
 *      binary into `runs/bench/{slug}/assets/fonts/`,
 *   3. measures Canvas2D TextMetrics for every family that actually renders text
 *      so the compiler can synthesise a metric-clone fallback (@font-face with
 *      size-adjust / ascent-override / descent-override) when a font cannot be
 *      downloaded (CORS/opaque responses, iframe isolation, bitmap text).
 *
 * It never touches `trace.json` / `stdir*.json`, so it is safe to run while LLM
 * extraction waves are still writing their `stdir-llm-raw.json` outputs.
 *
 * Usage:
 *   node scripts/sweep-fonts-91.mjs [--workers 4] [--limit 91] [--channel chrome]
 *                                   [--only slugA,slugB] [--force] [--site-timeout 45000]
 *                                   [--mode fonts|text-widths|both]
 *
 * `--mode text-widths` merges reference glyph-run widths (Range API) into the
 * existing manifests without re-downloading font binaries - the reference side
 * of the Glyph Box Parity (GBP) metric introduced in Fase 4.5, Tahap 5.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const BENCH = 'benchmarks/awwwards_nominees.json';
const OUT_BASE = 'runs/bench';
const FONT_URL_RE = /\.(woff2|woff|otf|ttf)(\?.*)?$/i;
const MAX_ASSET_BYTES = 30 * 1024 * 1024;

function parseArgs(argv) {
  const options = {
    workers: 4,
    limit: 93,
    channel: 'chrome',
    only: null,
    force: false,
    siteTimeout: 45000,
    quiet: false,
    mode: 'both',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    const eq = token.indexOf('=');
    let flag = token;
    let value = null;
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    }
    const next = () => {
      if (value !== null) return value;
      i += 1;
      return argv[i];
    };
    if (flag === '--workers') options.workers = Number(next());
    else if (flag === '--limit') options.limit = Number(next());
    else if (flag === '--channel') options.channel = next();
    else if (flag === '--only') options.only = String(next()).split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--site-timeout') options.siteTimeout = Number(next());
    else if (flag === '--mode') options.mode = String(next());
    else if (flag === '--force') options.force = true;
    else if (flag === '--quiet') options.quiet = true;
  }
  return options;
}

function slugify(url) {
  return String(url).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function sanitizeAssetName(url, existing) {
  const clean = url.split('?')[0] ?? url;
  const base = clean.split('/').pop() || 'asset.woff2';
  let name = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  if (!name || name === '.' || name === '..') name = 'asset.woff2';
  if (existing.has(name)) {
    const hash = createHash('sha1').update(url).digest('hex').slice(0, 8);
    name = `${hash}_${name}`;
  }
  existing.add(name);
  return name;
}

const WEIGHT_TOKENS = [
  [/extralight|ultralight|extra-light|ultra-light/i, 200],
  [/thin|hairline/i, 100],
  [/semibold|semi-bold|demibold|demi-bold|demi/i, 600],
  [/extrabold|ultrabold|extra-bold|ultra-bold/i, 800],
  [/black|heavy/i, 900],
  [/bold/i, 700],
  [/medium/i, 500],
  [/light/i, 300],
  [/regular|normal|book|roman/i, 400],
];

/** Infer `{ family, weight, style }` from a font URL (path + file name). */
export function inferFontMeta(url) {
  const clean = url.split('?')[0] ?? url;
  const base = (clean.split('/').pop() || '').replace(/\.(woff2|woff|otf|ttf)$/i, '');
  const segments = clean.split('/').filter(Boolean);
  const isGoogleFonts = /fonts\.gstatic\.com/i.test(clean);
  const isVariable = /variable|\[wght\]|wght|vf\b/i.test(base);

  let family = '';
  if (isGoogleFonts) {
    // https://fonts.gstatic.com/s/<family-slug>/v<N>/<hash>.woff2
    const idx = segments.findIndex((segment) => segment === 's');
    const slug = idx >= 0 ? segments[idx + 1] : '';
    if (slug) family = slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  if (!family) {
    let stem = base.replace(/[_]+/g, ' ');
    // Insert spaces at camelCase boundaries, then strip weight/style tokens and hashes.
    stem = stem
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b(thin|hairline|extralight|ultralight|semibold|demibold|extrabold|ultrabold|black|heavy|bold|medium|light|regular|normal|book|roman|italic|oblique|variable|var|vf|wght|wdth|slnt|opsz|display|text|ui)\b/gi, ' ')
      .replace(/\b\d{3,4}\b/g, ' ')
      .replace(/[^a-zA-Z0-9 ]+/g, ' ')
      .trim();
    const words = stem.split(/\s+/).filter((w) => w.length > 1 && !/^[A-Za-z0-9]{14,}$/.test(w));
    if (words.length > 0) {
      family = words
        .slice(0, 4)
        .join(' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }

  let weight = isVariable ? '100 900' : null;
  if (!weight) {
    for (const [re, value] of WEIGHT_TOKENS) {
      if (re.test(base)) {
        weight = String(value);
        break;
      }
    }
  }
  if (!weight) {
    // Numeric weights in file names, e.g. clash-display-600.woff2 -> 600.
    const numeric = /(?:^|[^0-9])([1-9]00)(?:[^0-9]|$)/.exec(base);
    if (numeric) weight = numeric[1];
  }
  // Unknown weight → variable range is the safe superset for a single file.
  if (!weight) weight = '100 900';

  const style = /italic|oblique/i.test(base) ? 'italic' : 'normal';
  return { family: family.slice(0, 60), weight, style };
}

function captureFonts(page, outDir) {
  const fonts = [];
  const seen = new Set();
  const names = new Set();

  page.on('response', (response) => {
    const url = response.url();
    if (!/^https?:/i.test(url) || !FONT_URL_RE.test(url)) return;
    if (seen.has(url)) return;
    seen.add(url);
    void (async () => {
      try {
        if (response.status() !== 200) return;
        const headerLength = Number.parseInt(response.headers()['content-length'] ?? '0', 10);
        if (Number.isFinite(headerLength) && headerLength > MAX_ASSET_BYTES) return;
        const body = await response.body();
        if (!body || body.byteLength === 0 || body.byteLength > MAX_ASSET_BYTES) return;
        const name = sanitizeAssetName(url, names);
        const absolute = path.join(outDir, 'assets', 'fonts', name);
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, body);
        const meta = inferFontMeta(url);
        fonts.push({
          url,
          path: path.posix.join('assets', 'fonts', name),
          bytes: body.byteLength,
          family: meta.family,
          weight: meta.weight,
          style: meta.style,
        });
      } catch {
        /* a blocked/opaque font response must never fail the sweep */
      }
    })();
  });

  return fonts;
}

/**
 * In-page Canvas2D measurement of every family that actually renders text.
 * Returns per-family metrics relative to a locally available fallback (Arial).
 */
async function measureFontMetrics(page) {
  return page.evaluate(async () => {
    const PROBE = 'Hamburgefonstiv 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz';
    const FALLBACK_STACK = 'Arial, Helvetica, sans-serif';
    const MAX_SPECS = 24;

    const familyCounts = new Map();
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const text = (el.innerText ?? el.textContent ?? '').trim();
      if (text.length < 2) continue;
      const cs = getComputedStyle(el);
      const family = (cs.fontFamily || '').split(',')[0].replace(/["']/g, '').trim();
      if (!family) continue;
      const weight = Number.parseInt(cs.fontWeight, 10) || 400;
      const key = `${family}|${weight}|${cs.fontStyle}`;
      const entry = familyCounts.get(key) ?? { family, weight, style: cs.fontStyle, count: 0 };
      entry.count += Math.min(200, text.length);
      familyCounts.set(key, entry);
    }

    const specs = [...familyCounts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_SPECS);

    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return { measurable: false, families: {} };

    const measure = (fontSpec) => {
      ctx.font = fontSpec;
      const metrics = ctx.measureText(PROBE);
      return {
        width: metrics.width,
        ascent: Number.isFinite(metrics.fontBoundingBoxAscent)
          ? metrics.fontBoundingBoxAscent
          : metrics.actualBoundingBoxAscent,
        descent: Number.isFinite(metrics.fontBoundingBoxDescent)
          ? metrics.fontBoundingBoxDescent
          : metrics.actualBoundingBoxDescent,
        source: Number.isFinite(metrics.fontBoundingBoxAscent) ? 'fontBoundingBox' : 'actualBoundingBox',
      };
    };

    const fallback = measure(`400 100px ${FALLBACK_STACK}`);
    const out = {};

    for (const spec of specs) {
      try {
        const quote = `"${spec.family.replace(/"/g, '')}"`;
        let available = false;
        try {
          available = document.fonts.check(`${spec.style} ${spec.weight} 100px ${quote}`);
          if (available) await document.fonts.load(`${spec.style} ${spec.weight} 100px ${quote}`, PROBE);
        } catch {
          available = false;
        }
        const target = measure(`${spec.style} ${spec.weight} 100px ${quote}, ${FALLBACK_STACK}`);
        if (target.width <= 0) continue;
        out[spec.family] = out[spec.family] ?? { specs: [], available: false };
        out[spec.family].available = out[spec.family].available || available;
        out[spec.family].specs.push({
          weight: spec.weight,
          style: spec.style,
          count: spec.count,
          widthRatio: Math.round((target.width / fallback.width) * 10000) / 10000,
          ascentRatio: Math.round((target.ascent / 100) * 10000) / 10000,
          descentRatio: Math.round((target.descent / 100) * 10000) / 10000,
          precision: target.source,
        });
      } catch {
        /* skip unmeasurable family */
      }
    }
    return { measurable: true, fallbackStack: FALLBACK_STACK, families: out };
  });
}

const FONT_READY_JS = () =>
  Promise.race([
    document.fonts.ready.then(() => 'ready'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 4000)),
  ]);

/**
 * URL -> {family, weight, style} mapping read from same-origin CSSOM
 * `@font-face` rules. This is the authoritative mapping for sites that serve
 * obfuscated font file names (e.g. `zR08kXjSVGyhbcTj.woff2`).
 */
async function collectFontFaceRules(page) {
  return page.evaluate(() => {
    const FONT_FACE = 5;
    const map = {};
    const isFontFace = (rule) => rule && (rule.type === FONT_FACE || rule.constructor?.name === 'CSSFontFaceRule');

    const walk = (rules, baseHref) => {
      if (!rules) return;
      for (const rule of Array.from(rules)) {
        if (isFontFace(rule)) {
          const style = rule.style;
          if (!style) continue;
          const family = (style.getPropertyValue('font-family') || style.fontFamily || '')
            .replace(/["']/g, '').trim();
          if (!family) continue;
          const weight = (style.getPropertyValue('font-weight') || style.fontWeight || '').trim() || '100 900';
          const fontStyle = (style.getPropertyValue('font-style') || style.fontStyle || '').trim() || 'normal';
          const src = style.getPropertyValue('src') || style.src || '';
          if (!src) continue;
          for (const match of src.matchAll(/url\((['"]?)([^'")]+)\1\)/g)) {
            try {
              const url = new URL(match[2], baseHref || document.baseURI).href;
              map[url] = { family, weight, style: fontStyle };
            } catch {
              /* skip malformed url() */
            }
          }
        } else if (rule.cssRules) {
          walk(rule.cssRules, baseHref);
        }
      }
    };

    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules, sheet.href || document.baseURI);
      } catch {
        /* cross-origin stylesheets are not readable - fall back to URL inference */
      }
    }
    return map;
  });
}

function applyFontFaceRule(font, fontFaceMap) {
  const rule = fontFaceMap[font.url] ?? fontFaceMap[(font.url ?? '').split('?')[0]];
  if (!rule || !rule.family) return font;
  return {
    ...font,
    family: rule.family,
    weight: rule.weight || font.weight,
    style: rule.style || font.style,
    metaSource: 'cssom',
  };
}

/**
 * Reference-side glyph-run widths (Range API) keyed by `"<fontSizePx>|<text>"`.
 * These are the ground-truth `w_reference` values for the GBP metric
 * (`computeGBP` for size-aware parity, `computeGBPEm` for em-normalised parity).
 */
async function measureTextWidths(page) {
  return page.evaluate(() => {
    const MAX_KEYS = 400;
    const MAX_TEXT = 160;
    const normalize = (value) => value.replace(/\s+/g, ' ').trim();
    const collected = new Map();
    let multiLineSkipped = 0;

    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const direct = Array.from(el.childNodes).filter(
        (node) => node.nodeType === 3 && node.nodeValue && node.nodeValue.trim().length > 0,
      );
      if (direct.length === 0) continue;
      const text = normalize(direct.map((node) => node.nodeValue).join(''));
      if (text.length < 2 || text.length > MAX_TEXT) continue;
      const cs = getComputedStyle(el);
      const fontSize = Number.parseFloat(cs.fontSize) || 0;
      if (fontSize <= 0) continue;
      try {
        const range = document.createRange();
        range.setStartBefore(direct[0]);
        range.setEndAfter(direct[direct.length - 1]);
        const rect = range.getBoundingClientRect();
        if (!rect || rect.width <= 0) continue;
        // GBP compares single-line glyph runs; wrapped text measures its union
        // box (a layout artifact, not a font metric) and is skipped.
        const lineHeight = Number.parseFloat(cs.lineHeight) || fontSize * 1.2;
        const lines = lineHeight > 0 ? Math.round((rect.height + 1) / lineHeight) : 1;
        if (lines > 1) {
          multiLineSkipped += 1;
          continue;
        }
        const key = `${Math.round(fontSize)}|${text}`;
        const bucket = collected.get(key) ?? [];
        bucket.push(Math.round(rect.width * 100) / 100);
        collected.set(key, bucket);
      } catch {
        /* detached nodes / shadow roots are skipped */
      }
      if (collected.size >= MAX_KEYS) break;
    }

    const out = {};
    for (const [key, widths] of collected) {
      const sorted = [...widths].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 1
        ? sorted[middle]
        : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
      out[key] = Math.round(median * 100) / 100;
    }
    return { widths: out, multiLineSkipped };
  });
}

async function sweepSite(browser, entry, options) {
  const url = entry.live_url;
  const slug = entry.slug && entry.slug.length > 0 ? entry.slug : slugify(url);
  const outDir = path.join(OUT_BASE, slug);
  const manifestPath = path.join(outDir, 'assets', 'manifest.json');
  const started = Date.now();

  let previous = null;
  if (existsSync(manifestPath)) {
    try {
      previous = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch {
      previous = null;
    }
  }
  const alreadyDone = !options.force && (
    (options.mode === 'fonts' && previous && Array.isArray(previous.fonts) && previous.fonts.length > 0)
    || (options.mode === 'text-widths' && previous && previous.textWidths
      && Object.keys(previous.textWidths).length > 0)
    || (options.mode === 'font-meta' && previous && previous.fontFaceRules
      && Object.keys(previous.fontFaceRules).length > 0)
    || (options.mode === 'both' && previous && Array.isArray(previous.fonts) && previous.fonts.length > 0
      && previous.textWidths && Object.keys(previous.textWidths).length > 0)
  );
  if (alreadyDone) {
    return { slug, status: 'skipped', fonts: previous.fonts?.length ?? 0, bytes: 0, measuredFamilies: 0, textWidths: Object.keys(previous.textWidths ?? {}).length, cssomRules: Object.keys(previous.fontFaceRules ?? {}).length, ms: 0, error: null };
  }
  const wantFonts = options.mode === 'fonts' || options.mode === 'both';
  const wantTextWidths = options.mode === 'text-widths' || options.mode === 'both';
  const wantFontMeta = options.mode === 'font-meta' || wantFonts;

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    reducedMotion: 'no-preference',
    colorScheme: 'light',
  });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  const captured = wantFonts ? captureFonts(page, outDir) : [];
  page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined));

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: options.siteTimeout });
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
    await page.evaluate(FONT_READY_JS).catch(() => undefined);

    // Nudge lazy text/font loaders with a few scroll positions.
    for (const progress of [0.25, 0.6, 0.95, 0]) {
      try {
        await page.evaluate(
          (p) => window.scrollTo(0, p * Math.max(0, document.documentElement.scrollHeight - innerHeight)),
          progress,
        );
        await page.waitForTimeout(350);
      } catch {
        /* scroll failures are non-fatal */
      }
    }
    await page.evaluate(FONT_READY_JS).catch(() => undefined);
    await page.waitForTimeout(400);

    let fontFaceMap = {};
    if (wantFontMeta) {
      try {
        fontFaceMap = await collectFontFaceRules(page);
      } catch {
        /* CSSOM may be unreadable (cross-origin) - URL inference stays in charge */
      }
    }

    let metrics = { measurable: false, families: {} };
    if (wantFonts) {
      try {
        metrics = await measureFontMetrics(page);
      } catch {
        /* metrics are optional insurance */
      }
    }

    let textWidths = {};
    let multiLineSkipped = 0;
    if (wantTextWidths) {
      try {
        const measured = await measureTextWidths(page);
        textWidths = measured.widths ?? {};
        multiLineSkipped = measured.multiLineSkipped ?? 0;
      } catch {
        /* glyph-run measurement is optional for sites without legible text */
      }
    }

    // Give in-flight response handlers a moment to finish writing binaries.
    await page.waitForTimeout(600);

    const fonts = (wantFonts ? [...captured] : (previous?.fonts ?? []))
      .map((font) => applyFontFaceRule(font, fontFaceMap));
    const manifest = {
      generatedAt: new Date().toISOString(),
      source: 'sweep-fonts-91',
      url,
      models: Array.isArray(previous?.models) ? previous.models : [],
      fonts,
      fontMetrics: wantFonts ? (metrics.families ?? {}) : (previous?.fontMetrics ?? {}),
      fontMetricsMeta: wantFonts
        ? {
            measurable: Boolean(metrics.measurable),
            fallbackStack: metrics.fallbackStack ?? 'Arial, Helvetica, sans-serif',
          }
        : (previous?.fontMetricsMeta ?? { measurable: false }),
      ...(wantFontMeta && Object.keys(fontFaceMap).length > 0
        ? { fontFaceRules: fontFaceMap, fontFaceRulesCount: Object.keys(fontFaceMap).length }
        : previous?.fontFaceRules
          ? { fontFaceRules: previous.fontFaceRules, fontFaceRulesCount: previous.fontFaceRulesCount }
          : {}),
      ...(wantTextWidths
        ? {
            textWidths,
            textWidthsCount: Object.keys(textWidths).length,
            textWidthsMeta: { measuredAt: new Date().toISOString(), viewport: [1440, 900], multiLineSkipped },
          }
        : previous?.textWidths
          ? { textWidths: previous.textWidths, textWidthsCount: previous.textWidthsCount, textWidthsMeta: previous.textWidthsMeta }
          : {}),
    };
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

    const fontCount = manifest.fonts.length;
    const bytes = (wantFonts ? captured : manifest.fonts).reduce((sum, font) => sum + (font.bytes ?? 0), 0);
    const textWidthsCount = Object.keys(manifest.textWidths ?? {}).length;
    const cssomRules = Object.keys(manifest.fontFaceRules ?? {}).length;
    return {
      slug,
      status: options.mode === 'font-meta'
        ? (fontCount > 0 ? 'meta-ok' : 'meta-empty')
        : wantFonts
          ? (fontCount > 0 ? 'ok' : 'no-fonts')
          : (textWidthsCount > 0 ? 'text-ok' : 'text-empty'),
      fonts: fontCount,
      bytes,
      measuredFamilies: Object.keys(manifest.fontMetrics ?? {}).length,
      textWidths: textWidthsCount,
      cssomRules,
      ms: Date.now() - started,
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Persist whatever was captured even when navigation failed late.
    const fonts = [...captured];
    try {
      if (wantFonts && fonts.length > 0) {
        await fs.mkdir(path.dirname(manifestPath), { recursive: true });
        await fs.writeFile(manifestPath, JSON.stringify({
          generatedAt: new Date().toISOString(),
          source: 'sweep-fonts-91',
          url,
          models: Array.isArray(previous?.models) ? previous.models : [],
          fonts,
          fontMetrics: {},
          fontMetricsMeta: { measurable: false },
          ...(previous?.textWidths ? { textWidths: previous.textWidths } : {}),
        }, null, 2));
      }
    } catch {
      /* manifest persistence is best-effort on the error path */
    }
    return {
      slug,
      status: fonts.length > 0 ? 'partial' : 'error',
      fonts: wantFonts ? fonts.length : (previous?.fonts?.length ?? 0),
      bytes: 0,
      measuredFamilies: 0,
      textWidths: Object.keys(previous?.textWidths ?? {}).length,
      ms: Date.now() - started,
      error: message,
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const raw = JSON.parse(await fs.readFile(BENCH, 'utf8'));
  let targets = raw
    .filter((entry) => typeof entry?.live_url === 'string' && /^https?:\/\//i.test(entry.live_url))
    .slice(0, options.limit);
  if (options.only && options.only.length > 0) {
    const wanted = new Set(options.only);
    targets = targets.filter((entry) => wanted.has(entry.slug) || wanted.has(slugify(entry.live_url)));
  }

  console.log(`[sweep] targets=${targets.length} workers=${options.workers} channel=${options.channel} force=${options.force}`);
  const results = [];
  let cursor = 0;
  const started = Date.now();

  const workers = Array.from({ length: Math.max(1, options.workers) }, (_, workerIndex) => (async () => {
    const browser = await chromium.launch({
      headless: true,
      channel: options.channel || undefined,
      args: ['--hide-scrollbars'],
    });
    try {
      while (cursor < targets.length) {
        const entry = targets[cursor];
        cursor += 1;
        if (!entry?.live_url) continue;
        const result = await sweepSite(browser, entry, options);
        results.push(result);
        if (!options.quiet) {
          const detail = result.error
            ? ` err=${result.error.slice(0, 70)}`
            : ` metrics=${result.measuredFamilies ?? 0} textKeys=${result.textWidths ?? 0} cssom=${result.cssomRules ?? 0}`;
          console.log(`[sweep] w${workerIndex} ${result.status.padEnd(8)} ${result.slug.padEnd(32)} fonts=${result.fonts} bytes=${result.bytes} ${result.ms}ms${detail}`);
        }
      }
    } finally {
      await browser.close().catch(() => undefined);
    }
  })());

  await Promise.all(workers);

  const withFonts = results.filter((r) => r.fonts > 0);
  const withTextWidths = results.filter((r) => (r.textWidths ?? 0) > 0);
  const withCssom = results.filter((r) => (r.cssomRules ?? 0) > 0);
  const coverage = targets.length > 0 ? withFonts.length / targets.length : 0;
  const textCoverage = targets.length > 0 ? withTextWidths.length / targets.length : 0;
  const totalBytes = withFonts.reduce((sum, r) => sum + (r.bytes || 0), 0);
  const totalTextKeys = withTextWidths.reduce((sum, r) => sum + (r.textWidths ?? 0), 0);
  const summary = {
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    targets: targets.length,
    withFonts: withFonts.length,
    coverage: Math.round(coverage * 1000) / 1000,
    withTextWidths: withTextWidths.length,
    textWidthsCoverage: Math.round(textCoverage * 1000) / 1000,
    totalTextKeys,
    withCssom: withCssom.length,
    totalCssomRules: withCssom.reduce((sum, r) => sum + (r.cssomRules ?? 0), 0),
    totalBytes,
    elapsedMs: Date.now() - started,
    results: [...results].sort((a, b) => a.slug.localeCompare(b.slug)),
  };
  await fs.mkdir(OUT_BASE, { recursive: true });
  await fs.writeFile(path.join(OUT_BASE, '_font-sweep-summary.json'), JSON.stringify(summary, null, 2));

  console.log('');
  console.log(`[sweep] done in ${Math.round((Date.now() - started) / 1000)}s`);
  console.log(`[sweep] sites with >=1 font file: ${withFonts.length}/${targets.length} (${(coverage * 100).toFixed(1)}%)`);
  console.log(`[sweep] sites with reference text widths: ${withTextWidths.length}/${targets.length} (${(textCoverage * 100).toFixed(1)}%, ${totalTextKeys} keys)`);
  console.log(`[sweep] sites with readable CSSOM @font-face rules: ${withCssom.length}/${targets.length} (${summary.totalCssomRules} rules)`);
  console.log(`[sweep] total font bytes: ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
  console.log(`[sweep] summary: ${path.join(OUT_BASE, '_font-sweep-summary.json')}`);
  if (options.mode !== 'text-widths' && coverage < 0.85) {
    console.log('[sweep] WARNING: coverage below the 85% success indicator');
  }
}

import { pathToFileURL } from 'node:url';

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {
  void main().catch((error) => {
    console.error(`[sweep] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
  });
}