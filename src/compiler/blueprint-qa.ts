/**
 * Deterministic Desktop (1440×900) + Mobile (390×844) Usability & Content QA Gate
 * for compiled `design-intent/1.0` webpages.
 *
 * Hard gates (all verified with instant scroll + real runtime font measurement):
 *   1. hero_above_fold       — H1 top < 45% of desktop viewport height & fully visible above fold
 *   2. zero_mobile_overflow  — at 390×844, document scrollWidth <= 390 AND zero visible text right > 390
 *   3. scroll_stops_accurate — instant scrollTo reaches every target section coordinate within <= 2px
 *   4. zero_nav_overlap      — zero headings colliding with fixed .topbar at real reached section tops
 *   5. zero_meta_copy_leak   — zero hex pairs, "display contrast", "scroll choreography", "design-intent"
 *   6. zero_placeholder_copy — zero "— Study 1/2/3", "Feature 1", "Section 3", "Lorem ipsum"
 *   7. zero_blank_sections   — every rendered section has visible content height & non-blank framing
 *   8. real_fonts_loaded     — BOTH requested displayFamily AND bodyFamily actually render as real
 *                              loaded/installed typefaces (verified via document.fonts + canvas glyph
 *                              metrics vs generic fallbacks; rejects hallucinated names like
 *                              "Kuro Studio Mono" or "Work Sans Pro")
 *
 * Two further gates apply to pages rendered by a Compositional Design Grammar (body carries a
 * `data-grammar` other than `swiss_monograph`; the legacy Swiss renderer is a frozen baseline and
 * is never failed by them):
 *   9. wcag_aa_contrast       — every visible text node meets WCAG 2.1 AA against its effective
 *                              background (4.5:1, or 3:1 for large text); text over imagery is
 *                              reported as not checkable rather than guessed
 *  10. mobile_menu_operable   — at 390px the header's menu button is visible with an accessible
 *                              name, opens its panel (aria-expanded, links visible), Escape closes
 *                              it and returns focus to the button
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright';
import { isMetaCopyLeak } from './blueprint-compiler.js';

export interface QaCheckResult {
  id: string;
  passed: boolean;
  detail: string;
}

export interface BlueprintQaReport {
  passed: boolean;
  failedChecks: string[];
  checks: QaCheckResult[];
  desktop: {
    viewport: [number, number];
    scrollHeight: number;
    h1Top: number | null;
    h1Bottom: number | null;
    navHeight: number;
    navOverlapCount: number;
    maxScrollErrorPx: number;
    sectionShots: string[];
    displayFontRequested: string;
    bodyFontRequested: string;
    /** Load attempts the gate needed (1 = first try; up to 4 when a webfont was slow to arrive). */
    fontAttempts?: number;
    displayFontLoaded: boolean;
    bodyFontLoaded: boolean;
    loadedWebfonts: string[];
  };
  mobile: {
    viewport: [number, number];
    scrollWidth: number;
    clientWidth: number;
    overflowElements: Array<{ tag: string; text: string; right: number }>;
    clippedElements: Array<{ tag: string; text: string; scrollWidth: number; clientWidth: number }>;
    fullScreenshot: string;
  };
  content: {
    metaCopyLeaks: string[];
    placeholderMatches: string[];
    visibleWordCount: number;
  };
  /** Grammar pages only (null on legacy pages): WCAG AA contrast audit of visible text. */
  contrast?: {
    checked: number;
    minRatio: number | null;
    notCheckable: number;
    offenders: Array<{ selector: string; text: string; ratio: number; required: number }>;
  } | null;
  /** Grammar pages only (null on legacy pages): mobile menu behaviour at 390px. */
  menu?: {
    buttonVisible: boolean;
    accessibleName: string;
    initiallyHidden: boolean;
    opens: boolean;
    expandedWhenOpen: boolean;
    linksVisible: number;
    escapeCloses: boolean;
    focusReturned: boolean;
  } | null;
}

