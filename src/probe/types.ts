import type { InteractionPlan, InteractionRecording, TimeObservation } from './behavior-types.js';
import type { ProbeContractResult } from './trace-contract.js';
import type { ScrollDriverKind } from './scroll-owner.js';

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
  /** Optional for compatibility with older sensor fixtures. */
  verticalAlign?: string;
  fontKerning?: string;
  /** Glyph alternat terukur (mis. "cv02", "cv11", "ss03") — absen = normal. */
  fontFeatureSettings?: string;
  /** Margin terukur — sparse: hanya non-zero (panah ikon ml-1 brittany dsb.). */
  marginTop?: string;
  marginBottom?: string;
  marginLeft?: string;
  marginRight?: string;
  /** Padding terukur — sparse: hanya non-zero (chip kode px-2 linear dsb.). */
  paddingTop?: string;
  paddingBottom?: string;
  paddingLeft?: string;
  paddingRight?: string;
  lineHeight?: string;
  backgroundSize?: string;
  backgroundPosition?: string;
  backgroundRepeat?: string;
  borderRightWidth?: string;
  borderRightStyle?: string;
  borderRightColor?: string;
  borderBottomWidth?: string;
  borderBottomStyle?: string;
  borderBottomColor?: string;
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
  /** Computed `font-variation-settings` (raw; 'normal' when unset) — variable fonts. */
  fontVariation: string;
  /** Computed `word-spacing` (px or 'normal'). */
  wordSpacing: string;
  /** Computed `white-space` ('normal' when unset). */
  whiteSpace: string;
  /** Computed `overflow-wrap` ('normal' when unset). */
  overflowWrap: string;
  /** Computed `hyphens` ('manual' when unset). */
  hyphens: string;
  /** Computed `text-wrap` ('wrap' when unset). */
  textWrap: string;
  /** Computed `-webkit-text-stroke-width` ('0px' when unset) — teks outline. */
  textStrokeWidth: string;
  /** Computed `-webkit-text-stroke-color`. */
  textStrokeColor: string;
  /** Computed `-webkit-text-fill-color` (fallback ke color) — fill transparan = outline-only. */
  textFillColor: string;
  /** Computed border-left width/style/color — untuk aksen garis (rule) editorial. */
  borderLeftWidth: string;
  borderLeftStyle: string;
  borderLeftColor: string;
  /** Computed border-top width/style/color — untuk hairline pemisah seksi. */
  borderTopWidth: string;
  borderTopStyle: string;
  borderTopColor: string;
  /** Computed background-image — gradient dekoratif (vessel/backdrop). */
  backgroundImage: string;
  /** Computed overflow — 'hidden'/'clip' berarti konten dclip (figure/shelf). */
  overflow: string;
  /** Computed CSS position ('static' | 'relative' | 'absolute' | 'fixed' | 'sticky'). */
  position?: string;
  /** Computed CSS z-index ('auto' atau bilangan bulat). */
  zIndex?: string;
  /** Computed CSS filter ('none' atau daftar fungsi blur/contrast/dll.). */
  filter?: string;
  /** Computed CSS clip-path (hanya bila ≠ 'none'). */
  clipPath?: string;
  /** Computed CSS backdrop-filter ('none' atau efek glass blur/saturate). */
  backdropFilter?: string;
  /** Computed CSS mix-blend-mode ('normal' atau mode komposit). */
  mixBlendMode?: string;
  /** Computed CSS pointer-events ('auto' | 'none' | ...). */
  pointerEvents?: string;
  /** Computed CSS perspective ('none' atau jarak px). */
  perspective?: string;
  /** Computed CSS transform-style ('flat' | 'preserve-3d'). */
  transformStyle?: string;
  /** STAGE128C: computed CSS transform-origin (dipakai oleh compact-builder untuk offset AABB rotasi/skala). */
  transformOrigin?: string;
  /** STAGE90: computed box-shadow ('none' when unset). */
  boxShadow?: string;
  /** STAGE90: computed text-shadow ('none' when unset). */
  textShadow?: string;
  /** STAGE90: computed object-fit on media tags ('fill' when default). */
  objectFit?: string;
  /** STAGE90: computed object-position on media tags ('50% 50%' when default). */
  objectPosition?: string;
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
  /**
   * STAGE112B: disembunyikan GAYA pada sampel ini (`visibility: hidden` atau
   * `display: none`). `isVisible` juga false untuk elemen di luar viewport —
   * bit ini memisahkan "tersembunyi gaya" (konten hover-only, varian tersembunyi)
   * dari "belum masuk viewport"; extractor meringkasnya jadi `CompactElement.hid`.
   */
  styleHidden?: boolean;
  /** Computed `clip-path` (null bila 'none'): kanal reveal (F5/Pilar 3). */
  clipPath?: string | null;
  /** Warna teks terukur pada sampel scroll ini (untuk deteksi inversi warna lintas seksi). */
  color?: string;
  /** Warna latar terukur pada sampel scroll ini. */
  bgColor?: string;
  /** Nilai computed z-index numerik pada sampel scroll ini. */
  zIndex?: number | null;
  /** Nilai computed position pada sampel scroll ini. */
  position?: string;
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
  /**
   * Local progress 0–1 through a verified stick phase (`element.pin`).
   * Omitted outside a phase. Not an anchoring claim: `p` / `pv` / `pvc` are
   * unchanged. Not a dense-fingerprint channel.
   */
  pp?: number;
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
  va?: string;
  fk?: string;
  /** Glyph alternat terukur (sparse; absen = normal) — cv11/ss03 Inter dsb. */
  ffs?: string;
  /** Margin non-zero terukur (sparse) — ikon inline ml-1 dsb. */
  mt?: string;
  mb?: string;
  ml?: string;
  mr?: string;
  /** Padding non-zero terukur (sparse) — chip kode px-2 dsb. */
  pt?: string;
  pb?: string;
  pl?: string;
  pr?: string;
  lh?: number | 'normal';
  bgs?: string;
  bgp?: string;
  bgr?: string;
  brw?: number;
  brc?: string;
  brds?: 'dashed' | 'dotted';
  bbw?: number;
  bbc?: string;
  bbds?: 'dashed' | 'dotted';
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
  /** border-left width px (omitted when 0); aksen garis editorial. */
  blw?: number;
  /** border-left style when not solid (dashed/dotted). Omitted for solid. */
  blds?: 'dashed' | 'dotted';
  /** border-left color hex (omitted when transparent). */
  blc?: string;
  /** border-top width px (omitted when 0); hairline pemisah seksi. */
  btw?: number;
  /** border-top style when not solid. */
  btds?: 'dashed' | 'dotted';
  /** border-top color hex (omitted when transparent). */
  btc?: string;
  /** background-image gradient ternormalisasi (omitted when none/url()). */
  bgi?: string;
  /** overflow: hidden|clip (omitted when visible/auto/scroll). */
  ov?: 'hidden' | 'clip';
  /** border-radius mentah (bisa persen/slash), omitted when 0. */
  brs?: string;
  /** font-variation-settings mentah (omitted when normal). */
  fvs?: string;
  /** word-spacing px (omitted when 0/normal). */
  wsp?: number;
  /** white-space (omitted when normal). */
  wspace?: string;
  /** overflow-wrap (omitted when normal). */
  ow?: string;
  /** hyphens (omitted when manual/none). */
  hy?: string;
  /** text-wrap (omitted when wrap). */
  tw?: string;
  /** -webkit-text-stroke-width px (omitted when 0) — teks outline. */
  tsw?: number;
  /** -webkit-text-stroke-color hex (omitted when transparent). */
  tsc?: string;
  /** -webkit-text-fill-color 'transparent' (omitted otherwise) — fill kosong. */
  tfc?: 'transparent';
  /** object-fit kanonik pemutar media (omitted when default 'fill'). */
  of?: 'cover' | 'contain' | 'none' | 'scale-down';
  /** STAGE90: object-position pada media (omitted when default '50% 50%'). */
  op?: string;
  /** STAGE90: computed box-shadow (omitted when 'none'). */
  bsh?: string;
  /** STAGE90: computed text-shadow (omitted when 'none'). */
  tsh?: string;
  /**
   * Kontrak pengukuran A (docs/MEASUREMENT_CONTRACT.md): computed `position`
   * non-static pertama yang teramati sensor ('static' difilter sebagai noise
   * oleh sensor v3). Perubahan nilai per-frame ada di state.ps.
   */
  pos?: CssPosition;
  /** Computed numeric z-index (omitted when 'auto'). */
  zi?: number;
  /** Computed CSS filter (omitted when 'none'). */
  flt?: string;
  /** Computed CSS backdrop-filter (omitted when 'none') — glassmorphism. */
  bflt?: string;
  /** Computed CSS mix-blend-mode (omitted when 'normal'). */
  mbm?: string;
  /** Computed CSS pointer-events ('none' when non-interactive overlay). */
  pe?: 'none' | 'auto';
  /** Computed CSS perspective (omitted when 'none'). */
  persp?: string;
  /** Computed CSS transform-style ('preserve-3d' when 3D scene container). */
  tstyle?: 'preserve-3d';
}

