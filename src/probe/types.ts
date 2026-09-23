export type SemanticRole =
  | 'heading'
  | 'container'
  | 'card'
  | 'button'
  | 'media'
  | 'typography';

export type RenderingParadigm = 'dom' | 'webgl-canvas' | 'hybrid';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputedStyles {
  fontSize: string;
  fontWeight: string;
  color: string;
  bg: string;
  borderRadius: string;
  fontFamily: string;
  /** Computed `letter-spacing` (px, or 'normal'). Inherited, so descendants repeat it. */
  letterSpacing: string;
  /** Computed `text-transform` ('none' | 'uppercase' | 'lowercase' | 'capitalize' | ...). */
  textTransform: string;
}

export interface ScrollState {
  scrollProgress: number;
  viewportY: number;
  viewportX: number;
  width: number;
  height: number;
  opacity: number;
  transformMatrix: string | null;
  isPinned: boolean;
  isVisible: boolean;
}

export interface PrunedElement {
  id: string;
  tagName: string;
  semanticRole: SemanticRole;
  text: string;
  initialRect: Rect;
  computedStyles: ComputedStyles;
  scrollStates: ScrollState[];
}

export interface ScreenshotRecord {
  progress: number;
  path: string;
}

export interface CompactScrollState {
  s: number;
  y: number;
  v: 0 | 1;
  o?: number;
  t?: string;
  p?: 1;
  lm?: [number, number];
}

export interface CompactStyle {
  fs?: number;
  fw?: number;
  c?: string;
  bg?: string;
  br?: number;
  ff?: string;
  /** letter-spacing in px (omitted when 0/normal); converted to em at ST-DIR build time. */
  ls?: number;
  /** text-transform: upper | lower | cap (omitted when none). */
  tt?: 'upper' | 'lower' | 'cap';
}

export interface CompactElement {
  id: string;
  tag: string;
  role: SemanticRole;
  text?: string;
  rect: [number, number, number, number];
  style?: CompactStyle;
  p?: string;
  d?: number;
  states: CompactScrollState[];
}

export interface TraceMetadata {
  url: string;
  slug: string;
  title: string;
  viewport: [number, number];
  totalScrollHeight: number;
  scrollSteps: number[];
  denseScanCount: number;
  keyframeCoverage: number;
  sampledAt: string;
  elementCount: number;
  rawDomNodeCount: number;
  domTokensEstimate: number;
  estimatedTokens: number;
  renderingParadigm: RenderingParadigm;
  dominantFontFamily: string;
  capturedAssets?: { fonts: number; models: number };
  consentDismissed: string | null;
  userAgent: string;
}

export interface ProbeOutput {
  metadata: TraceMetadata;
  legend: string;
  elements: CompactElement[];
  screenshots: ScreenshotRecord[];
}

export interface ProbeConfig {
  url: string;
  outDir: string;
  viewport: { width: number; height: number };
  steps: number[];
  settleMs: number;
  warmupMs: number;
  mediaTimeoutMs: number;
  timeoutMs: number;
  maxElements: number;
  denseScan: boolean;
  denseStepPx: number;
  denseSettleMs: number;
  minDenseSamples: number;
  maxDenseSamples: number;
  maxKeyframes: number;
  captureScreenshots: boolean;
  headless: boolean;
  channel: string | null;
  deviceScaleFactor: number;
  dismissCookies: boolean;
  userAgent: string;
}

export interface DenseScrollSample {
  progress: number;
  actualY: number;
  maxScroll: number;
  states: Record<string, ScrollState>;
}

export interface ProbeRunResult extends ProbeOutput {
  outDir: string;
  tracePath: string;
  denseSamples: DenseScrollSample[];
}

export interface PruneOptions {
  maxElements: number;
  minWidth: number;
  minHeight: number;
  maxTextLength: number;
  viewport: { width: number; height: number };
}

export interface BrowserPrunedElement {
  id: string;
  tagName: string;
  semanticRole: SemanticRole;
  text: string;
  rect: Rect;
  styles: ComputedStyles;
  parentRef: string | null;
  domDepth: number;
}

export interface ProbeBridge {
  prune(options: PruneOptions): BrowserPrunedElement[];
  elements: HTMLElement[];
  elementIds: string[];
  injectOverlay(elements?: HTMLElement[]): void;
  removeOverlay(): void;
  prepareScroll(): void;
  scrollToProgress(progress: number): { y: number; maxScroll: number };
  readScrollY(): number;
  readScrollMetrics(): { maxScroll: number; viewportHeight: number };
  snapshotStates(progress: number): Record<string, ScrollState>;
  scroller: HTMLElement | null;
}

declare global {
  interface Window {
    __PROBE__?: ProbeBridge;
  }
}
