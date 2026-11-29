import type { Page } from 'playwright';
import { BEHAVIOR_ATTRIBUTES, BEHAVIOR_STYLES, type BehaviorFrame, type BehaviorValue, type InteractionPlan, type InteractionRecording, type NodeBinding } from './behavior-types.js';

/**
 * Selector + index allows repeated identical utility classes, e.g. the four
 * Mistral slides share `div.js-media` with no distinguishing attribute.
 * Resolution rules (in-page):
 *   index undefined -> exactly one match required;
 *   index defined   -> at least index+1 matches required.
 */
export function validateInteractionPlans(value: unknown): asserts value is InteractionPlan[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('Interaction plan must be a nonempty array');
  const ids = new Set<string>();
  for (const plan of value as InteractionPlan[]) {
    if (!plan || !/^[\w-]+$/.test(plan.id) || ids.has(plan.id) || !plan.scope || !plan.initial) throw new Error('Invalid/duplicate interaction id, scope or initial state');
    ids.add(plan.id);
    if (!plan.targets || Object.keys(plan.targets).length === 0 || !Array.isArray(plan.steps) || plan.steps.length === 0) throw new Error(`${plan.id}: targets and steps are required`);
    if (plan.settleMs !== undefined && (!Number.isFinite(plan.settleMs) || plan.settleMs < 200 || plan.settleMs > 10000)) throw new Error(`${plan.id}: settleMs must be 200–10000`);
    for (const target of Object.values(plan.targets)) {
      if (typeof target.selector !== 'string' || !target.selector) throw new Error(`${plan.id}: missing selector`);
      if (target.index !== undefined && (!Number.isInteger(target.index) || target.index < 0)) throw new Error(`${plan.id}: index must be a nonnegative integer`);
      if (target.styles?.some(s => !BEHAVIOR_STYLES.includes(s)) || target.attributes?.some(a => !BEHAVIOR_ATTRIBUTES.includes(a))) throw new Error(`${plan.id}: unsupported style/attribute`);
    }
    let state = plan.initial;
    const edges = new Set<string>();
    for (const step of plan.steps) {
      const edge = `${step.from}/${step.control}`;
      if (!plan.targets[step.control] || step.from !== state || !step.to || step.to === step.from || edges.has(edge)) throw new Error(`${plan.id}: invalid, duplicate or discontinuous edge ${edge}`);
      edges.add(edge);
      state = step.to;
    }
    if (plan.setup?.some(key => !plan.targets[key])) throw new Error(`${plan.id}: setup control not in targets`);
  }
}

export function preservedSelectors(plans: InteractionPlan[]): string[] {
  return [...new Set(plans.flatMap(plan => [
    plan.scope,
    // Anak LANGSUNG saja: preserve `*` (seluruh keturunan) menghabiskan budget
    // 200 slot sehingga elemen penting halaman (logo header) terlempar dari
    // trace plan.
    ...Object.values(plan.targets).flatMap(t => t.subtree ? [t.selector, `${t.selector} > *`] : [t.selector]),
  ]))];
}

/**
 * STAGE121: Regex pattern identifying ephemeral / runtime-randomized DOM IDs
 * (Swiper `swiper-wrapper-<hex>`, React `useId()` `:r0:`, Radix/Headless UI/MUI
 * auto-IDs, UUID/hex hashes, and 5+ digit numeric suffixes) that change across
 * reloads and therefore break Pass 1 → Pass 2 selector matching.
 * Single source of truth shared with `src/probe/discovery.ts`.
 */
export const EPHEMERAL_DOM_ID_REGEX_SOURCE =
  '^:[rR][0-9a-zA-Z_-]+:$|^(?:swiper-wrapper-|radix-|headlessui-|react-aria|mui-)|(?:^|[-_])(?=[0-9a-f]*\\d)[0-9a-f]{8,}(?:$|[-_])|[-_]\\d{5,}$';

const EPHEMERAL_DOM_ID_RE = new RegExp(EPHEMERAL_DOM_ID_REGEX_SOURCE, 'i');

export function isEphemeralDomId(id: string): boolean {
  return Boolean(id) && EPHEMERAL_DOM_ID_RE.test(id);
}

