import type { Page } from 'playwright';
import type { ScrollDriverEvidence } from './types.js';

/**
 * Portable scroll owner. The live element from calibration does not survive a
 * fresh load (time-arm), so the wheel-verified selector is the identity.
 * A container owner must never fall through to `window.scrollTo`: that writes
 * frames the user does not see.
 *
 * STAGE112B — sumbu X. Selain pemilik vertikal (window / kontainer) dan driver
 * transform-scroll (STAGE107), halaman 100vh tanpa rentang gulir vertikal bisa
 * digulir secara horizontal: `x-window` (dokumen lebih lebar dari viewport) atau
 * `x-container` (kontainer penuh/utama dengan `scrollWidth − clientWidth ≥ 200`).
 * Offset virtual selalu positif dan identik semantik `window.scrollY` (0 →
 * rentang penuh), sehingga konsumen (sampler, frame settle, demo-run) bebas
 * dari sumbu.
 */
export type ScrollDriverKind = 'window' | 'container' | 'transform' | 'x-window' | 'x-container';

export interface ScrollOwner {
  driver: ScrollDriverKind;
  selector: string | null;
  /** STAGE107: rentang translate elemen transform-scroll (driver 'transform'). */
  transform?: { axis: 'x' | 'y'; start: number; end: number };
}

export const WINDOW_OWNER: ScrollOwner = { driver: 'window', selector: null };

/** True bila pemilik bergulir sepanjang sumbu X (offset virtual = px horizontal). */
export function isHorizontalOwner(owner: Pick<ScrollOwner, 'driver'>): boolean {
  return owner.driver === 'x-window' || owner.driver === 'x-container';
}

export function ownerFromEvidence(
  evidence: Pick<ScrollDriverEvidence, 'driver' | 'selector' | 'transform'> | null | undefined,
): ScrollOwner {
  if (!evidence) return WINDOW_OWNER;
  if (evidence.driver === 'container') return { driver: 'container', selector: evidence.selector };
  if (evidence.driver === 'x-window') return { driver: 'x-window', selector: null };
  if (evidence.driver === 'x-container') return { driver: 'x-container', selector: evidence.selector };
  if (evidence.driver === 'transform' && evidence.transform) {
    return { driver: 'transform', selector: evidence.selector, transform: evidence.transform };
  }
  return WINDOW_OWNER;
}

// ── Fungsi IN-PAGE ─────────────────────────────────────────────────────────────
// Ketiganya dikirim lewat `page.evaluate(fn, arg)`: Playwright menserialisasi
// TUBUH fungsi saja, sehingga tidak boleh menutup variabel/modul Node apa pun
// (helper level-modul tidak tersedia di halaman). Logika pemilih offset
// sengaja ditulis ulang di dalam tiap fungsi.

/** In-page jump. Serialized by Playwright; must not close over Node state. */
export function scrollOwnerJump(input: {
  progress: number;
  owner: ScrollOwner;
}): { y: number; maxScroll: number; driver: ScrollDriverKind } {
  const owner = input.owner;
  const progress = Math.min(1, Math.max(0, input.progress));
  // STAGE107: transform-scroll — set translate pada sumbu dominan, komponen matrix
  // lain dipertahankan apa adanya; deterministik & rewind-able (progress 0 = start).
  if (owner.driver === 'transform') {
    if (!owner.selector || !owner.transform) throw new Error('transform scroll owner has no selector/range');
    const found = document.querySelector(owner.selector);
    if (!(found instanceof HTMLElement)) {
      throw new Error(`transform owner ${owner.selector} not found — refusing window.scrollTo`);
    }
    const axis = owner.transform.axis;
    const range = Math.abs(owner.transform.end - owner.transform.start);
    const target = owner.transform.start + (owner.transform.end - owner.transform.start) * progress;
    const m = new DOMMatrix(getComputedStyle(found).transform === 'none' ? undefined : getComputedStyle(found).transform);
    if (axis === 'x') m.e = target; else m.f = target;
    found.style.transform = m.toString();
    // Offset virtual SELALU positif (progress × rentang) — persis semantik window.scrollY,
    // sehingga konsumen (demo-run: window.scrollTo(0, offsetY)) bebas dari tanda arah
    // translate. Tanda arah hanya hidup di pemetaan matrix di atas.
    return { y: Math.round(range * progress), maxScroll: Math.round(range), driver: 'transform' };
  }
  const horizontal = owner.driver === 'x-window' || owner.driver === 'x-container';
  let scroller: HTMLElement | null = null;
  if (owner.driver === 'container' || owner.driver === 'x-container') {
    if (!owner.selector) throw new Error('container scroll owner has no selector — refusing window.scrollTo');
    const found = document.querySelector(owner.selector);
    if (!(found instanceof HTMLElement)) {
      throw new Error(`scroll owner ${owner.selector} not found — refusing window.scrollTo`);
    }
    scroller = found;
  }
  // STAGE112B: pemilik sumbu-X bergulir sepanjang lebar konten (scrollWidth −
  // clientWidth); pemilik vertikal sepanjang tinggi (scrollHeight − clientHeight).
  const maxScroll = horizontal
    ? (scroller
        ? Math.max(0, scroller.scrollWidth - scroller.clientWidth)
        : Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth))
    : (scroller
        ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
        : Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
  const target = Math.round(maxScroll * progress);
  if (horizontal) {
    // `scroll-behavior: auto` agar lompatan tidak dianimasi (offset harus bertahan
    // pada nilai yang diminta — sama seperti pemilik vertikal).
    if (scroller) {
      scroller.style.setProperty('scroll-behavior', 'auto', 'important');
      scroller.scrollLeft = target;
    } else {
      window.scrollTo({ left: target, top: window.scrollY, behavior: 'instant' as ScrollBehavior });
    }
    return { y: target, maxScroll, driver: owner.driver };
  }
  if (scroller) {
    scroller.style.setProperty('scroll-behavior', 'auto', 'important');
    scroller.scrollTop = target;
  } else {
    window.scrollTo({ left: 0, top: target, behavior: 'instant' as ScrollBehavior });
  }
  return { y: target, maxScroll, driver: scroller ? 'container' : 'window' };
}

