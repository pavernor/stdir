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
  /** Computed `text-align` (raw: 'start' | 'center' | ...); normalized by the evaluator. */
  textAlign: string;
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
  /**
   * Kontrak A (validasi p:1, 2026-09-30): anchoring terverifikasi secara
   * PERILAKU (stabil-viewport melintasi lompatan scroll, atau sticky yang
   * benar-benar menempel di offset-nya) — berbeda dari `isPinned` yang juga
   * menyala untuk klaim CSS `position:fixed` (yang bisa berarti menempel
   * leluhur ber-transform → ikut dokumen; kelas FP viewport-claim).
   */
  isPinVerified?: boolean;
  isVisible: boolean;
  /** Computed `clip-path` (null bila 'none'): kanal reveal (F5/Pilar 3). */
  clipPath?: string | null;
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
  ax?: { t?: [number, number, number]; s?: [number, number, number]; r?: [number, number, number]; k?: [number, number, number]; p?: 1 };
  clip?: string;
  /** Ukuran terukur per-state (sparse): desain = maksimum (animasi "membesar" F4). */
  sz?: [number, number];
  /** Latar beranimasi per-state (sparse): warna kanvas berubah saat scroll. */
  bg?: string;
  /** Warna teks beranimasi per-state (sparse). */
  col?: string;
  /**
   * Kontrak pengukuran A: computed `position` pada state ini HIDUPKA nilai
   * berubah dari frame sebelumnya — termasuk 'static' (non-static sebelumnya
   * hilang; mis. reklasifikasi JS threshold-pin). Sparse by construction.
   */
  ps?: CssPosition | 'static';
  /**
   * Kontrak A (validasi p:1): anchoring terverifikasi PERILAKU (stabil
   * viewport melintasi lompatan scroll / sticky menempel di offset).
   * `p` = klaim (termasuk CSS fixed yang bisa berarti menempel leluhur
   * ber-transform → ikut dokumen); `pv` = bukti. Konfirmasi kebenaran kanal
   * anchor-flow memakai `pv`.
   */
  pv?: 1;
}

/** Kontrak A §10/§12 — semantik temporal bukti anchoring (frame jangkar): */
export interface AnchorSpanEvidence {
  /**
   * Interval scroll-px [y0, y1] + RENTANG POSISI JANGKAR [anchorMin,
   * anchorMax] (px) dengan anchoring terverifikasi perilaku: posisi jangkar
   * (viewportY − translasi-sendiri) stabil ≤ 2 px melintasi lompatan scroll
   * ≥ 40 px, kedua sampel terlihat. Rentang min–maks dihitung terhadap ACUAN
   * BERSAMA — bukan selisih ujung: gerak pergi–kembali (100→220→100) dan dua
   * span datar di level berbeda kini TERKANDUNG dalam bukti.
   * KOORDINAT KANONIK = piksel scroll aktual (actualY) — bridge referensi
   * (y/docHeight) dan probe (y/maxScroll) punya normalisasi BERBEDA dan tidak
   * boleh dibandingkan langsung (kontrak §12).
   */
  pvc?: Array<[number, number, number, number]>;
  /**
   * Interval scroll-px dengan bukti BERTENTANGAN: posisi jangkar bergeser ≥
   * max(8 px, 0,5×Δscroll) — konsisten ikut dokumen. Bukti bertentangan
   * yang sah TIDAK BOLEH ditimpa menjadi clean — pada jalur keputusan
   * MANA PUN (kontrak §12: berlaku universal, bukan hanya konsumen
   * konfirmasi).
   */
  pfc?: Array<[number, number]>;
}