/** Stable DOM paths, rather than re-pruning on a reload and reusing ordinal ids. */
export async function nodeBindings(page: Page): Promise<NodeBinding[]> {
  return page.evaluate((ephemeralSource) => {
    const ephemeralRe = new RegExp(ephemeralSource, 'i');
    const bridge = window.__PROBE__!;
    return bridge.elements.map((el, index) => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node.id && !ephemeralRe.test(node.id) && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
          parts.unshift(`#${CSS.escape(node.id)}`);
          break;
        }
        const siblings = Array.from(node.parentElement?.children ?? []);
        parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
      }
      return { id: bridge.elementIds[index]!, selector: parts.join(' > '), tag: el.tagName.toLowerCase() };
    });
  }, EPHEMERAL_DOM_ID_REGEX_SOURCE);
}

export function styleValueEqual(key: string, a: string | undefined, b: string | undefined): boolean {
  if (key === 'opacity') return Math.abs(Number(a) - Number(b)) < 0.025;
  if ((key === 'height' || key === 'width') && (a ?? '').endsWith('px') && (b ?? '').endsWith('px')) {
    return Math.abs(Number.parseFloat(a!) - Number.parseFloat(b!)) <= 1;
  }
  return a === b;
}

export function sameBehavior(a: Record<string, BehaviorValue>, b: Record<string, BehaviorValue>): boolean {
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  return Object.entries(a).every(([id, value]) => {
    const other = b[id];
    if (!other || JSON.stringify(value.attributes) !== JSON.stringify(other.attributes)) return false;
    return Object.entries(value.style).every(([key, v]) =>
      styleValueEqual(key, String(v), other.style[key as keyof BehaviorValue['style']]));
  });
}

/** Dump ketidakcocokan target/atribut/gaya — detail jujur untuk pemeriksa interaksi.
 *  Memakai toleransi yang SAMA dengan sameBehavior: derau sub-piksel (≤1px) bukan
 *  temuan, agar pelanggaran nyata (mis. 89px → 119px) tidak tenggelam. */
export function diffBehavior(a: Record<string, BehaviorValue>, b: Record<string, BehaviorValue>): string {
  const diffs: string[] = [];
  const ids = new Set([...Object.keys(b), ...Object.keys(a)]);
  for (const id of ids) {
    const actual = a[id];
    const expected = b[id];
    if (!expected) {
      diffs.push(`${id}: target tak terduga (tidak direkam)`);
      continue;
    }
    if (!actual) {
      diffs.push(`${id}: elemen tidak ditemukan di halaman`);
      continue;
    }
    for (const [key, expectedValue] of Object.entries(expected.attributes)) {
      const actualValue = (actual.attributes as Record<string, string | null | undefined>)[key];
      if (actualValue !== expectedValue) {
        diffs.push(`${id}.attributes.${key}: rekam=${JSON.stringify(expectedValue)} live=${JSON.stringify(actualValue)}`);
      }
    }
    for (const [key, expectedValue] of Object.entries(expected.style)) {
      const actualValue = (actual.style as Record<string, string | undefined>)[key];
      if (!styleValueEqual(key, actualValue, String(expectedValue))) {
        diffs.push(`${id}.${key}: rekam=${JSON.stringify(expectedValue)} live=${JSON.stringify(actualValue)}`);
      }
    }
  }
  return diffs.slice(0, 8).join(' | ') || 'tanpa ketidakcocokan terdeteksi';
}

interface BoundTarget {
  key: string;
  id: string;
  selector: string;
  index: number;
  styles: string[];
  attributes: string[];
}

export interface BurstTarget { id: string; selector: string; index: number; styles: string[]; attributes: string[] }

export async function snapshotTargets(page: Page, targets: BurstTarget[]): Promise<Record<string, BehaviorValue>> {
  return page.evaluate((targets: BurstTarget[]) => Object.fromEntries(targets.map(target => {
    const el = document.querySelectorAll(target.selector)[target.index];
    if (!el) return [target.id, { style: {}, attributes: {} }];
    const cs = getComputedStyle(el);
    return [target.id, {
      style: Object.fromEntries(target.styles.map(key => [key, cs[key as keyof CSSStyleDeclaration] === undefined ? '' : String(cs[key as keyof CSSStyleDeclaration])])),
      attributes: Object.fromEntries(target.attributes.map(key => [key, el.getAttribute(key)])),
    }];
  })), targets) as Promise<Record<string, BehaviorValue>>;
}