/** Same-frame, pre-transform border box and its painted local offset.
 * Individual CSS translate/rotate/scale are composed into this matrix.
 * Only affine leaf surfaces are captured; a bounding box is never a size. */
export interface PaintFrame {
  size: [number, number];
  offset: [number, number];
  transform: string;
  origin: string;
}

export type InlineSegment = { text: string } | { childId: string } | { br: true };

export interface CompactElement {
  paint?: PaintFrame;
  inline?: InlineSegment[];
  id: string;
  tag: string;
  role: SemanticRole;
  text?: string;
  rect: [number, number, number, number];
  /** Rect teks langsung per text-node (elemen campuran teks+anak inline). */
  runs?: Array<{ x: number; y: number; w: number; h: number; t: string }>;
  /** Snapshot lokal (canvas/poster): path relatif `assets/media/….png`. */
  shot?: string;
  /**
   * STAGE114 (B4): bila raster `shot` dipotong viewport (kanvas lebih tinggi/lebar dari
   * viewport), offset & dimensi potongan relatif terhadap kotak elemen penuh — kandidat
   * me-render pada koordinat/ukuran potongan, tidak diregangkan.
   */
  shotCrop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number };
  /** STAGE97: 1 = kontainer ini diikat sebagai raster `shot` (dense showcase). */
  denseRaster?: number;
  /**
   * STAGE112B: 1 = tersembunyi GAYA (`visibility: hidden` / `display: none`)
   * pada SEMUA sampel scroll yang mengamatinya (≥ 2 sampel). Referensi tidak
   * pernah menampilkan elemen ini saat diam — kandidat merendernya
   * `visibility: hidden` (node tetap ada demi kontrak layout).
   */
  hid?: 1;
  /**
   * STAGE112B: 1 = `text` adalah agregat reveal sub-pohon (lihat
   * BrowserPrunedElement.textAgg). Host tanpa penggal teks langsung (`runs`)
   * yang turunannya sudah membawa teks TIDAK mencetak salinan sendiri.
   */
  agg?: 1;
  /** STAGE112B: ikon ber-mask CSS (lihat BrowserPrunedElement.mask). */
  mask?: { image: string; size?: string; position?: string; repeat?: string };
  /** Multi-phase scroll snapshots untuk `<canvas>` dinamis (WebGL/2D). */
  canvasFrames?: Array<{ progress: number; path: string; meanLuminance?: number; crop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number } }>;
  /** Snapshot kontainer counter/odometer (rect dokumen + file). */
  shots?: Array<{ x: number; y: number; w: number; h: number; path: string }>;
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
  /** Anchor tujuan ter-resolve (hanya <a>). */
  link?: string;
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
  /** STAGE90: non-zero initial [scrollLeft, scrollTop] on an internal scrollport element. */
  scrollOffset?: [number, number];
  /** Kontrak A §10/§12 — semantik temporal bukti anchoring (frame jangkar). */
  pvc?: Array<[number, number, number, number]>;
  pfc?: Array<[number, number]>;
  /** Kontrak §13 — span observasi PENUH (semua interval terukur, dengan
   *  rentang jangkar); menutup dead-zone predikat pvc/pfc. */
  pvo?: Array<[number, number, number, number]>;
  /**
   * Verified stick phases long enough to be a pin (≥80px). Tuple
   * [y0, y1, s0, s1]: scroll px (actualY, same axis as pvc) and maxScroll
   * fraction. Audit channel. Does not replace pvc. The builder may use it
   * only to extend a GSAP pin that would already be emitted.
   */
  pin?: Array<[number, number, number, number]>;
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
  /** STAGE88: sensor merekam containing-block efektif (`cb`) untuk simpul non-static (absen = viewport/ICB). */
  containingBlock?: 'explicit';
  /** STAGE88: sensor merekam scrollport terdekat (`sc`) untuk simpul non-static. */
  scrollport?: 'explicit';
  dataNodes?: DataNodeAudit;
  hpass?: HPassRecord;
}