export type CssPosition = 'fixed' | 'sticky' | 'absolute' | 'relative';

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
  /** object-fit kanonik pemutar media (omitted when default 'fill'). */
  of?: 'cover' | 'contain' | 'none' | 'scale-down';
  /**
   * Kontrak pengukuran A (docs/MEASUREMENT_CONTRACT.md): computed `position`
   * non-static pertama yang teramati sensor ('static' difilter sebagai noise
   * oleh sensor v3). Perubahan nilai per-frame ada di state.ps.
   */
  pos?: CssPosition;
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
  ta?: string;
  clip?: string;
  trans?: string;
  media?: number;
  shadow?: number;
  /** Atomic Compound Media Boundary (sensor v3): pemutar media ber-shadow video
   *  yang sub-pohon internalnya sudah di-prune di sumber. */
  atomic?: number;
  src?: string;
  mediaType?: string;
  poster?: string;
  ax?: { t?: [number, number, number]; s?: [number, number, number]; r?: [number, number, number]; k?: [number, number, number]; p?: 1 };
  trig?: { at: number; atStart?: number; durMs: number; ease: string; delayMs: number; prop: string; clipFrom?: string; clipTo?: string;
           props?: Record<string, { durMs: number; ease: string; delayMs: number }>;
           fromTo?: Record<string, [number, number]> };
  /** Kontainer scroll horizontal: scrollWidth, clientWidth, scrollLeft saat diamati. */
  hscroll?: HScrollInfo;
  /** Markup <svg> inline (F2/F3: wordmark/ikon) — max 4KB dari sensor. */
  svg?: string;
  /** Marker jalur kanonik dari DOM kandidat (`data-media-*`); 1 = hadir. */
  mh?: number;
  mp?: number;
  mc?: number;
  mf?: number;
  /** Readiness per-media (Tahap 7.4): video readyState/networkState, img complete. */
  vr?: number;
  vn?: number;
  ic?: number;
  /** Respons H-pass: indeks scroller → seri [scrollLeft, x] (dicatat saat x berubah). */
  hx?: Record<string, [number, number][]>;
  /**
   * Kontrak pengukuran A: id leluhur containing-block efektif (sensor P5).
   * Id = elemen yang lolos pruner; bila leluhur terprune, nilai = q-path mentah
   * yang TIDAK ada di daftar elemen (konsumen wajib memeriksa keberadaan).
   * Absent = tidak direkam (sensor lama) atau viewport/ICB.
   */
  cb?: string;
  /** Kontrak A: leluhur scrollport terdekat (q-path) — konteks sticky/absolute-dalam-scroller. */
  sc?: string;
  /** Kontrak A §10/§12 — semantik temporal bukti anchoring (frame jangkar). */
  pvc?: Array<[number, number, number, number]>;
  pfc?: Array<[number, number]>;
  /** Kontrak §13 — span observasi PENUH (semua interval terukur, dengan
   *  rentang jangkar); menutup dead-zone predikat pvc/pfc. */
  pvo?: Array<[number, number, number, number]>;
}

export interface HScrollInfo {
  sw: number;
  cw: number;
  sl: number;
}

/**
 * Kondisi pengukuran satu arm (P0). Kedua arm wajib identik pada setiap
 * field yang diketahui; field yang tidak direkam referensi = "unverified".
 */
export interface EvaluationEnvironment {
  /** window.innerWidth × window.innerHeight (termasuk gutter scrollbar). */
  viewport: [number, number];
  /** document.documentElement.clientWidth — lebar layout setelah scrollbar. */
  layoutWidth?: number;
  deviceScaleFactor?: number;
  userAgent?: string;
  locale?: string;
  colorScheme?: 'light' | 'dark';
  reducedMotion?: 'reduce' | 'no-preference';
  fonts?: { waited: boolean; status: string; loaded: number; families: string[] };
  media?: {
    waited: boolean;
    timedOut: boolean;
    videos: number;
    videosReady: number;
    images: number;
    imagesComplete: number;
  };
}

export interface DataNodeRejection {
  id: string;
  /** Aturan paritas sensor yang menolak simpul (display-none, zero-box, ...). */
  reason: string;
}

/** Audit kontrak instrumentasi `data-node` (P1). */
export interface DataNodeAudit {
  /** Jumlah elemen DOM yang membawa atribut data-node. */
  domCount: number;
  /** Id data-node unik di DOM (urutan dokumen). */
  domIds: string[];
  /** Id yang masuk trace sebagai simpul eksplisit. */
  traced: number;
  /** Id yang muncul di >1 elemen DOM (hanya satu yang kanonik). */
  duplicates: string[];
  /** Id unik yang TIDAK masuk trace, beserta alasannya. */
  rejected: DataNodeRejection[];
}

export interface HPassScroller {
  /** Id simpul trace milik elemen scroller (null bila tak terlacak). */
  id: string | null;
  index: number;
  sw: number;
  cw: number;
  maxScrollLeft: number;
  frames: number;
  /** Id simpul trace yang berada di dalam scroller (containment DOM). */
  contains: string[];
}

