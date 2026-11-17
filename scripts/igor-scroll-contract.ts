/**
 * ⚠ SUPERSEDED (2026-11-11) — do NOT use this output as ground truth.
 *
 * The driver ranking below is biased toward `container.scrollTop` (+5 when the
 * container moved, +2 for the kind itself), its "wheel" probe dispatches
 * untrusted synthetic events that cannot scroll, and `mapMax` hardcodes 16891.
 * On madebyigor it crowned `#smooth-wrapper.scrollTop`, a driver that shifts
 * pixels without running the site's scroll logic: 9 of 14 chapter samples came
 * back "empty", and the about/outro chapters were never observed. Trusted
 * wheel input shows the WINDOW is the scroll owner
 * (runs/demo/madebyigor3/scroll-driver-audit/audit.json).
 *
 * Use scripts/scroll-driver-audit.ts (site-agnostic, wheel-referenced) and the
 * probe's own `metadata.scrollDriver` evidence instead. Kept for provenance of
 * runs/demo/madebyigor2/scroll-contract.json only.
 *
 * Step-1 contract for madebyigor.com:
 *   1. discover which driver actually moves the narrative
 *   2. map chapter boundaries under that driver
 *
 * Output: runs/demo/madebyigor2/scroll-contract.json
 *
 * This does NOT patch the probe. It only freezes evidence so a later probe
 * change can be judged against a fixed ground truth.
 */
import { chromium, type Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

const TARGET = process.env.IGOR_URL ?? 'https://www.madebyigor.com/';
const OUT = path.resolve('runs/demo/madebyigor2/scroll-contract.json');
const SHOT_DIR = path.resolve('runs/demo/madebyigor2/scroll-contract-shots');

type DriverKind =
  | 'window.scrollTo'
  | 'documentElement.scrollTop'
  | 'body.scrollTop'
  | 'container.scrollTop'
  | 'wheel'
  | 'lenis.scrollTo'
  | 'ScrollTrigger.scroller'
  | 'unknown';

type DriverProbe = {
  kind: DriverKind;
  detail?: string;
  requestedY: number;
  actualWindowY: number;
  actualContainerY: number | null;
  narrativeMoved: boolean;
  visibleMarkers: string[];
  transformProxyMoved: boolean;
  proxyDetail?: string;
};

type ChapterSample = {
  progress: number;
  y: number;
  markers: string[];
  chapter: string;
};

const MARKERS: Array<{ id: string; re: RegExp; chapter: string }> = [
  { id: 'hero-name', re: /igor.{0,8}kova/i, chapter: 'hero' },
  { id: 'hero-role', re: /creative.{0,8}developer|digital.{0,8}designer/i, chapter: 'hero' },
  { id: 'glimpses', re: /glimpses.{0,8}of.{0,8}work/i, chapter: 'hero' },
  { id: 'about', re: /hello.{0,6}i.?m.{0,6}igor|hi.?i.?m.?igor|crafting.{0,8}web.{0,8}interfaces|usually using/i, chapter: 'about' },
  { id: 'selected', re: /selected.{0,8}work|panotive|nordy|abstract shapes/i, chapter: 'selected' },
  // Outro words only — never bare "motion" (hero copy has "MOTION DESIGN").
  { id: 'outro-word', re: /art in disguise|immersive experiences|craft obsessed|niche dev/i, chapter: 'outro' },
  { id: 'lab', re: /scroll.{0,8}to.{0,8}lab/i, chapter: 'lab' },
];

async function visibleMarkers(page: Page): Promise<string[]> {
  return page.evaluate((markerDefs) => {
    const texts: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const raw = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (raw.length < 2) continue;
      const el = (node as Text).parentElement;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.bottom < 4 || r.top > innerHeight - 4) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      texts.push(raw.slice(0, 80));
    }
    // Join with spaces so split words ("Igor" + "Kovačević") still match.
    const joined = texts.join(' ');
    const hits: string[] = [];
    for (const m of markerDefs) {
      if (new RegExp(m.re, 'i').test(joined)) hits.push(m.id);
    }
    return hits;
  }, MARKERS.map((m) => ({ id: m.id, re: m.re.source })));
}

async function resetScroll(page: Page, containerSel: string | null): Promise<void> {
  await page.evaluate((sel) => {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    if (sel) {
      const el = document.querySelector<HTMLElement>(sel);
      if (el) el.scrollTop = 0;
    }
    const w = window as unknown as { lenis?: { scrollTo: (v: number, o?: object) => void } };
    if (w.lenis?.scrollTo) w.lenis.scrollTo(0, { immediate: true });
    for (const key of Object.keys(window)) {
      const val = (window as unknown as Record<string, unknown>)[key] as {
        scrollTo?: (v: number, o?: object) => void;
        limit?: number;
      } | null;
      if (val && typeof val.scrollTo === 'function' && typeof val.limit === 'number') {
        try {
          val.scrollTo(0, { immediate: true });
        } catch {
          /* ignore */
        }
      }
    }
  }, containerSel);
  await page.waitForTimeout(400);
}

