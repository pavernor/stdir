import type { Page } from 'playwright';
import { BEHAVIOR_ATTRIBUTES, BEHAVIOR_STYLES, type BehaviorValue, type InteractionGate, type InteractionRecording, type NodeBinding } from './behavior-types.js';
import { EPHEMERAL_DOM_ID_REGEX_SOURCE, installClickBurst, isEphemeralDomId, measureGate, readClickBurst, snapshotTargets, type BurstTarget } from './interactions.js';

export { isEphemeralDomId };

/**
 * Automatic interaction discovery (differential probing).
 *
 * Two passes, because the pruner must know which elements matter BEFORE it can
 * keep them:
 *   pass 1 (raw DOM): find candidate clusters, click each member, diff computed
 *     style/attribute channels over the cluster's nearest section → interest set
 *   pass 2 (instrumented): with interest elements guaranteed in the trace,
 *     explore the state graph reachable from the initial state and record the
 *     same verified recording format as explicit plans.
 *
 * Safety: candidates inside nav/header/footer/forms and real links are refused;
 * a navigation or page scroll aborts the cluster (measured, not assumed).
 */
export interface DiscoveryOptions {
  maxClusters: number;
  maxControls: number;
  settleMs: number;
  maxProbes: number;
  maxInterest: number;
}

export const DEFAULT_DISCOVERY: DiscoveryOptions = { maxClusters: 2, maxControls: 8, settleMs: 900, maxProbes: 28, maxInterest: 48 };

export interface DiscoveredCluster {
  containerPath: string;
  label: string;
  members: Array<{ path: string; label: string }>;
  /** Interest PER-CLUSTER (target + kontrol); mencegah elemen cluster lain
   *  (mis. scrollspy) mencemari identitas state graf ini. */
  interest?: string[];
}
/** Open box measured while a control was held open. Same tuple as `data-stdir-reveal`. */
export interface OpenBox {
  selector: string;
  rect: [number, number, number, number];
  text?: string;
}

export interface DiscoveryPlan {
  clusters: DiscoveredCluster[];
  interest: string[];
  skipped: string[];
  graphs: number;
  /**
   * Panels whose used height grew past HEIGHT_STATE_MIN_PX. Prune at s=0
   * would otherwise drop the closed box, and the open state would have no node.
   */
  openBoxes: OpenBox[];
}

export async function detectClusters(page: Page): Promise<DiscoveredCluster[]> {
  return page.evaluate((ephemeralSource) => {
    const ephemeralRe = new RegExp(ephemeralSource, 'i');
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node.id && !ephemeralRe.test(node.id) && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
        const siblings = Array.from(node.parentElement?.children ?? []);
        parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
      }
      return parts.join(' > ');
    };
    const candidates: Element[] = [];
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const tag = el.tagName.toLowerCase();
      if (['html', 'body', 'script', 'style', 'link', 'meta', 'head', 'title', 'svg', 'path'].includes(tag)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 14) continue;
      if (el.closest('nav,header,footer,form,[role="dialog"]')) continue;
      const anchor = el.closest('a[href]');
      if (anchor) {
        const href = anchor.getAttribute('href') ?? '';
        if (href && href !== '#' && !href.startsWith('#')) continue; // real navigation is out of scope
      }
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') continue;
      let cs: CSSStyleDeclaration;
      try { cs = getComputedStyle(el); } catch { continue; }
      if (cs.cursor !== 'pointer' || cs.pointerEvents === 'none') continue;
      candidates.push(el);
    }
    // Outermost candidates only: nested pointer elements are one control.
    const set = new Set(candidates);
    const outer = candidates.filter(el => {
      for (let a = el.parentElement; a; a = a.parentElement) if (set.has(a)) return false;
      return true;
    });
    const clusterMap = new Map<Element, Element[]>();
    for (const el of outer) {
      let node: Element | null = el.parentElement;
      let container: Element | null = null;
      while (node && node !== document.body) {
        if (outer.filter(o => node!.contains(o)).length >= 2) { container = node; break; }
        node = node.parentElement;
      }
      if (!container) continue;
      clusterMap.set(container, [...(clusterMap.get(container) ?? []), el]);
    }
    const out: DiscoveredCluster[] = [];
    for (const [container, list] of clusterMap) {
      if (list.length < 2 || list.length > 8) continue;
      const r = container.getBoundingClientRect();
      if (r.width * r.height < 1000) continue;
      out.push({
        containerPath: pathOf(container),
        label: String(container.className ?? '').slice(0, 60),
        members: list.map(el => ({ path: pathOf(el), label: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) })),
      });
    }
    return out;
  }, EPHEMERAL_DOM_ID_REGEX_SOURCE);
}

