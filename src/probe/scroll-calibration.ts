import type { BrowserContext, Page } from 'playwright';
import type { ScrollDriverEvidence } from './types.js';
import { readScrollMax, readScrollOffset, type ScrollDriverKind } from './scroll-owner.js';

export type VerticalScrollerCandidate = {
  delta: number;
};

/**
 * STATIC fallback rule (used only when behavioural calibration is impossible,
 * e.g. the page has no wheel-reachable range).
 *
 * A container owns vertical scroll only when it has STRICTLY more range than
 * the window (STAGE74 semantics). A tie goes to the window: a fixed
 * `overflow:hidden` wrapper that mirrors the document height (ScrollSmoother,
 * transform-proxy smooth scroll) reports the SAME delta as the window, but
 * real input moves the window — writing `wrapper.scrollTop` shifts pixels
 * without notifying the page's scroll logic, producing frames no user sees.
 *
 * No id/class heuristics here on purpose: ownership is decided by measured
 * behaviour (`calibrateScrollDriver`), never by a site-specific name.
 */
export function preferContainerScroller(
  windowMax: number,
  best: VerticalScrollerCandidate | null,
): boolean {
  if (!best || best.delta <= 200) return false;
  return best.delta > windowMax;
}

/** Largest-range candidate; first one wins on equal range (document order). */
export function pickBestScrollerCandidate<T extends VerticalScrollerCandidate>(
  candidates: T[],
): T | null {
  let best: T | null = null;
  for (const c of candidates) {
    if (!best || c.delta > best.delta) best = c;
  }
  return best;
}

/**
 * Decide the scroll owner from what TRUSTED wheel input actually moved.
 * `windowMoved` / `containerMoved` are px advanced that also stayed advanced
 * on a second read (a scroll-locked intro snaps back to 0 and yields 0 here).
 */
export function decideWheelOwner(input: {
  windowMoved: number;
  containerMoved: number;
  containerRange: number;
  largestRange: number;
}): 'window' | 'container' | 'inconclusive' {
  const MIN_MOVE = 8;
  if (input.windowMoved >= MIN_MOVE) return 'window';
  if (input.containerMoved >= MIN_MOVE) {
    // A small nested scroll area under the cursor is not the page scroller.
    return input.containerRange >= input.largestRange * 0.5 ? 'container' : 'inconclusive';
  }
  return 'inconclusive';
}