/**
 * Siapa yang menggerakkan narasi scroll, dan BAGAIMANA itu dibuktikan.
 * `wheel-verified` = offset yang maju di bawah input wheel tepercaya (yang
 * dialami pengguna). `static-fallback` = tebakan geometri; frame hasilnya
 * belum terbukti dapat dicapai pengguna dan harus dilaporkan UNVERIFIED.
 */
export interface ScrollDriverEvidence {
  driver: ScrollDriverKind;
  /** STAGE107: bila driver 'transform' — elemen yang di-translate oleh wheel-listener
   *  pada halaman 100vh (window tidak scroll; maxScroll=0). */
  transform?: { selector: string; axis: 'x' | 'y'; start: number; end: number };
  /**
   * STAGE112B: bila driver 'x-window' | 'x-container' — halaman tanpa rentang gulir
   * vertikal (maxScrollY = 0) yang digulir sepanjang sumbu X. `range` = rentang
   * horizontal terukur SAAT DIAM (scrollWidth − clientWidth pemilik, px; kontainer
   * yang menerjemahkan isinya bisa menyusut setelah bergerak), `movedPx` =
   * pergeseran horizontal isi yang dibuktikan oleh wheel tepercaya. Stop
   * `0.00..1.00` direkam sepanjang offset virtual 0 → range.
   */
  horizontal?: { axis: 'x'; range: number; movedPx: number };
  /** Deskriptor kontainer (null untuk window). */
  selector: string | null;
  method: 'wheel-verified' | 'static-fallback';
  /** ms sampai offset pertama kali bertahan (intro scroll-lock ditunggu). */
  readyAfterMs: number;
  /** Jumlah percobaan wheel yang tidak menghasilkan offset bertahan. */
  lockedAttempts: number;
  wheelMovedPx: { window: number; container: number };
  windowMax: number;
  /** ms sejak navigasi sampai scroll terbukti tidak terkunci (untuk arm frame). */
  readySinceNavigationMs?: number;
  note?: string;
}