interface ScopeSnapshot { paths: string[]; values: Record<string, BehaviorValue> }

async function snapshotScope(page: Page, scopePath: string): Promise<ScopeSnapshot> {
  return page.evaluate(({ scopePath, styles, attributes, ephemeralSource }) => {
    const scope = document.querySelector(scopePath);
    if (!scope) return { paths: [], values: {} };
    const ephemeralRe = new RegExp(ephemeralSource, 'i');
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node.id && !ephemeralRe.test(node.id) && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
        const siblings = Array.from(node.parentElement?.children ?? []);
        parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
      }
      return parts.join(' > ');
    };
    const paths: string[] = [];
    const values: Record<string, BehaviorValue> = {};
    for (const el of Array.from(scope.querySelectorAll('*'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      // Elemen tersembunyi (visibility/display) tetap disampel: menghilangnya
      // sebuah elemen adalah perubahan state yang harus terdeteksi.
      const cs = getComputedStyle(el);
      const path = pathOf(el);
      paths.push(path);
      values[path] = {
        style: Object.fromEntries(styles.map(key => [key, cs[key as keyof CSSStyleDeclaration] === undefined ? '' : String(cs[key as keyof CSSStyleDeclaration])])),
        attributes: Object.fromEntries(attributes.map(key => [key, el.getAttribute(key)])),
      };
    }
    return { paths, values };
  }, { scopePath, styles: [...BEHAVIOR_STYLES], attributes: [...BEHAVIOR_ATTRIBUTES], ephemeralSource: EPHEMERAL_DOM_ID_REGEX_SOURCE });
}

/** Per-properti equality check (dipakai juga untuk tahu APA yang berubah). */
/**
 * A click whose only measured diffs are inherited paint (color /
 * backgroundColor) is not a discrete state machine. APC `auto-0` recorded
 * exactly that — `Maatwerk pallets` flickered one ancestor's color — then
 * could not be navigated back (`target=s1 got=s0`). Replay of that edge
 * fails by construction. Opacity, visibility, display, transform and
 * attributes, and a used-height change above HEIGHT_STATE_MIN_PX, are the
 * discrete channels. A 1px reflow is not an open.
 */
const INHERITED_FLICKER = new Set(['color', 'backgroundColor']);

/** Used-height delta that counts as open/close. Below this is reflow noise. */
export const HEIGHT_STATE_MIN_PX = 8;

export function isDiscreteStateChange(props: string[]): boolean {
  return props.some((prop) => prop !== '*' && !INHERITED_FLICKER.has(prop));
}

