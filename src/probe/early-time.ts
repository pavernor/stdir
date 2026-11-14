import type { Page } from 'playwright';
import type { NodeBinding, TimeObservation } from './behavior-types.js';
import { jumpToScrollProgress, WINDOW_OWNER, type ScrollOwner } from './scroll-owner.js';

/** Runs as an init script, before page scripts; records parser-time mutations too. */
export function installEarlyTime({ bindings, windowMs }: { bindings: NodeBinding[]; windowMs: number }): void {
  const observations: TimeObservation[] = bindings.map(b => ({ targetId: b.id, trigger: { kind: 'load' }, samples: [] }));
  let stopped = false, stopAt = Infinity, frame = 0;
  const origins = new Map<string, number>();
  const isPureTranslation3D = (m: DOMMatrixReadOnly): boolean =>
    Math.abs(m.m11 - 1) < 1e-4 &&
    Math.abs(m.m22 - 1) < 1e-4 &&
    Math.abs(m.m33 - 1) < 1e-4 &&
    Math.abs(m.m44 - 1) < 1e-4 &&
    Math.abs(m.m12) < 1e-3 &&
    Math.abs(m.m13) < 1e-3 &&
    Math.abs(m.m14) < 1e-3 &&
    Math.abs(m.m21) < 1e-3 &&
    Math.abs(m.m23) < 1e-3 &&
    Math.abs(m.m24) < 1e-3 &&
    Math.abs(m.m31) < 1e-3 &&
    Math.abs(m.m32) < 1e-3 &&
    Math.abs(m.m34) < 1e-3;
  const sample = () => {
    if (stopped) return;
    const now = performance.now();
    for (let i = 0; i < bindings.length; i++) {
      const binding = bindings[i]!;
      const el = document.querySelector(binding.selector);
      if (!el || el.tagName.toLowerCase() !== binding.tag) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const cs = getComputedStyle(el);
      const matrix = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform);
      // GSAP force3D ("auto") emits translate3d -> matrix3d(1,0,0,0, 0,1,0,0, 0,0,1,0, tx,ty,tz,1)
      // where matrix.is2D is false even for pure X/Y translation. Accept 2D/3D pure translation for x/y,
      // and keep opacity samples (with NaN x/y) when rotation/scale is present.
      const pureTrans = isPureTranslation3D(matrix);
      if (!origins.has(binding.id)) origins.set(binding.id, now);
      const series = observations[i]!.samples;
      const t = Math.round(now - origins.get(binding.id)!);
      if (series.at(-1)?.t === t) continue;
      series.push({
        t,
        opacity: Number(cs.opacity),
        x: pureTrans ? matrix.m41 : Number.NaN,
        y: pureTrans ? matrix.m42 : Number.NaN,
      });
    }
  };
  const tick = () => {
    sample();
    if (performance.now() < stopAt && !stopped) frame = requestAnimationFrame(tick);
    else stop();
  };
  const observer = new MutationObserver(sample);
  observer.observe(document, { childList: true, subtree: true });
  function stop() { stopped = true; cancelAnimationFrame(frame); observer.disconnect(); }
  document.addEventListener('DOMContentLoaded', () => { stopAt = performance.now() + windowMs; }, { once: true });
  frame = requestAnimationFrame(tick);
  (window as unknown as { __earlyTime: { stop: () => TimeObservation[] } }).__earlyTime = { stop: () => { sample(); stop(); return observations; } };
}

/** Register once per page; every navigation (run) re-executes it fresh. */
export async function registerEarlyTime(page: Page, bindings: NodeBinding[], windowMs: number): Promise<void> {
  await page.addInitScript('globalThis.__name ||= (f) => f');
  await page.addInitScript(installEarlyTime, { bindings, windowMs });
}

export async function captureEarlyTime(page: Page, url: string, windowMs: number, timeout: number): Promise<TimeObservation[]> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  await page.waitForTimeout(windowMs + 50);
  return page.evaluate(() => (window as unknown as { __earlyTime: { stop: () => TimeObservation[] } }).__earlyTime.stop());
}

/**
 * A window starts before the scroll stimulus. It never contains interaction clicks.
 * The jump uses the calibrated owner. A container owner does not call window.scrollTo.
 */
export async function captureScrollTime(
  page: Page,
  bindings: NodeBinding[],
  progress: number,
  windowMs: number,
  owner: ScrollOwner = WINDOW_OWNER,
): Promise<TimeObservation[]> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  await page.evaluate(({ bindings, progress, windowMs }) => {
    const result: TimeObservation[] = bindings.map(b => ({ targetId: b.id, trigger: { kind: 'scroll', progress }, samples: [] }));
    const start = performance.now();
    const isPureTranslation3D = (m: DOMMatrixReadOnly): boolean =>
      Math.abs(m.m11 - 1) < 1e-4 &&
      Math.abs(m.m22 - 1) < 1e-4 &&
      Math.abs(m.m33 - 1) < 1e-4 &&
      Math.abs(m.m44 - 1) < 1e-4 &&
      Math.abs(m.m12) < 1e-3 &&
      Math.abs(m.m13) < 1e-3 &&
      Math.abs(m.m14) < 1e-3 &&
      Math.abs(m.m21) < 1e-3 &&
      Math.abs(m.m23) < 1e-3 &&
      Math.abs(m.m24) < 1e-3 &&
      Math.abs(m.m31) < 1e-3 &&
      Math.abs(m.m32) < 1e-3 &&
      Math.abs(m.m34) < 1e-3;
    const sample = () => {
      const t = Math.round(performance.now() - start);
      for (let i = 0; i < bindings.length; i++) {
        const el = document.querySelector(bindings[i]!.selector);
        if (!el || el.tagName.toLowerCase() !== bindings[i]!.tag) continue;
        const cs = getComputedStyle(el), rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const matrix = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform);
        const pureTrans = isPureTranslation3D(matrix);
        result[i]!.samples.push({
          t,
          opacity: Number(cs.opacity),
          x: pureTrans ? matrix.m41 : Number.NaN,
          y: pureTrans ? matrix.m42 : Number.NaN,
        });
      }
    };
    sample();
    let frame = 0;
    const tick = () => {
      sample();
      if (performance.now() - start < windowMs) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    (window as unknown as { __scrollTime?: { stop: () => TimeObservation[] } }).__scrollTime = {
      stop: () => { cancelAnimationFrame(frame); sample(); return result; },
    };
  }, { bindings, progress, windowMs });
  try {
    // Stimulus is the calibrated owner, not the window. A missing container
    // throws — it must not fall through to window.scrollTo.
    await jumpToScrollProgress(page, progress, owner);
    await page.waitForTimeout(windowMs + 40);
    return await page.evaluate(() => {
      const handle = (window as unknown as { __scrollTime?: { stop: () => TimeObservation[] } }).__scrollTime;
      if (!handle) throw new Error('scroll-time sampler was not installed');
      return handle.stop();
    });
  } catch (error) {
    await page.evaluate(() => {
      (window as unknown as { __scrollTime?: { stop: () => unknown } }).__scrollTime?.stop();
    }).catch(() => undefined);
    throw error;
  }
}