const PLACEHOLDER_RE = /—\s*Study\s+\d+\b|\bFeature\s+[1-9]\b|\bSection\s+[1-9]\b|\bLorem\s+ipsum\b/i;

/**
 * Bundlers with `keepNames` (tsx/esbuild) inject `__name(fn, "name")` calls around every nested
 * function that is serialised into `page.evaluate`. The page has no such helper, so provide a
 * no-op before any page script runs. (The alternative — hand-inlining every loop inside the
 * evaluate callbacks — is what made the original gates hard to extend.)
 */
async function addRuntimeShim(ctx: import('playwright').BrowserContext): Promise<void> {
  await ctx.addInitScript(() => {
    (window as unknown as { __name: unknown }).__name = (fn: unknown): unknown => fn;
  });
}

export interface QaOptions {
  /** Load the page from this URL instead of `file://<htmlPath>` (a built Vite app uses ES-module scripts, which browsers refuse over file://). */
  url?: string;
  /**
   * Test hook: called with every browser context the harness creates, before it navigates. Used to
   * inject network faults deterministically (e.g. abort the first webfont request) when testing
   * that `real_fonts_loaded` retries transient failures but never passes a truly missing face.
   */
  onContext?: (ctx: import('playwright').BrowserContext) => Promise<void>;
}