export function changedProps(a: BehaviorValue | undefined, b: BehaviorValue | undefined): string[] {
  if (!a || !b) return ['*'];
  const props: string[] = [];
  if (JSON.stringify(a.attributes) !== JSON.stringify(b.attributes)) props.push('attr');
  for (const key of ['opacity'] as const) {
    if (Math.abs(Number(a.style[key]) - Number(b.style[key])) > 0.025) props.push(key);
  }
  const matrix = (value: string | undefined): number[] | null => {
    const match = value?.match(/matrix(?:3d)?\(([^)]+)\)/);
    return match ? (match[1] ?? '').split(',').map(Number) : null;
  };
  const ma = matrix(a.style.transform), mb = matrix(b.style.transform);
  if (a.style.transform !== b.style.transform) {
    if (!ma || !mb || ma.length !== mb.length) props.push('transform');
    else if (ma.some((v, i) => {
      const isTrans = ma.length === 16 ? (i >= 12 && i <= 14) : i >= ma.length - 2;
      return Math.abs(v - mb[i]!) > (isTrans ? 0.5 : 0.005);
    })) props.push('transform');
  }
  for (const key of ['visibility', 'display', 'color', 'backgroundColor'] as const) {
    if (a.style[key] !== b.style[key]) props.push(key);
  }
  const px = (value: string | undefined): number | null => {
    if (!value || !value.endsWith('px')) return null;
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : null;
  };
  const closedH = px(a.style.height);
  const openH = px(b.style.height);
  if (closedH !== null && openH !== null && Math.abs(closedH - openH) > HEIGHT_STATE_MIN_PX) props.push('height');
  return props;
}

/** Detection equality: tolerance absorbs sub-pixel matrix noise and idle rounding. */
export function detectionEqual(a: BehaviorValue | undefined, b: BehaviorValue | undefined): boolean {
  return changedProps(a, b).length === 0;
}

export interface PrepareOptions {
  /** Click + settle budget per member probe. */
  settleMs: number;
  maxClusters: number;
  maxControls: number;
  maxInterest: number;
  /** STAGE101: total wall-clock budget untuk seluruh pass (default 90s). */
  maxDurationMs?: number;
  /** Fresh-load reset (reload + consent); discovery navigation depends on it. */
  reset: () => Promise<void>;
}