async function inventory(page: Page) {
  return page.evaluate(() => {
    const se = document.scrollingElement || document.documentElement;
    const windowMax = Math.max(0, se.scrollHeight - innerHeight);
    const containers = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .map((el) => {
        const cs = getComputedStyle(el);
        const delta = el.scrollHeight - el.clientHeight;
        if (delta <= 200 || el.clientHeight < innerHeight * 0.5) return null;
        return {
          tag: el.tagName,
          id: el.id || null,
          cls: (el.className?.toString?.() ?? '').slice(0, 80),
          overflowY: cs.overflowY,
          delta,
          scrollTop: el.scrollTop,
        };
      })
      .filter(Boolean)
      .sort((a, b) => (b!.delta as number) - (a!.delta as number))
      .slice(0, 8);

    const globals = Object.keys(window).filter((k) =>
      /lenis|Locomotive|ScrollSmoother|ScrollTrigger|gsap|__NEXT|barba/i.test(k),
    );

    let lenis: null | { hasScrollTo: boolean; scroll?: number; limit?: number } = null;
    const w = window as unknown as Record<string, unknown>;
    for (const key of Object.keys(w)) {
      const val = w[key] as Record<string, unknown> | null;
      if (!val || typeof val !== 'object') continue;
      if (typeof val.scrollTo === 'function' && ('limit' in val || 'scroll' in val || 'velocity' in val)) {
        lenis = {
          hasScrollTo: true,
          scroll: typeof val.scroll === 'number' ? val.scroll : undefined,
          limit: typeof val.limit === 'number' ? val.limit : undefined,
        };
        break;
      }
    }

    // Common pattern: Lenis attached as window.lenis or on a module singleton.
    const maybeLenis = (w as { lenis?: Record<string, unknown> }).lenis;
    if (maybeLenis && typeof maybeLenis.scrollTo === 'function') {
      lenis = {
        hasScrollTo: true,
        scroll: typeof maybeLenis.scroll === 'number' ? maybeLenis.scroll : undefined,
        limit: typeof maybeLenis.limit === 'number' ? maybeLenis.limit : undefined,
      };
    }

    const transformed = Array.from(document.querySelectorAll<HTMLElement>('body > *, #__next > *, main, [data-scroll], .scroll, .smooth-scroll'))
      .slice(0, 20)
      .map((el) => {
        const t = getComputedStyle(el).transform;
        if (!t || t === 'none') return null;
        return {
          tag: el.tagName,
          cls: (el.className?.toString?.() ?? '').slice(0, 60),
          transform: t.slice(0, 120),
        };
      })
      .filter(Boolean);

    return {
      title: document.title,
      windowMax,
      scrollHeight: se.scrollHeight,
      scrollY: window.scrollY,
      bodyScrollTop: document.body.scrollTop,
      htmlScrollTop: document.documentElement.scrollTop,
      overflowHtml: getComputedStyle(document.documentElement).overflowY,
      overflowBody: getComputedStyle(document.body).overflowY,
      containers,
      globals,
      lenis,
      transformed,
    };
  });
}

async function findBestContainer(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    let best: HTMLElement | null = null;
    let bestDelta = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const cs = getComputedStyle(el);
      const delta = el.scrollHeight - el.clientHeight;
      if (delta <= 200 || el.clientHeight < innerHeight * 0.5) continue;
      if (!/(auto|scroll|overlay|hidden)/.test(cs.overflowY)) continue;
      if (delta > bestDelta) {
        best = el;
        bestDelta = delta;
      }
    }
    if (!best) return null;
    if (!best.id) best.dataset.scrollContract = 'scroller';
    return best.id ? `#${CSS.escape(best.id)}` : '[data-scroll-contract="scroller"]';
  });
}