/**
 * Bukti satu frame referensi. `settled-arm` = load bersih, satu lompatan dari
 * atas ke stop, ditunggu sampai frame berturut stabil terhadap lantai ambient
 * terukur → fungsi dari (url, progress) saja. `sweep` = diambil di tengah
 * dense-scan pada halaman yang sudah menerima stimulus lain (pre-sweep,
 * kalibrasi): kanvas/animasi bisa masih tertinggal — bukan state diam.
 */
export interface ReferenceFrameEvidence {
  progress: number;
  source: 'settled-arm' | 'sweep';
  /** Offset scroll aktual saat frame diambil. */
  offsetY: number;
  /** true bila ≥3 pasang frame berturut (jeda 1 dtk) mencapai ambang stabil. */
  stable: boolean;
  /** R-D: kelas settle terukur — stable / ambient (loop amplitudo rendah) /
   *  unstable. Ambient = vacuous jujur, bukan unverified ambigu. */
  settleClass?: 'stable' | 'ambient' | 'unstable' | 'worker-canvas';
  /** R-D: level minimum 8 sampel terakhir saat berkelas ambient. */
  ambientLevel?: number;
  /** R-D: amplitudo (max−min) 8 sampel terakhir saat berkelas ambient. */
  ambientAmplitude?: number;
  /**
   * STAGE114A: deret skor kemiripan antar frame berurutan (1 dtk) pada stop ini,
   * apa pun hasilnya — audit untuk mendiagnosis stop yang streak-nya patah
   * (mis. gerak sesekali dari worker/WebGL) tanpa harus re-probe.
   */
  stabilitySeries?: number[];
  /** R-D sticky-offset: target gulir tak tercapai karena dokumen menyusut;
   *  stabilitas diadili di posisi aktual (ujung dokumen). */
  offsetAdjusted?: { target: number; actual: number };
  /**
   * STAGE126: dokumen RUN TUH setelah kedatangan (halaman error SPA — terukur
   * switchblade @0.75: scrollRange 13400 → 0, frame tetap "stabil"). Frame
   * begini bukan referensi: `stable=false`, stop visual = vacuous.
   * `expected` = rentang yang diharapkan (null bila tak ada ekspektasi rentang).
   */
  documentCollapsed?: { expected: number | null; actual: number; reason?: 'scroll-range' | 'title' };
  waitedMs: number;
  /** Skor kemiripan pasangan frame terakhir (1 = identik). */
  lastStability: number;
  /** Ambang yang dipakai (diturunkan dari lantai ambient di s=0). */
  threshold: number;
  note?: string;
}

/** Kotak satu elemen pada keadaan settle. */
export interface SettledElementBox {
  /**
   * Kotak layout tanpa transform (offsetLeft/Top/Width/Height; relatif
   * offsetParent — diagnostik, bukan kontrak koordinat).
   */
  layout: [number, number, number, number];
  /** Kotak ter-render (getBoundingClientRect, viewport px pada scrollY tsb). */
  rendered: [number, number, number, number];
  /**
   * clip-path terkomputasi pada keadaan settle (ada bila ≠ none). Track klip
   * hasil sampel dense mencatat jalur lag reveal; nilai settle inilah yang
   * dilihat pengguna (two26: mask kartu nyangkut inset 21% di stop 0.5).
   */
  clip?: string;
}

