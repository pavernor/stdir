import type { InteractionRecording } from '../probe/behavior-types.js';
import type { SceneIR } from '../scene/types.js';

export type STDIRElementRole = 'section' | 'grid' | 'hero' | 'card' | 'text' | 'media' | 'button';
export type STDIRNodeKind = 'container' | 'leaf';

export interface STDIRTheme {
  colors: {
    ground: string;
    ink: string;
    accent: string;
    /**
     * STAGE112B: warna kanvas dokumen TERUKUR (html → body, aturan propagasi
     * CSS) — warna akar kandidat. Absen (trace lama / kanvas tidak opak) →
     * akar memakai `ground` (perilaku lama).
     */
    canvas?: string;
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
  /**
   * Kompensasi terukur untuk host glyph inline: jarak origin host → huruf
   * pertama (bukti baris inline, lihat inlineGlyphProof). Bukan gaya situs —
   * mengembalikan offset glyph yang dulu dipegang anak absolut.
   */
  paddingLeft?: string;
  paddingTop?: string;
  /** Kontainer scroll horizontal native (h-pass sensor) — shelf terlepas
   *  dari scroll vertikal; pengguna menscrollnya secara horizontal (F6). */
  overflowX?: 'auto' | 'hidden';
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
  /** Margin terukur (sparse, non-zero) — bukan kompensasi builder (offsetX/Y). */
  marginTop?: string;
  marginBottom?: string;
  marginLeft?: string;
  marginRight?: string;
  /** Padding terukur (sparse, non-zero) — border-box: inset konten, kotak luar tetap terukur. */
  paddingTop?: string;
  paddingBottom?: string;
  paddingLeft?: string;
  paddingRight?: string;
}

export interface STDIRTypography {
  fontKerning?: string;
  /** Glyph alternat terukur — direkam apa adanya dari computed style. */
  fontFeatureSettings?: string;
  fontRole?: 'display' | 'body' | 'mono';
  /** Effective first family from the measured computed style. */
  fontFamily?: string;
  fluidClamp?: string;
  fontWeight?: number;
  lineHeight?: number | 'normal';
  /** Letter-spacing in em (captured px / font-size), emitted as `tracking-[...]`. */
  letterSpacing?: number;
  /** Text-transform captured from the reference computed style. */
  textTransform?: 'uppercase' | 'lowercase' | 'capitalize';
  textAlign?: string;
  /** font-variation-settings mentah (variable fonts: opsz/SOFT/WONK memengaruhi lebar glyph). */
  fontVariationSettings?: string;
  /** word-spacing px terukur. */
  wordSpacing?: number;
  /** white-space non-normal (nowrap/pre/…). */
  whiteSpace?: string;
  /** overflow-wrap non-normal. */
  overflowWrap?: string;
  /** hyphens non-default. */
  hyphens?: string;
  /** text-wrap non-default (balance/pretty/…). */
  textWrap?: string;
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
  /**
   * Markup <svg> mentah untuk dirender INLINE (bukan <img src="data:...">).
   * Wajib untuk svg ber-subresource (<image href="...">): SVG-in-img
   * terisolasi — subresource same-origin pun tidak pernah dimuat
   * (mask kartu two26: 6 hover jpeg tak ter-load → decode gagal).
   */
  svgInline?: string;
  transformOrigin?: string;
  verticalAlign?: string;
  backgroundSize?: string;
  backgroundPosition?: string;
  backgroundRepeat?: string;
  borderRightWidth?: string;
  borderRightColor?: string;
  borderBottomWidth?: string;
  borderBottomColor?: string;
  color?: string;
  /** Do not lower inherited CSS color as a painted text-color utility. */
  suppressColor?: boolean;
  /** Kontrak videoFreeze: node merender poster beku (frame @0.5 dtk) sebagai <img> — video hidup tidak direkonstruksi. */
  frozenPoster?: boolean;
  background?: string;
  clipPath?: string;
  /** Aksen garis kiri terukur (rule editorial), mis. '2px' + '#b4451f'. */
  borderLeftWidth?: string;
  borderLeftColor?: string;
  borderLeftStyle?: 'dashed' | 'dotted';
  /** Hairline pemisah atas terukur, mis. '1px' + rgba(...). */
  borderTopWidth?: string;
  borderTopColor?: string;
  borderTopStyle?: 'dashed' | 'dotted';
  borderRightStyle?: 'dashed' | 'dotted';
  borderBottomStyle?: 'dashed' | 'dotted';
  /** Gradient dekoratif terukur (background-image), mis. radial-gradient(...). */
  backgroundImage?: string;
  /** Konten dclip terukur (overflow hidden), mis. figure yang memotong anak. */
  overflowHidden?: boolean;
  /**
   * `overflow: clip` terukur. BUKAN sama dengan hidden: clip tidak menciptakan
   * scroll container, jadi sticky di dalamnya tetap menempel ke viewport.
   * Meratakan keduanya ke boolean (pudding elem_4) memaksa sticky stage
   * di-clamp ke tepi leluhur — seluruh konten bergeser +128px.
   */
  overflowClip?: boolean;
  /** border-radius mentah terukur (persen/slash), mis. '46% 46% 40% 40% / 38% 38% 60% 60%'. */
  borderRadius?: string;
  /** Transform awal (pra-scroll) dari state-0 trace — F4 progress 0. */
  transform?: string;
  /** Opacity awal pra-trigger (kanal scrub-nya dibuang saat ditangani trigger). */
  opacity?: number;
  /** Teks outline terukur: '<lebar>px <warna>' (mis. '0.3px #15140f'). */
  textStroke?: string;
  /** Fill teks 'transparent' (outline-only; -webkit-text-fill-color). */
  textFill?: 'transparent';
  /** Kotak media terukur sebagai rasio ('481 / 414') — mencegah tinggi img
   *  melar mengikuti rasio intrinsik berkas (COMPOUND_MEDIA_COLLISION). */
  aspectRatio?: string;
  src?: string;
  /**
   * STAGE114 (B4): bila raster `src` (snapshot canvas) dipotong viewport, offset potongan
   * relatif kotak elemen penuh — kandidat me-render pada koordinat/ukuran potongan,
   * tidak meregangkan raster ke seluruh kotak.
   */
  shotCrop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number };
  mediaType?: string;
  poster?: string;
  /** Anchor tujuan terukur — rekonstruksi tetap menautkan ke halaman asli. */
  link?: string;
  /** Anak teks-inline (mis. <img> bendera di tengah kalimat): dirender inline
   *  oleh induk via `contentSegments`, bukan simpul absolut terpisah. */
  inlineEmbed?: boolean;
  /** object-fit kanonik pemutar media (kontrak Atomic Compound Media). */
  objectFit?: 'cover' | 'contain' | 'none' | 'scale-down';
  /** STAGE90: object-position terukur pada media (mis. '50% 18%'). */
  objectPosition?: string;
  /** STAGE90: CSS box-shadow terukur (elevasi kartu/navbar). */
  boxShadow?: string;
  /** STAGE90: CSS text-shadow terukur. */
  textShadow?: string;
  /** Host media kanonik: satu kotak media = satu simpul (Tahap 3). */
  mediaHost?: boolean;
  /** Lifecycle paint host (Tahap 4). */
  mediaLifecycle?: STDIRMediaLifecycle;
  /** Bukti geometri per-fase per-slot; `ready` otoritatif untuk layout. */
  mediaPhases?: STDIRMediaPhases;
  /** Id referensi untuk layer paint (evaluator sudah menandainya internal). */
  mediaLayerIds?: { poster?: string; content?: string };
  /** R-B: sumber konten video TIDAK decodable offline (mis. HLS tanpa remux) —
   *  halaman menampilkan poster; evaluator mengeluarkannya dari denominator
   *  decode dan melaporkannya sebagai abstain eksplisit. */
  mediaDecode?: 'unsupported';
  /** Efek CSS filter terukur (blur, brightness, contrast, dll.). */
  filter?: string;
  /** Efek CSS backdrop-filter terukur (glassmorphism blur/saturate). */
  backdropFilter?: string;
  /** Mode komposit mix-blend-mode terukur (difference, exclusion, screen, dll.). */
  mixBlendMode?: string;
  /** pointer-events terukur ('none' pada layer kanvas/overlay pasif). */
  pointerEvents?: 'none' | 'auto';
  /**
   * STAGE112B: elemen tersembunyi GAYA pada semua sampel sweep
   * (`visibility:hidden` / `display:none` di sumber). Node tetap dirender
   * (kontrak layout evaluator) tetapi tidak digambar.
   */
  visibility?: 'hidden';
  /**
   * STAGE112B: ikon ber-mask CSS — `maskImage` = URL data-URI mentah (tanpa
   * pembungkus `url()`); bentuk = alfa mask, warna = `background` (dianimasikan
   * track backgroundColor seperti biasa).
   */
  maskImage?: string;
  maskSize?: string;
  maskPosition?: string;
  maskRepeat?: string;
  /** Perspektif 3D CSS terukur. */
  perspective?: string;
  /** transform-style 3D CSS terukur. */
  transformStyle?: 'preserve-3d';
  /** Multi-phase scroll snapshots untuk `<canvas>` dinamis (crossfade terhadap scroll). */
  /**
   * STAGE114 (B4): `crop` ada bila raster frame dipotong viewport (kanvas lebih
   * tinggi/lebar dari viewport): offset potongan relatif kotak elemen penuh. Kandidat
   * me-render frame pada koordinat/ukuran potongan (object-position), bukan meregangkan
   * raster ke seluruh kotak.
   */
  canvasFrames?: Array<{ progress: number; src: string; crop?: { x: number; y: number; width: number; height: number; elemWidth: number; elemHeight: number } }>;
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
  /** Segmen konten terukur (teks/`<br>`/gambar inline) — urutan persis seperti
   *  referensi; `<img>` di tengah kalimat mengalir inline, bukan absolut. */
  contentSegments?: Array<{ text?: string; imgId?: string; childId?: string; br?: boolean }>;
  /** STAGE103: `content` adalah Ekor setelah teks anak-berteks (anak = prefix dari
   *  `element.text`) → react-generator merender children DAHULU baru `content`,
   *  sehingga urutan teks DOM identik dengan teks hasil probe. Anak tetap absolut
   *  (geometri tidak berubah). */
  contentAfterChildren?: boolean;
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
  /**
   * Measured stick window in the same progress unit as track pivots.
   * Present only when a GSAP pin is already emitted and every pivot lies
   * inside the window. Absent ⇒ pin range is the pivot extent (legacy).
   */
  pinRange?: [number, number];
  /**
   * STAGE114 — cara GSAP menahan pin. Bawaan `fixed` menempatkan pin dengan
   * koordinat viewport; `transform` menahan lewat translate. `transform` wajib
   * bila pin berada di dalam lapisan transform (wrapper `__wrap` sendiri atau
   * leluhur ber-track): leluhur ber-transform menjadi containing block `fixed`,
   * sehingga origin-nya terhitung dua kali dan pin ikut tergulir. Absen ⇒ `fixed`.
   */
  pinType?: 'fixed' | 'transform';
  anticipatePin?: number;
  scrub?: boolean | number;
  /** Transisi terpicu (bukan scrub): mainkan sekali saat ambang tercapai. */
  isTrigger?: boolean;
  triggerData?: { duration: number; ease: string; delay: number };
  tracks: STDIRTrack[];
}