/** Install the frame sampler BEFORE the real click; t=0 is the DOM event. */
export async function installClickBurst(page: Page, selector: string, index: number, targets: BurstTarget[], settleMs: number): Promise<void> {
  await page.evaluate(({ targets, selector, index, settleMs }: { targets: BurstTarget[]; selector: string; index: number; settleMs: number }) => {
    const w = window as unknown as { __interactionBurst?: Promise<{ frames: BehaviorFrame[]; scrollY: number[] }> };
    w.__interactionBurst = new Promise((resolve, reject) => {
      const target = document.querySelectorAll(selector)[index]!;
      const timeout = setTimeout(() => { target.removeEventListener('click', start, true); reject(new Error('Interaction click was not observed')); }, 7000);
      function start() {
        clearTimeout(timeout);
        const frames: BehaviorFrame[] = [];
        const startAt = performance.now();
        const startY = window.scrollY;
        const scrollY: number[] = [];
        const onScroll = () => { scrollY.push(window.scrollY); };
        window.addEventListener('scroll', onScroll, { capture: true, passive: true });
        const sample = () => {
          const t = performance.now() - startAt;
          const values = Object.fromEntries(targets.map(target => {
            const el = document.querySelectorAll(target.selector)[target.index]!;
            const cs = getComputedStyle(el);
            return [target.id, {
              style: Object.fromEntries(target.styles.map(key => [key, cs[key as keyof CSSStyleDeclaration] === undefined ? '' : String(cs[key as keyof CSSStyleDeclaration])])),
              attributes: Object.fromEntries(target.attributes.map(key => [key, el.getAttribute(key)])),
            }];
          }));
          frames.push({ t: Math.round(t), values });
          if (t < settleMs) requestAnimationFrame(sample);
          else {
            window.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions);
            resolve({ frames, scrollY: [startY, ...scrollY] });
          }
        };
        requestAnimationFrame(sample);
      }
      target.addEventListener('click', start, { once: true, capture: true });
    });
  }, { targets, selector, index, settleMs });
}

export async function readClickBurst(page: Page): Promise<{ frames: BehaviorFrame[]; scrollY: number[] }> {
  return page.evaluate(() => (window as unknown as { __interactionBurst: Promise<{ frames: BehaviorFrame[]; scrollY: number[] }> }).__interactionBurst);
}

/** Konteks scroll+visibility terukur (R-A). `scopeSelector` boleh kosong saat
 *  scope tidak dijadikan batasan (mis. nav internal discovery). */
export interface GateMeasurement { scrollY: number; anchorFrac: number; scopeRatio: number; controlRatio: number }

export async function measureGate(page: Page, scopeSelector: string, controlSelector: string): Promise<GateMeasurement | null> {
  return page.evaluate(({ scopeSelector, controlSelector }) => {
    const control = document.querySelector(controlSelector);
    if (!control) return null;
    const rect = control.getBoundingClientRect();
    const visible = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    const controlRatio = rect.height <= 0 ? 1 : visible / rect.height;
    const scope = document.querySelector(scopeSelector);
    let scopeRatio = 1;
    if (scope) {
      const srect = scope.getBoundingClientRect();
      scopeRatio = srect.height <= 0 ? 1 : Math.max(0, Math.min(srect.bottom, window.innerHeight) - Math.max(srect.top, 0)) / srect.height;
    }
    return {
      scrollY: Math.round(window.scrollY),
      anchorFrac: window.innerHeight > 0 ? (rect.top + rect.height / 2) / window.innerHeight : 0.5,
      scopeRatio,
      controlRatio,
    };
  }, { scopeSelector, controlSelector }) as Promise<GateMeasurement | null>;
}