/** Satu stop lengan geometri settle. */
export interface SettledGeometrySample {
  progress: number;
  /** Offset scroll aktual saat kotak dibaca. */
  scrollY: number;
  /** Kunci = id elemen ter-jembatan (elem_N). */
  boxes: Record<string, SettledElementBox>;
}

export interface ScrollSettleSummary {
  samples: number;
  /** Sampel yang state-nya diam (dua bacaan berturut dalam toleransi 0.5px). */
  converged: number;
  /** Sisa gerak terbesar (px per poll) pada sampel yang TIDAK konvergen. */
  maxResidualPx: number;
  maxWaitMs: number;
  /** Slot tanda-tangan yang dikecualikan sebagai animasi waktu. */
  maskedSlots: number;
  unconvergedProgress: number[];
  /** Sampel yang offset aktualnya meleset >4px dari target. */
  offTarget?: number;
  /**
   * STAGE113: alasan tiap sampel tidak konvergen. `moving` = gerak TAK BERURAI
   * (loop jam dinding — kandidat masker); `settling` = gerak yang MEROSOT
   * (lerp/entrance: isi masih mengejar offset — guard settle sejati);
   * `signature-length` = panjang tanda tangan berubah (bridge hilang / daftar
   * elemen berubah); `poll-starved` = tutup keras habis sebelum dua poll stabil
   * meski residual ≤ toleransi.
   */
  unconvergedReasons?: Record<'moving' | 'settling' | 'signature-length' | 'poll-starved', number>;
  /** STAGE113: jumlah poll settle terkecil/terbesar antar sampel (bukti, bukan waktu). */
  pollsMin?: number;
  pollsMax?: number;
}

/** Keadaan dokumen yang sehat — acuan integritas (STAGE127). */
export interface PageIntegrityBaseline {
  /** URL dokumen tanpa hash — aturan runtuh hanya berlaku pada dokumen yang sama. */
  href: string;
  title: string;
  nodeCount: number;
  /** Rentang gulir window saat baseline dibaca (px). */
  scrollRange: number;
}

/** Keadaan dokumen saat ini — satu bacaan tanpa efek samping (STAGE127). */
export interface PageIntegritySnapshot extends PageIntegrityBaseline {
  /** Teks singkat yang terlihat di tubuh dokumen (korelasi halaman error). */
  bodyTextHead: string;
  /** Penanda error page terverifikasi yang ada di DOM. */
  errorMarkers: string[];
  /** Error eksekusi tak tertangkap yang terekam perekam in-page (maks 12). */
  pageErrors: string[];
  unhandledRejections: number;
}

export interface PageIntegrityReport {
  baseline: PageIntegrityBaseline;
  checkpoints: Array<{ phase: string; collapsed: boolean; nodeCount: number; scrollRange: number; title: string }>;
  /** Error tak tertangkap seluruh capture — diagnostik; halaman tetap utuh. */
  pageErrors: string[];
  unhandledRejections: number;
  collapsed: boolean;
  collapseReason?: string;
}

