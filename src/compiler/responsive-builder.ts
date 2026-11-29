import type { STDIRNode, STDIRSpec } from '../dsl/types.js';

export const MOBILE_BREAKPOINT_PX = 768;
export const DESKTOP_BREAKPOINT_PX = 1280;

/**
 * Compute the effective desktop breakpoint for a spec:
 * - Standard desktop specs (>= 1280px, e.g. 1440px/1920px) enter tablet fluid
 *   reflow across [768px, 1279px] and exact 0px-drift desktop mode at >= 1280px.
 * - Narrow desktop specs (e.g. 960px WebGL fixtures) enter desktop mode at their
 *   own design width (>= 960px) so desktop coordinates never shift.
 */
export function computeDesktopBreakpointPx(designWidth?: number): number {
  if (typeof designWidth === 'number' && Number.isFinite(designWidth) && designWidth > 0 && designWidth < DESKTOP_BREAKPOINT_PX) {
    return Math.max(MOBILE_BREAKPOINT_PX, Math.floor(designWidth));
  }
  return DESKTOP_BREAKPOINT_PX;
}

/**
 * Parse measured px value from sizing strings like "922px" or "125.5px".
 */
export function parsePx(value?: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec((value ?? '').trim());
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]!);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Extract measured (top, left) desktop coordinates from a Tailwind inset string
 * ("top-[254px] left-[406px]") for deterministic mobile reading-order sorting.
 */
export function parseDesktopCoords(inset?: string): { top: number; left: number } | null {
  if (!inset) return null;
  const topMatch = /top-\[(-?\d+(?:\.\d+)?)px\]/.exec(inset);
  const bottomMatch = /bottom-\[(-?\d+(?:\.\d+)?)px\]/.exec(inset);
  const leftMatch = /left-\[(-?\d+(?:\.\d+)?)px\]/.exec(inset);
  const rightMatch = /right-\[(-?\d+(?:\.\d+)?)px\]/.exec(inset);
  if (!topMatch && !bottomMatch && !leftMatch && !rightMatch) return null;
  const top = topMatch
    ? Number.parseFloat(topMatch[1]!)
    : bottomMatch
      ? 100000 - Number.parseFloat(bottomMatch[1]!)
      : 0;
  const left = leftMatch
    ? Number.parseFloat(leftMatch[1]!)
    : rightMatch
      ? 10000 - Number.parseFloat(rightMatch[1]!)
      : 0;
  if (!Number.isFinite(top) || !Number.isFinite(left)) return null;
  return { top, left };
}

/**
 * Compute reading-order map (node.id -> mobile flex order) for direct children
 * of a container when visual (top-band, left) order differs from DOM order.
 * Only emits entries when reordering is actually needed; desktop is unaffected.
 */
export function computeMobileOrderMap(children: STDIRNode[]): Map<string, number> {
  if (children.length < 2) return new Map();
  const entries = children.map((child, domIndex) => {
    const coords = parseDesktopCoords(child.layout?.inset);
    if (!coords) return { id: child.id, domIndex, coords: null };
    // Sticky slot wrapper (`__slot`) sits at top-[0px] while its sticky child
    // starts at `sizing.offsetY` (e.g. mt-[1297px]); add that offset so the
    // sticky bar stays below the hero in mobile reading order.
    let effectiveTop = coords.top;
    if (child.id.endsWith('__slot') && child.children.length > 0) {
      const childOffsetY = parsePx(child.children[0]?.sizing?.offsetY);
      if (childOffsetY !== null && childOffsetY > 0) effectiveTop += childOffsetY;
    }
    return { id: child.id, domIndex, coords: { top: effectiveTop, left: coords.left } };
  });
  if (!entries.some((e) => e.coords !== null)) return new Map();

  const sorted = [...entries].sort((a, b) => {
    if (a.coords && b.coords) {
      const bandA = Math.round(a.coords.top / 20);
      const bandB = Math.round(b.coords.top / 20);
      if (bandA !== bandB) return bandA - bandB;
      if (Math.abs(a.coords.left - b.coords.left) > 4) return a.coords.left - b.coords.left;
    }
    return a.domIndex - b.domIndex;
  });

  const differs = sorted.some((item, idx) => item.domIndex !== idx);
  if (!differs) return new Map();
  const map = new Map<string, number>();
  sorted.forEach((item, idx) => map.set(item.id, idx));
  return map;
}