async function calibrateTransformScroll(
  context: BrowserContext,
  url: string,
  tickPx: number,
): Promise<{ selector: string; axis: 'x' | 'y'; start: number; end: number; measured?: boolean } | null> {
  // Halaman sekali-pakai wajib bisa dibuat (konteks dari browser.newContext()). Bila tidak
  // (konteks default dari browser.newPage()), JANGAN kalibrasi di halaman utama — itu akan
  // mencemarinya dengan wheel; kembalikan null → static-fallback seperti sebelum STAGE107.
  let page: Page;
  try {
    page = await context.newPage();
  } catch {
    return null;
  }
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined);
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
    const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
    const minArea = viewport.width * viewport.height * 0.2;
    type Base = { sel: string; x: number; y: number; e: number; f: number; pure: boolean };
    const snap = () =>
      page.evaluate((minAreaArg: number) => {
        const selOf = (el: HTMLElement): string => {
          const cls = (el.className?.toString?.() ?? '').trim().split(/\s+/).filter(Boolean)[0] ?? '';
          return el.id ? `#${el.id}` : cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
        };
        const out: Array<{ sel: string; x: number; y: number; e: number; f: number; pure: boolean }> = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
          const cs = getComputedStyle(el);
          if (!cs.transform || cs.transform === 'none') continue;
          const r = el.getBoundingClientRect();
          if (r.width * r.height < minAreaArg && r.width < window.innerWidth * 0.4) continue;
          let e = 0; let f = 0; let pure = false;
          try {
            const m = new DOMMatrix(cs.transform);
            e = m.e; f = m.f;
            pure = Math.abs(m.a - 1) < 1e-3 && Math.abs(m.d - 1) < 1e-3 && Math.abs(m.b) < 1e-3 && Math.abs(m.c) < 1e-3;
          } catch { pure = false; }
          out.push({ sel: selOf(el), x: r.x, y: r.y, e, f, pure });
        }
        (window as unknown as { __tCalib?: unknown }).__tCalib = out;
        return out.length;
      }, minArea);
    const readBase = (): Promise<Base[]> =>
      page.evaluate(() => (window as unknown as { __tCalib?: Base[] }).__tCalib ?? []);
    const diffFromBase = (sel?: string) =>
      page.evaluate((only) => {
        const base = (window as unknown as { __tCalib?: Array<{ sel: string; x: number; y: number }> }).__tCalib ?? [];
        return base
          .filter((b) => !only || b.sel === only)
          .map((b) => {
            const el = document.querySelector(b.sel);
            if (!el) return { sel: b.sel, dx: 0, dy: 0 };
            const r = el.getBoundingClientRect();
            return { sel: b.sel, dx: r.x - b.x, dy: r.y - b.y };
          });
      }, sel);

    let n = await snap();
    // Halaman mungkin masih animasi entrance: ulangi snapshot sampai diam (maks 3×).
    for (let attempt = 0; attempt < 3 && n > 0; attempt += 1) {
      await page.waitForTimeout(1000);
      const drift = await diffFromBase();
      if (!drift.some((d) => Math.abs(d.dx) >= 40 || Math.abs(d.dy) >= 40)) break;
      n = await snap();
      if (attempt === 2) return null; // auto-drift berkelanjutan = bukan wheel-driven
    }
    if (n === 0) return null;
    const base = await readBase();

    // Gestur wheel beruntun (banyak situs hanya merespons rantai event, bukan event tunggal).
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    for (let i = 0; i < 3; i += 1) {
      await page.mouse.wheel(0, tickPx);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(300);
    const after1 = await diffFromBase();
    const moved = after1
      .filter((d) => Math.abs(d.dx) >= 40 || Math.abs(d.dy) >= 40)
      .sort((a, b) => Math.max(Math.abs(b.dx), Math.abs(b.dy)) - Math.max(Math.abs(a.dx), Math.abs(a.dy)))[0];
    if (!moved) return null;
    const axis: 'x' | 'y' = Math.abs(moved.dx) >= Math.abs(moved.dy) ? 'x' : 'y';
    const firstDelta = axis === 'x' ? moved.dx : moved.dy;
    const dir = Math.sign(firstDelta);
    const baseEntry = base.find((b) => b.sel === moved.sel);
    if (!baseEntry) return null;
    // Nilai ABSOLUT translate saat diam (komponen matrix sumbu dominan).
    const rest = axis === 'x' ? baseEntry.e : baseEntry.f;

    // Rentang geometris: kotak layout elemen & luas konten descendant dalam koordinat
    // pra-translate (translasi saat ini dikurangi), clamp "konten selalu menutupi kotak".
    const geo = baseEntry.pure
      ? await page
          .evaluate(({ sel, ax }: { sel: string; ax: 'x' | 'y' }) => {
            const el = document.querySelector(sel);
            if (!(el instanceof HTMLElement)) return null;
            const tf = getComputedStyle(el).transform;
            const t = tf === 'none' ? 0 : (ax === 'x' ? new DOMMatrix(tf).e : new DOMMatrix(tf).f);
            const r = el.getBoundingClientRect();
            const boxLo = (ax === 'x' ? r.left : r.top) - t;
            const boxHi = (ax === 'x' ? r.right : r.bottom) - t;
            let cMin = Number.POSITIVE_INFINITY;
            let cMax = Number.NEGATIVE_INFINITY;
            for (const d of Array.from(el.querySelectorAll('*'))) {
              const dr = d.getBoundingClientRect();
              if (dr.width === 0 || dr.height === 0) continue;
              const lo = (ax === 'x' ? dr.left : dr.top) - t;
              const hi = (ax === 'x' ? dr.right : dr.bottom) - t;
              if (lo < cMin) cMin = lo;
              if (hi > cMax) cMax = hi;
            }
            if (!Number.isFinite(cMin) || !Number.isFinite(cMax) || cMax - cMin <= (boxHi - boxLo)) return null;
            return { lo: boxHi - cMax, hi: boxLo - cMin };
          }, { sel: moved.sel, ax: axis })
          .catch(() => null)
      : null;
    let end: number;
    let measured = false;
    if (geo) {
      // Ujung searah gerak wheel; bila arah itu sudah mentok (<40px), pakai ujung satunya.
      const forward = dir < 0 ? geo.lo : geo.hi;
      end = Math.abs(forward - rest) >= 40 ? forward : (dir < 0 ? geo.hi : geo.lo);
    } else {
      // Fallback terukur (tidak deterministik px-perfect): pergeseran setelah burst.
      await page.waitForTimeout(900);
      const d = (await diffFromBase(moved.sel))[0];
      end = rest + (d ? (axis === 'x' ? d.dx : d.dy) : firstDelta);
      measured = true;
    }
    if (Math.abs(end - rest) < 40) return null;
    return { selector: moved.sel, axis, start: rest, end, measured };
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** Kontrak STAGE112B: rentang gulir horizontal minimum agar sebuah permukaan dianggap scrollable. */
export const HORIZONTAL_MIN_RANGE_PX = 200;
/** Gerak minimum (px) yang dibuktikan wheel tepercaya — paritas `decideWheelOwner`. */
export const HORIZONTAL_MIN_MOVE_PX = 8;
/** Kontainer "penuh/utama": minimal 50% lebar DAN 50% tinggi viewport. */
export const HORIZONTAL_MAIN_CONTAINER_RATIO = 0.5;

export interface HorizontalScrollCalibration {
  kind: 'x-window' | 'x-container';
  /** Selektor unik pemilik (null = window). */
  selector: string | null;
  /** Rentang horizontal SAAT DIAM (`scrollWidth − clientWidth`, px). */
  range: number;
  /** Pergeseran horizontal isi yang dibuktikan wheel tepercaya (px). */
  movedPx: number;
  readyAfterMs: number;
  /** Jumlah kandidat geometris (window + kontainer penuh/utama) sebelum verifikasi. */
  candidates: number;
}

/**
 * Pure: putuskan pemilik horizontal dari bukti wheel.
 *
 * `windowMoved` = Δ`scrollX`; `candidates` = bukti per kontainer (urutan dokumen):
 * `contentMoved` (median |Δleft| elemen isi yang bergerak ≥ ambang, dengan jumlah
 * penggerak ≥ 10% sampel), `nativeMoved` (Δ`scrollLeft` sendiri), `range`.
 * Window menang bila `scrollX` maju; jika tidak, kontainer TERBESAR yang isinya
 * terbukti bergeser horizontal (bukan vertikal: `vertical` = median |Δtop|
 * penggerak harus lebih kecil dari `contentMoved`).
 */
export function decideHorizontalOwner(input: {
  windowMoved: number;
  windowRange: number;
  candidates: Array<{ contentMoved: number; nativeMoved: number; vertical: number; range: number }>;
}): { kind: 'x-window' | 'x-container'; index: number; movedPx: number } | null {
  const MIN_MOVE = HORIZONTAL_MIN_MOVE_PX;
  if (input.windowRange >= HORIZONTAL_MIN_RANGE_PX && input.windowMoved >= MIN_MOVE) {
    return { kind: 'x-window', index: -1, movedPx: input.windowMoved };
  }
  let bestIndex = -1;
  let bestMoved = 0;
  let bestRange = 0;
  for (let index = 0; index < input.candidates.length; index += 1) {
    const c = input.candidates[index]!;
    const moved = Math.max(c.contentMoved, c.nativeMoved);
    if (moved < MIN_MOVE) continue;
    if (c.contentMoved >= MIN_MOVE && c.vertical >= c.contentMoved) continue; // gerak dominan vertikal
    if (c.range < HORIZONTAL_MIN_RANGE_PX) continue;
    if (bestIndex < 0 || c.range > bestRange) {
      bestIndex = index;
      bestMoved = moved;
      bestRange = c.range;
    }
  }
  return bestIndex >= 0 ? { kind: 'x-container' as const, index: bestIndex, movedPx: bestMoved } : null;
}

/** Median dari daftar angka (kosong → 0). */
export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : ((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * STAGE112B — kalibrasi scroll HORIZONTAL pada halaman tanpa rentang vertikal
 * (`maxScrollY === 0`, bukan transform-scroll STAGE107).
 *
 * Dijalankan di HALAMAN SEKALI-PAKAI (load bersih, ditutup setelah ukur): banyak
 * situs menerjemahkan isi kontainer dari state wheel internal (Lenis/GSAP) yang
 * tidak bisa di-rewind — halaman utama harus tetap murni pada posisi diam.
 *
 * 1. Kandidat geometris: window (`scrollWidth − clientWidth ≥ 200`) dan kontainer
 *    penuh/utama (`≥ 50%` lebar & tinggi viewport, rentang ≥ 200) yang offset
 *    natifnya bisa ditulis programatik (`scrollLeft`; `overflow: clip|visible`
 *    bukan scroll container → dilewati).
 * 2. Verifikasi perilaku: isi tidak boleh auto-drift saat diam, lalu WHEEL
 *    tepercaya (CDP) di dalam kotak kandidat harus menggeser isi kontainer itu
 *    secara horizontal ≥ 8px dan pergeseran itu bertahan pada bacaan kedua.
 *    Halaman 100vh statis dengan strip lebar tersembunyi (rentang ≥ 200 tetapi
 *    tidak digulir wheel) GAGAL di sini → tetap static-fallback.
 * 3. Rentang = `scrollWidth − clientWidth` SAAT DIAM (kontainer yang
 *    menerjemahkan isinya bisa menyusut setelah bergerak).
 *
 * Offset stop kemudian ditulis natif (`scrollLeft`/`scrollX`): pada kontainer
 * wheel-virtualisasi dengan deck berdampingan, keadaan diam pada displacement
 * yang sama identik posisinya (terukur: kolom `[-340.3, -92.2, 155.8, …]` pada
 * wheel-Lenis maupun `scrollLeft` 400px) — deterministik dan bisa di-rewind.
 */
export async function calibrateHorizontalScroll(
  context: BrowserContext,
  url: string,
  tickPx = 240,
): Promise<HorizontalScrollCalibration | null> {
  let page: Page;
  try {
    page = await context.newPage();
  } catch {
    return null;
  }
  const t0 = Date.now();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined);
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
    const viewport = page.viewportSize() ?? { width: 1440, height: 900 };

    // (1) kandidat geometris + uji daya-gerak programatik (ditulis lalu dikembalikan).
    const collected = await page.evaluate(
      ({ minRange, mainRatio }) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // Selektor unik: id unik → `#id`; jika tidak, rantai tag:nth-child sampai leluhur unik.
        const uniquePath = (el: Element): string | null => {
          if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${CSS.escape(el.id)}`;
          const parts: string[] = [];
          for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
            if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
              parts.unshift(`#${CSS.escape(node.id)}`);
              break;
            }
            const siblings = Array.from(node.parentElement?.children ?? []);
            parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
          }
          if (parts.length === 0) return 'html';
          const path = parts.join(' > ');
          return document.querySelector(path) === el ? path : null;
        };
        type Cand = {
          kind: 'window' | 'container';
          el: HTMLElement | null;
          selector: string | null;
          range: number;
          box: [number, number, number, number];
        };
        const cands: Cand[] = [];
        const de = document.documentElement;
        const winRange = de.scrollWidth - de.clientWidth;
        if (winRange >= minRange) {
          const prevX = window.scrollX;
          window.scrollTo({ left: Math.min(200, winRange), top: window.scrollY, behavior: 'instant' as ScrollBehavior });
          const drivable = window.scrollX !== prevX;
          window.scrollTo({ left: prevX, top: window.scrollY, behavior: 'instant' as ScrollBehavior });
          if (drivable) cands.push({ kind: 'window', el: null, selector: null, range: winRange, box: [0, 0, vw, vh] });
        }
        const mainRatioW = vw * mainRatio;
        const mainRatioH = vh * mainRatio;
        for (const el of [document.body, ...Array.from(document.querySelectorAll<HTMLElement>('body *'))]) {
          if (!(el instanceof HTMLElement)) continue;
          if (el.clientWidth < mainRatioW || el.clientHeight < mainRatioH) continue;
          const range = el.scrollWidth - el.clientWidth;
          if (range < minRange) continue;
          const ov = getComputedStyle(el).overflowX;
          if (ov !== 'auto' && ov !== 'scroll' && ov !== 'hidden' && ov !== 'overlay') continue;
          const prev = el.scrollLeft;
          el.scrollLeft = Math.min(200, range);
          const drivable = el.scrollLeft !== prev;
          el.scrollLeft = prev;
          if (!drivable) continue;
          const selector = uniquePath(el);
          if (!selector) continue;
          const r = el.getBoundingClientRect();
          cands.push({ kind: 'container', el, selector, range, box: [r.left, r.top, r.width, r.height] });
        }
        // Sampel elemen isi per kandidat (identitas elemen disimpan di halaman agar
        // bacaan sebelum/sesudah wheel membandingkan elemen yang sama).
        const holder = (window as unknown as { __hcalib?: unknown }).__hcalib as
          | { cands: Array<Cand & { els: Element[] }> }
          | undefined;
        (window as unknown as { __hcalib?: unknown }).__hcalib = { cands: [] };
        const store = (window as unknown as { __hcalib: { cands: Array<Cand & { els: Element[] }> } }).__hcalib;
        for (const c of cands) {
          const all = Array.from((c.el ?? document.body).querySelectorAll('*'));
          const sized = all.filter((n) => {
            const r = n.getBoundingClientRect();
            return r.width >= 1 && r.height >= 1;
          });
          const stride = Math.max(1, Math.ceil(sized.length / 400));
          const els: Element[] = [];
          for (let i = 0; i < sized.length; i += stride) els.push(sized[i]!);
          store.cands.push({ ...c, els });
        }
        void holder;
        return store.cands.map((c) => ({ kind: c.kind, selector: c.selector, range: c.range, box: c.box }));
      },
      { minRange: HORIZONTAL_MIN_RANGE_PX, mainRatio: HORIZONTAL_MAIN_CONTAINER_RATIO },
    );
    if (!collected || collected.length === 0) return null;

    type Read = { windowX: number; windowY: number; lefts: number[][]; tops: number[][]; scrollLefts: number[] };
    const read = (): Promise<Read> =>
      page.evaluate(() => {
        const store = (window as unknown as { __hcalib: { cands: Array<{ el: HTMLElement | null; els: Element[] }> } }).__hcalib;
        const lefts: number[][] = [];
        const tops: number[][] = [];
        const scrollLefts: number[] = [];
        for (const c of store.cands) {
          const l: number[] = [];
          const t: number[] = [];
          for (const n of c.els) {
            const r = n.getBoundingClientRect();
            l.push(r.left);
            t.push(r.top);
          }
          lefts.push(l);
          tops.push(t);
          scrollLefts.push(c.el ? c.el.scrollLeft : window.scrollX);
        }
        return { windowX: window.scrollX, windowY: window.scrollY, lefts, tops, scrollLefts };
      });
    const median = medianOf;
    const movement = (base: Read, now: Read) =>
      base.lefts.map((lefts, index) => {
        const tops = base.tops[index] ?? [];
        const dl: number[] = [];
        const dt: number[] = [];
        for (let i = 0; i < lefts.length; i += 1) {
          const d = (now.lefts[index]?.[i] ?? 0) - (lefts[i] ?? 0);
          if (Math.abs(d) >= HORIZONTAL_MIN_MOVE_PX) {
            dl.push(d);
            dt.push(Math.abs((now.tops[index]?.[i] ?? 0) - (tops[i] ?? 0)));
          }
        }
        const need = Math.max(3, Math.ceil(lefts.length * 0.1));
        const contentMoved = dl.length >= need ? Math.abs(median(dl)) : 0;
        // Pergeseran vertikal TERBESAR di sampel: animasi entrance (panel meluncur
        // masuk dari bawah) masih berjalan → halaman belum diam.
        let maxTopShift = 0;
        for (let i = 0; i < tops.length; i += 1) {
          const shift = Math.abs((now.tops[index]?.[i] ?? 0) - (tops[i] ?? 0));
          if (shift > maxTopShift) maxTopShift = shift;
        }
        return {
          contentMoved,
          vertical: dl.length >= need ? median(dt) : 0,
          nativeMoved: Math.abs((now.scrollLefts[index] ?? 0) - (base.scrollLefts[index] ?? 0)),
          range: collected[index]?.range ?? 0,
          maxTopShift,
        };
      });
    /** True bila halaman masih bergerak (entrance / auto-drift / scroll vertikal). */
    const restless = (before: Read, after: Read): boolean =>
      Math.abs(after.windowY - before.windowY) >= HORIZONTAL_MIN_MOVE_PX ||
      movement(before, after).some((m) => m.contentMoved >= HORIZONTAL_MIN_MOVE_PX || m.maxTopShift >= 40);

    // (1b) tunggu entrance selesai: kotak kandidat & isinya tidak lagi bergeser
    // (2 bacaan diam berurutan; batas 10 dtk). Situs nyata meluncurkan panel
    // horizontal masuk dari bawah selama ±2–3 dtk setelah load — wheel yang
    // dikirim sebelum waktunya tidak direspons dan deteksi menjadi palsu-negatif.
    const settleDeadline = Date.now() + 10000;
    let stillReads = 0;
    while (Date.now() < settleDeadline && stillReads < 2) {
      const before = await read();
      await page.waitForTimeout(450);
      const after = await read();
      stillReads = restless(before, after) ? 0 : stillReads + 1;
    }

    // (2a) keadaan diam: isi yang auto-drift (marquee) bukan bukti wheel.
    const rest0 = await read();
    await page.waitForTimeout(600);
    const rest1 = await read();
    if (movement(rest0, rest1).some((m) => m.contentMoved >= HORIZONTAL_MIN_MOVE_PX)) return null;

    // (2b) verifikasi wheel: pointer di dalam kotak kandidat terbesar dahulu.
    const order = collected
      .map((c, index) => ({ index, range: c.range }))
      .sort((a, b) => b.range - a.range || a.index - b.index)
      .slice(0, 3);
    let owner: ReturnType<typeof decideHorizontalOwner> = null;
    for (const { index } of order) {
      // Kotak dibaca ULANG saat wheel (posisi saat diam — bukan saat kandidat
      // dikumpulkan, ketika panel entrance bisa saja masih di luar viewport).
      const liveBox = collected[index]!.kind === 'window'
        ? null
        : await page.evaluate((sel: string) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return [r.left, r.top, r.width, r.height] as [number, number, number, number];
          }, collected[index]!.selector!)
            .catch((): [number, number, number, number] | null => null);
      const box = liveBox ?? collected[index]!.box;
      const cx = collected[index]!.kind === 'window'
        ? viewport.width / 2
        : Math.min(viewport.width - 8, Math.max(8, box[0] + box[2] / 2));
      const cy = collected[index]!.kind === 'window'
        ? viewport.height / 2
        : Math.min(viewport.height - 8, Math.max(8, box[1] + box[3] / 2));
      await page.mouse.move(cx, cy);
      const base = await read();
      // Gestur beruntun: banyak situs hanya merespons rantai event wheel.
      for (let i = 0; i < 3; i += 1) {
        await page.mouse.wheel(0, tickPx);
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(300);
      const early = await read();
      await page.waitForTimeout(350);
      const late = await read();
      // Gerak sesaat yang snap balik (intro lock) bukan bukti.
      if (movement(base, early).every((m) => m.contentMoved < HORIZONTAL_MIN_MOVE_PX) && Math.abs(early.windowX - base.windowX) < HORIZONTAL_MIN_MOVE_PX) continue;
      owner = decideHorizontalOwner({
        windowMoved: late.windowX - base.windowX,
        windowRange: collected.find((c) => c.kind === 'window')?.range ?? 0,
        candidates: movement(base, late),
      });
      if (owner) break;
    }
    if (!owner) return null;
    const chosen = owner.index >= 0 ? collected[owner.index] : collected.find((c) => c.kind === 'window');
    if (!chosen) return null;
    return {
      kind: owner.kind,
      selector: chosen.selector,
      range: Math.round(chosen.range),
      movedPx: Math.round(owner.movedPx),
      readyAfterMs: Date.now() - t0,
      candidates: collected.length,
    };
  } finally {
    await page.close().catch(() => undefined);
  }
}