export interface TraceMetadata {
  url: string;
  slug: string;
  title: string;
  viewport: [number, number];
  totalScrollHeight: number;
  /**
   * Konvensi progres `s` pada states: 'maxScroll' = fraksi rentang scroll
   * (= progress runtime, tanpa koreksi) — probe saat ini; 'document' =
   * fraksi totalScrollHeight (trace lama, builder mengalikan scrollScale).
   */
  scrollProgressMode?: 'maxScroll' | 'document';
  /** Bukti pemilik scroll vertikal (kalibrasi wheel) — lihat ScrollDriverEvidence. */
  scrollDriver?: ScrollDriverEvidence;
  /** Ringkasan konvergensi settle per sampel scroll. */
  scrollSettle?: ScrollSettleSummary;
  /** Asal + kestabilan tiap screenshot referensi. */
  referenceFrames?: ReferenceFrameEvidence[];
  /** STAGE126: paritas lengan s=0 (rect prune halaman utama vs lengan referensi) — bukti dua lengan mengukur dunia yang sama. */
  armParity?: import('./arm-parity.js').ArmParityReport;
  /**
   * STAGE127: integritas halaman utama — keadaan sehat saat load (baseline),
   * hasil tiap titik pemeriksaan, dan error tak tertangkap yang tercatat.
   * `collapsed=true` tidak pernah ditulis probe (runtuh → gagal sebelum trace),
   * tetapi kontrak P8 menolaknya bila ada produsen lain yang menulisnya.
   */
  pageIntegrity?: PageIntegrityReport;
  /**
   * Lengan geometri SETTLE: kotak tiap elemen ter-jembatan diukur pada
   * keadaan diam tiap stop (waypoint + tunggu settle, rezim sama dengan
   * frame referensi). Sampel dense mencatat posisi mid-flight untuk halaman
   * ber-animasi waktu/lerp (scrub 0.8, marquee) — kotak settle inilah yang
   * dilihat pengguna saat berhenti, dan yang dipakai scorer.
   */
  settledGeometry?: SettledGeometrySample[];
  /**
   * Time-sampling arm (Fase 4.7): konfigurasi + hasil burst wall-clock pada
   * load terisolasi (5 posisi × [baseline, klik, transisi]).
   */
  timeSampling?: {
    windowMs: number;
    samples: number;
    runs?: number;
    /** Load-run replications actually executed (may be < runs after early-exit). */
    completedLoadRuns?: number;
    positions: number[];
    interactions: Array<{ progress: number; label: string | null; atMs: number }>;
    installedBeforeNavigation?: boolean;
    /**
     * Best-of-N early-exit: stop further load replications when consecutive
     * settled-ramp signatures agree within epsilon (audit trail; windows never joined).
     */
    earlyExit?: {
      requestedRuns: number;
      completedLoadRuns: number;
      stoppedEarly: boolean;
      epsilon: { opacity: number; translatePx: number };
      maxDelta: number | null;
      comparedKeys: number;
      reason: string;
    };
  };
  scrollSteps: number[];
  denseScanCount: number;
  /**
   * STAGE114A: bukti render WebGL via Web Worker + OffscreenCanvas — dideteksi
   * lewat init-script (transferControlToOffscreen + Worker yang diluncurkan).
   * Bila ada, lengan referensi menandai stop sebagai `worker-canvas` bila kanvas
   * tidak pernah stabil (determinisme worker tidak tercapai secara generik).
   */
  workerCanvas?: { workers: number; offscreenTransfers: number; canvases: number };
  /**
   * Dense scan planning audit: adaptive coarse→fine vs legacy even spacing.
   * Quiet segments = consecutive coarse fingerprints identical (no fine fill).
   */
  denseAdaptive?: {
    mode: 'adaptive' | 'linear';
    fineStepPx: number;
    coarseStepPx: number;
    coarseSamples: number;
    refineSegments: number;
    fineSamplesAdded: number;
    quietSegments: number;
    totalSamples: number;
    effectiveBudget?: number;
    prioritizedSegments?: number;
    sampleMs?: { min: number; p50: number; p95: number; max: number };
  };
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
  /**
   * STAGE112B: warna KANVAS dokumen terukur (hex; aturan propagasi CSS — latar
   * `html`, bila transparan maka latar `body`). Absen = tidak direkam/tidak
   * opak → builder memakai "ground" tema (perilaku lama). Akar kandidat wajib
   * memakai warna ini: gutter scrollbar klasik (layout 1425 vs viewport 1440)
   * menampakkan akar, dan "ground" tema bisalah warna seksi dominan
   * (polpharmabiologics: `#005453` padahal kanvas putih).
   */
  canvasBackground?: string;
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
  /**
   * Kanal layout expand (scroll-jack): kotak semua elemen jembatan per stop
   * referensi — dok = scrollY + vy. Situs scroll-jacked memuai kontennya
   * saat scroll; layout stop terdalam = layout expand yang benar.
   */
  expandedLayout?: Array<{
    progress: number;
    scrollY: number;
    boxes: Record<string, { x: number; y: number; w: number; h: number; opacity?: string; display?: string }>;
    /** STAGE126: kotak elemen halaman utama (kunci = id prune utama) di lengan pada stop ini — paritas lengan (di s=0). */
    parityBoxes?: Record<string, { x: number; y: number; w: number; h: number }>;
    /** STAGE128G: ringkasan sinkronisasi lazy-mount pasca-screenshot di s=0 (bila tinggi lengan muatan segar tertinggal >40px). */
    lazyHeightParity?: import('./arm-parity.js').LazyHeightParityInfo;
  }>;
  /**
   * Kontrak videoFreeze: semua video dibekukan (pause + seek 0.5 dtk) sebelum
   * tiap screenshot stop referensi dan sebelum tangkapan poster — frame
   * referensi dan poster kandidat menampilkan bingkai waktu yang sama.
   * Konsumen (builder) wajib merender poster beku, bukan video hidup.
   */
  videoFreeze?: { seekSec: number; synchronized?: boolean };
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
  interactions?: InteractionRecording[];
  /**
   * Bukti bahwa kanal interaksi SUDAH DIUKUR: jumlah graf/edge hasil
   * discovery dan daftar kandidat yang dilewati (mis. klik yang menavigasi
   * antar halaman — di luar lingkup state-machine in-page). Hasil nihil
   * adalah pengukuran, bukan ketidakhadiran pengukuran.
   */
  interactionDiscovery?: { graphs: number; edges: number; skipped: string[] };
  timeObservations?: TimeObservation[];
  /**
   * STAGE129: bukti bahwa kanal deep WebGL (`--deep-webgl`) SUDAH diukur. Ringkasan
   * level atas — sengaja BUKAN di `metadata` (yang diserialisasi ke prompt LLM).
   * Detail lengkap: `webgl-deep.json` + `WEBGL-DEEP.md`.
   */
  webglDeep?: { paradigm: string; contexts: number; programs: number; maxDrawCount: number; report: string };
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
  /**
   * Batas panjang teks per simpul yang dipertahankan pruner. Default riset 120
   * (budget token SSL-Graph). Nilai <= 0 berarti tanpa pemotongan (teks penuh),
   * dipakai untuk rekonstruksi fidelity penuh di mana copy tidak boleh ter-clip.
   */
  maxTextLength: number;
  denseScan: boolean;
  denseStepPx: number;
  /**
   * Coarse→fine dense scan (default true). Sparse sweep first; refine only
   * where consecutive state fingerprints differ. Use false for legacy even spacing.
   */
  denseAdaptive?: boolean;
  /**
   * Time-sampling arm (Fase 4.7 candidate): durasi burst sampling wall-clock
   * SETELAH settle di s=0, untuk menangkap tween berbasis waktu (entrance
   * GSAP/IntersectionObserver, loader, carousel autoplay) yang tidak terukur
   * oleh sumbu scroll. 0 = nonaktif (default, perilaku lama).
   */
  timeWindowMs: number;
  /** Replikasi jendela load untuk merger best-of-N (default 1). */
  timeRuns?: number;
  interactionPlans?: InteractionPlan[];
  /** Discovery otomatis kontrol/graf interaksi (pre-pass + record pass). */
  interactionDiscovery?: boolean;
  denseSettleMs: number;
  minDenseSamples: number;
  /** STAGE128F: ≤ 0 berarti auto-skala (200..360 sesuai maxScroll/vh); > 0 = batas eksplisit. */
  maxDenseSamples: number;
  maxKeyframes: number;
  captureScreenshots: boolean;
  headless: boolean;
  channel: string | null;
  /** Backend ANGLE WebGL opt-in (mis. 'gl-egl', 'vulkan'; fallback env STDIR_GPU_ANGLE). Default null = perilaku bawaan. */
  gpuAngle?: string | null;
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
  /** Tulis trajektori dense ke `dense.json` (konsumen di luar proses probe). */
  exportDense?: boolean;
  /**
   * STAGE129: kanal tangkapan "deep WebGL" opsional — halaman sendiri di konteks
   * yang sama + hook level-halaman; halaman utama dan lengan lain tidak disentuh.
   * Default false = tidak ada satu baris pun kanal ini yang berjalan.
   */
  deepWebgl?: boolean;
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
  /** STAGE117: hasil validasi kontrak hulu (Probe → DSL) atas trace yang dihasilkan. */
  contract?: ProbeContractResult;
}