/** In-page read of the owner's offset. Same refusal as the jump. */
export function scrollOwnerOffset(owner: ScrollOwner): number {
  if (owner.driver === 'transform') {
    if (!owner.selector || !owner.transform) return 0;
    const found = document.querySelector(owner.selector);
    if (!(found instanceof HTMLElement)) return 0;
    const m = new DOMMatrix(getComputedStyle(found).transform === 'none' ? undefined : getComputedStyle(found).transform);
    const cur = owner.transform.axis === 'x' ? m.e : m.f;
    const dir = Math.sign(owner.transform.end - owner.transform.start) || 1;
    return Math.round((cur - owner.transform.start) * dir) || 0; // || 0: normalisasi -0
  }
  let scroller: HTMLElement | null = null;
  if (owner.driver === 'container' || owner.driver === 'x-container') {
    if (!owner.selector) throw new Error('container scroll owner has no selector — refusing window.scrollTo');
    const found = document.querySelector(owner.selector);
    if (!(found instanceof HTMLElement)) {
      throw new Error(`scroll owner ${owner.selector} not found — refusing window.scrollTo`);
    }
    scroller = found;
  }
  if (owner.driver === 'x-window' || owner.driver === 'x-container') {
    return Math.round(scroller ? scroller.scrollLeft : window.scrollX);
  }
  return Math.round(scroller ? scroller.scrollTop : window.scrollY);
}

/**
 * Metrik pemilik: rentang gulir efektif + tinggi viewport scroller. Untuk pemilik
 * vertikal identik dengan `scrollHeight − clientHeight`; untuk pemilik X:
 * `scrollWidth − clientWidth` (tinggi viewport tetap `clientHeight`/`innerHeight`).
 * In-page; serialized by Playwright.
 */
export function scrollOwnerMetrics(owner: ScrollOwner): { maxScroll: number; viewportHeight: number } {
  if (owner.driver === 'transform') {
    if (!owner.selector || !owner.transform) throw new Error('transform scroll owner has no selector/range');
    return { maxScroll: Math.round(Math.abs(owner.transform.end - owner.transform.start)), viewportHeight: window.innerHeight };
  }
  let scroller: HTMLElement | null = null;
  if (owner.driver === 'container' || owner.driver === 'x-container') {
    if (!owner.selector) throw new Error('container scroll owner has no selector — refusing window.scrollTo');
    const found = document.querySelector(owner.selector);
    if (!(found instanceof HTMLElement)) {
      throw new Error(`scroll owner ${owner.selector} not found — refusing window.scrollTo`);
    }
    scroller = found;
  }
  if (owner.driver === 'x-window' || owner.driver === 'x-container') {
    return {
      maxScroll: scroller
        ? Math.max(0, scroller.scrollWidth - scroller.clientWidth)
        : Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
      viewportHeight: window.innerHeight,
    };
  }
  return {
    maxScroll: scroller
      ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      : Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
    viewportHeight: scroller ? scroller.clientHeight : window.innerHeight,
  };
}

/**
 * STAGE126 — Protokol kedatangan. Probe berpindah dengan langkah kecil, bukan
 * satu lompatan, setiap kali jaraknya besar. Mesin keadaan scroll situs (pinned
 * hero ber-smoothing — switchblade) tertinggal di fase basi setelah lompatan
 * besar: pre-sweep melompat 1.0 → 0, rect prune mengukur hero di x=636 padahal
 * muatan segar x=290 (lengan referensi memotret 290), dan kandidat setia
 * merekonstruksi dunia basi itu (visual:0.25 gagal di setiap run). Langkah
 * ≤400px dengan jeda 60ms memulihkan keadaan benar (6/6 percobaan di situs
 * hidup). Penerapan harus menyeluruh: bila hanya satu fase yang bertahap,
 * trace jadi campuran dunia bersih + basi (terukur: pin drift 345px di s=0).
 *
 * `STDIR_GLIDE_ARRIVAL=0` mematikan (A/B); tanpa variabel lingkungan aktif.
 */
