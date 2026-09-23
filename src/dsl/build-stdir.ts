import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseMatrix2D } from '../probe/matrix.js';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { familiesMatch, isGenericFamily, rankCapturedFamilies } from './font-family.js';
import type {
  STDIRLayout,
  STDIRNode,
  STDIRPivot,
  STDIRScrollTimeline,
  STDIRSpec,
  STDIRTheme,
  STDIRTrack,
  STDIRTypography,
} from './types.js';
import { validateSTDIR, type ValidationResult } from './validate.js';

export interface BuildReport {
  nodeCount: number;
  depth: number;
  timelineCount: number;
  trackCount: number;
  typeScale: number[];
  scaleRange: number;
  m4Pass: boolean;
  capturedFamilies: string[];
  validation: ValidationResult;
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function expandHex(hex: string): [number, number, number] | null {
  if (!HEX_RE.test(hex)) return null;
  const body = hex.slice(1);
  const full = body.length === 3 ? body.split('').map((c) => c + c).join('') : body.slice(0, 6);
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function saturationOf(hex: string): number {
  const rgb = expandHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((channel) => channel / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

export function hexAlpha(hex: string): number {
  if (!HEX_RE.test(hex)) return 1;
  const body = hex.slice(1);
  if (body.length === 8) {
    return Number.parseInt(body.slice(6, 8), 16) / 255;
  }
  if (body.length === 4) {
    const a = body[3] ?? 'f';
    return Number.parseInt(a + a, 16) / 255;
  }
  return 1;
}

export function relativeLuminance(hex: string): number {
  const rgb = expandHex(hex);
  if (!rgb) return 0.5;
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  return sorted.length % 2 === 1 ? (upper ?? 0) : ((lower ?? 0) + (upper ?? 0)) / 2;
}

function modeOf(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildPivots(points: Array<{ progress: number; value: number }>): STDIRPivot[] {
  const sorted = [...points].sort((a, b) => a.progress - b.progress);
  const pivots: STDIRPivot[] = [];
  let lastProgress = -1;
  let lastValue = Number.NaN;
  for (const point of sorted) {
    if (Math.abs(lastValue - point.value) < 1e-4 && Math.abs(lastProgress - point.progress) < 1e-4) {
      continue;
    }
    pivots.push({ progress: round1(point.progress * 1000) / 1000, value: Math.round(point.value * 1000) / 1000 });
    lastProgress = point.progress;
    lastValue = point.value;
  }
  return pivots;
}

function mapRole(element: CompactElement, display: STDIRLayout['display']): STDIRNode['role'] {
  switch (element.role) {
    case 'button':
      return 'button';
    case 'media':
      return 'media';
    case 'card':
      return 'card';
    case 'heading':
    case 'typography':
      return 'text';
    default:
      return display === 'grid' ? 'grid' : 'section';
  }
}

function inferLayout(
  children: CompactElement[],
  parentRect: [number, number, number, number],
): STDIRLayout | undefined {
  if (children.length < 2) return undefined;
  const rects = children.map((child) => child.rect);
  const sortedByY = [...children].sort((a, b) => a.rect[1] - b.rect[1]);

  const bands: CompactElement[][] = [];
  for (const child of sortedByY) {
    const band = bands[bands.length - 1];
    const previous = band?.[band.length - 1];
    if (
      previous &&
      Math.abs(child.rect[1] + child.rect[3] / 2 - (previous.rect[1] + previous.rect[3] / 2)) <
        0.5 * Math.min(child.rect[3], previous.rect[3])
    ) {
      band.push(child);
    } else {
      bands.push([child]);
    }
  }

  const multiChildBands = bands.filter((band) => band.length >= 2).length;

  if (bands.length >= 2 && multiChildBands >= 2) {
    const columns = Math.max(...bands.map((band) => band.length));
    const horizontalGaps: number[] = [];
    for (const band of bands) {
      const row = [...band].sort((a, b) => a.rect[0] - b.rect[0]);
      for (let index = 1; index < row.length; index += 1) {
        horizontalGaps.push((row[index]?.rect[0] ?? 0) - ((row[index - 1]?.rect[0] ?? 0) + (row[index - 1]?.rect[2] ?? 0)));
      }
    }
    const gap = Math.round(Math.min(...horizontalGaps.filter((value) => value >= 0), 1e9));
    return { display: 'grid', direction: 'row', columns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${Math.max(0, gap)}px` };
  }

  if (bands.length >= 2) {
    const gaps: number[] = [];
    for (let index = 1; index < sortedByY.length; index += 1) {
      const previous = sortedByY[index - 1];
      const current = sortedByY[index];
      if (!previous || !current) continue;
      gaps.push(current.rect[1] - (previous.rect[1] + previous.rect[3]));
    }
    const gap = Math.round(median(gaps.filter((value) => value >= -2)));
    const lefts = rects.map(([x]) => x);
    const allLeftAligned = lefts.every((left) => Math.abs(left - (lefts[0] ?? 0)) < 8);
    return {
      display: 'flex',
      direction: 'col',
      gap: `${Math.max(0, gap)}px`,
      ...(allLeftAligned ? { align: 'start' as const } : {}),
    };
  }

  if (bands.length === 1 && children.length >= 2) {
    const row = [...children].sort((a, b) => a.rect[0] - b.rect[0]);
    const gaps: number[] = [];
    for (let index = 1; index < row.length; index += 1) {
      gaps.push((row[index]?.rect[0] ?? 0) - ((row[index - 1]?.rect[0] ?? 0) + (row[index - 1]?.rect[2] ?? 0)));
    }
    const gap = Math.round(median(gaps.filter((value) => value >= -2)));
    const first = row[0];
    const last = row[row.length - 1];
    let justify: STDIRLayout['justify'];
    if (first && last && Math.abs(first.rect[0] - parentRect[0]) < 8 && Math.abs(last.rect[0] + last.rect[2] - (parentRect[0] + parentRect[2])) < 8) {
      justify = 'between';
    }
    return { display: 'flex', direction: 'row', gap: `${Math.max(0, gap)}px`, ...(justify ? { justify } : {}) };
  }

  return { display: 'flow' };
}

export interface BuildSTDIROptions {
  /** Probe output dir containing `assets/manifest.json` (captured web fonts). */
  slugDir?: string;
}

/** Read captured font families from the asset manifest, ranked by byte weight. */
export function loadCapturedFamilies(slugDir?: string): string[] {
  if (!slugDir) return [];
  const manifestPath = path.join(slugDir, 'assets', 'manifest.json');
  if (!existsSync(manifestPath)) return [];
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      fonts?: Array<{ family?: string; url?: string; bytes?: number }>;
    };
    return rankCapturedFamilies(manifest.fonts ?? []);
  } catch {
    return [];
  }
}

function deriveTheme(
  elements: CompactElement[],
  dominantFontFamily: string,
  viewportWidth: number,
  capturedFamilies: string[] = [],
): STDIRTheme {
  const textColors = elements
    .filter((element) => (element.role === 'heading' || element.role === 'typography') && element.style?.c)
    .map((element) => element.style?.c ?? '');
  const ink = modeOf(textColors) ?? modeOf(elements.map((element) => element.style?.c ?? '').filter(Boolean)) ?? '#111111';

  // Area-weighted spatial background energy (Gestalt Figure-Ground segregation):
  // Disenfranchise small leaf components (< 3% of viewport area) like buttons and chips from dictating canvas ground
  const minGroundArea = viewportWidth * 900 * 0.03;
  const bgWeights = new Map<string, number>();

  for (const element of elements) {
    const bg = element.style?.bg;
    if (!bg || !HEX_RE.test(bg)) continue;
    const area = (element.rect[2] ?? 0) * (element.rect[3] ?? 0);
    if (element.role === 'container' || element.role === 'card' || area >= minGroundArea) {
      bgWeights.set(bg, (bgWeights.get(bg) ?? 0) + area);
    }
  }

  const sortedBgs = [...bgWeights.entries()].sort((a, b) => b[1] - a[1]);
  let ground: string | null = null;

  for (const [candidate] of sortedBgs) {
    if (contrastRatio(candidate, ink) >= 2.5) {
      ground = candidate;
      break;
    }
  }

  // Bayesian prior fallback based on text ink luminance:
  // Dark text (ink < 0.45) requires light ground (#ffffff).
  // Light text (ink >= 0.45) requires dark ground (#0a0a0a).
  if (!ground) {
    ground = relativeLuminance(ink) < 0.45 ? '#ffffff' : '#0a0a0a';
  }

  const accentCandidates = new Map<string, number>();
  for (const element of elements) {
    const color = element.style?.c;
    if (!color || color === ink || !HEX_RE.test(color)) continue;
    if (saturationOf(color) < 0.25) continue;
    accentCandidates.set(color, (accentCandidates.get(color) ?? 0) + 1);
  }
  let accent = ink;
  let accentCount = 0;
  for (const [color, count] of accentCandidates) {
    if (count > accentCount) {
      accent = color;
      accentCount = count;
    }
  }

  const fontSizes = elements
    .map((element) => element.style?.fs)
    .filter((size): size is number => typeof size === 'number' && size > 0)
    .sort((a, b) => a - b);
  const clusters: number[] = [];
  for (const size of fontSizes) {
    const last = clusters[clusters.length - 1];
    if (last !== undefined && Math.abs(size - last) / last < 0.04) continue;
    clusters.push(round1(size));
  }
  const typeScale = clusters.slice(0, 10);
  const minScale = typeScale[0] ?? 0;
  const maxScale = typeScale[typeScale.length - 1] ?? 0;
  const scaleRange = minScale > 0 ? round1(maxScale / minScale) : 1;

  const bodyMedian = median(fontSizes);
  const families = elements.map((element) => element.style?.ff).filter((family): family is string => Boolean(family));
  const displayFamilies = elements
    .filter((element) => (element.style?.fs ?? 0) >= bodyMedian * 1.6)
    .map((element) => element.style?.ff ?? dominantFontFamily)
    .filter(Boolean);

  // Fase 4.5 Tahap 2: bind the theme to the authentic family that was actually
  // captured (asset manifest) whenever CSS metadata is generic or missing.
  const canonicalize = (name: string): string => {
    if (!name) return '';
    const match = capturedFamilies.find((family) => familiesMatch(name, family));
    return match ?? name;
  };
  const dominantCandidate = isGenericFamily(dominantFontFamily) ? '' : dominantFontFamily;
  const displayCandidate = canonicalize(modeOf(displayFamilies) ?? dominantCandidate);
  const bodyCandidate = canonicalize(modeOf(families) ?? dominantCandidate);
  const fallbackFamily = capturedFamilies[0] ?? dominantFontFamily ?? 'system-ui';
  const displayFamily = displayCandidate || fallbackFamily;
  const bodyFamily = bodyCandidate || fallbackFamily;

  return {
    colors: { ground, ink, accent },
    typography: { displayFamily, bodyFamily, typeScale },
    scaleRange,
  };
}

function buildTracks(
  element: CompactElement,
  states: CompactElement['states'],
  totalScrollHeight: number,
  heroMedia?: CompactElement,
  heroAnchor?: CompactElement,
): STDIRScrollTimeline | null {
  const matrixStates = states.map((state) => ({ state, matrix: parseMatrix2D(state.t ?? null) }));
  const hasOwnMotion = matrixStates.some(({ matrix }) => matrix !== null && (!matrix || matrix.e !== 0 || matrix.f !== 0 || Math.abs(matrix.a - 1) > 0.01 || Math.abs(matrix.d - 1) > 0.01 || Math.abs(matrix.b) > 0.01));
  const hasOpacity = states.some((state) => state.o !== undefined && state.o < 0.99);
  const pinned =
    (element.role === 'container' || element.role === 'card') &&
    states.filter((state) => state.p === 1).length >= 3;
  const hasWrapperMotion = states.some((state) => state.lm && (Math.abs(state.lm[0]) > 1 || Math.abs(state.lm[1]) > 1));

  if (!hasOwnMotion && !hasOpacity && !pinned && !hasWrapperMotion) return null;
  if (states.length < 2) return null;

  const first = states[0];
  const last = states[states.length - 1];
  if (!first || !last) return null;

  const span = Math.max(0, last.s - first.s);
  const tracks: STDIRTrack[] = [];

  const translateYPoints = matrixStates.map(({ state, matrix }) => ({
    progress: state.s,
    value: matrix?.f ?? 0,
  }));
  if (translateYPoints.some((point) => Math.abs(point.value) > 1)) {
    tracks.push({ targetId: element.id, property: 'translateY', pivots: buildPivots(translateYPoints) });
  }

  const translateXPoints = matrixStates.map(({ state, matrix }) => ({
    progress: state.s,
    value: matrix?.e ?? 0,
  }));
  if (translateXPoints.some((point) => Math.abs(point.value) > 1)) {
    tracks.push({ targetId: element.id, property: 'translateX', pivots: buildPivots(translateXPoints) });
  }

  const scalePoints = matrixStates.map(({ state, matrix }) => ({
    progress: state.s,
    value: matrix ? Math.round((Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d)) / 2 * 1000) / 1000 : 1,
  }));
  if (scalePoints.some((point) => Math.abs(point.value - 1) > 0.01)) {
    tracks.push({ targetId: element.id, property: 'scale', pivots: buildPivots(scalePoints) });
  }

  const rotatePoints = matrixStates.map(({ state, matrix }) => ({
    progress: state.s,
    value: matrix ? Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI * 10) / 10 : 0,
  }));
  if (rotatePoints.some((point) => Math.abs(point.value) > 0.5)) {
    tracks.push({ targetId: element.id, property: 'rotate', pivots: buildPivots(rotatePoints) });
  }

  const opacityPoints = states.map((state) => ({ progress: state.s, value: state.o ?? 1 }));
  if (hasOpacity) {
    tracks.push({ targetId: element.id, property: 'opacity', pivots: buildPivots(opacityPoints) });
  }

  if (hasWrapperMotion) {
    const wrapperY = states.map((state) => ({ progress: state.s, value: state.lm?.[1] ?? 0 }));
    if (wrapperY.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: `${element.id}__wrap`, property: 'translateY', pivots: buildPivots(wrapperY) });
    }
    const wrapperX = states.map((state) => ({ progress: state.s, value: state.lm?.[0] ?? 0 }));
    if (wrapperX.some((point) => Math.abs(point.value) > 1)) {
      tracks.push({ targetId: `${element.id}__wrap`, property: 'translateX', pivots: buildPivots(wrapperX) });
    }
  }

  if (tracks.length === 0) return null;

  const isTopElement =
    element.rect[1] <= 60 ||
    Boolean(heroMedia && element.rect[1] < heroMedia.rect[1] + heroMedia.rect[3] && element.rect[1] <= 900) ||
    Boolean(heroAnchor && element.rect[1] <= 900) ||
    (element.rect[1] < 900 && (element.states.length === 0 || element.states[0]?.s === 0));
  return {
    id: `tl_${element.id}`,
    triggerId: element.id,
    start: pinned || isTopElement ? 'top top' : 'top bottom',
    end: pinned ? `+=${Math.round(span * totalScrollHeight)}px` : 'bottom top',
    ...(pinned ? { pin: true, anticipatePin: 1 } : {}),
    scrub: true,
    tracks,
  };
}

function countNodes(node: STDIRNode): { count: number; depth: number } {
  if (node.children.length === 0) return { count: 1, depth: 1 };
  let count = 1;
  let depth = 1;
  for (const child of node.children) {
    const nested = countNodes(child);
    count += nested.count;
    depth = Math.max(depth, nested.depth + 1);
  }
  return { count, depth };
}

export function buildSTDIR(trace: ProbeOutput, options: BuildSTDIROptions = {}): { spec: STDIRSpec; report: BuildReport } {
  const elements = trace.elements;
  const capturedFamilies = loadCapturedFamilies(options.slugDir);
  const byId = new Map<string, CompactElement>();
  for (const element of elements) byId.set(element.id, element);

  const childrenOf = new Map<string, CompactElement[]>();
  const roots: CompactElement[] = [];
  for (const element of elements) {
    const parentId = element.p;
    if (parentId && byId.has(parentId)) {
      const siblings = childrenOf.get(parentId) ?? [];
      siblings.push(element);
      childrenOf.set(parentId, siblings);
    } else {
      roots.push(element);
    }
  }

  const viewportWidth = trace.metadata.viewport[0] ?? 1440;
  const theme = deriveTheme(elements, trace.metadata.dominantFontFamily ?? '', viewportWidth, capturedFamilies);
  const bodyThreshold = theme.typography.typeScale.length >= 2
    ? theme.typography.typeScale[Math.max(0, Math.floor(theme.typography.typeScale.length / 2) - 1)] ?? 16
    : 16;

  const heroMedia = elements.find(
    (el) =>
      el.role === 'media' &&
      el.rect[2] >= viewportWidth * 0.7 &&
      el.rect[3] >= 450 &&
      el.rect[1] <= 60,
  );

  const heroAnchor = !heroMedia
    ? roots.find(
        (el) =>
          (el.role === 'heading' || el.role === 'container' || el.role === 'typography') &&
          el.rect[2] >= viewportWidth * 0.7 &&
          el.rect[1] <= 200 &&
          el.rect[3] >= 300,
      )
    : undefined;

  const isOutOfFlowElement = (el: CompactElement, depth: number): boolean => {
    if (el.states.length > 0 && el.states.every((s) => s.p === 1)) return true;
    if (
      heroMedia &&
      el.id !== heroMedia.id &&
      !el.p &&
      el.rect[1] < heroMedia.rect[1] + heroMedia.rect[3] &&
      el.rect[1] < 850
    ) {
      return true;
    }
    if (
      heroAnchor &&
      el.id !== heroAnchor.id &&
      !el.p &&
      el.rect[1] < 850 &&
      el.rect[3] < 500 &&
      (el.role === 'media' || el.role === 'card' || el.role === 'button')
    ) {
      return true;
    }
    return false;
  };

  const toNode = (element: CompactElement, depth: number): STDIRNode => {
    const childElements = childrenOf.get(element.id) ?? [];
    const inFlowChildren = childElements.filter((child) => !isOutOfFlowElement(child, depth + 1));
    const layout = inFlowChildren.length >= 2 ? inferLayout(inFlowChildren, element.rect) : undefined;
    const display = layout?.display;
    const role = mapRole(element, display);
    const isTextual = element.role === 'heading' || element.role === 'typography' || element.role === 'button';

    const fontSize = element.style?.fs;
    const fontRole: 'display' | 'body' | 'mono' =
      element.style?.ff?.toLowerCase().includes('mono')
        ? 'mono'
        : (fontSize ?? 0) >= Math.max(bodyThreshold, 24)
          ? 'display'
          : 'body';

    // Fase 4.6: letter-spacing is captured in px but carried as em so it scales
    // with the fluid clamp and survives font substitution. Text-transform is
    // captured for CSS-semantic fidelity (innerText already bakes the rendered
    // case, so emission is idempotent for the modelled text).
    const trackingEm = (() => {
      const ls = element.style?.ls;
      if (ls === undefined || !fontSize || Math.abs(ls) < 0.01) return undefined;
      return Math.round((ls / fontSize) * 10000) / 10000;
    })();
    const textTransform: STDIRTypography['textTransform'] =
      element.style?.tt === 'upper' ? 'uppercase'
        : element.style?.tt === 'lower' ? 'lowercase'
          : element.style?.tt === 'cap' ? 'capitalize'
            : undefined;
    const trackingFields: Pick<STDIRTypography, 'letterSpacing' | 'textTransform'> = {
      ...(trackingEm !== undefined ? { letterSpacing: trackingEm } : {}),
      ...(textTransform ? { textTransform } : {}),
    };

    const [x, y, width, height] = element.rect;
    const isPinnedFixed = element.states.length > 0 && element.states.every((s) => s.p === 1);
    const isHeroCanvas = Boolean(heroMedia && element.id === heroMedia.id);
    const isHeroAnchor = Boolean(heroAnchor && element.id === heroAnchor.id);

    const isHeroForeground = Boolean(
      heroMedia &&
      !isPinnedFixed &&
      element.id !== heroMedia.id &&
      !element.p &&
      y < heroMedia.rect[1] + heroMedia.rect[3] &&
      y < 850,
    );

    const isHeroFloating = Boolean(
      heroAnchor &&
      !isPinnedFixed &&
      element.id !== heroAnchor.id &&
      !element.p &&
      y < 850 &&
      height < 500 &&
      (element.role === 'media' || element.role === 'card' || element.role === 'button'),
    );

    const typography: STDIRNode['typography'] | undefined = isTextual
      ? (() => {
          let lineHeight: number | undefined;
          if (fontSize && fontSize >= 24 && height > 0) {
            const estimatedLines = Math.max(1, Math.round(height / fontSize));
            const rawLh = Math.round((height / (estimatedLines * fontSize)) * 100) / 100;
            lineHeight = Math.min(1.4, Math.max(0.75, rawLh));
          }
          return {
            fontRole,
            fontWeight: element.style?.fw ?? 400,
            ...(fontSize
              ? {
                  fluidClamp: `clamp(${Math.round(fontSize * 0.8)}px, ${((fontSize / viewportWidth) * 100).toFixed(2)}vw, ${Math.round(fontSize)}px)`,
                }
              : {}),
            ...(lineHeight !== undefined ? { lineHeight } : {}),
            ...trackingFields,
          };
        })()
      : element.text && (trackingEm !== undefined || textTransform !== undefined)
        ? trackingFields
        : undefined;

    const nodeLayout: STDIRLayout | undefined = (() => {
      if (isPinnedFixed) {
        const right = Math.max(0, Math.round(viewportWidth - (x + width)));
        const bottom = Math.max(0, Math.round(900 - (y + height)));
        return {
          position: 'fixed',
          inset: `bottom-[${bottom}px] right-[${right}px]`,
          zIndex: 50,
          ...(layout ?? {}),
        };
      }
      if (depth === 1) {
        const firstState = element.states[0];
        const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
        const layoutX = Math.round(x - (m0?.e ?? 0));
        const layoutYRaw = Math.round(y - (m0?.f ?? 0));
        const layoutY = Math.min(Math.max(0, layoutYRaw), Math.max(0, trace.metadata.totalScrollHeight - height));
        const isRightAligned = layoutX + width >= viewportWidth - 100;
        const topInset = `top-[${Math.max(0, layoutY)}px]`;
        const horizInset = isRightAligned
          ? `right-[${Math.max(0, viewportWidth - (layoutX + width))}px]`
          : `left-[${Math.max(0, layoutX)}px]`;
        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: element.role === 'button' ? 20 : isHeroCanvas || isHeroAnchor ? 0 : 10,
          ...(layout ?? {}),
        };
      }
      if (isHeroCanvas || isHeroAnchor) {
        return {
          position: 'relative',
          zIndex: 0,
          ...(layout ?? {}),
        };
      }
      if (isHeroForeground || isHeroFloating) {
        const firstState = element.states[0];
        const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
        const layoutX = Math.round(x - (m0?.e ?? 0));
        const layoutY = Math.round(y - (m0?.f ?? 0));

        const isRightAligned = layoutX + width >= viewportWidth - 100;
        const topInset = `top-[${Math.max(0, layoutY)}px]`;
        const horizInset = isRightAligned
          ? `right-[${Math.max(0, viewportWidth - (layoutX + width))}px]`
          : `left-[${Math.max(0, layoutX)}px]`;

        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: element.role === 'button' ? 20 : 10,
          ...(layout ?? {}),
        };
      }
      return layout;
    })();

    const sizing: STDIRNode['sizing'] | undefined = (() => {
      if (isHeroForeground || isHeroFloating) {
        return {
          width: `${width}px`,
          ...(height ? { minHeight: `${height}px` } : {}),
        };
      }
      if (isHeroCanvas) {
        return {
          width: `${width}px`,
          minHeight: `${height}px`,
          ...(x > 0 ? { offsetX: `${x}px` } : {}),
          ...(y > 0 ? { offsetY: `${y}px` } : {}),
        };
      }
      let offsetY: string | undefined;
      const siblings = element.p ? (childrenOf.get(element.p) ?? []) : roots;
      const index = siblings.indexOf(element);
      const parent = element.p ? byId.get(element.p) : undefined;
      if (index === 0 && parent) {
        const relativeOffsetY = Math.round(y - parent.rect[1]);
        if (relativeOffsetY >= 30) {
          offsetY = `${relativeOffsetY}px`;
        }
      } else if (index > 0 && depth > 1) {
        const prev = siblings[index - 1];
        if (prev) {
          const prevBottom = prev.rect[1] + prev.rect[3];
          const naturalGap = Math.round(y - prevBottom);
          if (naturalGap >= 40) {
            offsetY = `${naturalGap}px`;
          }
        }
      }

      if (childElements.length === 0) {
        const base =
          element.role === 'media' || element.role === 'card'
            ? { width: `${width}px`, minHeight: `${height}px` }
            : { width: `${width}px` };
        return offsetY ? { ...base, offsetY } : base;
      }
      const sizing: STDIRNode['sizing'] = {};
      if (depth <= 1 || nodeLayout?.position === 'absolute') {
        sizing.minHeight = `${height}px`;
        sizing.width = `${width}px`;
      } else if (width < viewportWidth - 16) {
        sizing.maxWidth = `${width}px`;
        sizing.containerType = 'inline-size';
      }
      if (offsetY) sizing.offsetY = offsetY;
      return Object.keys(sizing).length > 0 ? sizing : undefined;
    })();

    const visual: STDIRNode['visual'] | undefined = (() => {
      let color = element.style?.c;
      const background = element.style?.bg;

      // Figure-ground contrast guard for hero foreground over hero media canvas:
      if (isHeroForeground && heroMedia) {
        const hasOpaqueBg = background && HEX_RE.test(background) && hexAlpha(background) >= 0.5;
        if (!hasOpaqueBg) {
          if (!color || relativeLuminance(color) < 0.4) {
            color = '#ffffff';
          }
        }
      }

      if (color && background && HEX_RE.test(color) && HEX_RE.test(background)) {
        const alpha = hexAlpha(background);
        if (alpha >= 0.5 && contrastRatio(color, background) < 2.0) {
          color = relativeLuminance(background) > 0.5 ? theme.colors.ink : '#ffffff';
        }
      }

      const visual: STDIRNode['visual'] = {};
      if (color) visual.color = color;
      if (background) visual.background = background;
      return Object.keys(visual).length > 0 ? visual : undefined;
    })();

    const children = childElements.map((child) => toNode(child, depth + 1));
    const hasChildText = childElements.some((c) => Boolean(c.text));
    const content = element.text && (!hasChildText || childElements.length === 0) ? element.text : undefined;

    return {
      id: element.id,
      tag: element.tag,
      kind: children.length > 0 ? 'container' : 'leaf',
      role,
      ...(visual ? { visual } : {}),
      ...(nodeLayout ? { layout: nodeLayout } : {}),
      ...(sizing ? { sizing } : {}),
      ...(typography ? { typography } : {}),
      ...(content ? { content } : {}),
      children,
    };
  };

  const inFlowRoots = roots.filter((child) => !isOutOfFlowElement(child, 1));
  const rootNode: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    layout: inFlowRoots.length >= 2 ? inferLayout(inFlowRoots, [0, 0, viewportWidth, trace.metadata.totalScrollHeight]) : undefined,
    children: roots.map((element) => toNode(element, 1)),
  };

  const kinetics: STDIRScrollTimeline[] = [];
  for (const element of elements) {
    if (element.states.length === 0) continue;
    const timeline = buildTracks(element, element.states, trace.metadata.totalScrollHeight, heroMedia, heroAnchor);
    if (timeline) kinetics.push(timeline);
  }

  const spec: STDIRSpec = {
    version: '2.0',
    theme,
    root: rootNode,
    kinetics,
    metadata: {
      title: trace.metadata.title,
      url: trace.metadata.url,
      viewport: trace.metadata.viewport,
      totalScrollHeight: trace.metadata.totalScrollHeight,
      renderingParadigm: trace.metadata.renderingParadigm,
      sampledAt: trace.metadata.sampledAt,
      generatedBy: 'deterministic',
    },
  };

  const validation = validateSTDIR(spec);
  const { count, depth } = countNodes(rootNode);

  const report: BuildReport = {
    nodeCount: count,
    depth,
    timelineCount: kinetics.length,
    trackCount: kinetics.reduce((sum, timeline) => sum + timeline.tracks.length, 0),
    typeScale: theme.typography.typeScale,
    scaleRange: theme.scaleRange,
    m4Pass: theme.scaleRange >= 10,
    capturedFamilies,
    validation,
  };

  return { spec, report };
}