export async function recordInteractions(page: Page, plans: InteractionPlan[], bindings: NodeBinding[]): Promise<InteractionRecording[]> {
  const recordings: InteractionRecording[] = [];
  for (const plan of plans) {
    const bound = await page.evaluate(({ plan, bindings }) => {
      const resolve = (selector: string, index: number): Element => {
        const nodes = document.querySelectorAll(selector);
        if (index === 0 && nodes.length === 0) throw new Error(`Selector matched nothing: ${selector}`);
        const el = nodes[index];
        if (!el) throw new Error(`Selector matched fewer than ${index + 1} nodes: ${selector} (${nodes.length})`);
        return el;
      };
      const map = new Map(bindings.map(b => [document.querySelector(b.selector), b.id]));
      const scope = resolve(plan.scope, 0);
      const scopeId = map.get(scope);
      if (!scopeId) throw new Error(`Interaction scope was pruned: ${plan.scope}`);
      const targets = Object.entries(plan.targets).map(([key, target]) => {
        const el = resolve(target.selector, target.index ?? 0);
        const id = map.get(el);
        if (!id || !scope.contains(el)) throw new Error(`Interaction target missing, pruned or outside scope: ${target.selector}[${target.index ?? 0}]`);
        return {
          key, id, selector: target.selector, index: target.index ?? 0,
          styles: target.styles ?? ['opacity', 'visibility', 'display'],
          attributes: target.attributes ?? [],
        };
      });
      return { scopeId, targets };
    }, { plan, bindings });
    await page.locator(plan.scope).first().scrollIntoViewIfNeeded();
    const settleMs = plan.settleMs ?? 1200;
    const click = async (key: string) => {
      const target = bound.targets.find(t => t.key === key)!;
      const refusal = await page.evaluate(({ selector, index }) => {
        const el = document.querySelectorAll(selector)[index] as HTMLElement | undefined;
        if (!el) return 'missing control';
        const anchor = el.closest('a[href]');
        if (anchor && anchor.getAttribute('href') !== '#') return 'control navigates away';
        if (el.closest('form')) return 'control submits a form';
        return '';
      }, target);
      if (refusal) throw new Error(`${key}: ${refusal}`);
      // Real pointing-device click after hit-testing, like a user.
      await page.locator(target.selector).nth(target.index).click({ timeout: 5000 });
    };
    const snapshot = () => snapshotTargets(page, bound.targets);
    for (const key of plan.setup ?? []) { await click(key); await page.waitForTimeout(settleMs); }
    await page.waitForTimeout(settleMs);
    const firstControl = bound.targets.find(t => t.key === plan.steps[0]!.control)!;
    const initialGateMeasured = await measureGate(page, plan.scope, firstControl.selector);
    const initialGate = initialGateMeasured ? { ...initialGateMeasured, anchorId: firstControl.id } : null;
    const recording: InteractionRecording = { id: plan.id, scopeId: bound.scopeId, initial: plan.initial, states: { [plan.initial]: await snapshot() }, transitions: [], ...(initialGate ? { initialGate } : {}) };
    for (const step of plan.steps) {
      const before = await snapshot();
      if (!sameBehavior(before, recording.states[step.from]!)) throw new Error(`${plan.id}/${step.from}: source state drifted (autoplay or incomplete settling)`);
      const control = bound.targets.find(t => t.key === step.control)!;
      // Pre-scroll: Playwright would otherwise auto-scroll during click() and
      // look like page contamination.
      await page.locator(control.selector).nth(control.index).scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      // Gate replay (R-A): konteks terukur setelah pra-gulir, sebelum klik.
      const gate = await measureGate(page, plan.scope, control.selector);
      // Install the frame sampler before the real click. t=0 is the DOM event.
      await installClickBurst(page, control.selector, control.index, bound.targets, settleMs);
      const url = page.url();
      await click(step.control);
      const burst = await readClickBurst(page);
      const frames = burst.frames;
      if (page.url() !== url) throw new Error(`${plan.id}: click navigated (url changed)`);
      const baseY = burst.scrollY[0] ?? 0;
      const drift = Math.max(...burst.scrollY.map(y => Math.abs(y - baseY)), 0);
      if (drift > 3) throw new Error(`${plan.id}: click caused page scroll (${drift.toFixed(1)}px)`);
      const after = frames.at(-1)!.values;
      const tail = frames.findLast(frame => frame.t <= frames.at(-1)!.t - 120);
      if (!tail || !sameBehavior(after, tail.values)) throw new Error(`${plan.id}/${step.to}: state did not settle; increase settleMs or constrain properties`);
      if (sameBehavior(before, after)) throw new Error(`${plan.id}/${step.to}: click produced no measured state change`);
      if (recording.states[step.to] && !sameBehavior(after, recording.states[step.to]!)) throw new Error(`${plan.id}/${step.to}: state is not reproducible`);
      recording.states[step.to] = after;
      // Drop only the stable tail, retaining one final measured frame.
      while (frames.length > 2 && sameBehavior(frames[frames.length - 2]!.values, after)) frames.pop();
      recording.transitions.push({ controlId: control.id, from: step.from, to: step.to, frames: [{ t: 0, values: before }, ...frames], ...(gate ? { gate: { ...gate, anchorId: control.id } } : {}) });
    }
    recordings.push(recording);
  }
  return recordings;
}