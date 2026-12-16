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
      type: 'gradient-linear';
      /** CSS linear-gradient angle in degrees (180 = top-to-bottom, 90 = left-to-right). */
      angleDeg: number;
      stops: Array<{ position: number; color: string; opacity?: number }>;
      blendMode?: string;
    }
  | {
      type: 'image';
      asset: string;
      scaleMode: 'FILL' | 'FIT' | 'CROP' | 'TILE';
      scalingFactor?: number;
      opacity?: number;
      blendMode?: string;
    };

export interface IREffect {
  type: 'DROP_SHADOW' | 'INNER_SHADOW';
  color: string;
  opacity: number;
  offsetX: number;
  offsetY: number;
  radius: number;
  spread: number;
}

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
  /** Source alpha 0..1. Discarding it turned faded text into solid black. */
  opacity?: number;
  /** Fixed box from measurement: textAutoResize NONE, so wrapping stays as measured. */
  width: number;
  height: number;
  /** Source had white-space: nowrap — keep it on one line even after font substitution. */
  nowrap?: boolean;
}

export interface IRStroke {
  color: string;
  /** Source alpha 0..1; Figma strokes carry paint opacity separately from colour. */
  opacity?: number;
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
  effects?: IREffect[];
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
  /**
   * Delivery kind after asset preparation:
   *  - `svg`: Figma-safe standalone SVG kept for native vector import (`createNodeFromSvg`)
   *  - `raster`: Figma-native bitmap (PNG/JPEG/GIF) for `createImage` / `upload_assets`
   */
  kind?: 'raster' | 'svg';
  /** Short SHA-256 hex digest of the prepared asset bytes (used for upload deduplication). */
  sha256?: string;
}

export interface IRFont {
  /** CSS font-family measured from the rendered app (used by preview.html). */
  family: string;
  /** CSS-derived style name (e.g. Regular, Medium, Bold). */
  style: string;
  weight: number;
  /** Local font file shipped in `plugin/fonts/`, when the probe captured one. */
  file?: string;
  /**
   * Real OpenType family name read from the font binary (`nameID 16`, fallback
   * `nameID 1`). Figma indexes installed fonts under this name, not the CSS alias.
   */
  figmaFamily?: string;
  /**
   * Real OpenType subfamily or nearest `fvar` named instance style for `weight`.
   */
  figmaStyle?: string;
  /** PostScript name (`nameID 6`) from the font binary. */
  postScriptName?: string;
  /** True when the font binary carries an `fvar` variable-font table. */
  variable?: boolean;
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