/**
 * Trek tween waktu (Fase 4.7 candidate) — diukur oleh time-sampling arm
 * (`--time-window`), bukan dari sumbu scroll. Mensyaratkan `triggerData`-style
 * pemutaran sekali (onEnter) di compiler.
 */
export interface STDIRTimeTrack {
  targetId: string;
  property: 'opacity' | 'translateY' | 'translateX';
  from: number;
  to: number;
  durationMs: number;
  delayMs: number;
  trigger?: { kind: 'load' } | { kind: 'scroll'; progress: number };
  samples?: Array<{ t: number; value: number }>;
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
  /** STAGE108: bila driver probe = transform-scroll, spec membawa metadata ini agar
   *  runtime kandidat tahu model scroll-nya (panggung fixed + track translate). */
  scrollDriver?: {
    driver: 'window' | 'container' | 'transform' | 'x-window' | 'x-container';
    selector: string | null;
    transform?: { selector: string; axis: 'x' | 'y'; start: number; end: number };
    /** STAGE112B: halaman tanpa rentang vertikal yang digulir sumbu-X (offset virtual 0 → range). */
    horizontal?: { axis: 'x'; range: number; movedPx?: number };
  };
}

export interface STDIRSpec {
  version: '2.0';
  theme: STDIRTheme;
  root: STDIRNode;
  kinetics: STDIRScrollTimeline[];
  /** Trek tween waktu (time-sampling arm, Fase 4.7) — opsional. */
  timeTracks?: STDIRTimeTrack[];
  interactions?: InteractionRecording[];
  /** Scene IR `scene-ir/0.1` opsional (STAGE83 — integrasi panggung WebGL/band). */
  scene?: SceneIR;
  metadata?: STDIRSpecMetadata;
}