export async function calibrateScrollDriver(
  page: Page,
  options: { deadlineMs?: number; tickPx?: number } = {},
): Promise<ScrollDriverEvidence> {
  const deadlineMs = options.deadlineMs ?? 30000;
  const tickPx = options.tickPx ?? 240;
  await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');

  // Snapshot offsets of the window and every plausible container; `diff`
  // reports what advanced since the last snapshot (element identity kept
  // in-page so DOM churn between reads cannot misattribute movement).
  const snapshot = () =>
    page.evaluate(() => {
      const holder = window as unknown as {
        __PROBE__?: Record<string, unknown>;
        __scrollCalib?: { windowY: number; tops: Map<HTMLElement, number> };
      };
      holder.__PROBE__ ??= {};
      const tops = new Map<HTMLElement, number>();
      let largest = 0;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const probePts: Array<[number, number]> = [
        [vw / 2, vh / 2],
        [vw / 2, vh * 0.8],
        [8, vh / 2],
      ];
      const isCoveredByModal = (el: HTMLElement): boolean => {
        let sawModal = false;
        for (const [px, py] of probePts) {
          const hit = document.elementFromPoint(px, py);
          if (!hit || el === hit || el.contains(hit)) return false;
          let cur: Element | null = hit;
          let hitInModal = false;
          while (cur && cur !== document.body) {
            const hcs = getComputedStyle(cur);
            if (hcs.position === 'fixed') {
              const hr = cur.getBoundingClientRect();
              if (hr.width >= vw * 0.8 && hr.height >= vh * 0.8 && !el.contains(cur)) {
                hitInModal = true;
                break;
              }
            }
            cur = cur.parentElement;
          }
          if (!hitInModal) return false;
          sawModal = true;
        }
        return sawModal;
      };
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        if (el.clientHeight < window.innerHeight * 0.6 || el.clientWidth < window.innerWidth * 0.5) continue;
        const delta = el.scrollHeight - el.clientHeight;
        if (delta <= 200) continue;
        const cs = getComputedStyle(el);
        // STAGE115: kontainer tersembunyi (mis. drawer visibility:hidden) atau yang
        // tertutup penuh oleh modal fixed penuh-viewport tidak dapat digulir pengguna —
        // kecualikan agar tidak menyabotase kalibrasi wheel.
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.05) continue;
        if (!/(auto|scroll|overlay|hidden)/.test(cs.overflowY)) continue;
        if (isCoveredByModal(el)) continue;
        tops.set(el, el.scrollTop);
        if (delta > largest) largest = delta;
      }
      holder.__scrollCalib = { windowY: window.scrollY, tops };
      const windowMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      return { windowMax, largestContainer: largest };
    });

  const diff = () =>
    page.evaluate(() => {
      const holder = window as unknown as {
        __scrollCalib?: { windowY: number; tops: Map<HTMLElement, number> };
        __scrollCalibMoved?: HTMLElement | null;
      };
      const base = holder.__scrollCalib;
      if (!base) return { windowMoved: 0, containerMoved: 0, containerRange: 0, selector: null as string | null };
      let moved: HTMLElement | null = null;
      let movedPx = 0;
      let movedRange = 0;
      for (const [el, top] of base.tops) {
        if (!el.isConnected) continue;
        const px = el.scrollTop - top;
        const range = el.scrollHeight - el.clientHeight;
        if (px >= 8 && range > movedRange) {
          moved = el;
          movedPx = px;
          movedRange = range;
        }
      }
      holder.__scrollCalibMoved = moved;
      const cls = moved ? (moved.className?.toString?.() ?? '').trim().split(/\s+/).filter(Boolean)[0] : '';
      const selector = !moved
        ? null
        : moved.id
          ? `#${moved.id}`
          : cls
            ? `${moved.tagName.toLowerCase()}.${cls}`
            : moved.tagName.toLowerCase();
      return {
        windowMoved: Math.round(window.scrollY - base.windowY),
        containerMoved: Math.round(movedPx),
        containerRange: movedRange,
        selector,
      };
    });

  const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
  const points: Array<[number, number]> = [
    [viewport.width / 2, viewport.height / 2],
    [viewport.width / 2, viewport.height * 0.8],
    [8, viewport.height / 2],
  ];

  const t0 = Date.now();
  const first = await snapshot();
  const evidence: ScrollDriverEvidence = {
    driver: 'window',
    selector: null,
    method: 'static-fallback',
    readyAfterMs: 0,
    lockedAttempts: 0,
    wheelMovedPx: { window: 0, container: 0 },
    windowMax: first.windowMax,
  };
  if (first.windowMax <= 200 && first.largestContainer <= 200) {
    // STAGE107/108: sebelum static-fallback, deteksi transform-scroll — halaman 100vh
    // di mana wheel mentranslate elemen besar sementara window/kontainer tidak bergerak.
    // Dikalibrasi di halaman sekali-pakai agar halaman utama tetap murni (tanpa wheel).
    const t = await calibrateTransformScroll(page.context(), page.url(), tickPx);
    if (t) {
      // Elemen penggerak harus ada juga di halaman utama (struktur DOM sama setelah hidrasi).
      const resolved = await page
        .evaluate(({ sel, tr }: { sel: string; tr: { axis: 'x' | 'y'; start: number; end: number } }) => {
          const holder = window as unknown as { __PROBE__?: { scrollDriver?: unknown } };
          const el = document.querySelector(sel);
          if (!holder.__PROBE__ || !(el instanceof HTMLElement)) return false;
          holder.__PROBE__.scrollDriver = { el, transform: tr };
          return true;
        }, { sel: t.selector, tr: { axis: t.axis, start: t.start, end: t.end } })
        .catch(() => false);
      if (resolved) {
        evidence.driver = 'transform';
        evidence.selector = t.selector;
        evidence.method = 'wheel-verified';
        evidence.transform = { selector: t.selector, axis: t.axis, start: t.start, end: t.end };
        evidence.note = `transform-scroll ${t.selector} axis=${t.axis} range=${Math.round(Math.abs(t.end - t.start))}px start=${Math.round(t.start)} range=${t.measured ? 'measured' : 'geometry'}`;
        return evidence;
      }
    }
    // STAGE112B: sebelum static-fallback, coba gulir HORIZONTAL — halaman 100vh
    // tanpa rentang vertikal yang isinya bergeser sumbu-X lewat wheel (arsip
    // horizontal). Dikalibrasi di halaman sekali-pakai; halaman utama tetap murni.
    const h = await calibrateHorizontalScroll(page.context(), page.url(), tickPx).catch(() => null);
    if (h) {
      // Pemilik harus ada juga di halaman utama (struktur DOM sama setelah hidrasi).
      const resolvedH = await page
        .evaluate((sel: string | null) => {
          const holder = window as unknown as { __PROBE__?: { scrollDriver?: unknown } };
          holder.__PROBE__ ??= {};
          const el = sel ? document.querySelector(sel) : null;
          if (sel && !(el instanceof HTMLElement)) return false;
          holder.__PROBE__.scrollDriver = { el, horizontal: true };
          return true;
        }, h.selector)
        .catch(() => false);
      if (resolvedH) {
        evidence.driver = h.kind;
        evidence.selector = h.selector;
        evidence.method = 'wheel-verified';
        evidence.readyAfterMs = h.readyAfterMs;
        evidence.wheelMovedPx = {
          window: h.kind === 'x-window' ? h.movedPx : 0,
          container: h.kind === 'x-container' ? h.movedPx : 0,
        };
        evidence.horizontal = { axis: 'x', range: h.range, movedPx: h.movedPx };
        evidence.note = `horizontal-scroll ${h.selector ?? 'window'} axis=x range=${h.range}px (wheel-verified ${h.movedPx}px on a clean load; ${h.candidates} candidate(s))`;
        return evidence;
      }
    }
    evidence.note = 'no vertical scroll range to calibrate';
    return evidence;
  }

  let attempt = 0;
  let sawTransientMove = false;
  while (Date.now() - t0 < deadlineMs) {
    const [x, y] = points[attempt % points.length]!;
    attempt += 1;
    const base = await snapshot();
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, tickPx);
    await page.waitForTimeout(350);
    const early = await diff();
    await page.waitForTimeout(350);
    const late = await diff();
    const owner = decideWheelOwner({
      windowMoved: late.windowMoved,
      containerMoved: late.containerMoved,
      containerRange: late.containerRange,
      largestRange: Math.max(base.windowMax, base.largestContainer),
    });
    if (owner === 'inconclusive') {
      // Moved then snapped back = scroll-locked intro; keep waiting.
      if (early.windowMoved >= 8 || early.containerMoved >= 8) sawTransientMove = true;
      evidence.lockedAttempts += 1;
      continue;
    }
    evidence.driver = owner;
    evidence.selector = owner === 'container' ? late.selector : null;
    evidence.method = 'wheel-verified';
    evidence.readyAfterMs = Date.now() - t0;
    evidence.wheelMovedPx = { window: late.windowMoved, container: late.containerMoved };
    break;
  }
  if (evidence.method !== 'wheel-verified') {
    evidence.readyAfterMs = Date.now() - t0;
    evidence.note = sawTransientMove
      ? `scroll stayed locked for ${deadlineMs}ms (offset snapped back after wheel)`
      : `trusted wheel moved no scroll offset within ${deadlineMs}ms`;
  }

  // Publish the verified owner, rewind, and park the pointer where a fresh
  // page keeps it (0,0) so calibration leaves no hover state behind.
  await page.evaluate(
    ({ verified, owner }) => {
      const holder = window as unknown as {
        __PROBE__?: Record<string, unknown>;
        __scrollCalib?: { tops: Map<HTMLElement, number> };
        __scrollCalibMoved?: HTMLElement | null;
      };
      holder.__PROBE__ ??= {};
      if (verified) {
        holder.__PROBE__.scrollDriver = { el: owner === 'container' ? holder.__scrollCalibMoved ?? null : null };
      }
      for (const el of holder.__scrollCalib?.tops.keys() ?? []) {
        if (el.isConnected && el.scrollTop !== 0) {
          el.style.setProperty('scroll-behavior', 'auto', 'important');
          el.scrollTop = 0;
        }
      }
      // STAGE115: situs ber-CSS `html { scroll-behavior: smooth }` menganimasikan
      // `window.scrollTo(0, 0)` secara asinkron sehingga `prune()` pasca-kalibrasi
      // membaca `body.rect.y = -wheelMovedPx`. Gunakan `behavior: 'instant'`.
      window.scrollTo({ left: 0, top: 0, behavior: 'instant' as ScrollBehavior });
      delete holder.__scrollCalib;
    },
    { verified: evidence.method === 'wheel-verified', owner: evidence.driver },
  );
  // Pastikan gulir benar-benar kembali ke 0 (maks 300ms bila smooth-scroller JS
  // masih mendorong 1 frame pasca-wheel).
  const rewindDeadline = Date.now() + 300;
  while (Date.now() < rewindDeadline) {
    const stuckY = await page
      .evaluate(() => Math.round(window.scrollY))
      .catch(() => 0);
    if (Math.abs(stuckY) <= 1) break;
    await page
      .evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: 'instant' as ScrollBehavior }))
      .catch(() => undefined);
    await page.waitForTimeout(50);
  }
  // STAGE128G: Netralkan posisi penunjuk lalu keluarkan dari viewport:
  // (1) Pindahkan ke pusat viewport (vw/2, vh/2) agar paralaks hero / pelacak
  //     kursor kembali ke titik netral (tanpa kemiringan sudut (0,0));
  // (2) Pindahkan ke luar viewport (-10, -10) — Chromium tidak mengirim
  //     `mousemove` di (-10,-10), melainkan `mouseleave` dokumen sehingga
  //     seluruh `:hover` (tombol MENU kiri-atas maupun carousel/showreel yang
  //     lewat di tengah selama preSweep/dense-scan) bersih seperti muatan segar.
  const vp = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2));
  await page.mouse.move(-10, -10);
  await page.waitForTimeout(100);
  return evidence;
}

/**
 * A navigation that answers with an HTTP error is NOT the site: recording it
 * yields a perfectly "stable", perfectly wrong reference (seen live: Vercel
 * 402 DEPLOYMENT_DISABLED captured as four settled frames). Null = usable.
 */
