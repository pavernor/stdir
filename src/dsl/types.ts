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
  /** Kontainer scroll horizontal native (h-pass sensor) — shelf terlepas
   *  dari scroll vertikal; pengguna menscrollnya secara horizontal (F6). */
  overflowX?: 'auto';
}

export interface STDIRSizing {
  width?: string;
  maxWidth?: string;
  minHeight?: string;
  /** Measured scrollable content extent for a native horizontal scroller. */
  scrollExtent?: string;
  containerType?: 'inline-size' | 'normal';
  offsetY?: string;
  offsetX?: string;
}

export interface STDIRTypography {
  fontRole?: 'display' | 'body' | 'mono';
  /** Effective first family from the measured computed style. */
  fontFamily?: string;
  fluidClamp?: string;
  fontWeight?: number;
  lineHeight?: number;
  /** Letter-spacing in em (captured px / font-size), emitted as `tracking-[...]`. */
  letterSpacing?: number;
  /** Text-transform captured from the reference computed style. */
  textTransform?: 'uppercase' | 'lowercase' | 'capitalize';
  textAlign?: string;
}

type MediaBox = [number, number, number, number];

/**
 * Fase media yang dipisah (rail #1): readiness (loading/ready) tidak pernah
 * dicampur dengan animation (initial/reveal/settled).
 */
export interface STDIRMediaPhases {
  readiness: {
    loading: MediaBox;
    ready: MediaBox;
    delta: MediaBox;
    /** Slot berganti elemen saat hidrasi (mis. img → mux-player). */
    swap: boolean;
    /** Inset terukur content terhadap host-ready (untuk preserve-measured-inset). */
    contentInset: MediaBox;
  };
  animation: {
    initial: MediaBox;
    settled: MediaBox;
    delta: MediaBox;
    kind: 'static' | 'reveal';
  };
  classification: {
    loadingToReady: 'readiness' | 'static';
    readyToSettled: 'animation:reveal' | 'static';
  };
}

/** Kontrak paint lifecycle (Tahap 4) — host menentukan posisi & clip. */
export interface STDIRMediaLifecycle {
  initial: 'poster' | 'content' | 'fallback';
  ready: 'content' | 'poster' | 'fallback';
  timeout: 'poster' | 'fallback';
  error: 'poster' | 'fallback';
  /** Rail #2: aturan per-media, bukan global. */
  readyRule: 'fill-host' | 'preserve-measured-inset';
  /** Warna host terukur (bukan repaint baru). */
  fallbackColor?: string;
}

export interface STDIRVisual {
  color?: string;
  /** Do not lower inherited CSS color as a painted text-color utility. */
  suppressColor?: boolean;
  background?: string;
  clipPath?: string;
  /** Transform awal (pra-scroll) dari state-0 trace — F4 progress 0. */
  transform?: string;
  /** Opacity awal pra-trigger (kanal scrub-nya dibuang saat ditangani trigger). */
  opacity?: number;
  src?: string;
  mediaType?: string;
  poster?: string;
  /** object-fit kanonik pemutar media (kontrak Atomic Compound Media). */
  objectFit?: 'cover' | 'contain' | 'none' | 'scale-down';
  /** Host media kanonik: satu kotak media = satu simpul (Tahap 3). */
  mediaHost?: boolean;
  /** Lifecycle paint host (Tahap 4). */
  mediaLifecycle?: STDIRMediaLifecycle;
  /** Bukti geometri per-fase per-slot; `ready` otoritatif untuk layout. */
  mediaPhases?: STDIRMediaPhases;
  /** Id referensi untuk layer paint (evaluator sudah menandainya internal). */
  mediaLayerIds?: { poster?: string; content?: string };
}

export interface STDIRTransitionTrigger {
  at: number;
  durMs: number;
  ease: string;
  delayMs: number;
  prop: string;
  clipFrom?: string;
  clipTo?: string;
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
  trigger?: STDIRTransitionTrigger;
  children: STDIRNode[];
}

export type STDIRTrackProperty = 'translateY' | 'translateX' | 'translateZ' | 'scale' | 'scaleX' | 'scaleY' | 'scaleZ' | 'opacity' | 'rotate' | 'rotateX' | 'rotateY' | 'rotateZ' | 'skewX' | 'skewY' | 'clipPath' | 'backgroundColor' | 'color';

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
  /** Transisi terpicu (bukan scrub): mainkan sekali saat ambang tercapai. */
  isTrigger?: boolean;
  triggerData?: { duration: number; ease: string; delay: number };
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
  /** Mode layout spec: 'measured' = posisi absolut dari rect trace (default). */
  layoutMode?: 'flow' | 'measured';
}

export interface STDIRSpec {
  version: '2.0';
  theme: STDIRTheme;
  root: STDIRNode;
  kinetics: STDIRScrollTimeline[];
  metadata?: STDIRSpecMetadata;
}
