export type STDIRElementRole = 'section' | 'grid' | 'hero' | 'card' | 'text' | 'media' | 'button';
export type STDIRNodeKind = 'container' | 'leaf';

export interface STDIRTheme {
  colors: {
    ground: string;
    ink: string;
    accent: string;
  };
  typography: {
    displayFamily: string;
    bodyFamily: string;
    typeScale: number[];
  };
  scaleRange: number;
}

export interface STDIRLayout {
  display?: 'flex' | 'grid' | 'flow';
  direction?: 'row' | 'col';
  columns?: string;
  gap?: string;
  align?: 'start' | 'center' | 'end' | 'stretch';
  justify?: 'start' | 'center' | 'end' | 'between' | 'around';
  position?: 'relative' | 'absolute' | 'fixed' | 'sticky';
  inset?: string;
  zIndex?: number;
}

export interface STDIRSizing {
  width?: string;
  maxWidth?: string;
  minHeight?: string;
  containerType?: 'inline-size' | 'normal';
  offsetY?: string;
  offsetX?: string;
}

export interface STDIRTypography {
  fontRole?: 'display' | 'body' | 'mono';
  fluidClamp?: string;
  fontWeight?: number;
  lineHeight?: number;
  /** Letter-spacing in em (captured px / font-size), emitted as `tracking-[...]`. */
  letterSpacing?: number;
  /** Text-transform captured from the reference computed style. */
  textTransform?: 'uppercase' | 'lowercase' | 'capitalize';
}

export interface STDIRVisual {
  color?: string;
  background?: string;
}

export interface STDIRNode {
  id: string;
  tag?: string;
  kind: STDIRNodeKind;
  role: STDIRElementRole;
  visual?: STDIRVisual;
  layout?: STDIRLayout;
  sizing?: STDIRSizing;
  typography?: STDIRTypography;
  content?: string;
  children: STDIRNode[];
}

export type STDIRTrackProperty = 'translateY' | 'translateX' | 'scale' | 'opacity' | 'rotate';

export interface STDIRPivot {
  progress: number;
  value: number | string;
  ease?: string;
}

export interface STDIRTrack {
  targetId: string;
  property: STDIRTrackProperty;
  pivots: STDIRPivot[];
}

export interface STDIRScrollTimeline {
  id: string;
  triggerId: string;
  start: string;
  end: string;
  pin?: boolean;
  anticipatePin?: number;
  scrub?: boolean | number;
  tracks: STDIRTrack[];
}

export interface STDIRSpecMetadata {
  title?: string;
  url?: string;
  viewport?: [number, number];
  totalScrollHeight?: number;
  renderingParadigm?: 'dom' | 'webgl-canvas' | 'hybrid';
  sampledAt?: string;
  generatedBy?: 'deterministic' | 'llm';
}

export interface STDIRSpec {
  version: '2.0';
  theme: STDIRTheme;
  root: STDIRNode;
  kinetics: STDIRScrollTimeline[];
  metadata?: STDIRSpecMetadata;
}
