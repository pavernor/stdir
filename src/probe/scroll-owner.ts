import type { Page } from 'playwright';
import type { ScrollDriverEvidence } from './types.js';

/**
 * Portable scroll owner. The live element from calibration does not survive a
 * fresh load (time-arm), so the wheel-verified selector is the identity.
 * A container owner must never fall through to `window.scrollTo`: that writes
 * frames the user does not see.
 */
export interface ScrollOwner {
  driver: 'window' | 'container' | 'transform';
  selector: string | null;
  /** STAGE107: rentang translate elemen transform-scroll (driver 'transform'). */
  transform?: { axis: 'x' | 'y'; start: number; end: number };
}

export const WINDOW_OWNER: ScrollOwner = { driver: 'window', selector: null };

export function ownerFromEvidence(
  evidence: Pick<ScrollDriverEvidence, 'driver' | 'selector' | 'transform'> | null | undefined,
): ScrollOwner {
  if (!evidence) return WINDOW_OWNER;
  if (evidence.driver === 'container') return { driver: 'container', selector: evidence.selector };
  if (evidence.driver === 'transform' && evidence.transform) {
    return { driver: 'transform', selector: evidence.selector, transform: evidence.transform };
  }
  return WINDOW_OWNER;
}

/** In-page jump. Serialized by Playwright; must not close over Node state. */
export function scrollOwnerJump(input: {
  progress: number;
  owner: ScrollOwner;
}): { y: number; maxScroll: number; driver: 'window' | 'container' | 'transform' } {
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
  let scroller: HTMLElement | null = null;
  if (owner.driver === 'container') {
    if (!owner.selector) throw new Error('container scroll owner has no selector — refusing window.scrollTo');
    const found = document.querySelector(owner.selector);
    if (!(found instanceof HTMLElement)) {
      throw new Error(`scroll owner ${owner.selector} not found — refusing window.scrollTo`);
    }
    scroller = found;
  }
  const maxScroll = scroller
    ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const y = Math.round(maxScroll * progress);
  if (scroller) scroller.scrollTop = y;
  else window.scrollTo(0, y);
  return { y, maxScroll, driver: scroller ? 'container' : 'window' };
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
  if (owner.driver !== 'container') return window.scrollY;
  if (!owner.selector) throw new Error('container scroll owner has no selector — refusing window.scrollTo');
  const found = document.querySelector(owner.selector);
  if (!(found instanceof HTMLElement)) {
    throw new Error(`scroll owner ${owner.selector} not found — refusing window.scrollTo`);
  }
  return found.scrollTop;
}

export async function jumpToScrollProgress(
  page: Page,
  progress: number,
  owner: ScrollOwner = WINDOW_OWNER,
): Promise<{ y: number; maxScroll: number; driver: 'window' | 'container' | 'transform' }> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(scrollOwnerJump, { progress, owner });
}

export async function readScrollOffset(page: Page, owner: ScrollOwner = WINDOW_OWNER): Promise<number> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(scrollOwnerOffset, owner);
}