/**
 * Compute readable mobile font-size (px) from the desktop upper bound of
 * `typography.fluidClamp`, preventing 0.85x clamp shrinkage at 390px while
 * preserving visual hierarchy and keeping display headings handled separately.
 */
export function computeMobileFontPx(node: STDIRNode): number | null {
  const clamp = node.typography?.fluidClamp;
  if (!clamp) return null;
  const pxMatches = [...clamp.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number.parseFloat(m[1]!));
  if (pxMatches.length === 0) return null;
  const desktopPx = Math.max(...pxMatches);
  if (!Number.isFinite(desktopPx) || desktopPx <= 0 || desktopPx >= 44) return null;
  return Math.round(Math.min(32, Math.max(13, desktopPx)) * 10) / 10;
}

/**
 * Detect large non-heading display typography (e.g. hero <div> with clamp(72px,...))
 * so mobile reflow can cap it to a readable 390px size without overflowing words.
 */
export function isLargeDisplayTypography(node: STDIRNode): boolean {
  const clamp = node.typography?.fluidClamp;
  if (!clamp) return false;
  const pxMatches = [...clamp.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number.parseFloat(m[1]!));
  if (pxMatches.length === 0) return false;
  return Math.max(...pxMatches) >= 44 || Math.min(...pxMatches) >= 34;
}

/**
 * Collect node IDs that start at opacity 0 because a desktop scroll kinetic
 * track animates their opacity. When desktop kinetics are reverted on mobile
 * (< 768px) via gsap.matchMedia(), these nodes must become visible instead of
 * remaining permanently hidden (while closed interactive panels stay hidden).
 */