export interface PruneOptions {
  maxElements: number;
  minWidth: number;
  minHeight: number;
  maxTextLength: number;
  viewport: { width: number; height: number };
  preserveSelectors?: string[];
  /**
   * STAGE108: driver transform-scroll (halaman 100vh yang di-scroll lewat translate elemen).
   * Isi elemen penggerak yang akan terlihat sepanjang rentang jelajah (`delta` = perubahan
   * translate start→end, bertanda) harus ikut ditangkap: amplop sumbu diperluas sejauh
   * jelajah dan klip panggung (overflow hidden/clip) diabaikan untuk isi penggerak.
   * Absen = perilaku lama identik.
   */
  transformEnvelope?: { selector: string; axis: 'x' | 'y'; delta: number };
}

export interface BrowserPrunedElement {
  /**
   * STAGE112B: `text` adalah agregat `data-stdir-reveal-text` (textContent
   * sub-pohon yang baru tampil saat pre-sweep), BUKAN teks milik elemen.
   */
  textAgg?: true;
  /**
   * STAGE112B: ikon ber-mask CSS (`mask-image: url(data:…)` + warna latar):
   * bentuk = alfa mask, warna = `styles.bg`. Hanya mask data-URI (mandiri
   * offline); mask URL eksternal tidak direkam.
   */
  mask?: { image: string; size?: string; position?: string; repeat?: string };
  paint?: PaintFrame;
  inline?: InlineSegment[];
  id: string;
  tagName: string;
  semanticRole: SemanticRole;
  text: string;
  rect: Rect;
  styles: ComputedStyles;
  parentRef: string | null;
  domDepth: number;
  /** STAGE88: id containing-block efektif (atau `pruned:<tag>` bila leluhur terprune); absen = viewport/ICB. */
  cb?: string;
  /** STAGE88: id scrollport terdekat (atau `pruned:<tag>` bila leluhur terprune). */
  sc?: string;
  /** STAGE90: non-zero initial [scrollLeft, scrollTop] when element itself is a scrollport. */
  scrollOffset?: [number, number];
  /** Rect teks langsung (per text-node) untuk elemen campuran teks+anak inline. */
  runs?: Array<{ x: number; y: number; w: number; h: number; t: string }>;
  /** URL media ter-resolve (img.currentSrc / video.currentSrc) — dipakai AST. */
  src?: string;
  /** Poster video ter-resolve. */
  poster?: string;
  /** Anchor tujuan ter-resolve (hanya <a>; `javascript:` dibuang). */
  link?: string;
  /** Snapshot lokal elemen dinamis (canvas / poster video): path relatif `assets/media/….png`. */
  shot?: string;
  /**
   * STAGE114 (B4): bila raster `shot`/`canvasFrames` dipotong viewport (kanvas lebih
   * tinggi/lebar dari viewport), offset & dimensi potongan relatif terhadap kotak elemen
   * penuh — kandidat me-render raster pada koordinat/ukuran potongan, tidak diregangkan.
   */
  shotCrop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number };
  /** Multi-phase scroll snapshots untuk `<canvas>` dinamis. */
  canvasFrames?: Array<{ progress: number; path: string; meanLuminance?: number; crop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number } }>;
  /** Snapshot kontainer counter/odometer (animasi waktu): rect dokumen + file. */
  shots?: Array<{ x: number; y: number; w: number; h: number; path: string }>;
  /** Markup <svg> inline (ikon/wordmark) dengan currentColor dibekukan. */
  svg?: string;
  /**
   * Markup svg melampaui batas 8KB → direkam sebagai SNAPSHOT raster
   * (`shot`/`canvasFrames`), bukan markup — chart d3 besar tidak muat
   * sebagai string dan markup terpotong = XML rusak (pudding elem_148).
   */
  svgRaster?: boolean;
  /**
   * STAGE112A: markup <svg> memuat varian grafis yang DISEMBUNYIKAN CSS
   * (tema gelap/terang — `.is-frost` vs `.is-plain`). Markup statis hanya
   * bisa membawa SATU keadaan, sehingga extractor merekamnya per stop
   * (kanal `shot`/`canvasFrames`, jalur yang sama dengan svgRaster); bila
   * frame-nya tidak berubah melewati gate multi-fase → markup tetap dipakai.
   */
  svgThemed?: boolean;
  /**
   * STAGE97: kontainer showcase padat yang kehilangan mayoritas leaf teksnya
   * karena pemangkasan `maxElements` (budget-evicted) → direkam sebagai SATU
   * snapshot raster statis terukur via kanal `shot` (bukan multi-phase).
   * Kriteria pemasangan ada di kontrak beku docs/STAGE97_DENSE_SHOWCASE_RASTER.md.
   */
  denseRaster?: boolean;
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
  prepareScroll(): { driver: ScrollDriverKind; selector: string | null; verified: boolean };
  /** Pemilik scroll hasil kalibrasi wheel (el=null → window). STAGE107: bisa juga
   *  elemen transform-scroll dengan metadata rentangnya. STAGE112B: bendera
   *  `horizontal` menandai pemilik sumbu-X (el = kontainer penuh/utama; null → window). */
  scrollDriver?: { el: HTMLElement | null; transform?: { axis: 'x' | 'y'; start: number; end: number }; horizontal?: boolean };
  /** STAGE107: elemen transform-scroll aktif setelah prepareScroll (driver 'transform'). */
  transformDriver?: { el: HTMLElement; axis: 'x' | 'y'; start: number; end: number } | null;
  /** STAGE112B: pemilik gulir horizontal aktif setelah prepareScroll (el=null → window). */
  xDriver?: { el: HTMLElement | null } | null;
  /** Tanda-tangan posisi+opasitas simpul terlacak untuk uji konvergensi. */
  settleSignature(): number[];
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
