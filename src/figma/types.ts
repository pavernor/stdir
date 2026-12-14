/**
 * ST-DIR → Figma IR (`stdir-figma/0.1`).
 *
 * One flat node list, one page. Geometry is in document pixels measured from the
 * exported app render (`measure.ts`), not from `trace.rect` — see
 * docs/FIGMA_CONVERTER.md for the measured reason.
 */

export type IRNodeKind = 'frame' | 'rect' | 'text' | 'image' | 'svg';

export type IRPaint =
  | { type: 'solid'; color: string; opacity?: number; blendMode?: string }
  | {
      type: 'image';
      asset: string;
      scaleMode: 'FILL' | 'FIT' | 'CROP' | 'TILE';
      scalingFactor?: number;
      opacity?: number;
      blendMode?: string;
    };

export interface IRText {
  characters: string;
  fontFamily: string;
  fontStyle: string;
  fontSize: number;
  lineHeightPx: number;
  letterSpacingPx: number;
  textCase?: 'UPPER' | 'LOWER' | 'TITLE';
  align: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED';
  color: string;
  /** Fixed box from measurement: textAutoResize NONE, so wrapping stays as measured. */
  width: number;
  height: number;
}

export interface IRStroke {
  color: string;
  weight: number;
  sides?: { top?: number; right?: number; bottom?: number; left?: number };
}

export interface IRNode {
  /** Measured element id (ST-DIR node id). Stable, used for diff reports. */
  id: string;
  /** Index into `nodes`, or null for a page-level root. */
  parent: number | null;
  /** Storyboard panel this node belongs to (0 for the single-state mode). */
  panel?: number;
  kind: IRNodeKind;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity?: number;
  blendMode?: string;
  clipsContent?: boolean;
  visible?: boolean;
  cornerRadius?: number;
  fills?: IRPaint[];
  strokes?: IRStroke[];
  text?: IRText;
  image?: { asset: string; scaleMode: 'FILL' | 'FIT'; fit?: string };
  svg?: { markup?: string; asset?: string };
  /** Honest annotations for whatever did not survive the mapping 1:1. */
  notes?: string[];
  /** Origin tag of the geometry: measured render, or a documented fallback. */
  geometry?: 'measured' | 'computed' | 'trace';
}

export interface IRAsset {
  file: string;
  bytes: number;
  width: number;
  height: number;
  /** Source path in the probe run, e.g. assets/media/x.webp */
  source: string;
  convertedFrom?: string;
}

export interface IRFont {
  family: string;
  style: string;
  weight: number;
  /** Local font file shipped with the bundle, when the probe captured one. */
  file?: string;
}

export interface IRPage {
  version: 'stdir-figma/0.1';
  meta: {
    title: string;
    url: string;
    viewport: [number, number];
    documentHeight: number;
    /** Where the geometry came from and how much of it was measured. */
    geometrySource: 'measured-render' | 'computed-css' | 'trace-rect';
    measuredNodes: number;
    totalNodes: number;
    generatedAt: string;
    /**
     * `single` = one frame at rest. `storyboard` = one frame per scroll stop for
     * scroll-driven pages, because a pinned stack has a different visible
     * arrangement at each position and no single arrangement is "the" layout.
     */
    mode?: 'single' | 'storyboard';
  };
  page: {
    name: string;
    width: number;
    height: number;
    background: string;
  };
  /** Present in storyboard mode: the scroll offset each panel was measured at. */
  panels?: Array<{ index: number; name: string; scrollY: number; height: number }>;
  fonts: IRFont[];
  assets: Record<string, IRAsset>;
  nodes: IRNode[];
  stats: {
    frames: number;
    texts: number;
    images: number;
    svgs: number;
    rects: number;
    hidden: number;
    annotated: number;
  };
}