/** Stimulus horizontal (P3): scrollLeft 0→maks per scroller. */
export interface HPassRecord {
  executed: boolean;
  stepPx: number;
  /** window.scrollY saat stimulus (paritas: referensi di ujung V-pass). */
  windowScrollY: number;
  scrollers: HPassScroller[];
}

export interface TraceObservability {
  /**
   * 'all' = setiap simpul membawa text-align terukur; simpul tanpa `ta`
   * bernilai 'start' (kontrak sensor v3 yang memfilter 'start' sebagai noise).
   */
  textAlign?: 'all' | 'explicit' | 'none';
  dataNodes?: DataNodeAudit;
  hpass?: HPassRecord;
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
  capturedAssets?: { fonts: number; models: number; media?: number };
  consentDismissed: string | null;
  userAgent: string;
  /** Asal trace (mis. 'st-dir v3 (trace-v3.jsonl)' untuk trace hasil bridge). */
  source?: string;
  /** Kondisi pengukuran terukur (P0). */
  environment?: EvaluationEnvironment;
  /** Deklarasi kanal yang benar-benar diamati (P1/P3). */
  observability?: TraceObservability;
  /**
   * P4 (viewport-anchor Fase C) — rentang gulir vertikal yang valid.
   * `maxScroll` = docHeight − tinggi viewport gulir; `scrollTailSamples` =
   * jumlah state dengan y > maxScroll (ekor pra-clamp: rect beku, viewportY
   * palsu); `scrollClamped` = sensor sudah mencatat scrollY aktual (pos.y ≤
   * maxScroll dijamin). Trace lama tidak di-clamp diam-diam — ekornya ditandai.
   */
  maxScroll?: number;
  maxObservedY?: number;
  scrollTailSamples?: number;
  scrollClamped?: boolean;
  /** Frame dengan scrollY aktual < diminta (transien situs, mis. reset preloader); dikeluarkan dari states secara eksplisit. */
  scrollLagSamples?: number;
  scrollLagExcluded?: boolean;
  /** Bound saat SCAN; `scrollBounds` = bound per frame (sejajar scrollSteps) untuk trace P4. */
  maxScrollAtScan?: number | null;
  scrollBounds?: number[];
  /** Sweep mencapai bound (false = PARSIAL, mis. run timeout) dan fraksi cakupannya. */
  scrollComplete?: boolean;
  scrollCoverage?: number;
  recordStatus?: string | null;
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
  locale: string;
  colorScheme: 'light' | 'dark';
  reducedMotion: 'reduce' | 'no-preference';
  /**
   * Tampilkan scrollbar klasik (lepas `--hide-scrollbars`). Wajib saat
   * referensi punya gutter scrollbar (innerWidth > clientWidth), kalau tidak
   * lebar layout kandidat tidak sama dengan referensi.
   */
  showScrollbars: boolean;
  /** Jalankan stimulus horizontal (H-pass) setelah V-pass. */
  hpass: boolean;
  hStepPx: number;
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
  /** Marker kanonik dari DOM terinstrumentasi (`data-media-*`) — bukti mode render. */
  mediaFlags?: { host?: boolean; poster?: boolean; content?: boolean; fallback?: boolean };
  /** Readiness per-media yang diamati saat snapshot (Tahap 7.4). */
  mediaReady?: { readyState?: number; networkState?: number; complete?: boolean };
}

export interface ProbeBridge {
  prune(options: PruneOptions): BrowserPrunedElement[];
  /** Audit data-node dari prune() terakhir (null pada halaman tanpa instrumentasi). */
  pruneAudit: DataNodeAudit | null;
  elements: HTMLElement[];
  elementIds: string[];
  /** Scroller horizontal (predikat sensor v3) dalam urutan dokumen. */
  listHScrollers(): Array<Omit<HPassScroller, 'frames' | 'maxScrollLeft'>>;
  /** Setel scrollLeft scroller ke-i; mengembalikan nilai aktual (setelah clamp). */
  setHScroll(index: number, left: number): number;
  /** x viewport (px, 0,1) setiap simpul terlacak. */
  readX(): Record<string, number>;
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