export const GLIDE_STEP_PX = 400;
export const GLIDE_STEP_MS = 60;
export const GLIDE_MAX_STEPS = 120;

export function glideArrivalEnabled(): boolean {
  return process.env.STDIR_GLIDE_ARRIVAL !== '0';
}

export async function glideToScrollProgress(
  page: Page,
  progress: number,
  owner: ScrollOwner = WINDOW_OWNER,
  options: { maxStepPx?: number; maxSteps?: number; stepMs?: number } = {},
): Promise<{ y: number; maxScroll: number; driver: ScrollDriverKind }> {
  const maxStepPx = options.maxStepPx ?? GLIDE_STEP_PX;
  const maxSteps = options.maxSteps ?? GLIDE_MAX_STEPS;
  const stepMs = options.stepMs ?? GLIDE_STEP_MS;
  const maxScroll = await readScrollMax(page, owner);
  const from = await readScrollOffset(page, owner);
  const to = progress * maxScroll;
  const steps = Math.min(maxSteps, Math.max(1, Math.ceil(Math.abs(to - from) / maxStepPx)));
  for (let index = 1; index < steps; index += 1) {
    await jumpToScrollProgress(page, (from + ((to - from) * index) / steps) / maxScroll, owner);
    await page.waitForTimeout(stepMs);
  }
  return jumpToScrollProgress(page, progress, owner);
}

/**
 * Menuju posisi scroll sesuai protokol: bertahap bila jaraknya > satu langkah
 * (dan protokol aktif), ditutup lompatan presisi ke posisi target.
 */
export async function arriveAtScrollProgress(
  page: Page,
  progress: number,
  owner: ScrollOwner = WINDOW_OWNER,
): Promise<{ y: number; maxScroll: number; driver: ScrollDriverKind }> {
  if (!glideArrivalEnabled()) return jumpToScrollProgress(page, progress, owner);
  return glideToScrollProgress(page, progress, owner);
}

/**
 * Daftar fraksi perhentian (tanpa 1) untuk rutinitas yang sudah memiliki loop
 * waypoint sendiri (lengan referensi): fraksi ekuivalen glide ≤ `stepPx`.
 */
export function glideWaypoints(targetDistancePx: number, stepPx = GLIDE_STEP_PX): number[] {
  const steps = Math.min(GLIDE_MAX_STEPS, Math.max(2, Math.ceil(Math.max(0, targetDistancePx) / stepPx) + 1));
  return Array.from({ length: steps - 1 }, (_, index) => (index + 1) / steps);
}

/**
 * STAGE126: tunggu kotak SEMUA elemen berhenti berubah (dua sidik jari identik,
 * `pollMs` terpisah) sebelum geometri diam dibaca (prune setelah pre-sweep).
 * Halaman dengan animasi ambien tak pernah stabil → `false` setelah deadline;
 * pemanggil tetap melanjutkan (perilaku lama), hanya tanpa jaminan diam.
 */
export async function waitForBoxesStable(
  page: Page,
  options: { pollMs?: number; deadlineMs?: number } = {},
): Promise<boolean> {
  const pollMs = options.pollMs ?? 120;
  const deadlineMs = options.deadlineMs ?? 2500;
  const fingerprint = (): Promise<string> =>
    page
      .evaluate(() => {
        let hash = 0;
        let count = 0;
        const prime = 2166136261;
        for (const el of Array.from(document.body?.querySelectorAll('*') ?? [])) {
          if (count >= 20000) break;
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          count += 1;
          const values = [r.left + window.scrollX, r.top + window.scrollY, r.width, r.height];
          for (const value of values) {
            const rounded = Math.round(value * 2);
            hash = (Math.imul(hash ^ (rounded & 0xffff), prime) + (rounded >>> 16)) | 0;
          }
        }
        return `${count}:${hash}`;
      })
      .catch(() => '');
  const startedAt = Date.now();
  let previous = await fingerprint();
  while (Date.now() - startedAt < deadlineMs) {
    await page.waitForTimeout(pollMs);
    const current = await fingerprint();
    if (current !== '' && current === previous) return true;
    previous = current;
  }
  return false;
}

export async function jumpToScrollProgress(
  page: Page,
  progress: number,
  owner: ScrollOwner = WINDOW_OWNER,
): Promise<{ y: number; maxScroll: number; driver: ScrollDriverKind }> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(scrollOwnerJump, { progress, owner });
}

export async function readScrollOffset(page: Page, owner: ScrollOwner = WINDOW_OWNER): Promise<number> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(scrollOwnerOffset, owner);
}

/** Rentang gulir efektif pemilik (px) — konsumen yang menghitung fraksi stop memakai ini. */
export async function readScrollMax(page: Page, owner: ScrollOwner = WINDOW_OWNER): Promise<number> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  if (owner.driver === 'window') {
    // Pemilik vertikal window: identik dengan konvensi lama (tanpa resolve selektor).
    return page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
  }
  if (owner.driver === 'transform' && (!owner.selector || !owner.transform)) return 1;
  return page.evaluate(scrollOwnerMetrics, owner).then((m) => Math.max(1, m.maxScroll), () => 1);
}