export function collectScrollRevealHiddenIds(spec: STDIRSpec): Set<string> {
  const opacityAnimated = new Set<string>();
  for (const timeline of spec.kinetics ?? []) {
    for (const track of timeline.tracks ?? []) {
      if (track.property === 'opacity') {
        opacityAnimated.add(track.targetId);
        opacityAnimated.add(track.targetId.replace(/__wrap$/, ''));
      }
    }
  }
  const hidden = new Set<string>();
  const walk = (node: STDIRNode): void => {
    if (node.visual?.opacity === 0 && opacityAnimated.has(node.id)) {
      hidden.add(node.id);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(spec.root);
  return hidden;
}

/**
 * Measured CSS aspect ratio ("W / H") for fluid responsive media hosts/canvases.
 */
export function measuredAspectRatio(node: STDIRNode): string | null {
  if (node.visual?.aspectRatio) return node.visual.aspectRatio;
  const w = parsePx(node.sizing?.width);
  const h = parsePx(node.sizing?.minHeight);
  if (w && h && w > 8 && h > 8) {
    return `${Math.round(w * 100) / 100} / ${Math.round(h * 100) / 100}`;
  }
  return null;
}

export interface ResponsiveContainerLayoutHint {
  mode: 'grid' | 'row';
  /** Number of columns for tablet grid reflow (2..3). */
  tabletCols?: number;
}

/**
 * STAGE124 — Tags whose measured `display: grid`/`flex row` reflects page or
 * overlay structure, never card columns: <main> holds full-width sections,
 * <a>/<button> hold a label plus an absolutely stacked hover layer. Treating
 * them as 2–3 column grids at tablet width splits whole sections side by side.
 */
const NON_CARD_CONTAINER_TAGS = new Set([
  'main', 'body', 'html', 'a', 'button', 'header', 'nav', 'p',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span',
]);

/** Max fraction of the measured parent width a genuine grid card may occupy. */
const CARD_WIDTH_RATIO = 0.62;

/**
 * STAGE124 — Evidence that a measured `display: grid` node really is a card
 * grid: a majority of children are narrower than CARD_WIDTH_RATIO × parent
 * (not full-width sections), and no two children share the same (top, left)
 * measured box (stacked hover/overlay layers masquerade as a multi-child band).
 * Unknown widths abstain: the default container reflow is the safe fallback.
 */
function hasCardColumnEvidence(node: STDIRNode, children: STDIRNode[]): boolean {
  const parentWidth = parsePx(node.sizing?.width);
  const measuredWidths = children
    .map((child) => parsePx(child.sizing?.width))
    .filter((width): width is number => width !== null);
  if (parentWidth !== null && parentWidth > 0) {
    if (measuredWidths.length === 0) return false;
    const cardWidth = parentWidth * CARD_WIDTH_RATIO;
    const narrower = measuredWidths.filter((width) => width <= cardWidth).length;
    if (narrower < Math.ceil(children.length / 2)) return false;
  }
  const coords = children
    .map((child) => parseDesktopCoords(child.layout?.inset))
    .filter((value): value is { top: number; left: number } => value !== null);
  for (let i = 0; i < coords.length; i += 1) {
    for (let j = i + 1; j < coords.length; j += 1) {
      if (Math.abs(coords[i]!.top - coords[j]!.top) <= 2 && Math.abs(coords[i]!.left - coords[j]!.left) <= 2) {
        return false;
      }
    }
  }
  return true;
}

/**
 * STAGE123 — Classify a measured container's semantic layout intent for tablet
 * and mobile adaptive reflow without affecting desktop (>= desktopBreakpointPx):
 *  - `grid`: measured CSS grid container with >=2 non-inline children → preserves
 *    genuine 2-column (or 3-column for >=6 items) CSS grid semantics on tablet.
 *  - `row`: compact horizontal flex row (2..6 leaf controls/links/icons) →
 *    preserves wrapped horizontal bar layout on tablet & mobile instead of
 *    forcing every button bar into a vertical stack.
 * STAGE124 — `grid` additionally requires structural card evidence (tag not a
 * page/control/overlay host, majority children <= 0.62 × parent width, no two
 * children in the same measured box); otherwise the container keeps the safe
 * default reflow instead of splitting full-width sections or hover layers.
 */
export function classifyResponsiveContainer(
  node: STDIRNode,
  nonInlineChildren: STDIRNode[],
): ResponsiveContainerLayoutHint | null {
  if (nonInlineChildren.length < 2) return null;
  if (NON_CARD_CONTAINER_TAGS.has((node.tag ?? '').toLowerCase())) return null;
  if (node.layout?.display === 'grid') {
    if (!hasCardColumnEvidence(node, nonInlineChildren)) return null;
    const repeatMatch = /repeat\(\s*(\d+)/.exec(node.layout.columns ?? '');
    const desktopCols = repeatMatch ? Number.parseInt(repeatMatch[1]!, 10) : 2;
    const tabletCols = desktopCols >= 3 && nonInlineChildren.length >= 3 ? Math.min(3, desktopCols) : 2;
    return { mode: 'grid', tabletCols };
  }
  if (node.layout?.display === 'flex' && node.layout.direction === 'row' && nonInlineChildren.length <= 6) {
    const compactControlRow = nonInlineChildren.every(
      (child) =>
        child.children.length === 0 &&
        (child.role === 'button' ||
          child.tag === 'a' ||
          child.tag === 'button' ||
          (parsePx(child.sizing?.width) ?? 999) <= 280),
    );
    if (compactControlRow) return { mode: 'row' };
  }
  return null;
}

/**
 * STAGE123 — Zero-specificity interactive micro-interactions & WCAG 2.1 AA
 * keyboard accessibility rules (0.0px rest-state desktop drift: never modifies
 * geometry, opacity, or transform at rest).
 */
export function buildInteractiveStylesheet(): string {
  return [
    ':where([data-stdir-root="true"] :is(a[data-node][href], button[data-node], [data-node][role="button"])) {',
    '  cursor: pointer;',
    '  transition: filter 160ms ease, box-shadow 160ms ease;',
    '}',
    ':where([data-stdir-root="true"] :is(a[data-node][href], button[data-node], [data-node][role="button"])):hover {',
    '  filter: brightness(1.06);',
    '}',
    ':where([data-stdir-root="true"] :is(a[data-node][href], button[data-node], [data-node][role="button"])):active {',
    '  filter: brightness(0.96);',
    '}',
    ':where([data-stdir-root="true"] :is(a[data-node][href], button[data-node], [data-node][role="button"])):focus-visible {',
    '  outline: 2px solid currentColor;',
    '  outline-offset: 3px;',
    '}',
    '@media (prefers-reduced-motion: reduce) {',
    '  [data-stdir-root="true"], [data-stdir-root="true"] * {',
    '    transition-duration: 0.01ms !important;',
    '    scroll-behavior: auto !important;',
    '  }',
    '}',
  ].join('\n');
}

/**
 * Scoped responsive stylesheet covering:
 * - Mobile (`<= 767px`): 1-column reading-order reflow with 13px font floor.
 * - Tablet (`768px .. desktopBreakpointPx - 1`, e.g. `768px..1279px` for 1440px):
 *   fluid 1:1 layout without `scale(0.53)` shrinking, wrapped flex containers,
 *   and >= 14px body readability.
 * Zero rules match at `>= desktopBreakpointPx`, guaranteeing exact 0px desktop drift.
 */
export function buildResponsiveStylesheet(
  breakpointPx = MOBILE_BREAKPOINT_PX,
  desktopBreakpointPx = DESKTOP_BREAKPOINT_PX,
): string {
  const maxWidth = breakpointPx - 1;
  const mobileBlock = [
    `@media (max-width: ${maxWidth}px) {`,
    '  html, body {',
    '    height: auto !important;',
    '    overflow-x: clip !important;',
    '  }',
    '  [data-stdir-root="true"] {',
    '    width: 100% !important;',
    '    max-width: 100% !important;',
    '    min-height: 100dvh !important;',
    '    height: auto !important;',
    '    transform: none !important;',
    '    padding: 16px !important;',
    '    box-sizing: border-box !important;',
    '    display: flex !important;',
    '    flex-direction: column !important;',
    '    align-items: stretch !important;',
    '    gap: 12px !important;',
    '    overflow-x: clip !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-spacer="true"] {',
    '    display: none !important;',
    '  }',
    '  :where([data-stdir-root="true"] [data-node]:not([data-inline-embed="true"]):not([data-media-poster="true"]):not([data-media-content="true"]):not([data-media-fallback="true"]):not([data-canvas-frame])) {',
    '    position: static !important;',
    '    inset: auto !important;',
    '    top: auto !important;',
    '    right: auto !important;',
    '    bottom: auto !important;',
    '    left: auto !important;',
    '    max-width: 100% !important;',
    '    min-width: 0 !important;',
    '    height: auto !important;',
    '    min-height: 0 !important;',
    '    margin-top: 0 !important;',
    '    margin-bottom: 0 !important;',
    '    margin-left: 0 !important;',
    '    margin-right: 0 !important;',
    '    transform: none !important;',
    '    box-sizing: border-box !important;',
    '    white-space: normal !important;',
    '    overflow-wrap: anywhere !important;',
    '    word-break: break-word !important;',
    '    order: var(--stdir-m-order, 0) !important;',
    '  }',
    '  :where([data-stdir-root="true"] [data-node]:not([data-inline-embed="true"]):not([data-stdir-icon="true"]):not([data-media-poster="true"]):not([data-media-content="true"]):not([data-media-fallback="true"]):not([data-canvas-frame]):not(img):not(video):not(svg):not(button):not(a):not(span)) {',
    '    width: 100% !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-container="true"] {',
    '    display: flex !important;',
    '    flex-direction: column !important;',
    '    align-items: flex-start !important;',
    '    gap: 10px !important;',
    '    width: 100% !important;',
    '    padding-left: 0 !important;',
    '    padding-right: 0 !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-container="true"][data-stdir-layout="row"] {',
    '    flex-direction: row !important;',
    '    flex-wrap: wrap !important;',
    '    align-items: center !important;',
    '    gap: 10px 14px !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-wrap="true"] {',
    '    position: static !important;',
    '    display: block !important;',
    '    width: 100% !important;',
    '    max-width: 100% !important;',
    '    transform: none !important;',
    '    order: var(--stdir-m-order, 0) !important;',
    '  }',
    '  [data-stdir-root="true"] [data-media-host="true"],',
    '  [data-stdir-root="true"] [data-canvas-frames="true"] {',
    '    position: relative !important;',
    '    display: block !important;',
    '    width: 100% !important;',
    '    max-width: 100% !important;',
    '    height: auto !important;',
    '    aspect-ratio: var(--stdir-ar, 16 / 9) !important;',
    '    overflow: hidden !important;',
    '  }',
    '  [data-stdir-root="true"] [data-media-host="true"] > [data-media-poster="true"],',
    '  [data-stdir-root="true"] [data-media-host="true"] > [data-media-content="true"],',
    '  [data-stdir-root="true"] [data-media-host="true"] > [data-media-fallback="true"],',
    '  [data-stdir-root="true"] [data-canvas-frames="true"] > img[data-canvas-frame] {',
    '    position: absolute !important;',
    '    inset: 0 !important;',
    '    width: 100% !important;',
    '    height: 100% !important;',
    '    max-width: 100% !important;',
    '  }',
    '  [data-stdir-root="true"] img[data-node]:not([data-inline-embed="true"]):not([data-media-poster="true"]),',
    '  [data-stdir-root="true"] video[data-node]:not([data-media-content="true"]),',
    '  [data-stdir-root="true"] svg[data-node]:not([data-inline-embed="true"]) {',
    '    max-width: 100% !important;',
    '    height: auto !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-media-fluid="true"] {',
    '    width: 100% !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-scroll-hidden="true"] {',
    '    opacity: 1 !important;',
    '  }',
    '  [data-stdir-root="true"] h1[data-node] {',
    '    font-size: clamp(24px, 7.5vw, 36px) !important;',
    '    line-height: 1.15 !important;',
    '  }',
    '  [data-stdir-root="true"] h2[data-node] {',
    '    font-size: clamp(20px, 6vw, 28px) !important;',
    '    line-height: 1.2 !important;',
    '  }',
    '  [data-stdir-root="true"] h3[data-node],',
    '  [data-stdir-root="true"] h4[data-node] {',
    '    font-size: clamp(16px, 4.8vw, 22px) !important;',
    '    line-height: 1.25 !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-display="true"] {',
    '    font-size: clamp(22px, 6.8vw, 34px) !important;',
    '    line-height: 1.18 !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-m-fs="true"] {',
    '    font-size: var(--stdir-m-fs) !important;',
    '  }',
    '  [data-stdir-root="true"] [data-inline-embed="true"] {',
    '    max-width: 100% !important;',
    '    transform: none !important;',
    '  }',
    '}',
  ];

  const interactiveBlock = buildInteractiveStylesheet();

  if (desktopBreakpointPx <= breakpointPx) {
    return [interactiveBlock, ...mobileBlock].join('\n');
  }

  const tabletMax = desktopBreakpointPx - 1;
  const tabletBlock = [
    `@media (min-width: ${breakpointPx}px) and (max-width: ${tabletMax}px) {`,
    '  html, body {',
    '    height: auto !important;',
    '    overflow-x: clip !important;',
    '  }',
    '  [data-stdir-root="true"] {',
    '    width: 100% !important;',
    '    max-width: 100% !important;',
    '    min-height: 100dvh !important;',
    '    height: auto !important;',
    '    transform: none !important;',
    '    padding: 28px 32px !important;',
    '    box-sizing: border-box !important;',
    '    display: flex !important;',
    '    flex-direction: column !important;',
    '    align-items: stretch !important;',
    '    gap: 16px !important;',
    '    overflow-x: clip !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-spacer="true"] {',
    '    display: none !important;',
    '  }',
    '  :where([data-stdir-root="true"] [data-node]:not([data-inline-embed="true"]):not([data-media-poster="true"]):not([data-media-content="true"]):not([data-media-fallback="true"]):not([data-canvas-frame])) {',
    '    position: static !important;',
    '    inset: auto !important;',
    '    top: auto !important;',
    '    right: auto !important;',
    '    bottom: auto !important;',
    '    left: auto !important;',
    '    max-width: 100% !important;',
    '    min-width: 0 !important;',
    '    height: auto !important;',
    '    min-height: 0 !important;',
    '    margin-top: 0 !important;',
    '    margin-bottom: 0 !important;',
    '    margin-left: 0 !important;',
    '    margin-right: 0 !important;',
    '    transform: none !important;',
    '    box-sizing: border-box !important;',
    '    white-space: normal !important;',
    '    overflow-wrap: anywhere !important;',
    '    word-break: break-word !important;',
    '    order: var(--stdir-m-order, 0) !important;',
    '  }',
    '  :where([data-stdir-root="true"] [data-node]:not([data-inline-embed="true"]):not([data-stdir-icon="true"]):not([data-media-poster="true"]):not([data-media-content="true"]):not([data-media-fallback="true"]):not([data-canvas-frame]):not(img):not(video):not(svg):not(button):not(a):not(span)) {',
    '    width: 100% !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-container="true"] {',
    '    display: flex !important;',
    '    flex-wrap: wrap !important;',
    '    align-items: flex-start !important;',
    '    gap: 14px 18px !important;',
    '    width: 100% !important;',
    '    padding-left: 0 !important;',
    '    padding-right: 0 !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-container="true"][data-stdir-layout="grid"] {',
    '    display: grid !important;',
    '    grid-template-columns: repeat(var(--stdir-tablet-cols, 2), minmax(0, 1fr)) !important;',
    '    align-items: start !important;',
    '    gap: 16px 20px !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-container="true"][data-stdir-layout="row"] {',
    '    flex-direction: row !important;',
    '    flex-wrap: wrap !important;',
    '    align-items: center !important;',
    '    gap: 10px 16px !important;',
    '  }',
    '  [data-stdir-root="true"] [data-node][data-stdir-wrap="true"] {',
    '    position: static !important;',
    '    display: block !important;',
    '    width: 100% !important;',
    '    max-width: 100% !important;',
    '    transform: none !important;',
    '    order: var(--stdir-m-order, 0) !important;',
    '  }',
    '  [data-stdir-root="true"] [data-media-host="true"],',
    '  [data-stdir-root="true"] [data-canvas-frames="true"] {',
    '    position: relative !important;',
    '    display: block !important;',
    '    width: 100% !important;',
    '    max-width: 100% !important;',
    '    height: auto !important;',
    '    aspect-ratio: var(--stdir-ar, 16 / 9) !important;',
    '    overflow: hidden !important;',
    '  }',
    '  [data-stdir-root="true"] [data-media-host="true"] > [data-media-poster="true"],',
    '  [data-stdir-root="true"] [data-media-host="true"] > [data-media-content="true"],',
    '  [data-stdir-root="true"] [data-media-host="true"] > [data-media-fallback="true"],',
    '  [data-stdir-root="true"] [data-canvas-frames="true"] > img[data-canvas-frame] {',
    '    position: absolute !important;',
    '    inset: 0 !important;',
    '    width: 100% !important;',
    '    height: 100% !important;',
    '    max-width: 100% !important;',
    '  }',
    '  [data-stdir-root="true"] img[data-node]:not([data-inline-embed="true"]):not([data-media-poster="true"]),',
    '  [data-stdir-root="true"] video[data-node]:not([data-media-content="true"]),',
    '  [data-stdir-root="true"] svg[data-node]:not([data-inline-embed="true"]) {',
    '    max-width: 100% !important;',
    '    height: auto !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-media-fluid="true"] {',
    '    width: 100% !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-scroll-hidden="true"] {',
    '    opacity: 1 !important;',
    '  }',
    '  [data-stdir-root="true"] h1[data-node] {',
    '    font-size: clamp(30px, 4.8vw, 48px) !important;',
    '    line-height: 1.12 !important;',
    '  }',
    '  [data-stdir-root="true"] h2[data-node] {',
    '    font-size: clamp(24px, 3.6vw, 36px) !important;',
    '    line-height: 1.18 !important;',
    '  }',
    '  [data-stdir-root="true"] h3[data-node],',
    '  [data-stdir-root="true"] h4[data-node] {',
    '    font-size: clamp(18px, 2.6vw, 26px) !important;',
    '    line-height: 1.24 !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-display="true"] {',
    '    font-size: clamp(28px, 4.5vw, 46px) !important;',
    '    line-height: 1.15 !important;',
    '  }',
    '  [data-stdir-root="true"] [data-stdir-m-fs="true"] {',
    '    font-size: max(14px, var(--stdir-m-fs)) !important;',
    '  }',
    '  [data-stdir-root="true"] [data-inline-embed="true"] {',
    '    max-width: 100% !important;',
    '    transform: none !important;',
    '  }',
    '}',
  ];

  return [interactiveBlock, ...mobileBlock, ...tabletBlock].join('\n');
}