export async function prepareDiscovery(page: Page, options: PrepareOptions): Promise<DiscoveryPlan> {
  // STAGE101: bounded wall-clock — tanpa ini, banyak cluster ter-intercept +
  // reset (reload penuh ~21s di raycast) bisa menghabiskan seluruh timeout probe.
  const startedAt = Date.now();
  const maxDurationMs = options.maxDurationMs ?? 90_000;
  const timeBudgetLeft = (): number => maxDurationMs - (Date.now() - startedAt);
  const clusters = (await detectClusters(page)).slice(0, options.maxClusters);
  const interest = new Set<string>();
  const skipped: string[] = [];
  const kept: DiscoveredCluster[] = [];
  const openBoxes = new Map<string, OpenBox>();
  for (let clusterIndex = 0; clusterIndex < clusters.length; clusterIndex += 1) {
    const cluster = clusters[clusterIndex]!;
    if (timeBudgetLeft() <= 0) {
      skipped.push(`discovery phase time budget reached (${Date.now() - startedAt}ms); remaining ${clusters.length - clusterIndex} cluster(s) skipped`);
      break;
    }
    if (cluster.members.length > options.maxControls) { skipped.push(`${cluster.label}: too many controls`); continue; }
    const scopePath = await page.evaluate(({ containerPath, ephemeralSource }) => {
      const container = document.querySelector(containerPath);
      const scope = container?.closest('section,article,main,[role="region"]') ?? container?.parentElement?.parentElement ?? container;
      if (!scope) return '';
      const ephemeralRe = new RegExp(ephemeralSource, 'i');
      const pathOf = (el: Element): string => {
        const parts: string[] = [];
        for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
          if (node.id && !ephemeralRe.test(node.id) && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
          const siblings = Array.from(node.parentElement?.children ?? []);
          parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${siblings.indexOf(node) + 1})`);
        }
        return parts.join(' > ');
      };
      return pathOf(scope);
    }, { containerPath: cluster.containerPath, ephemeralSource: EPHEMERAL_DOM_ID_REGEX_SOURCE });
    if (!scopePath) { skipped.push(`${cluster.label}: no section scope`); continue; }
    const changed = new Map<string, Set<string>>();
    const note = (path: string, props: string[]): void => {
      const set = changed.get(path) ?? new Set<string>();
      for (const prop of props) set.add(prop);
      changed.set(path, set);
    };
    let aborted = false;
    // STAGE101: consecutive click-failure early-exit per cluster — klik yang
    // timeout/intercept beruntun menandakan kontrol mati; reset counter saat
    // satu klik berhasil.
    let consecutiveClickFails = 0;
    const url = page.url();
    for (let memberIndex = 0; memberIndex < cluster.members.length; memberIndex += 1) {
      const member = cluster.members[memberIndex]!;
      if (timeBudgetLeft() <= 0) {
        skipped.push(`${cluster.label}: time budget reached (${Date.now() - startedAt}ms); aborting remaining ${cluster.members.length - memberIndex} member(s)`);
        break; // reset() di bawah tetap dijalankan — browser tidak tertinggal di halaman lain
      }
      await page.evaluate((path) => document.querySelector(path)?.scrollIntoView({ block: 'center', inline: 'nearest' }), member.path);
      await page.waitForTimeout(400);
      const refusal = await page.evaluate((path) => {
        const el = document.querySelector(path) as HTMLElement | null;
        if (!el) return 'missing';
        if (el.closest('form')) return 'form';
        return '';
      }, member.path);
      if (refusal) continue;
      // Baseline DIAMBIL setelah scroll selesai: animasi entrance yang dipicu
      // scroll bukan perubahan state interaksi.
      const pre = await snapshotScope(page, scopePath);
      try {
        await page.locator(member.path).click({ timeout: 5000 });
      } catch {
        consecutiveClickFails += 1;
        skipped.push(`${cluster.label}: member click timeout/intercepted (${member.path})`);
        if (consecutiveClickFails >= 3) {
          skipped.push(`${cluster.label}: aborted after 3 consecutive click timeouts/intercepts`);
          break;
        }
        continue;
      }
      consecutiveClickFails = 0;
      await page.waitForTimeout(options.settleMs);
      if (page.url() !== url) { skipped.push(`${cluster.label}: click navigated`); aborted = true; break; }
      const post = await snapshotScope(page, scopePath);
      const grown: string[] = [];
      for (const [path, value] of Object.entries(pre.values)) {
        const now = post.values[path];
        if (!now) { note(path, ['*']); continue; }
        const props = changedProps(value, now);
        if (props.length > 0) note(path, props);
        if (props.includes('height')) grown.push(path);
      }
      if (grown.length > 0) {
        for (const box of await readOpenBoxes(page, grown)) {
          const previous = openBoxes.get(box.selector);
          if (!previous || box.rect[3] > previous.rect[3]) openBoxes.set(box.selector, box);
        }
      }
      for (const [path, value] of Object.entries(post.values)) {
        if (!pre.values[path]) note(path, ['*']);
      }
    }
    await options.reset();
    if (aborted) continue;
    if (changed.size === 0) { skipped.push(`${cluster.label}: no measurable state change`); continue; }
    // Dedup pewarisan & kaskade struktural:
    //  1. Properti warisan CSS (color/visibility) pada keturunan tidak perlu
    //     menjadi target tersendiri bila ancestor-nya juga mengubah properti tsb.
    //  2. STAGE121: saat ancestor mengubah `display` atau muncul/hilang (`*`),
    //     keturunan yang hanya ikut muncul/hilang (`*`/`display`/`visibility`/
    //     `color`) otomatis ikut ancestor sehingga tidak membengkak jadi
    //     "diff too broad". Turunan yang mengubah properti otonom (opacity,
    //     transform, backgroundColor, attr, height) tetap dipertahankan.
    const inheritedOnly = new Set(['color', 'visibility']);
    const structuralCascadeOnly = new Set(['*', 'display', 'visibility', 'color']);
    const ordered = [...changed.entries()].sort((a, b) => a[0].length - b[0].length);
    const keptPaths = new Map<string, Set<string>>();
    for (const [path, props] of ordered) {
      const redundantInherited = [...props].every(prop =>
        inheritedOnly.has(prop) &&
        [...keptPaths.entries()].some(([ancestor, ancestorProps]) => path.startsWith(`${ancestor} > `) && ancestorProps.has(prop)));
      const redundantStructural =
        !redundantInherited &&
        [...props].every(prop => structuralCascadeOnly.has(prop)) &&
        [...keptPaths.entries()].some(
          ([ancestor, ancestorProps]) =>
            path.startsWith(`${ancestor} > `) && (ancestorProps.has('display') || ancestorProps.has('*')),
        );
      if (!redundantInherited && !redundantStructural) keptPaths.set(path, props);
    }
    if (keptPaths.size + cluster.members.length + 1 > options.maxInterest) {
      skipped.push(`${cluster.label}: diff too broad (${keptPaths.size})`);
      continue;
    }
    interest.add(cluster.containerPath);
    for (const member of cluster.members) interest.add(member.path);
    for (const path of keptPaths.keys()) interest.add(path);
    cluster.interest = [cluster.containerPath, ...cluster.members.map(member => member.path), ...keptPaths.keys()];
    kept.push(cluster);
  }
  return {
    clusters: kept,
    interest: [...interest],
    skipped,
    graphs: 0,
    openBoxes: [...openBoxes.values()].filter((box) => interest.has(box.selector)),
  };
}

/** Read the open border box while the control is still held open. */
export async function readOpenBoxes(page: Page, selectors: string[]): Promise<OpenBox[]> {
  return page.evaluate((selectors) => {
    return selectors.flatMap((selector) => {
      const el = document.querySelector(selector);
      if (!el) return [];
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return [];
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
      return [{
        selector,
        rect: [Math.round(r.left), Math.round(r.top + window.scrollY), Math.round(r.width), Math.round(r.height)] as [number, number, number, number],
        ...(text ? { text } : {}),
      }];
    });
  }, selectors);
}

/** Stamp measured open boxes so prune at the closed s=0 still has a node. Does not overwrite a scroll-reveal stamp. */
export async function stampOpenBoxes(page: Page, boxes: OpenBox[]): Promise<number> {
  if (boxes.length === 0) return 0;
  return page.evaluate((items) => {
    let stamped = 0;
    for (const box of items) {
      const el = document.querySelector(box.selector);
      if (!el || el.hasAttribute('data-stdir-reveal')) continue;
      el.setAttribute('data-stdir-reveal', box.rect.join(','));
      if (box.text) el.setAttribute('data-stdir-reveal-text', box.text);
      stamped += 1;
    }
    return stamped;
  }, boxes);
}

interface DiscoveredState { name: string; values: Record<string, BehaviorValue> }

export interface RecordDiscoveryOptions {
  settleMs: number;
  maxProbes: number;
  /** STAGE101: total wall-clock budget untuk seluruh fase recording (default 90s). */
  maxDurationMs?: number;
  reset: () => Promise<void>;
}

export async function recordDiscovered(page: Page, bindings: NodeBinding[], plan: DiscoveryPlan, options: RecordDiscoveryOptions): Promise<InteractionRecording[]> {
  // STAGE101: bounded wall-clock + consecutive-navfail early-exit — kontrol
  // mati tidak boleh membakar maxProbes × ~12s sampai timeout probe habis.
  const startedAt = Date.now();
  const maxDurationMs = options.maxDurationMs ?? 90_000;
  const byPath = new Map(bindings.map(binding => [binding.selector, binding]));
  const recordings: InteractionRecording[] = [];
  let graphIndex = 0;
  for (let clusterIndex = 0; clusterIndex < plan.clusters.length; clusterIndex += 1) {
    const cluster = plan.clusters[clusterIndex]!;
    if (Date.now() - startedAt >= maxDurationMs) {
      plan.skipped.push(`recording phase time budget reached (${Date.now() - startedAt}ms); remaining ${plan.clusters.length - clusterIndex} cluster(s) skipped`);
      break; // recordings yang sudah terekam tetap dipertahankan
    }
    const scopeBinding = byPath.get(cluster.containerPath);
    const memberBindings = cluster.members.map(member => byPath.get(member.path)).filter((binding): binding is NodeBinding => Boolean(binding));
    const interestPaths = (cluster.interest ?? plan.interest).filter(path => byPath.has(path));
    if (!scopeBinding || memberBindings.length < 2 || interestPaths.length < 3) {
      plan.skipped.push(`${cluster.label}: scope=${Boolean(scopeBinding)} members=${memberBindings.length} interest=${interestPaths.length}`);
      continue;
    }
    const targets: BurstTarget[] = interestPaths.map(path => {
      const binding = byPath.get(path)!;
      return { id: binding.id, selector: binding.selector, index: 0, styles: [...BEHAVIOR_STYLES], attributes: [...BEHAVIOR_ATTRIBUTES] };
    });
    const readState = () => snapshotTargets(page, targets);
    const matchState = (states: DiscoveredState[], values: Record<string, BehaviorValue>): DiscoveredState | undefined =>
      states.find(state => Object.keys(values).length === Object.keys(state.values).length && Object.entries(values).every(([id, value]) => detectionEqual(value, state.values[id])));
    await options.reset();
    await page.evaluate((path) => document.querySelector(path)?.scrollIntoView({ block: 'center', inline: 'nearest' }), cluster.containerPath);
    await page.waitForTimeout(200);
    // Filter stabilitas: target yang berubah antara dua pembacaan DIAM
    // (marquee/scrub kontinu) bukan bagian state-machine diskret — identitas
    // state mustahil match jika mereka dibandingkan. Animasi mereka tetap
    // terekam di kanal scroll/time terpisah.
    const scanA = await readState();
    await page.waitForTimeout(350);
    const scanB = await readState();
    const noisy = Object.keys(scanA).filter(id => changedProps(scanA[id], scanB[id]).length > 0);
    if (noisy.length > 0) {
      for (let index = targets.length - 1; index >= 0; index -= 1) {
        if (noisy.includes(targets[index]!.id)) targets.splice(index, 1);
      }
    }
    if (targets.length < 3) {
      plan.skipped.push(`${cluster.label}: noisy cluster (${noisy.length} target tidak stabil)`);
      continue;
    }
    // Pembacaan STABIL: tunggu dua bacaan identik (entrance pasca-reload /
// scroll-into-view harus selesai sebelum identitas state dibandingkan).
    const readStable = async (): Promise<{ values: Record<string, BehaviorValue>; converged: boolean }> => {
      let previous = await readState();
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await page.waitForTimeout(200);
        const current = await readState();
        if (detectionEqualBySet(previous, current)) return { values: current, converged: true };
        previous = current;
      }
      return { values: previous, converged: false };
    };
    const initial = (await readStable()).values;
    // Gate replay (R-A): konteks keadaan awal — anchor pada kontrol yang
    // akan di-klik pertama (probes BFS pertama = member 0). `anchorId` disimpan
    // eksplisit: bila member 0 sudah aktif (klik no-op), kontrol transisi
    // pertama berasal dari lokasi lain dan bukan jangkar gate ini.
    const initialAnchor = memberBindings[0]!;
    const initialGateMeasured = await measureGate(page, cluster.containerPath, initialAnchor.selector);
    const initialGate = initialGateMeasured ? { ...initialGateMeasured, anchorId: initialAnchor.id } : null;
    const states: DiscoveredState[] = [{ name: 's0', values: initial }];
    const edges: Array<{ from: string; controlId: string; to: string; frames: Array<{ t: number; values: Record<string, BehaviorValue> }>; gate?: InteractionGate }> = [];
    const queue: Array<{ state: string; member: number }> = memberBindings.map((_, index) => ({ state: 's0', member: index }));
    let current = 's0';
    let probes = 0;
    const stats = { noop: 0, drift: 0, unsettled: 0, navfail: 0, mismatch: 0, navfailDetail: '' };
    // STAGE101: consecutive navfail early-exit per cluster (kontrol mati).
    let consecutiveNavFails = 0;
    const noteNavFail = (): boolean => {
      stats.navfail += 1;
      consecutiveNavFails += 1;
      if (consecutiveNavFails >= 4) {
        plan.skipped.push(`${cluster.label}: aborted after 4 consecutive navfails (probes=${probes})`);
        return true;
      }
      return false;
    };
    const retryAttempts = new Map<string, number>();
    const navigate = async (target: string): Promise<boolean> => {
      if (current === target) return true;
      const path: Array<{ controlId: string; from: string; to: string }> = [];
      const seen = new Set(['s0']);
      const walk = (state: string): boolean => {
        if (state === target) return true;
        for (const edge of edges) {
          if (edge.from !== state || seen.has(edge.to)) continue;
          seen.add(edge.to);
          path.push({ controlId: edge.controlId, from: edge.from, to: edge.to });
          if (walk(edge.to)) return true;
          path.pop();
        }
        return false;
      };
      if (!walk('s0')) return false;
      await options.reset();
      await page.evaluate((path) => document.querySelector(path)?.scrollIntoView({ block: 'center', inline: 'nearest' }), cluster.containerPath);
      await page.waitForTimeout(300);
      for (const step of path) {
        const control = bindings.find(binding => binding.id === step.controlId);
        if (!control) return false;
        try {
          await page.locator(control.selector).click({ timeout: 5000 });
        } catch {
          return false;
        }
        await page.waitForTimeout(options.settleMs);
      }
      // Normalisasi anchor scroll: state direkam pada konteks section yang
      // terlihat — arrival tanpa scroll membuat state pre-entrance beda.
      await page.evaluate((path) => document.querySelector(path)?.scrollIntoView({ block: 'center', inline: 'nearest' }), cluster.containerPath);
      await page.waitForTimeout(150);
      const arrival = await readStable();
      const values = arrival.values;
      const arrived = matchState(states, values);
      current = arrived?.name ?? '';
      if (arrived?.name !== target && !stats.navfailDetail) {
        const expected = states.find(state => state.name === target)?.values;
        const diffs = expected
          ? Object.entries(values)
              .filter(([id, value]) => changedProps(expected[id], value).length > 0)
              .slice(0, 6)
              .map(([id, value]) => `${id}[${changedProps(expected[id], value).join('+')}] o=${value.style.opacity} v=${value.style.visibility} t=${(value.style.transform ?? '').slice(0, 22)}`)
          : ['expected state missing'];
        stats.navfailDetail = `converged=${arrival.converged} target=${target} got=${arrived?.name ?? 'none'} diffs=[${diffs.join(' | ')}]`;
      }
      return arrived?.name === target;
    };
    while (queue.length > 0 && probes < options.maxProbes) {
      // STAGE101: deadline dicek di setiap iterasi — berhenti bersih tanpa
      // membuang recordings yang sudah terekam.
      if (Date.now() - startedAt >= maxDurationMs) {
        plan.skipped.push(`${cluster.label}: time budget reached (${Date.now() - startedAt}ms) at probes=${probes}; stopping cluster cleanly`);
        break;
      }
      const item = queue.shift()!;
      if (edges.some(edge => edge.from === item.state && edge.controlId === memberBindings[item.member]!.id)) continue;
      probes += 1;
      if (!(await navigate(item.state))) { if (noteNavFail()) break; continue; }
      const control = memberBindings[item.member]!;
      await page.evaluate((path) => document.querySelector(path)?.scrollIntoView({ block: 'center', inline: 'nearest' }), control.selector);
      await page.waitForTimeout(150);
      const before = (await readStable()).values;
      const currentState = matchState(states, before);
      // Gate replay (R-A): konteks terukur SETELAH settle pra-klik.
      const gate = await measureGate(page, cluster.containerPath, control.selector);
      if (!currentState || currentState.name !== item.state) {
        stats.mismatch += 1;
        // Hingga DUA retry: mismatch transien pasca-reset (entrance/scroll)
        // adalah penyebab utama edge hilang; dua percobaan membuat graf 12/12
        // jauh lebih konsisten antar-run.
        const retryKey = `${item.state}/${control.id}`;
        const attempts = retryAttempts.get(retryKey) ?? 0;
        if (attempts < 2) { retryAttempts.set(retryKey, attempts + 1); queue.push(item); }
        current = currentState?.name ?? '';
        continue;
      }
      const url = page.url();
      await installClickBurst(page, control.selector, 0, targets, options.settleMs);
      try {
        await page.locator(control.selector).click({ timeout: 5000 });
      } catch {
        if (noteNavFail()) break;
        continue;
      }
      let burst: Awaited<ReturnType<typeof readClickBurst>>;
      try {
        burst = await readClickBurst(page);
      } catch {
        // Click either navigated, detached the node, or was intercepted before
        // the capture listener fired; skip this candidate honestly instead of aborting the probe.
        if (page.url() !== url) {
          await options.reset();
          current = 's0';
        } else {
          current = '';
        }
        if (noteNavFail()) break;
        continue;
      }
      if (page.url() !== url) { await options.reset(); current = 's0'; stats.mismatch += 1; continue; }
      const baseY = burst.scrollY[0] ?? 0;
      if (Math.max(...burst.scrollY.map(y => Math.abs(y - baseY)), 0) > 3) { await options.reset(); current = 's0'; stats.drift += 1; continue; }
      const after = burst.frames.at(-1)!.values;
      const tail = burst.frames.findLast(frame => frame.t <= burst.frames.at(-1)!.t - 120);
      if (tail && !detectionEqualBySet(after, tail.values)) { stats.unsettled += 1; current = ''; continue; }
      const beforeExact = currentState.values;
      if (detectionEqualBySet(beforeExact, after)) { stats.noop += 1; continue; } // real no-op (clicking the active tab)
      const edgeProps = new Set<string>();
      for (const id of new Set([...Object.keys(beforeExact), ...Object.keys(after)])) {
        for (const prop of changedProps(beforeExact[id], after[id])) edgeProps.add(prop);
      }
      if (!isDiscreteStateChange([...edgeProps])) {
        // Color flicker is not a state. Recording it produces a graph the
        // verifier cannot replay (APC page_main / auto-0).
        stats.noop += 1;
        continue;
      }
      let targetState = matchState(states, after);
      if (!targetState) {
        targetState = { name: `s${states.length}`, values: after };
        states.push(targetState);
        for (let index = 0; index < memberBindings.length; index += 1) queue.push({ state: targetState.name, member: index });
      }
      const frames = [{ t: 0, values: beforeExact }, ...burst.frames];
      while (frames.length > 2 && detectionEqualBySet(frames[frames.length - 2]!.values, frames.at(-1)!.values)) frames.pop();
      frames[frames.length - 1] = { t: frames.at(-1)!.t, values: targetState.values };
      edges.push({ from: item.state, controlId: control.id, to: targetState.name, frames, ...(gate ? { gate: { ...gate, anchorId: control.id } } : {}) });
      current = targetState.name;
      consecutiveNavFails = 0; // satu klik berhasil mereset counter
    }
    if (edges.length === 0) {
      plan.skipped.push(`${cluster.label}: 0 edges (probes=${probes} noop=${stats.noop} drift=${stats.drift} unsettled=${stats.unsettled} navfail=${stats.navfail} mismatch=${stats.mismatch})`);
      continue;
    }
    console.log(`[discovery] ${cluster.label.slice(0, 48)}: states=${states.length} edges=${edges.length} probes=${probes} noop=${stats.noop} drift=${stats.drift} unsettled=${stats.unsettled} navfail=${stats.navfail} mismatch=${stats.mismatch}${stats.navfailDetail ? ` detail=${stats.navfailDetail}` : ''}`);
    recordings.push({
      id: `auto-${graphIndex++}`,
      scopeId: scopeBinding.id,
      initial: 's0',
      states: Object.fromEntries(states.map(state => [state.name, state.values])),
      transitions: edges,
      ...(initialGate ? { initialGate } : {}),
    });
  }
  plan.graphs = recordings.length;
  return recordings;
}

function detectionEqualBySet(a: Record<string, BehaviorValue>, b: Record<string, BehaviorValue>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => detectionEqual(a[key], b[key]));
}