export async function runBlueprintQa(
  browser: Browser,
  htmlPath: string,
  outDir: string,
  opts: QaOptions = {},
): Promise<BlueprintQaReport> {
  const qaDir = path.join(outDir, 'qa');
  fs.mkdirSync(qaDir, { recursive: true });
  const pageUrl = opts.url ?? `file://${path.resolve(htmlPath)}`;

  // 1) Desktop audit (1440×900) + verified instant-scroll section screenshots
  const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await addRuntimeShim(deskCtx);
  if (opts.onContext) await opts.onContext(deskCtx);
  const deskPage = await deskCtx.newPage();
  await deskPage.goto(pageUrl, { waitUntil: 'load' });

  const deskMetrics = await deskPage.evaluate(async () => {
    const cleanName = (n: string | null): string => (n || '').trim().replace(/^['"]|['"]$/g, '');
    const dispReq = cleanName(document.body.getAttribute('data-display-font-requested'));
    const bodyReq = cleanName(document.body.getAttribute('data-body-font-requested'));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const sample = 'Architecture of Light 0123456789 WMmwilQ&';
    // A face is "available" when its glyph metrics differ from every generic fallback.
    const faceReady = (name: string): boolean => {
      if (!ctx || !name) return false;
      for (const base of ['sans-serif', 'serif', 'monospace']) {
        ctx.font = `48px ${base}`;
        const baseW = ctx.measureText(sample).width;
        ctx.font = `48px "${name}", ${base}`;
        if (Math.abs(ctx.measureText(sample).width - baseW) > 0.5) return true;
      }
      return false;
    };
    const isLoaded = (name: string): boolean =>
      Array.from(document.fonts ?? []).some((f) => f.status === 'loaded' && cleanName(f.family).toLowerCase() === name.toLowerCase());
    // A webfont fetch can fail transiently under CPU/network contention (one page in the corpus
    // failed "Space Grotesk MISSING" and passed when re-run alone). A FontFace whose fetch failed
    // never refetches on its own — fonts.load() just resolves — so each retry re-attaches the
    // font stylesheets (new @font-face rules, new fetches) before asking for the faces again.
    // Deterministic proof: blueprint-qa.test.ts aborts the first N font requests.
    const reattachFontSheets = async (attempt: number): Promise<void> => {
      const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href*="fonts.googleapis.com"]'));
      await Promise.all(
        links.map(
          (link) =>
            new Promise<void>((resolve) => {
              const fresh = link.cloneNode(true) as HTMLLinkElement;
              try {
                const u = new URL(link.href);
                u.searchParams.set('__qa_retry', String(attempt));
                fresh.href = u.toString();
              } catch {
                /* keep the original href */
              }
              fresh.addEventListener('load', () => resolve());
              fresh.addEventListener('error', () => resolve());
              setTimeout(resolve, 4000);
              link.replaceWith(fresh);
            }),
        ),
      );
      await document.fonts.ready;
    };
    let fontAttempts = 0;
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
      for (let attempt = 0; attempt < 4; attempt++) {
        fontAttempts = attempt + 1;
        const pending = [dispReq, bodyReq].filter(Boolean).filter((n) => !isLoaded(n) && !faceReady(n));
        if (pending.length === 0) break;
        if (attempt > 0) await reattachFontSheets(attempt);
        await Promise.all(pending.map((n) => document.fonts.load(`48px "${n}"`).catch(() => null)));
        await document.fonts.ready;
        await new Promise<void>((r) => setTimeout(r, 700));
      }
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

    const h1 = document.querySelector('h1');
    const h1r = h1 ? h1.getBoundingClientRect() : null;
    const nav = document.querySelector('header.topbar');
    const navH = nav ? nav.getBoundingClientRect().height : 0;

    // Collect visible text nodes for meta-copy / placeholder checks
    const textEls = Array.from(
      document.querySelectorAll('main h1, main h2, main h3, main p, main a, main span, footer h2, footer p, footer a'),
    );
    const texts: string[] = [];
    for (const el of textEls) {
      const t = (el.textContent || '').trim();
      if (t) texts.push(t);
    }

    const sections = Array.from(document.querySelectorAll('main > section, main > footer')).map((el, i) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.id || `sec_${i}`,
        top: Math.round(r.top + window.scrollY),
        height: Math.round(r.height),
        hasContent: (el.textContent || '').trim().length > 0 || el.querySelectorAll('svg, img').length > 0,
      };
    });

    // Real runtime font verification: check document.fonts loaded faces AND canvas glyph width delta
    // against generic fallbacks (catches hallucinated names like "Kuro Studio Mono" or "Work Sans Pro"!)
    const loadedWebfonts = Array.from(document.fonts ?? [])
      .filter((f) => f.status === 'loaded')
      .map((f) => f.family.replace(/^['"]|['"]$/g, '').trim());
    const loadedSet = new Set(loadedWebfonts.map((s) => s.toLowerCase()));

    const h1Req = h1 ? cleanName(getComputedStyle(h1).fontFamily.split(',')[0] ?? '') : '';
    const bodyCssReq = cleanName(getComputedStyle(document.body).fontFamily.split(',')[0] ?? '');
    const displayRequested = dispReq || h1Req;
    const bodyRequested = bodyReq || bodyCssReq;

    // Available = declared loaded to document.fonts OR distinguishable from the generic fallbacks
    // by canvas glyph metrics (also covers faces installed on the machine).
    const fontLoadedFlags: boolean[] = [];
    for (const requestedName of [displayRequested, bodyRequested]) {
      fontLoadedFlags.push(Boolean(requestedName) && (loadedSet.has(requestedName.toLowerCase()) || faceReady(requestedName)));
    }

    // WCAG 2.1 AA contrast audit (grammar pages): visible text vs its effective background.
    const isGrammarPage =
      document.body.hasAttribute('data-grammar') && document.body.getAttribute('data-grammar') !== 'swiss_monograph';
    const contrastOffenders: Array<{ selector: string; text: string; ratio: number; required: number }> = [];
    let contrastChecked = 0;
    let contrastNotCheckable = 0;
    let contrastMinRatio: number | null = null;
    if (isGrammarPage) {
      const parse = (c: string): number[] => {
        const m = /rgba?\(([^)]+)\)/i.exec(c);
        if (!m) return [0, 0, 0, 0];
        const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
        return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p.length > 3 ? (p[3] ?? 1) : 1];
      };
      const lum = (c: number[]): number => {
        const f = (v: number): number => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
      };
      const ratio = (a: number[], b: number[]): number => {
        const x = Math.max(lum(a), lum(b));
        const y = Math.min(lum(a), lum(b));
        return (x + 0.05) / (y + 0.05);
      };
      const over = (fg: number[], bg: number[]): number[] => [
        fg[0]! * fg[3]! + bg[0]! * (1 - fg[3]!),
        fg[1]! * fg[3]! + bg[1]! * (1 - fg[3]!),
        fg[2]! * fg[3]! + bg[2]! * (1 - fg[3]!),
        1,
      ];
      // Effective background: composite translucent ancestors over the first opaque one.
      // Anything sitting on a background image is "not checkable" — never assumed fine.
      const bgOf = (el: Element): number[] | null => {
        const layers: number[][] = [];
        for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement) {
          const cs = getComputedStyle(e);
          if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
          const c = parse(cs.backgroundColor);
          if (c[3]! > 0) {
            layers.push(c);
            if (c[3]! >= 0.999) break;
          }
        }
        let bg: number[] = [255, 255, 255, 1];
        for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i]!, bg);
        return bg;
      };
      const textEls = document.querySelectorAll(
        'main h1, main h2, main h3, main p, main a, main span, main mark, main summary, main button, footer h2, footer p, footer a, header.topbar a, header.topbar button, header.topbar span',
      );
      for (const el of Array.from(textEls)) {
        if (el.closest('[aria-hidden="true"]') || el.classList.contains('sr-only')) continue;
        const own = Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3)
          .map((n) => n.textContent ?? '')
          .join('')
          .trim();
        if (!own) continue;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.1 || r.width < 1 || r.height < 1) continue;
        const bg = bgOf(el);
        if (!bg) {
          contrastNotCheckable++;
          continue;
        }
        const fg = over(parse(cs.color), bg);
        const cr = ratio(fg, bg);
        const size = parseFloat(cs.fontSize);
        const weight = parseInt(cs.fontWeight, 10) || 400;
        const required = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
        contrastChecked++;
        if (contrastMinRatio === null || cr < contrastMinRatio) contrastMinRatio = cr;
        if (cr + 1e-6 < required) {
          const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
          contrastOffenders.push({ selector: el.tagName.toLowerCase() + (cls ? '.' + cls : ''), text: own.slice(0, 40), ratio: Math.round(cr * 100) / 100, required });
        }
      }
    }

    return {
      isGrammarPage,
      contrastOffenders,
      contrastChecked,
      contrastNotCheckable,
      contrastMinRatio,
      scrollHeight: document.documentElement.scrollHeight,
      maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      h1Top: h1r ? Math.round(h1r.top) : null,
      h1Bottom: h1r ? Math.round(h1r.bottom) : null,
      navHeight: Math.round(navH),
      texts,
      sections,
      displayFontRequested: displayRequested,
      bodyFontRequested: bodyRequested,
      fontAttempts,
      displayFontLoaded: fontLoadedFlags[0] ?? false,
      bodyFontLoaded: fontLoadedFlags[1] ?? false,
      loadedWebfonts: Array.from(new Set(loadedWebfonts)),
    };
  });

  // Scroll INSTANTLY to each section top, assert actualY matches target, check real topbar overlap, and screenshot
  const sectionShots: string[] = [];
  let navOverlapCount = 0;
  let maxScrollErrorPx = 0;

  for (let i = 0; i < deskMetrics.sections.length; i++) {
    const sec = deskMetrics.sections[i]!;
    const desiredY = i === 0 ? 0 : Math.max(0, sec.top - deskMetrics.navHeight - 8);
    const expectedY = Math.min(desiredY, deskMetrics.maxScroll);

    const actualY = await deskPage.evaluate(async (y) => {
      window.scrollTo({ top: y, left: 0, behavior: 'instant' as ScrollBehavior });
      window.dispatchEvent(new Event('scroll'));
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      return Math.round(window.scrollY);
    }, expectedY);

    maxScrollErrorPx = Math.max(maxScrollErrorPx, Math.abs(actualY - expectedY));

    const shotPath = path.join(qaDir, `desktop_sec_${i}_${sec.id.replace(/[^a-z0-9_-]/gi, '_')}.png`);
    await deskPage.screenshot({ path: shotPath, fullPage: false });
    sectionShots.push(shotPath);

    const overlaps = await deskPage.evaluate((secId) => {
      const nav = document.querySelector('header.topbar');
      const secEl = document.getElementById(secId);
      if (!nav || !secEl) return 0;
      const nr = nav.getBoundingClientRect();
      let hits = 0;
      for (const el of Array.from(secEl.querySelectorAll('h1, h2, h3'))) {
        const r = el.getBoundingClientRect();
        if (r.height > 2 && r.bottom > nr.top + 4 && r.top < nr.bottom - 4) {
          hits++;
        }
      }
      return hits;
    }, sec.id);
    navOverlapCount += overlaps;
  }

  // Capture full-page desktop overview from clean scrollY=0
  await deskPage.evaluate(async () => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
  await deskPage.screenshot({ path: path.join(qaDir, 'desktop-full.png'), fullPage: true });
  await deskCtx.close();

  // 2) Mobile audit (390×844)
  const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await addRuntimeShim(mobCtx);
  if (opts.onContext) await opts.onContext(mobCtx);
  const mobPage = await mobCtx.newPage();
  await mobPage.goto(pageUrl, { waitUntil: 'load' });
  await mobPage.evaluate(async () => {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await Promise.all(
      Array.from(document.images).map((img) => (img.complete ? Promise.resolve() : img.decode().catch(() => undefined))),
    );
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });

  const mobMetrics = await mobPage.evaluate(() => {
    const vw = window.innerWidth;
    const sw = document.documentElement.scrollWidth;
    const cw = document.documentElement.clientWidth;
    const overflowElements: Array<{ tag: string; text: string; right: number }> = [];
    const clippedElements: Array<{ tag: string; text: string; scrollWidth: number; clientWidth: number }> = [];

    for (const el of Array.from(
      document.querySelectorAll('header a, header .brand, main h1, main h2, main h3, main p, main a, footer h2, footer p, footer a'),
    )) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const txt = (el.textContent || '').trim().slice(0, 50);
      if (r.right > vw + 1.5 || r.left < -1.5) {
        overflowElements.push({ tag: el.tagName.toLowerCase(), text: txt, right: Math.round(r.right) });
      }
      if (!el.closest('header.topbar') && el.scrollWidth > el.clientWidth + 2) {
        clippedElements.push({
          tag: el.tagName.toLowerCase(),
          text: txt,
          scrollWidth: Math.round(el.scrollWidth),
          clientWidth: Math.round(el.clientWidth),
        });
      }
    }
    return { scrollWidth: sw, clientWidth: cw, overflowElements, clippedElements };
  });

  const mobFullShot = path.join(qaDir, 'mobile-full.png');
  await mobPage.screenshot({ path: mobFullShot, fullPage: true });

  // Grammar pages: drive the mobile menu like a user would (click → open → Escape → closed).
  const menu = await mobPage.evaluate(async () => {
    const isGrammarPage =
      document.body.hasAttribute('data-grammar') && document.body.getAttribute('data-grammar') !== 'swiss_monograph';
    if (!isGrammarPage) return null;
    const btn = document.querySelector('header.topbar .menu-toggle');
    const panel = document.getElementById('site-menu');
    if (!btn || !panel) return null;
    const button = btn as HTMLElement;
    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const tick = (): Promise<void> => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const accessibleName = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
    const buttonVisible = visible(button);
    const initiallyHidden = !visible(panel);
    button.click();
    await tick();
    const opens = visible(panel);
    const expandedWhenOpen = button.getAttribute('aria-expanded') === 'true';
    const linksVisible = Array.from(panel.querySelectorAll('a')).filter(visible).length;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    const escapeCloses = !visible(panel);
    const focusReturned = document.activeElement === button;
    return { buttonVisible, accessibleName, initiallyHidden, opens, expandedWhenOpen, linksVisible, escapeCloses, focusReturned };
  });
  await mobCtx.close();

  // 3) Content hygiene checks
  const metaCopyLeaks = Array.from(new Set(deskMetrics.texts.filter((t) => isMetaCopyLeak(t))));
  const placeholderMatches = Array.from(new Set(deskMetrics.texts.filter((t) => PLACEHOLDER_RE.test(t))));
  const visibleWordCount = deskMetrics.texts.join(' ').split(/\s+/).filter(Boolean).length;
  const blankSections = deskMetrics.sections.filter((s) => !s.hasContent || s.height < 40);

  const checks: QaCheckResult[] = [
    {
      id: 'hero_above_fold',
      passed:
        deskMetrics.h1Top !== null &&
        deskMetrics.h1Bottom !== null &&
        deskMetrics.h1Top >= deskMetrics.navHeight &&
        deskMetrics.h1Top <= 420 &&
        deskMetrics.h1Bottom <= 860,
      detail: `H1 top=${deskMetrics.h1Top}px, bottom=${deskMetrics.h1Bottom}px (nav=${deskMetrics.navHeight}px, target top<=420px, bottom<=860px)`,
    },
    {
      id: 'zero_mobile_overflow',
      passed:
        mobMetrics.scrollWidth <= mobMetrics.clientWidth &&
        mobMetrics.overflowElements.length === 0 &&
        mobMetrics.clippedElements.length === 0,
      detail: `390px scrollWidth=${mobMetrics.scrollWidth}/${mobMetrics.clientWidth}, overflowEls=${mobMetrics.overflowElements.length}, clippedEls=${mobMetrics.clippedElements.length}`,
    },
    {
      id: 'scroll_stops_accurate',
      passed: maxScrollErrorPx <= 2,
      detail: `max scroll error across ${deskMetrics.sections.length} section stops=${maxScrollErrorPx}px (target <=2px)`,
    },
    {
      id: 'zero_nav_overlap',
      passed: navOverlapCount === 0,
      detail: `section-top heading overlaps with fixed topbar=${navOverlapCount}`,
    },
    {
      id: 'zero_meta_copy_leak',
      passed: metaCopyLeaks.length === 0,
      detail:
        metaCopyLeaks.length === 0
          ? 'no hex/contrast/choreography leaks'
          : `leaks=${metaCopyLeaks.length}: "${metaCopyLeaks[0]!.slice(0, 70)}"`,
    },
    {
      id: 'zero_placeholder_copy',
      passed: placeholderMatches.length === 0,
      detail:
        placeholderMatches.length === 0
          ? 'no "— Study N" / "Feature N" / "Lorem" placeholders'
          : `placeholders=${placeholderMatches.length}: "${placeholderMatches[0]!.slice(0, 60)}"`,
    },
    {
      id: 'zero_blank_sections',
      passed: blankSections.length === 0,
      detail: `${deskMetrics.sections.length - blankSections.length}/${deskMetrics.sections.length} sections populated`,
    },
    {
      id: 'real_fonts_loaded',
      passed: deskMetrics.displayFontLoaded && deskMetrics.bodyFontLoaded,
      detail: `display="${deskMetrics.displayFontRequested}" (${deskMetrics.displayFontLoaded ? 'loaded/installed' : 'MISSING'}), body="${deskMetrics.bodyFontRequested}" (${deskMetrics.bodyFontLoaded ? 'loaded/installed' : 'MISSING'}), load attempts=${deskMetrics.fontAttempts}`,
    },
  ];
  if (deskMetrics.isGrammarPage) {
    const o = deskMetrics.contrastOffenders;
    checks.push({
      id: 'wcag_aa_contrast',
      passed: o.length === 0,
      detail:
        o.length === 0
          ? `${deskMetrics.contrastChecked} text elements ≥ AA (min ${deskMetrics.contrastMinRatio ?? '—'}:1${deskMetrics.contrastNotCheckable ? `; ${deskMetrics.contrastNotCheckable} over imagery not checkable` : ''})`
          : `${o.length} below AA (of ${deskMetrics.contrastChecked}): ${o
              .slice(0, 3)
              .map((x) => `${x.selector} "${x.text}" ${x.ratio}:1 < ${x.required}`)
              .join('; ')}`,
    });
    checks.push({
      id: 'mobile_menu_operable',
      passed: Boolean(
        menu &&
          menu.buttonVisible &&
          menu.accessibleName.length > 0 &&
          menu.initiallyHidden &&
          menu.opens &&
          menu.expandedWhenOpen &&
          menu.linksVisible > 0 &&
          menu.escapeCloses &&
          menu.focusReturned,
      ),
      detail: menu
        ? `button visible=${menu.buttonVisible} name="${menu.accessibleName}" hidden-initially=${menu.initiallyHidden} opens=${menu.opens} aria-expanded=${menu.expandedWhenOpen} links=${menu.linksVisible} escape-closes=${menu.escapeCloses} focus-returned=${menu.focusReturned}`
        : 'no menu button/panel found',
    });
  }

  const failedChecks = checks.filter((c) => !c.passed).map((c) => c.id);
  const report: BlueprintQaReport = {
    passed: failedChecks.length === 0,
    failedChecks,
    checks,
    desktop: {
      viewport: [1440, 900],
      scrollHeight: deskMetrics.scrollHeight,
      h1Top: deskMetrics.h1Top,
      h1Bottom: deskMetrics.h1Bottom,
      navHeight: deskMetrics.navHeight,
      navOverlapCount,
      maxScrollErrorPx,
      sectionShots,
      displayFontRequested: deskMetrics.displayFontRequested,
      bodyFontRequested: deskMetrics.bodyFontRequested,
      fontAttempts: deskMetrics.fontAttempts,
      displayFontLoaded: deskMetrics.displayFontLoaded,
      bodyFontLoaded: deskMetrics.bodyFontLoaded,
      loadedWebfonts: deskMetrics.loadedWebfonts,
    },
    mobile: {
      viewport: [390, 844],
      scrollWidth: mobMetrics.scrollWidth,
      clientWidth: mobMetrics.clientWidth,
      overflowElements: mobMetrics.overflowElements,
      clippedElements: mobMetrics.clippedElements,
      fullScreenshot: mobFullShot,
    },
    content: {
      metaCopyLeaks,
      placeholderMatches,
      visibleWordCount,
    },
    contrast: deskMetrics.isGrammarPage
      ? { checked: deskMetrics.contrastChecked, minRatio: deskMetrics.contrastMinRatio, notCheckable: deskMetrics.contrastNotCheckable, offenders: deskMetrics.contrastOffenders }
      : null,
    menu,
  };

  fs.writeFileSync(path.join(qaDir, 'qa-report.json'), JSON.stringify(report, null, 2));
  return report;
}

export function formatQaSummary(qa: BlueprintQaReport): string {
  const lines = [
    `[blueprint-qa] ${qa.passed ? `PASS (${qa.checks.length}/${qa.checks.length} gates)` : `FAIL (${qa.checks.length - qa.failedChecks.length}/${qa.checks.length} gates — failed: ${qa.failedChecks.join(', ')})`}`,
  ];
  for (const c of qa.checks) {
    lines.push(`  ${c.passed ? '✓' : '✗'} ${c.id}: ${c.detail}`);
  }
  return lines.join('\n');
}
