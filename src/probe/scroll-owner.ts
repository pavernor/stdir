import type { Page } from 'playwright';
import type { ScrollDriverEvidence } from './types.js';

/**
 * Portable scroll owner. The live element from calibration does not survive a
 * fresh load (time-arm), so the wheel-verified selector is the identity.
 * A container owner must never fall through to `window.scrollTo`: that writes
 * frames the user does not see.
 */
export interface ScrollOwner {
  driver: 'window' | 'container';
  selector: string | null;
}

export const WINDOW_OWNER: ScrollOwner = { driver: 'window', selector: null };

export function ownerFromEvidence(
  evidence: Pick<ScrollDriverEvidence, 'driver' | 'selector'> | null | undefined,
): ScrollOwner {
  if (!evidence || evidence.driver !== 'container') return WINDOW_OWNER;
  return { driver: 'container', selector: evidence.selector };
}

/** In-page jump. Serialized by Playwright; must not close over Node state. */
export function scrollOwnerJump(input: {
  progress: number;
  owner: ScrollOwner;
}): { y: number; maxScroll: number; driver: 'window' | 'container' } {
  const owner = input.owner;
  const progress = Math.min(1, Math.max(0, input.progress));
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
): Promise<{ y: number; maxScroll: number; driver: 'window' | 'container' }> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(scrollOwnerJump, { progress, owner });
}

export async function readScrollOffset(page: Page, owner: ScrollOwner = WINDOW_OWNER): Promise<number> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(scrollOwnerOffset, owner);
}