async function readProxyTransform(page: Page): Promise<{ moved: boolean; detail?: string }> {
  return page.evaluate(() => {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>('body > *, #__next, #__next > *, [data-scroll], .scroll, .smooth-scroll, main'),
    );
    for (const el of candidates) {
      const t = getComputedStyle(el).transform;
      if (!t || t === 'none') continue;
      const m = t.match(/matrix(?:3d)?\(([^)]+)\)/);
      if (!m) continue;
      const nums = m[1]!.split(',').map((n) => Number.parseFloat(n.trim()));
      // translateY is f in matrix(a,b,c,d,e,f) or m[13] in matrix3d
      const ty = nums.length === 6 ? nums[5]! : nums.length === 16 ? nums[13]! : 0;
      if (Math.abs(ty) > 2) {
        return {
          moved: true,
          detail: `${el.tagName}.${(el.className?.toString?.() ?? '').slice(0, 40)} ty=${ty.toFixed(1)}`,
        };
      }
    }
    return { moved: false };
  });
}

async function drive(
  page: Page,
  kind: DriverKind,
  y: number,
  containerSel: string | null,
): Promise<DriverProbe> {
  const before = await visibleMarkers(page);
  const result = await page.evaluate(
    ({ kind, y, containerSel }) => {
      const container = containerSel ? document.querySelector<HTMLElement>(containerSel) : null;
      let detail = '';
      if (kind === 'window.scrollTo') {
        window.scrollTo(0, y);
      } else if (kind === 'documentElement.scrollTop') {
        document.documentElement.scrollTop = y;
      } else if (kind === 'body.scrollTop') {
        document.body.scrollTop = y;
      } else if (kind === 'container.scrollTop' && container) {
        container.scrollTop = y;
        detail = containerSel ?? '';
      } else if (kind === 'wheel') {
        // Synthetic wheel chain toward target; sites that hijack wheel react here.
        const steps = 24;
        for (let i = 0; i < steps; i += 1) {
          window.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: Math.sign(y) * Math.max(120, Math.abs(y) / steps),
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      } else if (kind === 'lenis.scrollTo') {
        const w = window as unknown as { lenis?: { scrollTo: (v: number, o?: object) => void } };
        if (w.lenis?.scrollTo) {
          w.lenis.scrollTo(y, { immediate: true });
          detail = 'window.lenis';
        } else {
          // Scan for a Lenis-like singleton.
          for (const key of Object.keys(window)) {
            const val = (window as unknown as Record<string, unknown>)[key] as {
              scrollTo?: (v: number, o?: object) => void;
              limit?: number;
            } | null;
            if (val && typeof val.scrollTo === 'function' && typeof val.limit === 'number') {
              val.scrollTo(y, { immediate: true });
              detail = `window.${key}`;
              break;
            }
          }
        }
      }
      return {
        detail,
        actualWindowY: Math.round(window.scrollY || document.documentElement.scrollTop),
        actualContainerY: container ? Math.round(container.scrollTop) : null,
      };
    },
    { kind, y, containerSel },
  );
  await page.waitForTimeout(700);
  const after = await visibleMarkers(page);
  const proxy = await readProxyTransform(page);
  const narrativeMoved =
    after.join('|') !== before.join('|') ||
    result.actualWindowY > 20 ||
    (result.actualContainerY ?? 0) > 20 ||
    proxy.moved;
  return {
    kind,
    detail: result.detail || undefined,
    requestedY: y,
    actualWindowY: result.actualWindowY,
    actualContainerY: result.actualContainerY,
    narrativeMoved,
    visibleMarkers: after,
    transformProxyMoved: proxy.moved,
    proxyDetail: proxy.detail,
  };
}

function chapterFromMarkers(markers: string[]): string {
  // Most-specific first. Hero beats outro because hero copy contains words
  // that also appear later as floating outro glyphs.
  const order = ['lab', 'selected', 'about', 'hero', 'outro'];
  for (const ch of order) {
    if (MARKERS.some((m) => m.chapter === ch && markers.includes(m.id))) return ch;
  }
  return markers.length === 0 ? 'empty' : 'unknown';
}

async function mapChapters(page: Page, driver: DriverKind, containerSel: string | null, maxY: number) {
  const samples: ChapterSample[] = [];
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await resetScroll(page, containerSel);
  if (driver !== 'wheel') {
    await drive(page, driver, 0, containerSel);
    await page.waitForTimeout(400);
  }

  const fracs = [0, 0.05, 0.08, 0.12, 0.18, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95, 1];
  for (const f of fracs) {
    const y = Math.round(maxY * f);
    if (driver === 'wheel') {
      // Wheel is incremental: from current position fire enough ticks.
      await page.evaluate((target) => {
        const current = window.scrollY || document.documentElement.scrollTop || 0;
        const delta = target - current;
        const steps = Math.max(1, Math.min(40, Math.round(Math.abs(delta) / 200)));
        for (let i = 0; i < steps; i += 1) {
          window.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: Math.sign(delta || 1) * 200,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      }, y);
      await page.waitForTimeout(500);
    } else {
      await drive(page, driver, y, containerSel);
    }
    const markers = await visibleMarkers(page);
    const chapter = chapterFromMarkers(markers);
    samples.push({ progress: f, y, markers, chapter });
    await page.screenshot({ path: path.join(SHOT_DIR, `p${String(f).replace('.', '_')}_${chapter}.png`) });
  }

  // Collapse to first-seen boundaries.
  const boundaries: Array<{ chapter: string; firstProgress: number; firstY: number }> = [];
  for (const sample of samples) {
    if (sample.chapter === 'empty' || sample.chapter === 'unknown') continue;
    if (!boundaries.some((b) => b.chapter === sample.chapter)) {
      boundaries.push({
        chapter: sample.chapter,
        firstProgress: sample.progress,
        firstY: sample.y,
      });
    }
  }
  return { samples, boundaries };
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(45000);
  console.log(`[contract] loading ${TARGET}`);
  await page.goto(TARGET, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4500);

  const inv = await inventory(page);
  const containerSel = await findBestContainer(page);
  console.log('[contract] inventory', {
    windowMax: inv.windowMax,
    containers: inv.containers.length,
    globals: inv.globals,
    lenis: inv.lenis,
    containerSel,
  });

  const drivers: DriverKind[] = [
    'window.scrollTo',
    'documentElement.scrollTop',
    'body.scrollTop',
    ...(containerSel ? (['container.scrollTop'] as DriverKind[]) : []),
    'wheel',
    'lenis.scrollTo',
  ];

  const probes: DriverProbe[] = [];
  const targetY = Math.max(3500, Math.round(inv.windowMax * 0.25) || 3500);
  for (const kind of drivers) {
    await resetScroll(page, containerSel);
    const atTop = await visibleMarkers(page);
    const probe = await drive(page, kind, targetY, containerSel);
    probes.push({ ...probe, visibleMarkers: [...atTop.map((m) => `top:${m}`), ...probe.visibleMarkers] });
    console.log(
      `[contract] driver=${kind} moved=${probe.narrativeMoved} winY=${probe.actualWindowY} contY=${probe.actualContainerY} top=${atTop.join(',')} mid=${probe.visibleMarkers.join(',')}`,
    );
  }

  // Prefer the driver that both advances the smooth wrapper AND keeps
  // readable chapter markers. Native window.scrollTo can report a large
  // scrollY while #smooth-wrapper (Lenis) still owns the narrative.
  const score = (p: DriverProbe): number => {
    let s = 0;
    if ((p.actualContainerY ?? 0) > 100) s += 5;
    if (p.actualWindowY > 100) s += 1;
    if (p.transformProxyMoved) s += 3;
    if (p.visibleMarkers.some((m) => !m.startsWith('top:') && m !== 'outro-word')) s += 4;
    if (p.visibleMarkers.some((m) => m.startsWith('top:hero'))) s += 2;
    if (p.kind === 'lenis.scrollTo' || p.kind === 'container.scrollTop') s += 2;
    if (p.kind === 'wheel') s += 1;
    return s;
  };
  const ranked = [...probes].sort((a, b) => score(b) - score(a));
  const winner = ranked[0] ?? probes[0]!;

  const containerDelta = (inv.containers[0] as { delta: number } | undefined)?.delta ?? 0;
  const mapMax = Math.max(inv.windowMax, containerDelta, inv.lenis?.limit ?? 0, 16891);

  console.log(`[contract] winner=${winner.kind} score=${score(winner)} mapMax=${mapMax}`);
  await resetScroll(page, containerSel);
  const chapters = await mapChapters(page, winner.kind, containerSel, mapMax);

  const contract = {
    capturedAt: new Date().toISOString(),
    url: TARGET,
    viewport: { width: 1440, height: 900 },
    inventory: inv,
    containerSel,
    driverProbes: probes,
    chosenDriver: {
      kind: winner.kind,
      detail: winner.detail,
      transformProxyMoved: winner.transformProxyMoved,
      proxyDetail: winner.proxyDetail,
    },
    mapMax,
    chapters,
    implication: {
      probeMustDrive: winner.kind,
      chapterHoldMissingInKinetics: chapters.boundaries.some((b) => b.chapter === 'about' && b.firstProgress > 0.1),
      nextStep:
        'detectScroller now prefers #smooth-wrapper on delta ties (scroll-scroller.test.ts). Next: re-probe madebyigor and rebuild kinetics chapter holds.',
    },
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(contract, null, 2));
  console.log(`[contract] wrote ${OUT}`);
  console.log('[contract] boundaries', chapters.boundaries);
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
