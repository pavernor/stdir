import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseMatrix2D, type Mat2D } from '../probe/matrix.js';
import { applyMeasuredPinRange } from './pin-range.js';
import type { CompactElement, CompactStyle, ProbeOutput, SettledGeometrySample } from '../probe/types.js';
import { buildCanonicalMediaGraph } from './media-canonical.js';
import { resolveCapturedFamily } from './font-family.js';
import { classifyAnchoring, hasNonViewportFixedCb } from './anchoring.js';
import {
  reconcileAndAuditSTDIR,
  reconcileTimeTracksAgainstSettled,
  type InvariantAuditReport,
  type InvariantCode,
  type InvariantRepair,
  type InvariantWarning,
} from './invariants.js';
import {
  applySettledGeometryTracks,
  applyTransformPinType,
  buildTracks,
  buildTriggerTimeline,
  clipRevealScalar,
  deriveTimeTracks,
  LOCKED_TRACK_STOP_RADIUS,
  LOCKED_TRACK_STOP_TOLERANCE_PX,
  NATIVE_STICKY_MIN_EXTENT_PX,
  nativeStickyEvidence,
  reconcileLockedTrackAtStops,
  staticTranslateOfTransform,
  trigNowFromTo,
} from './kinetics-builder.js';
import {
  collapseInlineLetterSplit,
  countNodes,
  findDuplicateTextNodes,
  findLockedCompensationTracks,
  inferLayout,
  mapRole,
  styleForTextRun,
} from './layout-helpers.js';
import {
  contrastRatio,
  decodePngPixelStats,
  deriveTheme,
  hexAlpha,
  isCanvasPngTransparent,
  isClearedOpaqueBlackPng,
  loadCapturedFamilies,
  loadCapturedMedia,
  loadCapturedMediaByHash,
  mediaDivergesPerSample,
  normalizeCssColorValue,
  relativeLuminance,
  round1,
} from './theme-media.js';
import type {
  STDIRLayout,
  STDIRNode,
  STDIRScrollTimeline,
  STDIRSpec,
  STDIRTrack,
  STDIRTypography,
} from './types.js';
import { validateSTDIR, type ValidationResult } from './validate.js';

// Re-export modular DSL helpers to preserve 100% backwards-compatibility.
export {
  applyTransformPinType,
  clipRevealScalar,
  contrastRatio,
  decodePngPixelStats,
  deriveTimeTracks,
  findDuplicateTextNodes,
  findLockedCompensationTracks,
  hexAlpha,
  isCanvasPngTransparent,
  isClearedOpaqueBlackPng,
  loadCapturedFamilies,
  loadCapturedMedia,
  loadCapturedMediaByHash,
  LOCKED_TRACK_STOP_RADIUS,
  LOCKED_TRACK_STOP_TOLERANCE_PX,
  mediaDivergesPerSample,
  NATIVE_STICKY_MIN_EXTENT_PX,
  nativeStickyEvidence,
  reconcileAndAuditSTDIR,
  reconcileLockedTrackAtStops,
  reconcileTimeTracksAgainstSettled,
  relativeLuminance,
  staticTranslateOfTransform,
  styleForTextRun,
};
export type { InvariantAuditReport, InvariantCode, InvariantRepair, InvariantWarning };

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
  /** Trek kompensasi scroll yang masih menumpang pada simpul terkunci viewport. */
  lockedCompensationTracks?: string[];
  /** Host yang kontennya tersusun penuh oleh turunannya — tanda duplikat render. */
  duplicateTextNodes?: string[];
  /** Host glyph inline: huruf statis dialirkan inline, salinan host disupresi. */
  inlineGlyphHosts?: string[];
  /** Host yang segmen inline-nya disintesis dari bukti penanda (emoji ikon). */
  synthesizedSegmentHosts?: string[];
  /** STAGE116: hasil audit & rekonsiliasi invarian pasca-build. */
  invariants?: InvariantAuditReport;
}

export interface BuildSTDIROptions {
  /** Probe output dir containing `assets/manifest.json` (captured web fonts). */
  slugDir?: string;
  /**
   * 'measured' (default): sematkan posisi absolut dari rect trace yang diukur
   * (parent-relative) — menghilangkan galat layout flow yang menumpuk.
   * 'flow': perilaku lama (margin flow + inferensi).
   */
  layoutMode?: 'flow' | 'measured';
  /**
   * Viewport-anchor Fase D — dipromosikan ke DEFAULT (lock v10, held-out
   * vai-hold memenuhi §4: sensitivitas 100% subtree pinned, 0 FP baru,
   * determinisme identik, fidelity/EPR naik di mux-home + written-in-the-stars).
   * - fixedGuard 'strict' (default, TAK dipromosikan): menolak setiap t/ax.
   *   'allow-constant-transform' tetap opt-in — held-out menunjukkan churn
   *   klasifikasi (+174 fixed) tanpa manfaat geometri.
   *   'sensor-anchored' (KONTRAK A, opt-in, arm eksperimen — lihat
   *   docs/MEASUREMENT_CONTRACT.md §5): fakta anchoring sensor
   *   (`style.pos === 'fixed'`) menjadi syarat PERLU; transform TIDAK lagi
   *   menolak klasifikasi (anchoring dipisahkan dari animasi-visual;
   *   komposisi tepat sekali tetap ditangani pre-transform + root-only).
   *   Korroborasi trajektori (dy/dlm) TETAP dipakai selama rekaman belum
   *   membawa `cb` — tanpa identitas containing-block, pos='fixed' saja
   *   tak membedakan viewport-fixed dari fixed-di-dalam-leluhur-ber-transform
   *   (kasus q0.1.3 wits). Setelah sensor P5 merekam cb, korroborasi ini
   *   diganti keputusan cb (invarian I3).
   * - fixedSubtree 'root-only' (DEFAULT): keturunan sebuah fixed root TIDAK
   *   menjadi fixed root sendiri (tetap absolute terukur di dalam root).
   *   'per-element' = perilaku lama (opt-out eksplisit).
   * - measuredInset 'pre-transform' (DEFAULT): inset terukur dikurangi translasi
   *   matriks awal elemen sendiri bila `visual.transform` diemisikan.
   *   'post-transform' = perilaku lama (opt-out eksplisit).
   */
  fixedGuard?: 'strict' | 'allow-constant-transform' | 'sensor-anchored' | 'cb-aware';
  fixedSubtree?: 'per-element' | 'root-only';
  measuredInset?: 'post-transform' | 'pre-transform';
  /**
   * Viewport-anchor Fase G — sticky (default 'detect'; dipromosikan lock v11,
   * held-out vai-hold §4: 148/149 inversi wits teratasi, paritas eksak di
   * mux/moremedia/wearecollins, determinisme 2x identik, npm test hijau).
   * - 'detect': elemen dengan trajektori flow → kunci-viewport (±8 px pada
   *   ≥30% rentang scroll) → lepas, tanpa transform sendiri, tanpa induk
   *   inline, tanpa saudara sebaris, dan tanpa kunci-warisan dari leluhur,
   *   diemisikan `position:sticky` + `top` terukur + kompensasi mt-/ml-.
   *   Hanya sticky terluar (keturunan mewarisi seperti DOM).
   *   Terkunci-penuh tanpa lepas tetap domain fixed (bukan sticky).
   * - 'off': opt-out eksplisit (perilaku pra-Fase G).
   */
  stickySupport?: 'off' | 'detect';
}

export function buildSTDIR(trace: ProbeOutput, options: BuildSTDIROptions = {}): { spec: STDIRSpec; report: BuildReport } {
  const elements = trace.elements;
  const capturedFamilies = loadCapturedFamilies(options.slugDir);
  const capturedMedia = loadCapturedMedia(options.slugDir);
  const capturedMediaByHash = loadCapturedMediaByHash(options.slugDir);
  /**
   * Origin situs target — dipakai untuk (a) mencocokkan src root-relative
   * (`/_astro/x.webp`) terhadap kunci manifest absolut, dan (b) mengabsolutkan
   * media yang tak tertangkap. URL root-relative yang dibiarkan apa adanya
   * akan di-resolve ke origin SERVER DEMO → 404 → SPA-fallback text/html
   * (kelas bug "gambar jadi dokumen HTML" pada carousel mistral).
   */
  const siteOrigin = (() => {
    try {
      return new URL(trace.metadata.url ?? '').origin;
    } catch {
      return '';
    }
  })();
  const byId = new Map<string, CompactElement>();

  const layoutMode = options.layoutMode ?? 'measured';
  const viewportHeight = trace.metadata.viewport?.[1] ?? 900;
  // Konvensi `s` menentukan koreksi: trace bertanda 'maxScroll' (probe kini)
  // memakai progress runtime langsung → skala 1. Trace lama tanpa penanda
  // memakai fraksi totalScrollHeight → skala total/(total−viewport).
  const scrollScale = (() => {
    if (trace.metadata.scrollProgressMode === 'maxScroll') return 1;
    return trace.metadata.totalScrollHeight
      ? trace.metadata.totalScrollHeight / Math.max(1, trace.metadata.totalScrollHeight - viewportHeight)
      : 1;
  })();
  // Offset `lm` yang KONSTAN antar-state bukan gerak: itu koreksi posisi
  // terukur (rect snapshot prune vs posisi settle). Ia hanya dibakar ke layout
  // bila track translate pembalik-scroll-nya PASTI tidak diemit — yaitu di
  // dalam subtree fixed/sticky root (lihat buildTracks). Di luar itu ia tetap
  // direproduksi oleh track, agar tidak terpasang dua kali (drift 63,5px
  // hero COLLINS). Peta ini diisi setelah fixed/sticky diketahui; panggilan
  // designRect sebelum itu berperilaku lama.
  const bakedLm = new Map<string, [number, number]>();
  /** Koordinat dokumen elemen, termasuk koreksi `lm` yang dibakar (bila ada). */
  const designOrigin = (el: CompactElement): [number, number] => {
    const bake = bakedLm.get(el.id);
    return bake ? [el.rect[0] + bake[0], el.rect[1] + bake[1]] : [el.rect[0], el.rect[1]];
  };
  /** Rect "desain": posisi settle (delta lm terakhir) + ukuran maksimum antar-state. */
  const designRect = (el: CompactElement): [number, number, number, number] => {
    if (el.paint) {
      // Kotak jangkar = rect getBoundingClientRect (sumber kontrak layout).
      // Bila transform awal identik (tanpa skala) dan paint.size menyimpang
      // dari rect (>2px — snapshot prune di momen layout berbeda: font settle,
      // svg menyusut), rect yang benar (pudding elem_2 svg: rect 284×88 vs
      // paint 280×68,25 → layout strict −4px). Elemen BERPUTAR (diamond 45°):
      // rect = AABB rotasi — ukuran CSS dari paint tetap yang benar.
      const m0 = el.states[0]?.s === 0 ? parseMatrix2D(el.states[0]?.t ?? null) : null;
      const pm = parseMatrix2D(el.paint.transform ?? null);
      const nearIdentity = (m: ReturnType<typeof parseMatrix2D> | null): boolean =>
        !m || (Math.abs(m.b) <= 0.01 && Math.abs(m.c) <= 0.01 && Math.abs(m.a - 1) <= 0.02 && Math.abs(m.d - 1) <= 0.02);
      const identityScale = nearIdentity(m0) && nearIdentity(pm);
      const dw = Math.abs(el.paint.size[0] - el.rect[2]);
      const dh = Math.abs(el.paint.size[1] - el.rect[3]);
      if (identityScale && (dw > 2 || dh > 2)) return [...designOrigin(el), el.rect[2], el.rect[3]];
      // STAGE120C: skala 2D murni (tanpa rotasi sendiri) yang ukuran terukurnya
      // `paint.size * scale` menyimpang >2px dari `rect` — dan TIDAK punya leluhur
      // ter-retensi yang berotasi (Test 19 tetap utuh) — berarti leluhur perantara
      // yang ter-prune membawa rotasi/skala (blue2purple elem_65..68: wrapper 7°
      // ter-prune → paint 141.8×212.7 * 0.9624 = 136.4×204.7 vs rect 160×220).
      // Pulihkan ukuran pra-skala dari `rect / scale` agar kotak terukur = `rect`.
      if (pm && Math.abs(pm.b) <= 0.01 && Math.abs(pm.c) <= 0.01 && Math.abs(pm.a) > 0.02 && Math.abs(pm.d) > 0.02) {
        const sx = Math.abs(pm.a);
        const sy = Math.abs(pm.d);
        const scaledW = el.paint.size[0] * sx;
        const scaledH = el.paint.size[1] * sy;
        if (Math.abs(scaledW - el.rect[2]) > 2 || Math.abs(scaledH - el.rect[3]) > 2) {
          let hasRotatedRetainedAnc = false;
          for (let cur = el.p; cur; cur = byId.get(cur)?.p) {
            const anc = byId.get(cur);
            if (!anc) break;
            const am = parseMatrix2D(anc.paint?.transform ?? (anc.states[0]?.s === 0 ? anc.states[0]?.t ?? null : null));
            if (am && (Math.abs(am.b) > 0.01 || Math.abs(am.c) > 0.01)) {
              hasRotatedRetainedAnc = true;
              break;
            }
          }
          if (!hasRotatedRetainedAnc) {
            return [...designOrigin(el), Math.round((el.rect[2] / sx) * 100) / 100, Math.round((el.rect[3] / sy) * 100) / 100];
          }
        }
      }
      return [...designOrigin(el), ...el.paint.size];
    }
    // STAGE120B: `state.sz` adalah AABB pasca-transform (getBoundingClientRect).
    // Pada state yang membawa rotasi atau skala (atau di dalam leluhur berskala/
    // berotasi), `state.sz` jauh lebih besar dari kotak CSS asli (switchblade
    // elem_13 berotasi 756px → AABB 930px; nesilnoble elem_19 zoom 22× → 31.152px
    // dan anaknya elem_52 → 7.355px). Abaikan `state.sz` pada state/subtree
    // ber-skala atau ber-rotasi agar lebar/tinggi CSS tidak menggelembung.
    const stateHasScaleOrRotation = (st: CompactElement['states'][number]): boolean => {
      if (st.ax?.s && st.ax.s.some((v) => Math.abs(v - 1) > 0.015)) return true;
      if (st.ax?.r && st.ax.r.some((v) => Math.abs(v) > 1)) return true;
      const m = parseMatrix2D(st.t ?? null);
      if (!m) return false;
      return Math.abs(m.b) > 0.002 || Math.abs(m.c) > 0.002 || Math.abs(m.a - 1) > 0.015 || Math.abs(m.d - 1) > 0.015;
    };
    const hasTransformedAncestor = (() => {
      for (let cur = el.p; cur; cur = byId.get(cur)?.p) {
        const anc = byId.get(cur);
        if (!anc) break;
        if (anc.states.some(stateHasScaleOrRotation)) return true;
      }
      return false;
    })();
    let maxW = el.rect[2];
    let maxH = el.rect[3];
    if (!hasTransformedAncestor || maxW <= 0 || maxH <= 0) {
      for (const state of el.states) {
        if (state.sz && !stateHasScaleOrRotation(state)) {
          maxW = Math.max(maxW, state.sz[0]);
          maxH = Math.max(maxH, state.sz[1]);
        }
      }
    }
    // Bila !el.paint dan state awal punya matriks skala murni (tanpa rotasi),
    // el.rect[2..3] dari getBoundingClientRect() sudah mengandung skala awal
    // tersebut. Kembalikan ke kotak pra-transform agar emisi visual.transform
    // / track scale tidak mengecilkan/membesarkan elemen dua kali (elem_196).
    const m0 = el.states[0]?.s === 0 ? parseMatrix2D(el.states[0]?.t ?? null) : null;
    if (m0 && Math.abs(m0.b) <= 0.01 && Math.abs(m0.c) <= 0.01) {
      const sx = Math.abs(m0.a);
      const sy = Math.abs(m0.d);
      if (sx > 0.02 && sy > 0.02 && (Math.abs(sx - 1) > 0.02 || Math.abs(sy - 1) > 0.02)) {
        maxW = Math.round(maxW / sx);
        maxH = Math.round(maxH / sy);
      }
    }
    // Posisi statis = rect AWAL + koreksi `lm` yang dibakar (bila track-nya
    // tidak diemit). Di luar itu, delta `lm` (gerak wrapper) sudah direproduksi
    // oleh track translate — menambahkannya di sini membuat offset saling
    // meniadakan (drift 63,5 px pada hero COLLINS, 12 diagnosis F1).
    return [...designOrigin(el), maxW, maxH];
  };
  const measuredInset = (el: CompactElement): string | null => {
    const parent = el.p ? byId.get(el.p) : undefined;
    const rect = designRect(el);
    const parentRect: [number, number, number, number] = parent
      ? designRect(parent)
      : [0, 0, 0, 0];
    // Fase D arm 'pre-transform': rect sensor = kotak PASCA-transform, sementara
    // compiler mengemisikan `visual.transform` dari ax0 → translasi konstan
    // terpasang dua kali. Kurangi translasi matriks awal elemen sendiri.
    // BATAS: hanya aktif bila state pertama adalah s === 0 (sama dengan cabang
    // depth-1 di bawah); trace bridge v3 selalu memulai di y=0, trace tanpa
    // state awal tidak dikoreksi (dicatat di runs/vai-track/notes.md).
    // Promosi lock v10: pre-transform adalah DEFAULT (opt-out eksplisit
    // 'post-transform' mengembalikan perilaku lama).
    const m0 = (options.measuredInset ?? 'pre-transform') === 'pre-transform' && el.states[0]?.s === 0
      ? parseMatrix2D(el.states[0]?.t ?? null)
      : null;
    const dx = Math.round((rect[0] - parentRect[0] - (el.paint?.offset[0] ?? m0?.e ?? 0)) * 10000) / 10000;
    const dy = Math.round((rect[1] - parentRect[1] - (el.paint?.offset[1] ?? m0?.f ?? 0)) * 10000) / 10000;
    // offset negatif SAH: hero COLLINS mulai di x=-63,5 (gambar "cover" yang
    // meluber simetris). Klamp ke >=0 menyebabkan drift ~60 px (F1).
    return `left-[${dx}px] top-[${dy}px]`;
  };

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

  // ── Pilar 2: koalesensi Atomic Compound Media ──────────────────────────────
  // Sensor v3 menandai pemutar ber-shadow video sebagai batas atomik, tetapi
  // trace lama / mutasi DOM pra-hidrasi masih bisa membawa beberapa node media
  // bertumpuk (fallback <img>, media-poster-image, mux-video internal) yang
  // dirender sebagai layer terpisah (poster 90px di atas <video>). Kontrak AST:
  // satu kotak media visual = satu simpul kanonik. Aturan yang sama dipakai
  // adapter evaluator (lihat media-coalesce.ts) agar graf referensi sepadan.
  const isShadowId = (id: string): boolean =>
    id.replace(/^q/, '').split('.').some((seg) => /^\d+s$/.test(seg));
  const carriesVideo = (el: CompactElement): boolean =>
    el.tag === 'video' || el.tag === 'mux-video' || el.tag === 'mux-player' ||
    el.mediaType === 'video' ||
    (childrenOf.get(el.id) ?? []).some(carriesVideo);

  // Tahap 3: graf media kanonik (peran + geometri per-fase per-slot).
  // `ready` adalah otoritas layout; `loading` hanya bukti paint. Konsumen
  // evaluator memakai hasil koalesensi yang sama (`atomic`) agar simetris.
  const mediaGraph = buildCanonicalMediaGraph(elements);
  const canonicalByHost = new Map(mediaGraph.media.map((entry) => [entry.hostId, entry]));

  const pruneElements = (ids: Set<string>): void => {
    if (ids.size === 0) return;
    for (const [parent, kids] of childrenOf) {
      childrenOf.set(parent, kids.filter((kid) => !ids.has(kid.id)));
    }
    for (let i = roots.length - 1; i >= 0; i -= 1) {
      if (ids.has(roots[i]!.id)) roots.splice(i, 1);
    }
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      if (ids.has(elements[i]!.id)) elements.splice(i, 1);
    }
  };
  pruneElements(mediaGraph.droppedIds);

  // Kolaps internal shadow-root pemutar media (mux-player). Sensor menembus
  // element.shadowRoot demi menangkap src video (docs/07 §9k), tetapi chrome
  // internalnya (media-theme, media-controller, track, dan terutama
  // media-poster-image ber-gradient z-10) tidak boleh ikut dirender: poster
  // tiruan itulah yang menutupi <video> asli (bukti: proof/wave1-gen-showreel.png).
  // Pertahankan hanya jalur yang membawa video sungguhan; poster resmi
  // disintesis ulang react-generator dari muxId.
  const droppedShadow = new Set<string>();
  for (const element of elements) {
    if (isShadowId(element.id) && !carriesVideo(element)) droppedShadow.add(element.id);
  }
  pruneElements(droppedShadow);

  // STAGE104: media duplikat rect-identik (hover-swap) disembunyikan, bukan dihapus
  // (node harus tetap ada untuk kontrak layout evaluator — pola counterHiddenIds).
  const dupMediaHiddenIds = new Set<string>();

  // STAGE113: pasangan crossfade — dua media rect-identik (per sisi ±4px), parent
  // sama, MASING-MASING punya ≥1 state dengan opacity < 0.05 (hidden di sebagian
  // stop) dan ≥1 state terlihat (v=1). Keduanya dirender → gambar saling
  // menumpuk (terukur: shopify-winter2026 elem_438/439, 442/443, 449/450 di
  // rect 554×421/554×379; kartu "ACH payments for B2B" di stop 0.75). Aturan
  // STAGE104 di atas hanya menggabungkan media rect-identik TANPA state
  // (hover-swap), jadi pasangan ini lolos dan menumpuk. Kanonik = kemunculan
  // pertama per parent+rect; sisanya disembunyikan (opacity 0, node tetap ada).
  const crossfadePairHiddenIds = new Set<string>();
  {
    const MEDIA_TAGS = new Set(['img', 'video', 'picture']);
    const seenByParentRect = new Map<string, CompactElement[]>();
    for (const el of elements) {
      const tag = (el.tag ?? '').toLowerCase();
      if (!MEDIA_TAGS.has(tag)) continue;
      if (el.link) continue;
      if (!el.src && !el.shot && !el.poster && !(el.canvasFrames?.length)) continue;
      const states = el.states ?? [];
      if (states.length < 2) continue;
      const hasHidden = states.some((st) => (st.o ?? 1) < 0.05);
      const hasVisible = states.some((st) => st.v === 1);
      if (!hasHidden || !hasVisible) continue;
      const parentKey = el.p ?? '__root__';
      const rectKey = el.rect.map((v) => Math.round(v)).join(',');
      const prevs = seenByParentRect.get(`${parentKey}|${rectKey}`) ?? [];
      if (prevs.length > 0) crossfadePairHiddenIds.add(el.id); // kemunculan pertama jadi kanonik
      prevs.push(el);
      seenByParentRect.set(`${parentKey}|${rectKey}`, prevs);
    }
  }

  // STAGE104: coalescing media duplikat rect-identik — pasangan hover-swap
  // (dua <img> berbeda, rect sama, tanpa state) bila dirender bersama menumpuk
  // menjadi satu lapisan dan bisa menutupi teks (occlusion:1.00 ottoobjects
  // elem_79/80 menutupi kartu elem_81). Pertahankan media pertama menurut urutan
  // DOM; sisanya di-drop lewat pruneElements. Guard: hanya media murni (tanpa
  // teks/link, dengan src/shot/poster), rect sama per sisi ±4px, dan jumlah
  // canvasFrames/shots sama.
  {
    // Hanya img/video/picture — pasangan hover-swap berupa gambar. Canvas dengan
    // rect sama sengaja TIDAK digabung (bisa layer WebGL/fallback yang disengaja).
    // Alt text (`el.text` pada <img>) wajar ada dan TIDAK menghalangi coalescing.
    const MEDIA_TAGS = new Set(['img', 'video', 'picture']);
    // List per parent: bandingkan dengan SEMUA media sebelumnya (bukan hanya
    // yang pertama — pasangan duplikat bisa muncul setelah media lain).
    const seenByParent = new Map<string, CompactElement[]>();
    const dupMediaDropped = new Set<string>();
    // STAGE114: duplikat SAH bila EKUIVALEN per sampel. Hover-swap = dua media
    // pada slot yang sama tanpa perbedaan paint lintas scroll. Tumpukan reveal
    // (deck slide floema elem_29/49/59/69/80: rect [0,810,1440,1089] identik,
    // satu induk) justru BERBEDA pada sampel yang sama — `clip-path` tiap slide
    // berbeda pada `s` yang sama — dan digambar BERSAMAAN (slide aktif penuh +
    // slide berikutnya terungkap dari bawah). Menggabungkannya menyembunyikan
    // 4/5 slide (terukur: visual 0.25 0,7426 → 0,958 bila slide dipulihkan).
    // Bukti POSITIF diperlukan: hanya sampel bersama dengan paint (v, o, clip)
    // berbeda yang membatalkan coalescing; pasangan tanpa state atau tanpa
    // sampel bersama tetap duplikat (perilaku STAGE104 lama, ottoobjects 79/80).
    for (const el of elements) {
      const tag = (el.tag ?? '').toLowerCase();
      if (!MEDIA_TAGS.has(tag)) continue;
      if (el.link) continue;
      if (!el.src && !el.shot && !el.poster && !(el.canvasFrames?.length) && !(el.shots?.length)) continue;
      const parentKey = el.p ?? '__root__';
      const prevs = seenByParent.get(parentKey) ?? [];
      let dup = false;
      for (const prev of prevs) {
        // rect sama PER SISI ±4px (bukan jumlah — beda 10px di satu sisi bukan duplikat)
        const sameRect =
          Math.abs(prev.rect[0] - el.rect[0]) <= 4 &&
          Math.abs(prev.rect[1] - el.rect[1]) <= 4 &&
          Math.abs(prev.rect[2] - el.rect[2]) <= 4 &&
          Math.abs(prev.rect[3] - el.rect[3]) <= 4;
        const sameFrames =
          (prev.canvasFrames?.length ?? 0) === (el.canvasFrames?.length ?? 0) &&
          (prev.shots?.length ?? 0) === (el.shots?.length ?? 0);
        if (sameRect && sameFrames && !mediaDivergesPerSample(prev, el)) { dup = true; break; }
      }
      if (dup) dupMediaDropped.add(el.id); // pertahankan kemunculan pertama sebagai kanonik
      prevs.push(el);
      seenByParent.set(parentKey, prevs);
    }
    // Jangan pruneElements (node dihapus → layout:elem_N MISSING di evaluator).
    // Sembunyikan saja seperti counterHiddenIds: node tetap ada di DOM (kontrak
    // layout terpenuhi), tapi tidak menggambar (opacity 0 → dikecualikan check
    // occlusion yang mengabaikan opacity <= 0.45).
    for (const id of dupMediaDropped) dupMediaHiddenIds.add(id);
  }

  // Elemen FIXED (navbar/kepala halaman): states `lm[1]` berbanding lurus
  // dengan posisi scroll (elemen viewport-stabil tercatat "bergerak" dalam
  // koordinat halaman) tanpa transform sendiri. Simulasi lama — track
  // translateY pembalik-scroll — salah arsitektur di mode measured (parent
  // absolut → pembalikan menumpuk: logo meluncur 2,9× kecepatan scroll).
  // Kini: position:fixed CSS native, track lm dibuang untuk seluruh subtree.
  // STAGE88: keluar dari shadow-mode — bila sensor sudah merekam containing-block
  // (`observability.containingBlock === 'explicit'`) dan pemanggil tidak
  // meminta opt-out `'strict'`, aktifkan klasifikasi `cb`-aware (Invarian I3):
  //   - `pos === 'fixed'` + `cb` ada → menempel leluhur ber-transform, BUKAN viewport!
  //   - `pos === 'fixed'` + `!cb` + tanpa `ps` switch + tanpa `pfc` kontradiktif
  //     → viewport-fixed meski ber-animasi transform (`fixed + slide-in`).
  const {
    cbAwareActive,
    isTransformScroll,
    fixedRootIds,
    transformStageIds,
    evidenceFixedIds,
    evidenceFixedY,
    fixedHideIds,
    childHideIds,
    fixedSubtreeIds,
    stickyInfo,
    stickyMt,
    stickySubtreeIds,
    stickyInertIds,
    unreliableLmIds,
  } = classifyAnchoring({
    trace,
    elements,
    byId,
    childrenOf,
    roots,
    options,
    designRect,
    bakedLm,
  });

  const viewportWidth = trace.metadata.viewport[0] ?? 1440;
  // Bingkai penjangkaran absolut/fixed = lebar LAYOUT (clientWidth), bukan
  // innerWidth. Referensi dengan scrollbar klasik punya innerWidth 1911 tetapi
  // blok penampung 1896: `right-[1911 − (x + w)]` menggeser akar selebar-layout
  // 15 px ke kiri (x=−15) dan menyeret seluruh halaman (COLLINS P4).
  const frameWidth = trace.metadata.environment?.layoutWidth
    ?? trace.elements.find((el) => el.tag === 'html')?.rect[2]
    ?? viewportWidth;
  const frameHeight = trace.metadata.environment?.viewport?.[1]
    ?? trace.metadata.viewport?.[1]
    ?? 900;
  const theme = deriveTheme(elements, trace.metadata.dominantFontFamily ?? '', viewportWidth, capturedFamilies);
  // STAGE112B: akar kandidat = warna KANVAS terukur (bukan "ground" tema, yang
  // adalah latar seksi dominan). Gutter scrollbar klasik (layout 1425 vs
  // viewport 1440) menampakkan akar: polpharmabiologics stop 0.25 kehilangan
  // kanal edge (0,84) hanya karena strip `#005453` 15px di tepi kanan.
  if (trace.metadata.canvasBackground) theme.colors.canvas = trace.metadata.canvasBackground;
  const canonicalFamily = (family: string): string => {
    if (!family) return theme.typography.bodyFamily;
    // STAGE114: identik ternormalisasi menang atas kecocokan longgar (urutan
    // peringkat byte tidak boleh melompatkan sub-keluarga: "Commit Mono Website"
    // → "Inter Website", "NeueMontreal-Regular" → "NeueMontreal-Bold").
    return resolveCapturedFamily(family, capturedFamilies) ?? family;
  };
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

  const INLINE_EMPHASIS_TAGS = new Set(['em', 'strong', 'i', 'b', 'u', 's', 'span', 'a', 'sup', 'sub', 'mark', 'small']);
  // Anak digit di dalam kotak snapshot counter: TETAP diemit (evaluator
  // memeriksa keberadaan simpul — menghapusnya = MISSING_SEMANTIC_NODE)
  // tetapi dibuat transparan agar tidak menggambar ganda di atas snapshot.
  const counterHiddenIds = new Set<string>();
  // STAGE97: kontainer denseRaster yang berhasil mengikat raster `shot`-nya
  // (file benar ada di disk) — seluruh descendant parsial di bawahnya
  // di-suppress agar tidak double-paint di atas raster. Bila `shot` gagal
  // direkam/hilang di disk → fallback jujur: perilaku DOM lama (child tetap
  // dirender normal, tidak ada yang hilang).
  const denseBoundIds = new Set<string>();
  for (const el of elements) {
    if (!el.denseRaster || !el.shot || el.src) continue;
    if (options.slugDir && !existsSync(path.resolve(options.slugDir, el.shot))) continue;
    denseBoundIds.add(el.id);
  }
  const denseHiddenIds = new Set<string>();
  const markDenseDescendants = (id: string): void => {
    for (const kid of childrenOf.get(id) ?? []) {
      denseHiddenIds.add(kid.id);
      markDenseDescendants(kid.id);
    }
  };
  for (const id of denseBoundIds) markDenseDescendants(id);
  // STAGE112B: sub-pohon TERSEMBUNYI GAYA sepanjang sweep (`hid` = visibility
  // hidden / display:none pada semua sampel: konten hover-only, varian
  // tersembunyi). Sebelumnya kandidat merendernya tampak (opacity 1) — stack
  // thumbnail hover garonzi1925 terlihat di semua stop padahal referensi
  // tidak pernah memampakannya. Sembunyikan HANYA bila tidak ada turunan yang
  // pernah terlihat (v=1 di state mana pun): pola leluhur `visibility:hidden`
  // dengan anak yang menimpa `visibility:visible` tidak disentuh.
  const styleHiddenIds = new Set<string>();
  {
    const subtreeEverVisible = (id: string): boolean => {
      const el = byId.get(id);
      if (!el) return false;
      if (el.states.some((st) => st.v === 1)) return true;
      return (childrenOf.get(id) ?? []).some((kid) => subtreeEverVisible(kid.id));
    };
    const everVisible = elements.filter((el) => el.states.some((st) => st.v === 1));
    // Kembar terlihat pada rect yang sama (±4px per sisi) yang BUKAN leluhur:
    // proxy `visibility:hidden` (data-ghost-image / tekstur) adalah stand-in
    // yang kandidat butuhkan bila snapshot WebGL-nya tak terpakai — jangan
    // sembunyikan. Leluhur ber-rect sama hanya pembungkus transparan (item
    // galeri `div.media` di atas <img> tersembunyi) — bukan kembar.
    const hasVisibleRectTwin = (el: CompactElement): boolean => {
      const ancestors = new Set<string>();
      for (let cursor = el.p; cursor; cursor = byId.get(cursor)?.p) ancestors.add(cursor);
      return everVisible.some((o) =>
        !ancestors.has(o.id) &&
        Math.abs(o.rect[0] - el.rect[0]) <= 4 && Math.abs(o.rect[1] - el.rect[1]) <= 4 &&
        Math.abs(o.rect[2] - el.rect[2]) <= 4 && Math.abs(o.rect[3] - el.rect[3]) <= 4);
    };
    for (const el of elements) {
      if (el.hid !== 1) continue;
      // STAGE128A: `<svg>` pembawa `<defs>` dokumen (`<filter>`/`<clipPath>`/`<mask>`)
      // yang ditarik masuk dalam ukuran 0×0 harus tetap aktif di DOM agar referensi `url("#id")` resolve.
      if (el.tag === 'svg' && el.svg && /<(?:filter|clipPath|mask)\b[^>]*\bid\s*=/i.test(el.svg)) continue;
      // STAGE115: `<canvas>` tersembunyi sepanjang halaman (`hid: 1`) BUKAN proxy
      // tekstur `<img>` untuk WebGL — jangan dikecualikan hanya karena berbagi
      // kotak 100vw×100vh dengan `<main>`/`<section>` terlihat.
      if (subtreeEverVisible(el.id) || (el.tag !== 'canvas' && hasVisibleRectTwin(el))) continue;
      styleHiddenIds.add(el.id);
    }
  }
  const subtreeHasCanvas = (el: CompactElement): boolean =>
    (el.tag ?? '').toLowerCase() === 'canvas' ||
    (childrenOf.get(el.id) ?? []).some(subtreeHasCanvas);
  const subtreeHasForegroundSemantics = (el: CompactElement): boolean =>
    Boolean((el.text ?? '').trim()) ||
    Boolean(el.link) ||
    el.role === 'button' ||
    el.role === 'heading' ||
    el.role === 'typography' ||
    (childrenOf.get(el.id) ?? []).some(subtreeHasForegroundSemantics);
  const isBackgroundFixedCanvasEl = (el: CompactElement): boolean => {
    // STAGE104: canvas full-viewport dengan pointer-events:none adalah latar
    // (by definition tidak bisa di-interaksi) — walau trace tidak merekam state
    // pin (states kosong pada canvas hero), ia harus diklasifikasikan background
    // agar tidak menutupi teks (occlusion:1.00 ottoobjects elem_109, zi=5, pe=none).
    const fullViewport = el.rect[2] >= frameWidth * 0.8 && el.rect[3] >= frameHeight * 0.8;
    const pinned =
      el.style?.pos === 'fixed' ||
      (el.states.length > 0 && el.states.every((s) => s.p === 1)) ||
      evidenceFixedIds.has(el.id) ||
      (fullViewport && el.style?.pe === 'none');
    if (!pinned) return false;
    return (
      el.rect[2] >= frameWidth * 0.8 &&
      el.rect[3] >= frameHeight * 0.8 &&
      !subtreeHasForegroundSemantics(el) &&
      (el.style?.zi === undefined ||
        el.style.zi <= 0 ||
        (subtreeHasCanvas(el) && el.style?.pe === 'none' && el.style.zi < 10)) &&
      (subtreeHasCanvas(el) || el.style?.zi !== undefined || el.style?.pe === 'none')
    );
  };
  const hasBackgroundFixedCanvas = elements.some(isBackgroundFixedCanvasEl);
  // Host split-text yang salinan teksnya dibuang karena tersusun penuh oleh
  // anak-anaknya (provenance, lihat composedByChildren di toNode).
  const duplicateTextSuppressed: string[] = [];
  // Host glyph inline: huruf statis terbukti satu baris → dialirkan inline.
  const inlineGlyphHosts: string[] = [];
  // Host yang segmen inline-nya DISINTESIS dari bukti penanda (emoji ikon-font)
  // — tanpa kanal sensor `inline` (locomotive elem_186).
  const synthesizedSegmentHosts: string[] = [];
  // STAGE121: kontrol yang direkam di graf interaksi (termasuk overlay
  // radio/input opacity:0 di dalam kontainer fixed Lenis) wajib tetap
  // dapat di-hit-test — jangan pernah diberi `pointerEvents: 'none'`.
  const interactionControlIds = new Set<string>(
    (trace.interactions ?? []).flatMap((graph) => graph.transitions.map((edge) => edge.controlId)),
  );
  const toNode = (element: CompactElement, depth: number): STDIRNode => {
    // Anak inline yang teksnya ada DI TENGAH induk ("Kiln & Co."): anak tetap
    // menjadi simpul sendiri (gaya aksennya utuh), dan penggal teks SETELAH
    // anak disintesis menjadi node "tail" dari rect text-run TERUKUR — tanpa
    // ini teks ekor induk ("Co.") tumpang tindih dengan anak absolut.
    // Anak di EKOR induk sudah benar apa adanya (hero "yang diingat").
    const parentText = (element.text ?? '').trim();
    const runs = element.runs ?? [];
    const syntheticTails: CompactElement[] = [];
    const childElements = (childrenOf.get(element.id) ?? []).filter((child) => {
      if (element.inline) return true;
      const childText = (child.text ?? '').trim();
      if (!childText || !INLINE_EMPHASIS_TAGS.has((child.tag ?? '').toLowerCase())) return true;
      if (!parentText.includes(childText) || parentText.endsWith(childText)) return true;
      const childRight = child.rect[0] + child.rect[2];
      for (const run of runs) {
        const runText = run.t.trim();
        if (!runText || !parentText.includes(runText)) continue;
        if (run.x < childRight - 2) continue; // hanya penggal SETELAH anak
        const runStyle = styleForTextRun(element.style);
        syntheticTails.push({
          id: `${element.id}__tail${syntheticTails.length}`,
          tag: 'span',
          role: 'typography',
          text: runText,
          rect: [run.x, run.y, run.w, run.h],
          p: element.id,
          states: [],
          ...(runStyle ? { style: runStyle } : {}),
        });
      }
      return true;
    });
    // Kontainer counter/odometer: animasi hitung berbasis WAKTU (bukan scrub) —
    // snapshot statis pada state settle menggantikannya. Anak digit di dalam
    // kotak snapshot disaring agar tidak menggambar ganda dengan gambarnya.
    const counterShots = element.shots ?? [];
    if (counterShots.length > 0) {
      const insideBox = (kid: CompactElement): boolean => {
        const cx = kid.rect[0] + kid.rect[2] / 2;
        const cy = kid.rect[1] + kid.rect[3] / 2;
        return counterShots.some((b) => cx >= b.x - 12 && cx <= b.x + b.w + 12 && cy >= b.y - 12 && cy <= b.y + b.h + 12);
      };
      // Strip digit ("0\n1\n…") panjangnya puluhan karakter — saring lewat
      // pola, bukan panjang; simbol pendek ("+", ".") lewat fallback panjang.
      const isDigitStrip = (kid: CompactElement): boolean => {
        const text = (kid.text ?? '').trim();
        if (text.length === 0) return false;
        if (/^[\d\n.,+%]+$/.test(text)) return true;
        return text.length <= 16;
      };
      for (const kid of childElements) {
        if (insideBox(kid) && isDigitStrip(kid)) counterHiddenIds.add(kid.id);
      }
      counterShots.forEach((shot, index) => {
        childElements.push({
          id: `${element.id}__counter${index}`,
          tag: 'img',
          role: 'media',
          rect: [shot.x, shot.y, shot.w, shot.h],
          src: shot.path,
          p: element.id,
          states: [],
        });
      });
    }
    const ownChildren = [...childElements, ...syntheticTails];
    const inFlowChildren = childElements.filter((child) => !isOutOfFlowElement(child, depth + 1));
    // Inline text runs (`element.inline` with childId) keep children in glyph
    // order via contentSegments. Inferring flex/grid from those children
    // forces them into a column/row and destroys wrapping (Brittany about:
    // "Klaviyo"/"Composer" stacked; layout Δh +76/+260).
    const hasInlineFlowChildren = Boolean(
      element.inline?.some((segment) => 'childId' in segment),
    );
    const layout = !hasInlineFlowChildren && inFlowChildren.length >= 2
      ? inferLayout(inFlowChildren, element.rect)
      : undefined;
    const display = layout?.display;
    const role = mapRole(element, display);
    // Pembawa tipografi: teks sendiri, anak ber-teks, ATAU metrik non-default
    // terukur (fs ≠ 16 / fw ≠ 400). Kasus superhuge: p/a/span kontainer tanpa
    // anak ber-teks langsung (teks lebih dalam / glyph di pseudo) tetap harus
    // mewariskan font-size/weight terukurnya (24px/500) — tanpa ini pewarisan
    // jatuh ke default 16px/400 (45 TYPOGRAPHY_MISMATCH).
    const isTextual =
      element.role === 'heading' ||
      element.role === 'typography' ||
      element.role === 'button' ||
      Boolean(element.text) ||
      childElements.some((child) => Boolean((child.text ?? '').trim())) ||
      (element.style?.fs !== undefined && Math.abs(element.style.fs - 16) > 0.01) ||
      (element.style?.fw !== undefined && element.style.fw !== 400);
    // `style.ff` is omitted by the compact trace when it equals the dominant
    // family.  Reconstruct the effective family explicitly on every text node;
    // otherwise a text child inherits a display face from an animated parent.
    // Canonicalize CSS aliases (e.g. "Portrait Text") to the captured @font-face
    // family (e.g. "Portrait") so the emitted font actually loads.
    const fontFamily = canonicalFamily(element.style?.ff ?? trace.metadata.dominantFontFamily ?? theme.typography.bodyFamily);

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
    // Properti wrap/teks tambahan: hanya nilai aman yang diteruskan.
    const wrapFields: Pick<
      STDIRTypography,
      'fontVariationSettings' | 'wordSpacing' | 'whiteSpace' | 'overflowWrap' | 'hyphens' | 'textWrap'
    > = {};
    const fvs = (element.style?.fvs ?? '').trim();
    if (fvs && fvs !== 'normal' && /^[\w\-,."'\s%()]+$/.test(fvs) && fvs.length <= 200) {
      wrapFields.fontVariationSettings = fvs;
    }
    if (element.style?.wsp !== undefined && Number.isFinite(element.style.wsp)) {
      wrapFields.wordSpacing = element.style.wsp;
    }
    const cleanEnum = (value: string | undefined, allowed: RegExp, max: number): string | undefined => {
      const v = (value ?? '').trim();
      return v && allowed.test(v) && v.length <= max ? v : undefined;
    };
    const whiteSpace = cleanEnum(element.style?.wspace, /^(nowrap|pre|pre-wrap|pre-line|break-spaces)$/, 20);
    if (whiteSpace) wrapFields.whiteSpace = whiteSpace;
    const lhRaw = element.style?.lh;
    const linePxForWrap =
      typeof lhRaw === 'number'
        ? lhRaw * (fontSize ?? 16)
        : typeof lhRaw === 'string' && lhRaw.endsWith('px')
          ? Number.parseFloat(lhRaw)
          : (fontSize ?? 16) * 1.25;
    if (
      !wrapFields.whiteSpace &&
      (childrenOf.get(element.id) ?? []).length === 0 &&
      Boolean(element.text && !element.text.includes('\n')) &&
      element.rect[3] > 0 &&
      Number.isFinite(linePxForWrap) &&
      element.rect[3] <= linePxForWrap * 1.35
    ) {
      wrapFields.whiteSpace = 'nowrap';
    }
    const overflowWrap = cleanEnum(element.style?.ow, /^(break-word|anywhere)$/, 20);
    if (overflowWrap) wrapFields.overflowWrap = overflowWrap;
    const hyphens = cleanEnum(element.style?.hy, /^(auto)$/, 10);
    if (hyphens) wrapFields.hyphens = hyphens;
    const textWrap = cleanEnum(element.style?.tw, /^(nowrap|balance|pretty|stable)$/, 20);
    if (textWrap) wrapFields.textWrap = textWrap;
    const trackingFields: Pick<
      STDIRTypography,
      | 'letterSpacing' | 'textTransform' | 'textAlign'
      | 'fontVariationSettings' | 'wordSpacing' | 'whiteSpace' | 'overflowWrap' | 'hyphens' | 'textWrap'
    > = {
      ...(trackingEm !== undefined ? { letterSpacing: trackingEm } : {}),
      ...(textTransform ? { textTransform } : {}),
      ...(element.ta ? { textAlign: element.ta } : {}),
      ...wrapFields,
    };

    const [x, y, width, height] = element.rect;
    const isPinnedFixed =
      !hasNonViewportFixedCb(element) &&
      ((element.style?.pos !== 'sticky' &&
        element.states.length > 0 &&
        (element.states.length >= 2 || element.style?.pos === 'fixed') &&
        element.states.every((s) => s.p === 1)) ||
        evidenceFixedIds.has(element.id) ||
        (cbAwareActive && fixedRootIds.has(element.id)));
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
          const rawEffectiveLh = element.style?.lh ?? lineHeight;
          const numericLh = typeof rawEffectiveLh === 'number' ? rawEffectiveLh : undefined;
          // STAGE95: single-line inline links/labels (e.g. display:inline <a> with
          // rect.height=26px, fs=26px, lh=1.2 -> 31.2px) become block formatting
          // contexts under position:absolute, inflating box height by +5px. Cap
          // lineHeight to measured rect.height/fontSize when it clearly overshoots
          // a single-line box by > 2px.
          const isSingleLineLeaf =
            Boolean(fontSize && height > 0 && height <= fontSize * 1.35) &&
            !(element.inline && element.inline.length > 0) &&
            Boolean(element.text && !element.text.includes('\n'));
          const effectiveLh =
            isSingleLineLeaf &&
            fontSize &&
            numericLh !== undefined &&
            fontSize * numericLh > height + 2
              ? Math.max(0.85, Math.round((height / fontSize) * 100) / 100)
              : rawEffectiveLh;
          return {
            fontRole,
            fontFamily,
            fontWeight: element.style?.fw ?? 400,
            ...(fontSize
              ? {
                  // STAGE112B: titik tengah 4 desimal — pada lebar viewport probe
                  // nilai ini HARUS mereproduksi font-size terukur (0,83vw dari
                  // 12px/1440 = 11,952px: teks monospace di tepi lebarnya patah).
                  fluidClamp: `clamp(${Math.round(fontSize * 0.8)}px, ${((fontSize / viewportWidth) * 100).toFixed(4)}vw, ${Math.round(fontSize)}px)`,
                }
              : {}),
            ...(effectiveLh !== undefined ? { lineHeight: effectiveLh } : {}),
            ...(element.style?.fk ? { fontKerning: element.style.fk } : {}),
            ...(element.style?.ffs ? { fontFeatureSettings: element.style.ffs } : {}),
            ...trackingFields,
          };
        })()
        : element.text && (trackingEm !== undefined || textTransform !== undefined)
        ? { fontFamily, ...trackingFields }
        // text-align pada KONTAINER tanpa teks sendiri tetap semantik:
        // ia mewarisi ke anak (cara centering strip awards COLLINS bekerja —
        // tanpa ini evaluator F1 melaporkan ALIGNMENT_INVERSION).
        : element.ta
          ? { textAlign: element.ta }
          : undefined;

    // STAGE112A: matriks awal milik elemen sendiri yang translasinya DIKURANGKAN
    // dari inset (arm pra-transform) pada simpul TANPA `paint` (kontainer).
    // Simpul ber-`paint` sudah membawa `paint.transform` statis; kontainer
    // translasi-murni (translateX kolom 248px garonzi, translateY −450px
    // pembungkus kanvas hero polpharmabiologics) sebelumnya hanya bergantung
    // pada track scrub — yang butuh ≥2 state dan tidak dirender pada playhead 0.
    let insetOwnTranslate: Mat2D | null = null;

    const nodeLayout: STDIRLayout | undefined = (() => {
      if (isPinnedFixed) {
        // Y terkunci dari bukti (pvo/states) — rect[1] hanya posisi s=0, dan
        // untuk elemen yang terkunci DI LUAR viewport (menu tertutup, logo
        // tersembunyi) nilainya berbeda (rect −259 vs lock −260, dst.).
        // STAGE115: bila `element.paint` membawa offset translasi non-nol,
        // `visual.transform` akan SELALU mengemisikan `element.paint.transform` —
        // kurangkan `paint.offset` dari inset meski `evidenceFixedY` aktif agar
        // translasi tidak terjumlah dua kali (studioblunt elem_108: [8,40] vs [4,20]).
        const hasPaintTranslate = Boolean(
          element.paint &&
            (Math.abs(element.paint.offset[0]) > 1 || Math.abs(element.paint.offset[1]) > 1),
        );
        const m0Fixed =
          (!evidenceFixedY.has(element.id) || hasPaintTranslate) &&
          (!fixedSubtreeIds.has(element.id) || (cbAwareActive && fixedRootIds.has(element.id))) &&
          element.states[0]?.s === 0
            ? parseMatrix2D(element.states[0]?.t ?? null)
            : null;
        const hasOwnMatrixTranslate = Boolean(
          hasPaintTranslate || (m0Fixed && (Math.abs(m0Fixed.e) > 1 || Math.abs(m0Fixed.f) > 1)),
        );
        const lockedY = evidenceFixedY.get(element.id) ?? y;
        const right = Math.max(0, Math.round(frameWidth - (x + width)));
        const bottom = Math.max(0, Math.round(frameHeight - (lockedY + height)));
        // Fase 4.7: elemen terkunci di TEPI ATAS (nav) di-anchor `top` —
        // anchoring `bottom` hanya benar pada tinggi viewport trace dan
        // melayang salah pada viewport lain (RCI height-sweep). Tinggi
        // dikunci + clip: child in-flow ber-tinggi dokumen dapat men-stretch
        // nav fixed hingga menutupi seluruh halaman (terukur: 6330px).
        // Bila elemen fixed digerakkan oleh matriks transform-nya sendiri
        // (mis. elem_196 ber-translateY 16965→710), jangkarkan di titik asal
        // pra-transform agar translasi tidak terjumlah di atas bottom-[0px].
        const preX = hasPaintTranslate || m0Fixed ? Math.max(0, Math.round(x - (element.paint?.offset[0] ?? m0Fixed?.e ?? 0))) : 0;
        const preY = hasPaintTranslate || m0Fixed ? Math.max(0, Math.round(lockedY - (element.paint?.offset[1] ?? m0Fixed?.f ?? 0))) : 0;
        // STAGE113: klip kotak menjaga turunan in-flow agar tidak meluber ke bawah
        // nav. Tetapi bila ada turunan ter-retensi yang TERUKUR di luar kotak
        // secara HORIZONTAL, sumber asli tidak mengklip (aside 288px dengan kartu
        // nav di x=550 — shopify-winter2026 elem_27): klip justru menghilangkan
        // elemen yang terlihat di referensi. Bukti VERTIKAL tidak mengubah apa
        // pun (konten dokumen di bawah panggung fixed two26, panel howvideo) —
        // klip tetap, tinggi tetap dikunci.
        const spillsHorizontally = (childrenOf.get(element.id) ?? []).some(
          (kid) => kid.rect[0] < x - 1 || kid.rect[0] + kid.rect[2] > x + width + 1,
        );
        const inset = hasOwnMatrixTranslate
          ? `top-[${preY}px] left-[${preX}px]`
          : lockedY < -1
            // STAGE115: elemen fixed yang memang terkunci di koordinat negatif (mis.
            // kursor kustom ber-margin negatif pada [-38, -38]) tidak boleh di-clamp
            // ke top-[0px] left-[0px] (drift pin 38px).
            ? `top-[${Math.round(lockedY)}px] left-[${Math.round(x)}px] h-[${Math.round(height)}px]${spillsHorizontally ? '' : ' overflow-hidden'}`
            : lockedY <= 1
              ? `top-[0px] left-[${Math.max(0, Math.round(x))}px] h-[${Math.round(height)}px]${spillsHorizontally ? '' : ' overflow-hidden'}`
            // Elemen terkunci di PITA ATAS viewport (logo/nav child, APC
            // elem_2 y=31 h=41) ATAU keturunan `position:fixed` di dalam leluhur
            // fixed (blue2purple elem_19/31/37 di dalam nav 140px): anchor TOP,
            // bukan bottom. `bottom-[...]` hanya benar bila containing block =
            // viewport trace; di dalam induk fixed ber-transform (`transform-gpu`)
            // — yang menjadi containing block `position:fixed` descendant — bottom
            // diukur dari kotak INDUK (mis. nav 140px) → panel melayang −760px di
            // atas layar. `top-[lockedY]` benar pada kedua jenis containing block
            // dan pada viewport lain (argumen RCI yang sama dengan cabang tepi-atas).
            : (() => {
                if (lockedY + height <= frameHeight / 2) return true;
                if (fixedSubtreeIds.has(element.id) && !fixedRootIds.has(element.id)) return true;
                for (let cur = element.p; cur; cur = byId.get(cur)?.p) {
                  const anc = byId.get(cur);
                  if (!anc) break;
                  if (fixedRootIds.has(cur) || anc.style?.pos === 'fixed') return true;
                }
                return false;
              })()
              ? `top-[${Math.max(0, Math.round(lockedY))}px] left-[${Math.max(0, Math.round(x))}px]`
              : `bottom-[${bottom}px] right-[${right}px]`;
        // STAGE112A: hanya cabang preX/preY yang mengurangi translasi awal — dan
        // hanya bila TANPA clamp (inset ter-clamp ≠ rect − translasi → statis
        // tidak boleh ditambahkan; perilaku lama dipertahankan di kasus itu).
        if (hasOwnMatrixTranslate && !element.paint && m0Fixed
          && preX === Math.round(x - m0Fixed.e) && preY === Math.round(y - m0Fixed.f)) {
          insetOwnTranslate = m0Fixed;
        }
        const isBgCanvas = isBackgroundFixedCanvasEl(element);
        const fixedZ = isBgCanvas
          ? (depth > 1 ? -1 : Math.max(0, Math.min(9, element.style?.zi ?? 0)))
          : element.style?.zi !== undefined && element.style.zi > 0
            ? Math.max(30, Math.min(999, element.style.zi))
            : 50;
        return {
          position: 'fixed',
          inset,
          zIndex: fixedZ,
          ...(layout ?? {}),
        };
      }
      if (depth === 1) {
        const firstState = element.states[0];
        const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
        const layoutX = Math.round(x - (element.paint?.offset[0] ?? m0?.e ?? 0));
        const layoutYRaw = Math.round(y - (element.paint?.offset[1] ?? m0?.f ?? 0));
        // Bedah shelf mux (lock v14): inset di sini adalah kotak PRA-transform
        // (M2 mengurangi translasi awal). Clamp `docH − height` dan
        // right-anchor ditulis untuk kotak pasca-transform — untuk elemen
        // ber-transform keduanya salah: clamp memenggal kolom 2728 px
        // sebesar 557 px (4636 → 4079); right-anchor melempar strip 19880 px
        // ke luar layar (left-949 tepat → right-0 salah). Elemen
        // ber-transform (|e|>0,5 atau |f|>0,5) memakai inset mentah
        // (render = inset + transform = posisi dokumen eksak); sisanya
        // berperilaku lama (nol perubahan di luar kasus ini).
        const hasOwnTransform = element.paint
          ? element.paint.offset.some(value => Math.abs(value) > 0.01)
          : Boolean(m0 && (Math.abs(m0.e) > 0.5 || Math.abs(m0.f) > 0.5));
        // STAGE74: VALIDASI TINGGI — bila tinggi dokumen referensi ≈ viewport
        // (indikasi scroll-container tidak terdeteksi → probe mengukur posisi
        // sama sepanjang sweep), JANGAN clamp koordinat. Clamp pada tinggi
        // yang salah memampatkan seluruh layout (kasus Lenis: docH=900,
        // elemen asli 2.470–8.183px dipaksa ke 660–708px → teks bertumpuk).
        const docHeight = trace.metadata.totalScrollHeight;
        const viewportH = trace.metadata.viewport?.[1] ?? 900;
        const heightSuspicious = docHeight > 0 && docHeight <= viewportH * 1.2;
        const maxLayoutY = heightSuspicious ? Infinity : Math.max(0, docHeight - height);
        const layoutY = hasOwnTransform
          ? Math.max(0, layoutYRaw)
          : Math.min(Math.max(0, layoutYRaw), maxLayoutY);
        // STAGE112A: layoutX/layoutY di sini pra-transform (mengurangi paint.offset
        // / translasi matriks awal) → kontainer tanpa paint membutuhkan transform
        // statis agar pose s=0 tidak melor. Hanya bila inset TIDAK ter-clamp
        // (clamp membuat inset ≠ rect − translasi; di sana perilaku lama dipertahankan).
        if (!element.paint && layoutX >= 0 && layoutY === layoutYRaw) insetOwnTranslate = m0;
        // Catat bila clamp dilewati karena tinggi mencurigakan.
        if (heightSuspicious && layoutYRaw > docHeight) {
          console.warn(`[build-stdir] PERINGATAN: docH=${docHeight} ≈ viewport (${viewportH}); elemen y=${layoutYRaw} TIDAK di-clamp (kemungkinan scroll-container tidak terdeteksi oleh probe)`);
        }
        // Kotak yang berawal di tepi kiri tetap dijangkar kiri: kotak full-bleed
        // (100vw > lebar layout) dijangkar kanan akan keluar ke x negatif.
        // (Elemen ber-transform dikecualikan — lihat komentar clamp di atas.)
        const isRightAligned = !hasOwnTransform && layoutX > 0 && layoutX + width >= frameWidth - 100;
        const topInset = `top-[${Math.max(0, layoutY)}px]`;
        const horizInset = isRightAligned
          ? `right-[${Math.max(0, frameWidth - (layoutX + width))}px]`
          : `left-[${Math.max(0, layoutX)}px]`;
        // Kontainer halaman (main/wrapper setinggi dokumen) tidak boleh z-10
        // pada situs tanpa kanvas latar fixed (agar tak menutupi nav non-fixed),
        // TETAPI bila ada kanvas latar fixed layar penuh (z-0), kontainer
        // halaman WAJIB z-10 supaya teks/interaksi berada DI ATAS kanvas latar
        // namun tetap DI BAWAH nav fixed (z-50).
        const isPageContainer =
          width >= frameWidth * 0.8 && height >= (trace.metadata.totalScrollHeight ?? 0) * 0.8;
        const pageContainerZ = hasBackgroundFixedCanvas ? 10 : 0;
        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: isPageContainer
            ? pageContainerZ
            : element.role === 'button'
              ? 20
              : isHeroCanvas || isHeroAnchor
                ? 0
                : element.style?.zi !== undefined && element.style.zi >= 0
                  ? Math.min(40, Math.max(hasBackgroundFixedCanvas ? 10 : 0, element.style.zi))
                  : 10,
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
        // STAGE112A: inset pra-transform (mengurangi translasi matriks awal) —
        // hanya bila tidak ter-clamp ke 0 (lihat cabang depth-1).
        if (!element.paint && layoutX >= 0 && layoutY >= 0) insetOwnTranslate = m0;

        // Kotak yang berawal di tepi kiri tetap dijangkar kiri: kotak full-bleed
        // (100vw > lebar layout) dijangkar kanan akan keluar ke x negatif.
        const isRightAligned = layoutX > 0 && layoutX + width >= frameWidth - 100;
        const topInset = `top-[${Math.max(0, layoutY)}px]`;
        const horizInset = isRightAligned
          ? `right-[${Math.max(0, frameWidth - (layoutX + width))}px]`
          : `left-[${Math.max(0, layoutX)}px]`;

        return {
          position: 'absolute',
          inset: `${topInset} ${horizInset}`,
          zIndex: element.role === 'button' ? 20 : 10,
          ...(layout ?? {}),
        };
      }
      // STAGE108: panggung full-viewport pada driver transform-scroll di-pin ke viewport
      // + overflow-x hidden (kartu off-screen tidak men-spill). Root tetap minHeight
      // = totalScrollHeight (lantai dokumen STAGE101) sehingga window.scrollY penuh.
      if (transformStageIds.has(element.id)) {
        return {
          ...(layout ?? {}),
          position: 'fixed',
          inset: 'left-[0px] top-[0px]',
          overflowX: 'hidden',
          zIndex: element.style?.zi ?? 0,
        };
      }
      if (layoutMode === 'measured' && (width > 0 || height > 0)) {
        const isStickyStageCurtain =
          element.style?.zi === undefined &&
          Boolean(element.p && stickyInfo.has(element.p)) &&
          width >= frameWidth * 0.8 &&
          height >= frameHeight * 0.8 &&
          element.states.some((s, i) => i > 0 && s.v === 0 && typeof s.y === 'number' && s.y >= 0 && s.y < 100);
        // STAGE112A: salin persis kondisi pengurangan di measuredInset (arm
        // pra-transform + state pertama s=0) agar statis dan inset seijinan.
        if (!element.paint) {
          insetOwnTranslate =
            (options.measuredInset ?? 'pre-transform') === 'pre-transform' && element.states[0]?.s === 0
              ? parseMatrix2D(element.states[0]?.t ?? null)
              : null;
        }
        return {
          position: 'absolute',
          inset: measuredInset(element) ?? undefined,
          ...(element.style?.zi !== undefined
            ? { zIndex: element.style.zi }
            : isStickyStageCurtain
              ? { zIndex: 40 }
              : {}),
          ...(layout ?? {}),
        };
      }
      // STAGE128A: `<svg>` 0×0 pembawa definisi dokumen (`<filter id="…">`,
      // `<clipPath id="…">`, `<mask id="…">`) diposisikan absolut 0,0 agar tidak
      // menggeser gap/flow saudara di dalam kontainer flex sambil tetap aktif di DOM.
      if (
        layoutMode === 'measured' &&
        width === 0 &&
        height === 0 &&
        element.svg &&
        /<(?:filter|clipPath|mask)\b[^>]*\bid\s*=/i.test(element.svg)
      ) {
        return {
          position: 'absolute',
          inset: 'left-[0px] top-[0px]',
          ...(layout ?? {}),
        };
      }
      return layout;
    })();

    const sizing: STDIRNode['sizing'] | undefined = (() => {
      if (layoutMode === 'measured' && (width > 0 || height > 0)) {
        const rect = designRect(element);
        // Fase G sticky: kompensasi posisi statis (atas-konten induk + saudara
        // sticky sebelumnya, pra-hitung di stickyMt) ke posisi dokumen agar
        // fase pra-kunci tepat; `top` inset = level kunci.
        let stickyOffY: string | undefined;
        let stickyOffX: string | undefined;
        if (stickyInfo.has(element.id) && !stickyInertIds.has(element.id)) {
          const parent = element.p ? byId.get(element.p) : undefined;
          const parentRect: [number, number, number, number] = parent ? designRect(parent) : [0, 0, 0, 0];
          const offY = stickyMt.get(element.id) ?? Math.round(rect[1] - parentRect[1]);
          const offX = Math.round(rect[0] - parentRect[0]);
          if (offY !== 0) stickyOffY = `${offY}px`;
          if (offX !== 0) stickyOffX = `${offX}px`;
        }
        // Pruned SplitText / word-mask bleed recovery: an overflow-clip/hidden leaf
        // text span with symmetric negative bleed margins (-M on all 4 sides) and
        // no own padding had its inner positive-padding (+M) text wrapper pruned.
        // Restore border-box padding = |margin| when rect height accommodates 2*|mt|
        // so glyph baselines align with unpruned siblings without changing outer bbox.
        const bleedPadding = (() => {
          const st = element.style;
          if (!st || (childrenOf.get(element.id)?.length ?? 0) > 0 || !(element.text ?? '').trim()) return null;
          if (st.ov !== 'clip' && st.ov !== 'hidden') return null;
          if (st.pt || st.pb || st.pl || st.pr) return null;
          const parseNeg = (v?: string): number | null => {
            if (!v) return null;
            const n = Number.parseFloat(v);
            return Number.isFinite(n) && n < -1 ? Math.abs(n) : null;
          };
          const mt = parseNeg(st.mt);
          const mb = parseNeg(st.mb);
          const ml = parseNeg(st.ml);
          const mr = parseNeg(st.mr);
          if (mt === null || mb === null || ml === null || mr === null) return null;
          if (Math.abs(mt - mb) > 1 || Math.abs(ml - mr) > 1) return null;
          const lineH = typeof st.lh === 'number' ? (st.fs ?? 0) * st.lh : (Number.parseFloat(st.lh ?? '') || (st.fs ?? 0));
          if (lineH > 0 && rect[3] < lineH + mt + mb - 4) return null;
          return {
            paddingTop: `${Math.round(mt * 100) / 100}px`,
            paddingBottom: `${Math.round(mb * 100) / 100}px`,
            paddingLeft: `${Math.round(ml * 100) / 100}px`,
            paddingRight: `${Math.round(mr * 100) / 100}px`,
          };
        })();
        return {
          ...(rect[2] > 0 ? { width: `${rect[2]}px` } : {}),
          ...(rect[3] > 0 ? { minHeight: `${rect[3]}px` } : {}),
          // Padding terukur (border-box): inset konten di dalam kotak luar
          // terukur — chip inline px-2 = lebar teks + padding (linear
          // elem_93: 105px live vs 92,5px tanpa padding).
          ...(element.style?.pt ? { paddingTop: element.style.pt } : bleedPadding ? { paddingTop: bleedPadding.paddingTop } : {}),
          ...(element.style?.pb ? { paddingBottom: element.style.pb } : bleedPadding ? { paddingBottom: bleedPadding.paddingBottom } : {}),
          ...(element.style?.pl ? { paddingLeft: element.style.pl } : bleedPadding ? { paddingLeft: bleedPadding.paddingLeft } : {}),
          ...(element.style?.pr ? { paddingRight: element.style.pr } : bleedPadding ? { paddingRight: bleedPadding.paddingRight } : {}),
          ...(element.hscroll && element.hscroll.sw > rect[2]
            ? { scrollExtent: `${Math.round(element.hscroll.sw * 10) / 10}px` }
            : {}),
          ...(stickyOffY ? { offsetY: stickyOffY } : {}),
          ...(stickyOffX ? { offsetX: stickyOffX } : {}),
          // Margin TIDAK dipetakan di jalur absolut: kotak absolut ditempatkan
          // dari rect terukur — margin terukur sudah tercakup dalam offset
          // kompensasi; meng-emisi keduanya menggeser kotak sebanyak margin
          // (regresi brittany 62/1 → 58/5, lume 40/1 → 38/3). Margin mengalir
          // HANYA untuk anak inline (jalur inlineEmbed di bawah).
        };
      }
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

    const trigCoversOpacity = (() => {
      const trig = element.trig;
      if (!trig) return false;
      return trig.prop === 'all' || trig.prop.includes('opacity') || Boolean(trig.props?.['opacity']);
    })();
    const visual: STDIRNode['visual'] | undefined = (() => {
      const s0 = element.states[0]?.s === 0 ? element.states[0] : undefined;
      let color = normalizeCssColorValue(s0?.col ?? element.style?.c);
      const background = normalizeCssColorValue(s0?.bg ?? element.style?.bg);
      const mediaVisual = element.role === 'media' ||
        ['img', 'video', 'picture', 'svg', 'canvas', 'model-viewer', 'mux-player', 'mux-video'].includes(element.tag.toLowerCase());
      // Computed `color` on media/SVG hosts is normally inherited CSS state,
      // not painted pixels.  Carry an explicit suppression bit so the compiler
      // does not turn an inherited arrow color into a text-color utility.
      if (mediaVisual) color = undefined;
      const ax0 = element.states[0]?.ax;
      const initialTransform = (() => {
        // Snapshot matrix and border box belong to the SAME frame. Later
        // scroll samples may catch a different phase of an autonomous loop.
        if (element.paint) return element.paint.transform;
        if (ax0) {
          const parts: string[] = [];
          if (ax0.t && ax0.t.some((v) => Math.abs(v) > 0.01)) parts.push(`translate3d(${ax0.t[0]}px, ${ax0.t[1]}px, ${ax0.t[2]}px)`);
          if (ax0.s && ax0.s.some((v) => Math.abs(v - 1) > 0.001)) parts.push(`scale3d(${ax0.s[0]}, ${ax0.s[1]}, ${ax0.s[2]})`);
          if (ax0.r && ax0.r.some((v) => Math.abs(v) > 0.01)) parts.push(`rotateX(${ax0.r[0]}deg) rotateY(${ax0.r[1]}deg) rotateZ(${ax0.r[2]}deg)`);
          if (ax0.k && ax0.k.some((v) => Math.abs(v) > 0.001)) parts.push(`skew(${ax0.k[0]}deg, ${ax0.k[1]}deg)`);
          return parts.length > 0 ? parts.join(' ') : undefined;
        }
        // Rotasi/skala STATIS tanpa kanal anchor: blok warna hero yang di-rotate
        // (diamond `js-square`) hanya punya matriks di states[0]. Tanpa replay,
        // bentuknya kembali menjadi kotak — beda dari referensi.
        const staticMatrix = element.states[0]?.t ? parseMatrix2D(element.states[0]?.t ?? null) : null;
        if (
          staticMatrix &&
          (Math.abs(staticMatrix.a - 1) > 0.01 || Math.abs(staticMatrix.b) > 0.01 ||
            Math.abs(staticMatrix.c) > 0.01 || Math.abs(staticMatrix.d - 1) > 0.01)
        ) {
          return element.states[0]?.t ?? undefined;
        }
        return undefined;
      })();

      // TIDAK ada contrast guard di sini: warna terukur adalah kebenaran
      // rekonstruksi. Dua guard lama (hero-foreground → putih, dan
      // kontras-vs-bg-sendiri) terbukti merusak fidelity pada situs nyata:
      // teks nav #042a22 di atas langit terang dan teks dialog #333333 di
      // atas putih sama-sama ditulis ulang menjadi #ffffff (tak terbaca),
      // karena guard mengasumsikan foreground hero selalu di atas media gelap.
      // Warna terukur selalu menang; keterbacaan adalah keputusan desain
      // sumber, bukan rekayasa ulang pipeline.

      const visual: STDIRNode['visual'] = {};
      if (element.paint) {
        visual.transformOrigin = element.paint.origin;
      } else {
        const m0Scale = element.states[0]?.s === 0 ? parseMatrix2D(element.states[0]?.t ?? null) : null;
        if (
          m0Scale &&
          Math.abs(m0Scale.b) <= 0.01 &&
          Math.abs(m0Scale.c) <= 0.01 &&
          (Math.abs(Math.abs(m0Scale.a) - 1) > 0.02 || Math.abs(Math.abs(m0Scale.d) - 1) > 0.02)
        ) {
          visual.transformOrigin = '0px 0px';
        }
      }
      if (element.style?.va) visual.verticalAlign = element.style.va;
      if (element.style?.brw) visual.borderRightWidth = `${element.style.brw}px`;
      if (element.style?.brc) visual.borderRightColor = element.style.brc;
      if (element.style?.bbw) visual.borderBottomWidth = `${element.style.bbw}px`;
      if (element.style?.bbc) visual.borderBottomColor = element.style.bbc;
      if (element.style?.bgs) visual.backgroundSize = element.style.bgs;
      if (element.style?.bgp) visual.backgroundPosition = element.style.bgp;
      if (element.style?.bgr) visual.backgroundRepeat = element.style.bgr;
      if (color) visual.color = color;
      if (background) visual.background = background;
      // Teks outline terukur (marquee moremedia): stroke + fill transparan.
      // Tanpa ini glyph digambar solid dengan warna warisan induk.
      if (element.style?.tsw && element.style.tsc) {
        visual.textStroke = `${element.style.tsw}px ${element.style.tsc}`;
      }
      // STAGE115: `-webkit-text-fill-color: transparent` hanya valid bila disertai
      // `textStroke` (teks outline) ATAU `backgroundImage` (teks gradien `background-clip: text`).
      // Tanpa keduanya, browser merender teks 100% tak terlihat.
      if (element.style?.tfc === 'transparent' && (visual.textStroke || element.style?.bgi)) {
        visual.textFill = 'transparent';
      }
      // Kotak media terukur: kunci rasio agar <img> tidak melar mengikuti
      // rasio intrinsik berkas (superhuge: box 481×414 → render 481×1562).
      if (
        (element.role === 'media' || element.tag === 'canvas') &&
        element.rect[2] > 0 &&
        element.rect[3] > 0
      ) {
        visual.aspectRatio = `${Math.round(element.rect[2])} / ${Math.round(element.rect[3])}`;
      }
      if (mediaVisual) visual.suppressColor = true;
      const initialClip = element.clip ?? element.states[0]?.clip;
      if (initialClip) visual.clipPath = initialClip;
      // Aksen garis terukur (border-left/top solid): rule editorial & hairline
      // pemisah seksi; tanpa ini aksen referensi hilang di halaman generated.
      if (element.style?.blw) visual.borderLeftWidth = `${element.style.blw}px`;
      if (element.style?.blc) visual.borderLeftColor = element.style.blc;
      if (element.style?.blds) visual.borderLeftStyle = element.style.blds;
      if (element.style?.btw) visual.borderTopWidth = `${element.style.btw}px`;
      if (element.style?.btc) visual.borderTopColor = element.style.btc;
      if (element.style?.btds) visual.borderTopStyle = element.style.btds;
      if (element.style?.brds) visual.borderRightStyle = element.style.brds;
      if (element.style?.bbds) visual.borderBottomStyle = element.style.bbds;
      // buang descriptor srcset ("... 525w"); url absolut dipetakan ke aset
      // tertangkap (/assets/media/…) bila ada — foto ikut terekonstruksi offline.
      const localizeMediaUrl = (raw: string): string => {
        const url = raw.trim().split(/\s+/)[0]!;
        if (url.startsWith('data:')) return url;
        if (url.startsWith('assets/')) return `/${url}`;
        let resolved: string;
        try { resolved = new URL(url, trace.metadata.url).href; } catch { return url; }
        const exact = capturedMedia.get(url) ?? capturedMedia.get(url.split('?')[0] ?? url);
        // STAGE115: situs SPA dengan `<base href="/">` di rute dalam (mis. `/story/slug`)
        // sering menulis atribut relatif `media/t/foo.jpg` yang di browser resolve ke
        // `${siteOrigin}/media/t/foo.jpg`, bukan `${siteOrigin}/story/media/t/foo.jpg`.
        const originCandidate =
          !exact && siteOrigin && !/^https?:|^\/\//i.test(url)
            ? `${siteOrigin}${url.startsWith('/') ? url : `/${url}`}`
            : null;
        const byOrigin = originCandidate
          ? capturedMedia.get(originCandidate) ??
            capturedMedia.get(originCandidate.split('?')[0] ?? '')
          : undefined;
        const base = capturedMedia.get(resolved) ?? exact ?? byOrigin;
        if (base) return `/assets/media/${base}`;
        if (capturedMediaByHash.size > 0 && /^https?:/i.test(resolved)) {
          const hFull = createHash('sha256').update(resolved).digest('hex').slice(0, 12);
          const stripped = resolved.split('?')[0] ?? resolved;
          const hStrip = stripped !== resolved ? createHash('sha256').update(stripped).digest('hex').slice(0, 12) : '';
          const diskHit = capturedMediaByHash.get(hFull) ?? (hStrip ? capturedMediaByHash.get(hStrip) : undefined);
          if (diskHit) return `/assets/media/${diskHit}`;
        }
        // URL mutlak / data-URI lolos apa adanya.
        if (/^https?:/i.test(resolved)) return resolved;
        // Root-relative WAJIB diabsolutkan ke origin situs target: jika tidak,
        // ia di-resolve ke server demo dan 404 (SPA-fallback text/html).
        if (url.startsWith('/')) return siteOrigin ? `${siteOrigin}${url}` : url;
        // Path aset relatif hasil snapshot (assets/media/….png).
        if (url.startsWith('assets/')) return `/${url}`;
        return '';
      };
      // background-image terukur: gradient apa adanya; url() absolut/relatif
      // dipetakan lewat localizeMediaUrl ke /assets/media/… agar foto CSS
      // ikut terekonstruksi offline tanpa bergantung situs sumber.
      if (element.style?.bgi) {
        visual.backgroundImage = element.style.bgi.replace(
          /url\((["']?)([^"')]+)\1\)/g,
          (match: string, _quote: string, url: string) => {
            const localized = localizeMediaUrl(url);
            return localized && localized !== url ? `url('${localized}')` : match;
          },
        );
      }
      // Konten dclip terukur (figure memotong vessel yang lebih besar).
      // clip vs hidden dibedakan: clip tidak menciptakan scroll container,
      // sehingga sticky keturunannya tetap menempel ke viewport (pudding
      // elem_4: `clip` diratakan ke hidden dulu → sticky stage di-clamp,
      // konten bergeser +128px persis).
      if (element.style?.ov === 'clip') visual.overflowClip = true;
      else if (element.style?.ov === 'hidden') visual.overflowHidden = true;
      // Radius elips terukur (vessel) — bentuk ikut terekonstruksi.
      if (element.style?.brs) visual.borderRadius = element.style.brs;
      // Efek komposit terukur (glassmorphism backdrop-filter, blur filter, blend-mode, pointer-events, 3D):
      if (element.style?.flt) visual.filter = element.style.flt;
      if (element.style?.bflt) visual.backdropFilter = element.style.bflt;
      if (element.style?.bsh) visual.boxShadow = element.style.bsh;
      if (element.style?.tsh) visual.textShadow = element.style.tsh;
      // STAGE95: when a difference/exclusion header flips its own text color from
      // light (>0.7) to dark (<0.2) across scroll, keeping static mix-blend-mode:difference
      // mathematically inverts #000000 to invisible #ffffff over white sections.
      const startLum = element.style?.c ? relativeLuminance(element.style.c) : null;
      const hasLightToDarkColorFlip =
        (element.style?.mbm === 'difference' || element.style?.mbm === 'exclusion') &&
        startLum !== null &&
        startLum > 0.7 &&
        (element.states ?? []).some((s) => typeof s.col === 'string' && (relativeLuminance(s.col) ?? 1) < 0.2);
      if (element.style?.mbm && !hasLightToDarkColorFlip) visual.mixBlendMode = element.style.mbm;
      if ((element.style?.pe === 'none' || isBackgroundFixedCanvasEl(element)) && !interactionControlIds.has(element.id)) visual.pointerEvents = 'none';
      if (element.style?.persp) visual.perspective = element.style.persp;
      if (element.style?.tstyle === 'preserve-3d') visual.transformStyle = 'preserve-3d';
      // KANAL BER-TRIGGER: nilai statis DIPERTAHANKAN — referensi MENAHAN
      // keadaan awal (rotateX 50°, opacity 0,044) sampai reveal; trigger lalu
      // menganimasikannya ke nilai akhir. immediateRender:false di runtime
      // mencegah GSAP menimpa sebelum picu (uji fisika: hero 1,0665@f=0,10 ✓).
      if (initialTransform) visual.transform = initialTransform;
      else if (
        // STAGE112A: translasi-murni matriks awal yang dikurangkan dari inset.
        // Root sticky tidak disentuh: inset-nya ditimpa `top-[kunci]` +
        // kompensasi offsetY dari rect pasca-transform (translasi sudah
        // tercakup di sana).
        insetOwnTranslate &&
        !(stickyInfo.has(element.id) && !stickyInertIds.has(element.id))
      ) {
        const ownTranslate = staticTranslateOfTransform(element.states[0]?.t);
        if (ownTranslate) visual.transform = element.states[0]!.t;
      }
      if (trigCoversOpacity) {
        const fromO = trigNowFromTo(element)?.['opacity']?.[0] ?? element.states[0]?.o;
        if (fromO !== undefined && Math.abs(fromO - 1) > 0.01) visual.opacity = fromO;
      }
      // Varian tersembunyi (mis. logo is-light yang menunggu tema gelap):
      // opacity 0 sepanjang trajektori → render transparan, bukan tampak.
      // Catatan: st.o bernilai undefined ketika opacity = 1 (delta encoding),
      // sehingga seluruh element.states wajib diperiksa (bukan hanya st.o !== undefined).
      {
        if (element.states.length >= 2 && element.states.every((st) => (st.o ?? 1) < 0.05)) {
          visual.opacity = 0;
        }
      }
      // STAGE113: pasangan crossfade di rect identik (kedua sisi opacity 1 di
      // sebagian state, 0 di lainnya). Aturan STAGE104 coalescing hanya
      // menggabungkan media rect-identik TANPA state; pasangan ini punya
      // state → keduanya dirender dan saling menumpuk. Ambil kanonik =
      // kemunculan pertama (DOM order), sembunyikan sisanya (opacity 0, node
      // tetap ada untuk kontrak layout) — pola dupMediaHiddenIds.
      if (crossfadePairHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      const hasFixedAncestor = (() => {
        let cur: CompactElement | undefined = element;
        while (cur) {
          if (cur.style?.pos === 'fixed' || fixedSubtreeIds.has(cur.id)) return true;
          cur = cur.p ? byId.get(cur.p) : undefined;
        }
        return false;
      })();
      if (
        hasFixedAncestor &&
        !interactionControlIds.has(element.id) &&
        elements.some((el) => el.states.length >= 3) &&
        ((element.states.length === 1 && element.states[0]?.s === 0 && !element.pvo && !element.pvc) ||
          (element.states.length > 0 && element.states.every((st) => st.v === 0 && (st.o ?? 1) < 0.05)))
      ) {
        visual.opacity = 0;
        visual.pointerEvents = 'none';
      }
      // Digit odometer yang digantikan snapshot counter: simpul tetap ada
      // (kontrak evaluator) tapi tidak menggambar.
      if (counterHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      // STAGE104: media duplikat rect-identik (hover-swap) — opacity 0, node tetap ada.
      if (dupMediaHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      // STAGE97: descendant parsial di bawah kontainer denseRaster yang
      // mengikat raster — tetap menjadi simpul (kontrak evaluator) tapi tidak
      // menggambar di atas snapshot (pola sama dengan counterHiddenIds: opacity
      // saja, pointer-events dipertahankan agar node interaktif tetap bisa diprobing).
      if (denseHiddenIds.has(element.id)) {
        visual.opacity = 0;
      }
      // STAGE112B: sub-pohon tersembunyi-gaya — simpul tetap ada (kontrak
      // layout evaluator) tetapi tidak digambar, persis sumbernya.
      if (styleHiddenIds.has(element.id)) {
        visual.visibility = 'hidden';
      }
      // Snapshot canvas & svg-raster (konten dinamis JS/chart d3): dirender
      // sebagai <img>/latar statis dari snapshot terukur, atau multi-phase
      // crossfade bila kontennya berubah melintasi scroll (`canvasFrames`).
      // Svg besar tak ter-capture markup (batas 8KB) — raster-nya adalah
      // bukti terukurnya (pudding elem_148).
      if ((element.tag === 'canvas' || element.tag === 'svg' || denseBoundIds.has(element.id)) && element.shot && !element.src) {
        // Guard against cleared / alpha-lost WebGL drawing buffers (`preserveDrawingBuffer: false`
        // or opaque-black clear backing store with no CSS bg on a bright light page).
        const groundLuma = relativeLuminance(theme.colors.ground);
        const skipClearedCanvas =
          element.tag === 'canvas' &&
          Boolean(options.slugDir) &&
          groundLuma > 0.2 &&
          isClearedOpaqueBlackPng(path.resolve(options.slugDir!, element.shot), {
            allowAlphaLostBlackCanvas: !element.style?.bg && groundLuma > 0.7,
          });
        if (!skipClearedCanvas) {
          visual.src = localizeMediaUrl(element.shot);
          // STAGE114 (B4): crop dipertahankan apa adanya ke visual (diteruskan ke generator).
          if (element.shotCrop) visual.shotCrop = element.shotCrop;
        }
      }
      // STAGE109: kontainer denseRaster (showcase) boleh juga multi-phase — kontennya bisa
      // berubah fase antar stop (clerk); binding sama seperti canvas/svg.
      if ((element.tag === 'canvas' || element.tag === 'svg' || element.tag === 'video' || denseBoundIds.has(element.id)) && element.canvasFrames && element.canvasFrames.length >= 2) {
        const settledGeoms = trace.metadata.settledGeometry ?? [];
        const frameInViewport = (frameProgress: number): boolean => {
          // Only filter frames when measured settledGeometry proves the element
          // was outside the viewport at that scroll stop (zero guessing on legacy traces).
          if (settledGeoms.length < 2) return true;
          const matched = settledGeoms.find(
            (sample) =>
              (frameProgress > 1 && Math.abs(sample.scrollY - frameProgress) <= 120) ||
              (frameProgress <= 1 && Math.abs(sample.progress - frameProgress) <= 0.02),
          );
          const box = matched?.boxes?.[element.id]?.rendered;
          if (!box) return true;
          return box[1] + box[3] > 20 && box[1] < viewportHeight - 20;
        };
        const frameIsClearedTransparent = (framePath: string): boolean => {
          if (element.tag !== 'canvas' || !options.slugDir) return false;
          const abs = path.resolve(options.slugDir, framePath);
          if (!existsSync(abs)) return false;
          const stats = decodePngPixelStats(readFileSync(abs));
          return isCanvasPngTransparent(stats);
        };
        const frames = element.canvasFrames
          .filter((frame) => frameInViewport(frame.progress) && !frameIsClearedTransparent(frame.path))
          .map((frame) => ({
            progress: frame.progress,
            src: localizeMediaUrl(frame.path),
            // STAGE114 (B4): crop frame dipertahankan apa adanya.
            ...(frame.crop ? { crop: frame.crop } : {}),
          }))
          .filter((frame) => Boolean(frame.src));
        if (frames.length >= 2) {
          visual.canvasFrames = frames;
        } else if (frames.length === 1 && element.tag !== 'video') {
          // STAGE109 + STAGE122: satu frame sah tersisa (sisanya off-screen atau
          // buffer WebGL kosong transparan) → pakai sebagai src kanonik agar
          // kanvas tidak crossfade ke bingkai kosong.
          visual.src = frames[0]!.src;
        }
      }
      if (element.src) {
        const localized = localizeMediaUrl(element.src);
        // STAGE120C: <iframe> pihak ketiga yang gagal dilokalisasi (URL eksternal
        // http(s):// seperti Stripe Express Checkout) tidak boleh diikat mentah —
        // memicu kebocoran jaringan & kegagalan HTTP/MIME di preview offline.
        const isExternalIframe = element.tag === 'iframe' && /^https?:\/\//i.test(localized ?? '');
        if (localized && !isExternalIframe) visual.src = localized;
      }
      // R-B: video yang sumbernya tetap intermediate (HLS/mov tidak
      // terlokalisasi ke aset mp4) = TIDAK decodable offline — deklarasikan
      // eksplisit (poster), jangan diam-diam mengikat URL eksternal.
      if (element.tag === 'video' && typeof visual.src === 'string' && /\.(m3u8|mov|ts)(?:[?#]|$)/i.test(visual.src)) {
        visual.mediaDecode = 'unsupported';
      }
      // F2/F3: svg inline → data-URI. xmlns wajib (tanpanya <img> menolak
      // memuat), width/height wajib (tanpanya naturalWidth = 0).
      if (element.svg && !element.src) {
        const head = element.svg.split('>', 1)[0] ?? '';
        let body = element.svg;
        // (1) Entitas HTML bernama ditolak parser XML image/svg+xml: &nbsp;
        // hasil serialisasi HTML membuat naturalWidth = 0 (marquee hero
        // two26). Petakan ke bentuk numerik; lima entitas XML inti dibiarkan.
        body = body.replace(/&([a-zA-Z]+);/g, (match: string, name: string) => {
          if (/^(amp|lt|gt|apos|quot)$/i.test(name)) return match;
          const named: Record<string, string> = {
            nbsp: '&#160;', copy: '&#169;', reg: '&#174;', trade: '&#8482;',
            mdash: '&#8212;', ndash: '&#8211;', hellip: '&#8230;',
            rsquo: '&#8217;', lsquo: '&#8216;', rdquo: '&#8221;', ldquo: '&#8220;',
          };
          return named[name.toLowerCase()] ?? match;
        });
        // (2) <image href="https://..."> di dalam <img src="data:image/svg+xml">
        // TIDAK PERNAH dimuat — SVG-in-img terisolasi dari subresource apa pun
        // (mask kartu two26: 6 hover jpeg tertangkap tapi tak ter-load).
        // Simpul ini dirender INLINE dengan href terlokalisi; lihat
        // svgInline di react-generator.
        const hasExternalSubresource = /<(?:xlink:)?image[^>]*href="https?:\/\//i.test(body);
        // STAGE128A: <svg> pembawa definisi bercakupan dokumen (<filter id="…">,
        // <clipPath id="…">, <mask id="…">) wajib dirender INLINE — <img
        // src="data:image/svg+xml"> mengisolasi #id dari dokumen induk sehingga
        // `filter: url("#goo")` / `clip-path: url("#…")` di elemen lain gagal
        // ter-resolve.
        const hasDocumentScopedDefs = /<(?:filter|clipPath|mask)\b[^>]*\bid\s*=/i.test(body);
        if (hasExternalSubresource || hasDocumentScopedDefs) {
          body = body.replace(/((?:xlink:)?href=")(https?:\/\/[^"]+)(")/g, (match: string, pre: string, url: string, post: string) => {
            const localized = localizeMediaUrl(url);
            return localized.startsWith('/assets/media/') || localized.startsWith('data:') ? `${pre}${localized}${post}` : match;
          });
          visual.svgInline = body;
          if (hasDocumentScopedDefs && element.rect[2] === 0 && element.rect[3] === 0) {
            visual.pointerEvents = 'none';
            visual.overflowHidden = true;
          }
        } else {
          // Prefiks xlink tanpa deklarasi: parser HTML menoleransi, parser
          // XML image/svg+xml fatal ("Namespace prefix xlink is not
          // defined" — textPath marquee hero two26).
          if (/xlink:/.test(body) && !/xmlns:xlink=/.test(body)) {
            body = body.replace('<svg', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
          }
          if (!/\sxmlns\s*=/.test(head)) body = body.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
          if (!/\swidth\s*=/.test(head)) {
            body = body.replace('<svg', `<svg width="${Math.round(element.rect[2] * 100) / 100}"`);
          }
          if (!/\sheight\s*=/.test(head)) {
            body = body.replace('<svg', `<svg height="${Math.round(element.rect[3] * 100) / 100}"`);
          }
          visual.src = 'data:image/svg+xml,' + encodeURIComponent(body);
        }
      }
      // Kontrak videoFreeze (dimensi waktu): poster beku (frame @0.5 dtk dari
      // probe) adalah bingkai kanonik — dirender sebagai <img>; video hidup
      // autoplay-loop tidak dapat direkonstruksi secara deterministik
      // (cuberto: framenya berbeda antara lengan referensi dan kandidat).
      if (trace.metadata?.videoFreeze && (element.mediaType === 'video' || element.tag === 'video') && element.poster) {
        const frozenPoster = localizeMediaUrl(element.poster);
        if (frozenPoster && !(visual.canvasFrames && visual.canvasFrames.length >= 2)) {
          // Crossfade multi-fase menang bila tersedia; poster beku = fallback.
          visual.src = frozenPoster;
          visual.frozenPoster = true;
        }
      }
      if (element.mediaType && !(visual.frozenPoster || (visual.canvasFrames && visual.canvasFrames.length >= 2))) {
        visual.mediaType = element.mediaType;
      }
      if (element.link) visual.link = element.link;
      // STAGE112B: ikon ber-mask CSS (chevron dropdown, ikon kit) — bentuk dari
      // alfa mask, warna dari latar (track backgroundColor tetap berlaku).
      if (element.mask) {
        visual.maskImage = element.mask.image;
        if (element.mask.size) visual.maskSize = element.mask.size;
        if (element.mask.position) visual.maskPosition = element.mask.position;
        if (element.mask.repeat) visual.maskRepeat = element.mask.repeat;
      }
      if (element.style?.of) visual.objectFit = element.style.of;
      if (element.style?.op) visual.objectPosition = element.style.op;
      if (element.poster) {
        const localizedPoster = localizeMediaUrl(element.poster);
        if (localizedPoster) visual.poster = localizedPoster;
      }
      // Tahap 4: kontrak lifecycle eksplisit dari graf kanonik. Host
      // menentukan posisi & clip; layer hanya paint. `mediaPhases` menyimpan
      // bukti geometri per-fase (loading vs ready) supaya hilir tidak pernah
      // mencampur keduanya (koreksi 84 px/11 px COLLINS).
      const canonicalMedia = canonicalByHost.get(element.id);
      if (canonicalMedia?.lifecycle && !visual.frozenPoster && !(visual.canvasFrames && visual.canvasFrames.length >= 2)) {
        visual.mediaHost = true;
        visual.mediaLifecycle = canonicalMedia.lifecycle;
        visual.mediaPhases = canonicalMedia.phases;
        const layerIds: { poster?: string; content?: string } = {};
        if (canonicalMedia.poster) layerIds.poster = canonicalMedia.poster.nodeId;
        if (canonicalMedia.content) layerIds.content = canonicalMedia.content.nodeId;
        if (Object.keys(layerIds).length > 0) visual.mediaLayerIds = layerIds;
      }
      return Object.keys(visual).length > 0 ? visual : undefined;
    })();

    const children = ownChildren.map((child) => toNode(child, depth + 1));
    // Teks yang SUDAH dibawa simpul turunan yang dipertahankan — termasuk
    // cucu. Anak langsung sering kontainer kosong (li → div → h3/p); tanpa
    // turunan, innerText induk ("2024 — PRESENT\nSenior…\nBuild…") ikut
    // tercetak di atas anak absolutnya (Brittany, 26 simpul).
    const carriedTexts = (nodes: CompactElement[]): string[] => {
      const out: string[] = [];
      for (const node of nodes) {
        const text = (node.text ?? '').trim();
        if (text) out.push(text);
        out.push(...carriedTexts(childrenOf.get(node.id) ?? []));
      }
      return out;
    };
    const carriedDomOrder = carriedTexts(ownChildren);
    const carried = [...carriedDomOrder].sort((a, b) => b.length - a.length);
    const hasChildText = carried.length > 0;
    // Bukti komposisi penuh (provenance teks): bila gabungan teks turunan
    // yang dipertahankan — dalam urutan DOM — SAMA dengan teks host, host
    // tidak punya teks milik sendiri; `innerText`-nya dihitung dari anak
    // (split-text: <a>Lume</a> → span "L","u","m","e"). Tanpa aturan ini
    // salinan host tercetak di alur di samping huruf absolutnya (lume
    // elem_8 "LumeLume"; 144 host di kohort 7 situs). Pengurangan
    // batas-kata `ownText` sengaja TIDAK menyentuh kasus ini — huruf tunggal
    // 'L' tak berbatas kata di 'Lume' — jadi keduanya hidup berdampingan:
    // komposisi penuh → buang; parsial ('Wij' vs anak 'W','m') → kurang.
    const stripWs = (value: string): string => value.replace(/\s+/g, '');
    const hostFlat = stripWs(element.text ?? '');
    const carriedFlat = stripWs(carriedDomOrder.join(''));
    // Dua bukti komposisi: (a) teks host SAMA dengan gabungan teks turunan,
    // (b) teks host adalah PENGULANGAN teks turunan — lapisan hover/aria-hidden
    // (tombol "Try for free" dua div, "FAQs" di span + teks host) membuat
    // innerText host dua kali lipat. Keduanya berarti host tidak punya copy
    // sendiri; tanpa (b) salinan host tercetak di samping anak absolutnya.
    const repeatedCarried =
      carriedFlat.length >= 6 &&
      hostFlat.length > carriedFlat.length &&
      hostFlat.split(carriedFlat).join('') === '';
    // STAGE112B: agregat REVEAL. Kontainer yang ditandai `data-stdir-reveal` saat
    // pre-sweep (kolom arsip horizontal garonzi1925) membawa `textContent`
    // gabungan sub-pohon ("( N° 007 ) Close1990Stand Chesini…") — bukti (a)/(b)
    // gagal (duplikat bersarang button>span>div, beda case text-transform, teks
    // tanpa spasi) sehingga sisa `ownText` tercetak sebagai judul raksasa di atas
    // kolom. Bukti penanda: `agg` = teks bukan milik host. Tanpa penggal teks
    // langsung (`runs`/`inline` kosong — sensor mencatat SETIAP text-node
    // langsung berukuran >0) dan turunan terpelihara sudah membawa teks, host
    // tidak punya salinan untuk dicetak. Host yang punya penggal langsung tetap
    // pada jalur lama (ownText mengurangi teks anak).
    const revealAggregate =
      element.agg === 1 && runs.length === 0 && !(element.inline && element.inline.length > 0);
    const composedByChildren =
      hasChildText &&
      hostFlat.length > 0 &&
      (revealAggregate || carriedFlat === hostFlat || repeatedCarried) &&
      !['img', 'video', 'canvas', 'svg', 'input', 'textarea'].includes(element.tag);
    if (composedByChildren) duplicateTextSuppressed.push(element.id);
    // ── Bukti baris inline (provenance huruf, langkah 2) ────────────────────
    // Komposisi penuh + semua carrier: daun murni, tanpa gerak sendiri, bukan
    // tautan/media/form, dan SATU GARIS (y setia ±2px, tinggi setia ±2px,
    // x monotonik, di dalam kotak host). Maka huruf-huruf itu adalah
    // split-text presentasi (lume elem_8 "L","u","m","e") — emisikan sebagai
    // ALUR INLINE di host, bukan blok absolut: innerText menyusun kata utuh
    // ("Lume", bukan "L\nu\nm\ne") dan piksel mengikuti alur seperti situs
    // aslinya. Padding host = offset terukur origin → huruf pertama
    // (ikon absolute tidak mengalir, jadi offset itu harus dijaga).
    // Carrier bergerak / multi-baris / ber-tautan tetap blok absolut
    // (jalur supresi) — posisi terukurnya lebih penting daripada innerText.
    const inlineGlyphProof = (() => {
      if (!composedByChildren || revealAggregate) return null;
      const carriers = ownChildren.filter((child) => (child.text ?? '').trim());
      if (carriers.length === 0) return null;
      for (const child of carriers) {
        if ((childrenOf.get(child.id) ?? []).length > 0) return null;
        if (['a', 'img', 'video', 'svg', 'canvas', 'button', 'input', 'textarea', 'iframe'].includes(child.tag)) return null;
        const ys = new Set(child.states.map((state) => state.y));
        if (ys.size > 1) return null;
        if (!child.states.every((state) => !state.t && state.v === 1 && state.o === undefined && !state.clip && !state.ax)) return null;
      }
      const first = carriers[0]!;
      const top = first.rect[1];
      const height = first.rect[3];
      let cursorX = first.rect[0];
      for (const child of carriers) {
        if (Math.abs(child.rect[1] - top) > 2 || Math.abs(child.rect[3] - height) > 2) return null;
        if (child.rect[0] < cursorX - 2) return null;
        cursorX = child.rect[0] + child.rect[2];
      }
      const last = carriers[carriers.length - 1]!;
      if (first.rect[0] < element.rect[0] || last.rect[0] + last.rect[2] > element.rect[0] + element.rect[2] + 2) return null;
      // Komposisi glyph SUNGGUHAN: ≥2 carrier berukuran glyph (bukan satu
      // paragraf label — anchor CTA brittany: ikon + 1 label, bukan split-text;
      // melepas label dari kotaknya mengubah lebar 175→242), dan tak ada
      // saudara lain yang mengiris bbox carrier (ikon lume berada DI LUAR
      // span-x huruf; ikon flex CTA berada SEBANDUNG label).
      if (carriers.length < 2) return null;
      const maxH = Math.max(...carriers.map((child) => child.rect[3]));
      for (const child of carriers) {
        if (child.rect[2] > maxH * 1.6) return null;
      }
      const bbox = {
        x0: first.rect[0],
        y0: top,
        x1: last.rect[0] + last.rect[2],
        y1: top + height,
      };
      const intersects = (r: [number, number, number, number]): boolean =>
        r[0] < bbox.x1 && r[0] + r[2] > bbox.x0 && r[1] < bbox.y1 && r[1] + r[3] > bbox.y0;
      for (const sibling of ownChildren) {
        if ((sibling.text ?? '').trim() || sibling.id === first.id) continue;
        if (intersects(sibling.rect)) return null;
      }
      return {
        carriers,
        padLeft: Math.max(0, Math.round(first.rect[0] - element.rect[0])),
        padTop: Math.max(0, Math.round(first.rect[1] - element.rect[1])),
      };
    })();
    if (inlineGlyphProof) {
      inlineGlyphHosts.push(element.id);
      for (const child of inlineGlyphProof.carriers) {
        const nodeChild = children.find((candidate) => candidate.id === child.id);
        if (!nodeChild) continue;
        delete nodeChild.layout;
        if (nodeChild.sizing) {
          delete nodeChild.sizing.width;
          delete nodeChild.sizing.minHeight;
        }
        // Matriks identitas pada span inline diabaikan browser — buang agar
        // tidak menyesatkan pembaca spec.
        if (nodeChild.visual) delete nodeChild.visual.transform;
      }
      if (nodeLayout) {
        // flex/grid memaksa item jadi block-level → innerText meliputi baris;
        // alur inline butuh display blok polos.
        delete nodeLayout.display;
        delete nodeLayout.direction;
        delete nodeLayout.gap;
        delete nodeLayout.align;
        delete nodeLayout.justify;
        delete nodeLayout.columns;
        nodeLayout.paddingLeft = `${inlineGlyphProof.padLeft}px`;
        nodeLayout.paddingTop = `${inlineGlyphProof.padTop}px`;
      }
    }
    // Copy induk = teks langsungnya saja: buang bagian yang sudah dibawa anak
    // yang dipertahankan. Tanpa ini induk yang punya anak inline (<em>, <sup>)
    // kehilangan copy-nya ("yang diingat" -> '', "52" hilang) atau merender
    // dobel. Posisi absolut per simpul menyusun ulang barisnya dengan benar.
    const ownText = (full: string): string => {
      const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();
      const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let out = full;
      for (const kidText of carried) {
        if (!flat(out).includes(flat(kidText))) continue;
        // Frasa terpanjang dulu (urutan `carried`). Hapus HANYA kemunculan
        // berbatas kata, spasi boleh beda (\n vs spasi). `replace` buta
        // memotong kata induk: div per-karakter ("W","m") menghapus huruf
        // pertama "Wij" → "ij".
        const flexible = kidText.trim().split(/\s+/).map(escapeRe).join('\\s+');
        const re = new RegExp(`(^|[^\\p{L}\\p{N}])${flexible}(?![\\p{L}\\p{N}])`, 'u');
        out = out.replace(re, '$1');
      }
      // Baris eksplisit (<br>) dipertahankan; hanya spasi horizontal yang runtuh.
      return out
        .replace(/[ \t]+/g, ' ')
        .split('\n')
        .map((line) => line.trim())
        .join('\n')
        .replace(/^\n+|\n+$/g, '');
    };
    // STAGE111: pembungkus langsung kontainer `denseRaster` (mis. <button>
    // yang membungkus kartu showcase dense) membawa `innerText` seluruh UI
    // ter-prune di dalam anak dense tsb. Bila anak dense menutup ≥50% luas
    // induk, teks mentah induk yang tersisa adalah kebocoran isi raster dan
    // tidak boleh diemisikan ulang (anak non-dense tetap membawa teksnya sendiri).
    const elemArea = Math.max(1, element.rect[2] * element.rect[3]);
    const wrappedDenseChild = childElements.some(
      (kid) => denseBoundIds.has(kid.id) && (kid.rect[2] * kid.rect[3]) / elemArea >= 0.5,
    );
    const content = denseBoundIds.has(element.id) || wrappedDenseChild
      ? undefined // STAGE97/111: teks host/pembungkus kontainer denseRaster sudah tercakup di dalam raster `shot`
      : composedByChildren
        ? undefined
        : element.text
          ? hasChildText && childElements.length > 0
            ? ownText(element.text) || undefined
            : element.text
          : undefined;

    // DOM child order and whitespace are observed, never inferred from an
    // average glyph width. Older traces without this channel stay on the
    // measured layout path instead of receiving site-specific nudges.
    // Segmen teks inline yang isinya sudah dibawa anak (innerText host
    // mengulang teks anak: "FAQs" di span + segmen "\nFAQs") dibuang saat
    // komposisi penuh — anak tetap dirender di posisi absolutnya.
    const rawSegments = element.inline?.every(segment =>
      !('childId' in segment) || children.some(child => child.id === segment.childId))
      ? element.inline : [];
    const contentSegments = composedByChildren
      ? rawSegments.filter(segment =>
          'childId' in segment ||
          !carried.some(text => stripWs(text) === stripWs('text' in segment ? segment.text ?? '' : '')))
      : rawSegments;

    // ── Sintesis segmen dari bukti penanda (emoji ikon-font) ─────────────────
    // Host teks dengan anak ikon yang TANPA kanal `inline` (sensor hanya
    // merekam segmen bila teks langsung + semua anak phrasing — locomotive
    // elem_186: alamat = <address><a>…, teks tinggal di dalam <a>). Penanda
    // emoji di teks host ADALAH provenance posisi: karakter itu asli di DOM
    // (U+1F7E0 dst. digambar ikon font brand — sudah ter-capture), dan anak
    // yang teksnya muncul di teks host adalah anchor tempat ia menggantikan
    // dirinya sendiri. Sintesis: konsumsi teks berurutan, potong di tiap
    // anchor (urutan kemunculan HARUS cocok urutan geometri, jika tidak
    // abort), anak tanpa penanda disisipkan setelah ekor terurut (y,x).
    // Approximation terdokumentasi: koma di ekor bisa salah sisi ikon —
    // alur mengalir tetap jauh lebih dekat ke referensi daripada scramble
    // kotak absolut + teks blok dobel.
    const synthesizedSegments = (() => {
      if (contentSegments.length > 0 || !element.text || composedByChildren) return null;
      const flat = (v: string): string => (v ?? '').replace(/\s+/g, '');
      const text = element.text;
      const textFlat = flat(text);
      if (!textFlat) return null;
      // Semua anak WAJIB membawa teks: anak tanpa teks (svg ikon murni) tak
      // bisa ditempatkan dalam alur — ia tetap absolut dan menabrak teks yang
      // mengalir (lume elem_21: tombol Search icon+text+icon → visual
      // 0.2789→0.0899 saat guard ini belum ada).
      if (ownChildren.some((child) => !flat(child.text ?? '').length)) return null;
      // Teks terformat (`pre`/`code`) = whitespace adalah identitas — jalur
      // absolut per-token sudah piksel-setia (lume elem_68/77/91: blok kode
      // sintaks turun 0.86→0.19 saat mengalir).
      if (['pre', 'code', 'textarea'].includes(element.tag)) return null;
      const candidates = ownChildren
        .filter((child) => flat(child.text ?? '').length > 0)
        .map((child) => ({ child, token: flat(child.text ?? '') }));
      // Anchor inti: penanda non-ASCII (emoji/piktograf ikon-font) atau
      // multi-karakter. Bila host punya anchor inti, kata satu-karakter ASCII
      // ('&' span cuberto) juga sah sebagai anchor — menolaknya menghilangkan
      // anak dari segmen sementara anak tetap dirender → teks dobel.
      const isMarker = (token: string): boolean =>
        token.length > 1 || [...token].some((ch) => (ch.codePointAt(0) ?? 0) > 0x2000);
      const markerAnchors = candidates.filter((c) => isMarker(c.token) && textFlat.includes(c.token));
      if (markerAnchors.length === 0) return null;
      const anchors = candidates.filter((c) => textFlat.includes(c.token));
      if (anchors.length === 0) return null;
      // Konsumsi berurutan: posisi kemunculan tiap anchor dalam T harus
      // monotonik terhadap urutan geometri (y, x); bila silang → tak bisa
      // di-resolve, abort. Anchor yang punya anak ter-pertahankan juga
      // abort: menjadikannya inlineEmbed memindahkan titik koordinat anak
      // absolutnya (cuberto elem_7 '&' dengan elem_8 bersarang: elem_8
      // bergeser −274px).
      const geoOrder = [...anchors].sort((a, b) =>
        a.child.rect[1] - b.child.rect[1] || a.child.rect[0] - b.child.rect[0]);
      for (const anchor of geoOrder) {
        if ((childrenOf.get(anchor.child.id) ?? []).length > 0) return null;
      }
      let cursor = 0;
      const spans: Array<{ start: number; end: number; anchor: typeof anchors[number] }> = [];
      for (const anchor of geoOrder) {
        const at = textFlat.indexOf(anchor.token, cursor);
        if (at < 0) return null;
        spans.push({ start: at, end: at + anchor.token.length, anchor });
        cursor = at + anchor.token.length;
      }
      // Peta flat→raw index untuk memotong teks ASLI (dengan \n) apa adanya.
      const rawIndexOfFlat = (flatIdx: number): number => {
        let seen = 0;
        for (let i = 0; i < text.length; i += 1) {
          if (seen === flatIdx) return i;
          if (!/\s/.test(text[i]!)) seen += 1;
        }
        return text.length;
      };
      const segments: Array<{ text?: string; childId?: string; br?: boolean }> = [];
      let prevRawEnd = 0;
      let flatCursor = 0;
      const hostFs = element.style?.fs ?? 16;
      const colGapThreshold = Math.max(24, hostFs * 2);
      let prevAnchorRect: [number, number, number, number] | null = null;
      for (const span of spans) {
        const flatStart = textFlat.indexOf(span.anchor.token, flatCursor);
        if (flatStart < 0) return null;
        const flatEnd = flatStart + span.anchor.token.length;
        const rawStart = rawIndexOfFlat(flatStart);
        // Celah raw sejak akhir anchor sebelumnya (spasi antar kata WAJIB
        // terbawa — tanpa ini kata-kata bergabung: 'Digitaldesign').
        const gap = text.slice(prevRawEnd, rawStart);
        // STAGE115: dua anak sebaris TANPA teks host di antaranya (gap hanya spasi/kosong)
        // namun terpisah celah piksel besar (> 2em, mis. tabel 4-kolom "Collaborator" …
        // 122px … "Nama" … "↗") adalah baris kolom grid/flex, BUKAN prosa inline.
        const currRect = span.anchor.child.rect;
        if (
          prevAnchorRect &&
          gap.trim().length === 0 &&
          Math.abs(currRect[1] - prevAnchorRect[1]) <= Math.max(6, hostFs * 0.5) &&
          currRect[0] - (prevAnchorRect[0] + prevAnchorRect[2]) > colGapThreshold
        ) {
          return null;
        }
        prevAnchorRect = currRect;
        if (gap.length > 0) {
          segments.push({ text: gap.replace(/\n{2,}/g, '\n') });
        }
        segments.push({ childId: span.anchor.child.id });
        prevRawEnd = rawIndexOfFlat(flatEnd);
        flatCursor = flatEnd;
      }
      const tail = text.slice(prevRawEnd);
      if (tail.length > 0) {
        segments.push({ text: tail.replace(/\n{2,}/g, '\n') });
      }
      // Anak tanpa penanda (membawa teksnya sendiri, mis. 'Canada🦉H2R 1W1')
      // disisipkan setelah ekor, terurut (y, x) — approximasi terdokumentasi.
      const insertions = candidates
        .filter((c) => !textFlat.includes(c.token) && !anchors.some((a) => a.child.id === c.child.id))
        .sort((a, b) => a.child.rect[1] - b.child.rect[1] || a.child.rect[0] - b.child.rect[0]);
      for (const insertion of insertions) {
        segments.push({ childId: insertion.child.id });
      }
      // Validitas: semua childId harus anak ter-pertahankan.
      const ids = new Set(children.map((child) => child.id));
      if (!segments.every((segment) => !segment.childId || ids.has(segment.childId))) return null;
      // Host wajib menyumbang kata sendiri di antara anchor — kecuali saat
      // komposisi multi-anchor (≥2): headline cuberto 'Digital design &
      // development agency' tersusun penuh oleh 5 span kata + celah spasi —
      // segmennya justru alur yang benar. Degenerate = SATU anchor menelan
      // seluruh teks (elem_47 brittany) → abort.
      const hasOwnWords = segments.some((segment) => segment.text && segment.text.trim().length > 0);
      if (spans.length < 2 && !hasOwnWords) return null;
      synthesizedSegmentHosts.push(element.id);
      return segments;
    })();
    const effectiveSegments =
      contentSegments.length > 0
        ? contentSegments
        : synthesizedSegments && synthesizedSegments.length > 0
          ? (synthesizedSegments as typeof contentSegments)
          : [];

    // STAGE103: bila sisa teks host (`content` hasil ownText) adalah EKOR setelah
    // gabungan teks anak-berteks (anak = prefix dari element.text), jangan render
    // content sebelum children — tandai contentAfterChildren agar react-generator
    // merender children lebih dulu. Anak tetap di node.children (absolut, geometri
    // delta=[0,0,0,0] utuh — tidak diubah jadi inlineEmbed seperti contentSegments),
    // sehingga teks DOM menjadi "CHAIR U, COMING SOON", bukan "…, COMING SOONCHAIR U".
    const contentAfterChildren = (() => {
      if (!content || contentSegments.length > 0 || effectiveSegments.length > 0) return false;
      if (!hasChildText || childElements.length === 0) return false;
      const flatOf = (v: string) => v.replace(/\s+/g, '');
      const hostFlat = flatOf(element.text ?? '');
      const ownFlat = flatOf(content);
      // Teks anak pertama yang benar-benar berteks (carriedDomOrder bisa mengandung
      // duplikat teks wrapper bersarang — contoh ottoobjects elem_13/14 sama-sama
      // "CHAIR U" — jadi cukup cek prefiks dari kemunculan pertama).
      const firstChildText = carriedDomOrder.find((t) => flatOf(t).length > 0) ?? '';
      if (!hostFlat || !ownFlat || !firstChildText) return false;
      // Suffix murni: host diawali teks anak pertama dan diakhiri sisa teks host,
      // tanpa overlap (ownText sudah menghapus seluruh teks anak dari host).
      return (
        hostFlat.length > ownFlat.length &&
        hostFlat.startsWith(flatOf(firstChildText)) &&
        hostFlat.endsWith(ownFlat)
      );
    })();

    // Kontainer scroll horizontal native (h-pass): shelf terlepas dari scroll
    // vertikal — jangan digandakan menjadi scrub translateX; biarkan pengguna
    // menscrollnya secara horizontal (paritas perilaku dengan referensi, F6).
    if (element.hscroll && nodeLayout) nodeLayout.overflowX = 'auto';

    // Elemen fixed (navbar): kunci viewport secara native + z agar menimpa
    // konten yang discroll di bawahnya (paritas header situs referensi).
    // Pengecualian kritis: kanvas latar full-viewport (isBackgroundFixedCanvasEl)
    // WAJIB tetap di zIndex 0 agar tidak mengubur <main> (zIndex 10).
    if (fixedRootIds.has(element.id) && nodeLayout) {
      nodeLayout.position = 'fixed';
      if (isBackgroundFixedCanvasEl(element)) {
        nodeLayout.zIndex = depth > 1 ? -1 : 0;
      } else if (element.style?.zi !== undefined && element.style.zi > 0) {
        nodeLayout.zIndex = Math.max(30, Math.min(999, element.style.zi));
      } else {
        nodeLayout.zIndex = 30;
      }
    }

    // Elemen sticky Fase G: kunci-viewport bersyarat native. `top` = level
    // kunci terukur; penempatan pra-kunci dikembalikan ke posisi dokumen via
    // mt-/ml- (sizing.offsetY/offsetX di bawah) karena posisi statis sticky =
    // atas induk, bukan rect dokumen.
    const stickyTop = stickyInfo.get(element.id)?.top;
    if (stickyTop !== undefined && nodeLayout && !stickyInertIds.has(element.id)) {
      nodeLayout.position = 'sticky';
      nodeLayout.inset = `left-[0px] top-[${stickyTop}px]`;
      // STAGE91: preserve explicitly measured CSS z-index so sticky graphic
      // backdrops (z-index: 1) stay behind higher-z narrative cards (z-index: 2/3).
      nodeLayout.zIndex = element.style?.zi !== undefined ? element.style.zi : 30;
    }

    const node: STDIRNode = {
      id: element.id,
      tag: element.tag,
      kind: children.length > 0 ? 'container' : 'leaf',
      role,
      ...(visual ? { visual } : {}),
      ...(nodeLayout ? { layout: nodeLayout } : {}),
      ...(sizing ? { sizing } : {}),
      ...(typography ? { typography } : {}),
      ...(content && effectiveSegments.length === 0 ? { content } : {}),
      ...(contentAfterChildren ? { contentAfterChildren: true } : {}),
      ...(effectiveSegments.length > 0 ? { contentSegments: effectiveSegments } : {}),
      ...(element.trig ? { trigger: element.trig } : {}),
      children,
    };
    // Inline children keep their measured paint transform and flow in the
    // original text sequence. Preserve the source's wrapping policy.
    if (node.contentSegments) {
      for (const segment of node.contentSegments) {
        const childId = segment.childId ?? segment.imgId;
        if (!childId) continue;
        const child = node.children.find((candidate) => candidate.id === childId);
        if (!child) continue;
        child.visual = { ...(child.visual ?? {}), inlineEmbed: true };
        delete child.layout;
        // Margin terukur HANYA di jalur ini: anak mengalir inline sehingga
        // margin memengaruhi posisi render (panah ml-1 brittany = 4px dari
        // lebar host 120.42px). Anak absolut memperoleh margin lewat
        // kompensasi offset — meng-emisi keduanya menggeser dobel.
        const source = byId.get(childId);
        if (source?.style?.ml || source?.style?.mr || source?.style?.mt || source?.style?.mb) {
          child.sizing = { ...(child.sizing ?? {}) };
          if (source.style.ml) child.sizing.marginLeft = source.style.ml;
          if (source.style.mr) child.sizing.marginRight = source.style.mr;
          if (source.style.mt) child.sizing.marginTop = source.style.mt;
          if (source.style.mb) child.sizing.marginBottom = source.style.mb;
        }
        // Per-glyph split text often arrives as "K\no\nr\no\nk\n\ns…". jsxText
        // turns those newlines into <br/>, so an inline word becomes a vertical
        // column and blows the host height (Brittany "Korok seeds" Δh +260).
        if (child.content) child.content = collapseInlineLetterSplit(child.content);
        // Let inline text size from glyphs — locked box sizes fight the host
        // wrap and create baseline/x drift on links (Brittany Klaviyo/Composer).
        if (child.sizing && (child.role === 'text' || child.role === 'button' || child.tag === 'a' || child.tag === 'span')) {
          delete child.sizing.width;
          delete child.sizing.minHeight;
        }
      }
      // Defensive: never keep flex/grid on a contentSegments host — those
      // modes override inline wrapping even after children lose layout.
      if (node.layout) {
        delete node.layout.display;
        delete node.layout.direction;
        delete node.layout.gap;
        delete node.layout.align;
        delete node.layout.justify;
        delete node.layout.columns;
      }
    }
    return node;
  };

  const inFlowRoots = roots.filter((child) => !isOutOfFlowElement(child, 1));
  const rootNode: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    layout: inFlowRoots.length >= 2 ? inferLayout(inFlowRoots, [0, 0, viewportWidth, trace.metadata.totalScrollHeight]) : undefined,
    children: roots.map((element) => toNode(element, 1)),
  };

  // ── Slot-pin: sticky dibatasi fase pin terukurnya ──────────────────────────
  // Sticky yang fase kuncinya terverifikasi (element.pin ≥80px) berakhir JAUH
  // sebelum pelepasan alami CSS (dasar containing block) akan meleset
  // menutupi konten di bawahnya (pudding: elem_177 sticky top-45 meleset
  // 4.390px menutupi <summary> elem_215 → interaksi replay gagal klik).
  // Slot div seukuran fase = containing block sticky → lepas tepat pada
  // pelepasan terukur. pointer-events none: kartu live tidak mengintervensi
  // klik (terukur: elementFromPoint mengenai summary di situs asli).
  const wrapPinSlots = (node: STDIRNode): void => {
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i]!;
      const childEl = byId.get(child.id);
      let replaced = false;
      if (
        child.layout?.position === 'sticky' &&
        childEl?.pin?.length &&
        (childEl.states?.length ?? 0) >= 4
      ) {
        // Gabungkan fase pin beruntun (celah ≤250px): elem_177 = [12700→17100]
        // + [17126→19900] = satu masa pin 12700→19900.
        const phases = [...childEl.pin].sort((a, b) => a[0] - b[0]);
        let my0 = phases[0]![0];
        let my1 = phases[0]![1];
        for (const phase of phases.slice(1)) {
          if (phase[0] - my1 <= 250) my1 = Math.max(my1, phase[1]);
          else {
            my0 = phase[0];
            my1 = phase[1];
          }
        }
        // Run konstan-y states: bukti perilaku TERPANJANG (elem_147 ter-pin
        // hingga s≈0,93 — jauh melewati fase terverifikasi 11200px).
        const maxScroll = Math.max(1, trace.metadata.totalScrollHeight - (trace.metadata.viewport?.[1] ?? 900));
        const sts = childEl.states
          .filter((s) => typeof s.y === 'number' && typeof s.s === 'number')
          .sort((a, b) => a.s - b.s);
        let runRelease = 0;
        if (sts.length >= 4) {
          let runY = sts[0]!.y;
          let runLen = 1;
          const runs: Array<{ s: number; len: number }> = [];
          for (let k = 1; k <= sts.length; k += 1) {
            const s = sts[k];
            if (s && Math.abs(s.y - runY) <= 8) {
              runLen += 1;
            } else {
              runs.push({ s: sts[k - 1]!.s ?? 0, len: runLen });
              runY = s?.y ?? runY;
              runLen = 1;
            }
          }
          const longest = runs.sort((a, b) => b.len - a.len)[0];
          if (longest && longest.len >= 4) runRelease = longest.s * maxScroll;
        }
        let releaseScroll = Math.max(my1, runRelease);
        const parentEl = childEl.p ? byId.get(childEl.p) : undefined;
        const topInset = stickyInfo.get(child.id)?.top;
        const insetTopMatch = /top-\[(-?[\d.]+)px\]/.exec(child.layout.inset ?? '');
        const top = topInset ?? (insetTopMatch ? Number.parseFloat(insetTopMatch[1]!) : 0);
        // STAGE115: akhir pin hasil dense-scan terkuantisasi pada langkah kasar (~250px
        // pada halaman 50k px). Bila `settledGeometry` merekam elemen sticky (atau anak
        // langsungnya yang ikut terpin) sudah terlepas (renderedY < top - 4) pada stop
        // sesudah `releaseScroll`, hitung titik lepas presisi `scrollY + (renderedY - top)`
        // agar slot sticky tidak meleset satu langkah kasar di akhir dokumen.
        const settledForSlot = trace.metadata.settledGeometry ?? [];
        if (settledForSlot.length > 0 && releaseScroll < maxScroll - 4) {
          const probeIds = [
            child.id,
            ...(child.children ?? []).slice(0, 4).map((grand) => grand.id),
          ];
          const stepSlack = Math.max(200, (maxScroll / Math.max(1, trace.metadata.denseScanCount || 200)) * 2.5);
          for (const stop of settledForSlot) {
            if (stop.scrollY <= releaseScroll + 4) continue;
            let exact: number | null = null;
            for (const pid of probeIds) {
              const box = stop.boxes?.[pid]?.rendered;
              if (!box) continue;
              const elRef = byId.get(pid);
              const expectedTop = elRef ? top + (elRef.rect[1] - childEl.rect[1]) : top;
              if (box[1] < expectedTop - 4) {
                const candidateRelease = stop.scrollY + (box[1] - expectedTop);
                if (candidateRelease > 0 && Math.abs(candidateRelease - releaseScroll) <= stepSlack) {
                  exact = candidateRelease;
                  break;
                }
              }
            }
            if (exact !== null) {
              releaseScroll = exact;
              break;
            }
          }
        }
        const h = childEl.rect[3];
        const parentTop = parentEl ? parentEl.rect[1] : 0;
        const slotBottomAbs = releaseScroll + top + h;
        const slotH = Math.round(slotBottomAbs - parentTop);
        // Slot hanya memperpanjang masa pin (≥ elemen + 20%); pemisahan
        // pendek berarti fase selaras dengan pelepasan alami — biarkan.
        if (slotH > h * 1.2 && slotH > 200) {
          node.children[i] = {
            id: `${child.id}__slot`,
            tag: 'div',
            kind: 'container',
            role: 'section',
            layout: { position: 'absolute', inset: `left-[0px] top-[0px]` },
            sizing: { minHeight: `${slotH}px` },
            visual: { pointerEvents: 'none' },
            children: [child],
          };
          replaced = true;
        }
      }
      // Rekursi hanya ke anak TIDAK terbungkus: slot berisi sticky — membungkus
      // ulang menyebabkan rekursi tak berujung (slot di dalam slot).
      if (!replaced) wrapPinSlots(child);
    }
  };
  wrapPinSlots(rootNode);

  // ── AUDIT scroll-jack (cuberto): TIDAK diubah, dengan alasan terukur ───────
  // Situs scroll-jacked (cuberto) menyediakan ruang scroll lewat body yang
  // diperpanjang JS (live: docH 36052 vs rekonstruksi alami 13240).
  // Eksperimen memperpanjang minHeight body ke rentang live GAGAL TERUKUR:
  // 14 pemeriksaan kanal waktu (time:elem_XXX) berbalik gagal — geometri
  // scroll bergeser, konteks kedalaman rekaman kanal waktu tak lagi cocok.
  // Kelas ini butuh paradigma fixed-stage (panggung tetap + timeline replay),
  // bukan tambalan tinggi dokumen. Cuberto dipertahankan 88/4 jujur.

  // Document height floor: `totalScrollHeight` already equals `scrollHeight`
  // (`maxScroll + viewportHeight`), so never add an extra `+ viewportHeight`
  // (which inflated every page by +900px) and never stretch `fixed`/`sticky`
  // root chrome (like a 60px top navbar) to full document height.
  //
  // STAGE101: lantai tinggi dokumen dipasang pada ROOT node saja. Sebelumnya
  // loop ini meregangkan SEMUA anak lebar rootNode — pada situs tanpa <body>
  // hasil prune (mis. stripe: elem_0 <aside> banner 1440×36 bg:#0d1738) banner
  // ikut diregangkan menjadi 15521px dan meng-oklusi seluruh halaman
  // (occlusion:0.00/0.50 + POLARITY_INVERTED visual:0.00–0.50). Anak root kini
  // hanya boleh diregangkan bila benar-benar single document-root wrapper.
  const neededDocH = trace.metadata.totalScrollHeight;
  if (neededDocH > 0) {
    rootNode.sizing = { ...(rootNode.sizing ?? {}), minHeight: `${Math.round(neededDocH)}px` };
  }
  const CHROME_ROOT_TAGS = new Set(['aside', 'header', 'nav', 'footer']);
  const inFlowRootCount = inFlowRoots.length;
  for (const child of rootNode.children) {
    if (child.layout?.position === 'fixed' || child.layout?.position === 'sticky') continue;
    const el = byId.get(child.id);
    // Banner/chrome top-level (pengumuman, header, nav, footer) tidak pernah
    // diregangkan ke tinggi dokumen — pertahankan minHeight terukur aslinya.
    if (el && CHROME_ROOT_TAGS.has(el.tag)) continue;
    const wide = Number.parseFloat((child.sizing?.width ?? '0').replace('px', '')) || 0;
    if (wide < viewportWidth * 0.9 && child.children.length === 0) continue;
    const h = Number.parseFloat((child.sizing?.minHeight ?? '0').replace('px', '')) || 0;
    if (neededDocH <= h + 200) continue;
    // Hanya single document-root wrapper yang menerima floor: <body>, atau
    // satu-satunya anak in-flow non-chrome yang tingginya sudah
    // ≥ min(viewportHeight, neededDocH * 0.5).
    const isBodyWrapper = el?.tag === 'body';
    const isSingleWrapper = inFlowRootCount === 1 && h >= Math.min(viewportHeight, neededDocH * 0.5);
    if (!isBodyWrapper && !isSingleWrapper) continue;
    child.sizing = { ...(child.sizing ?? {}), minHeight: `${Math.round(neededDocH)}px` };
  }

  // ── Scroll-jack: tinggi seksi = rentang terlihat terukurnya ────────────────
  // Situs scroll-jacked memuai seksi-seksinya saat scroll (rentang scroll
  // live >> jumlah tinggi seksi pada s=0). Tanpa koreksi, kedalaman scroll
  // demo memetakan ke konten yang salah (cuberto stop 0,50: band hitam —
  // celah antara seksi pada layout ringkas). Tinggi tiap seksi root =
  // rentang scroll tempat kontennya terlihat (dari sampel settle
  // per-stop: stop dengan elemennya di viewport 0–900) + viewport.
  const settledSamplesJ = trace.metadata.settledGeometry ?? [];
  const totalRange = trace.metadata.totalScrollHeight ?? 0;
  const compactBottom = Math.max(
    ...elements.map((el) => el.rect[1] + el.rect[3]),
    0,
  );
  const jacked = totalRange - viewportHeight > compactBottom + 600 && settledSamplesJ.length >= 2;
  if (jacked) {
    for (const child of rootNode.children) {
      const el = byId.get(child.id);
      if (!el) continue;
      const elIds = new Set([el.id]);
      const collect = (e: CompactElement): void => {
        for (const k of elements) {
          if (k.p === e.id) {
            elIds.add(k.id);
            collect(k);
          }
        }
      };
      collect(el);
      const visibleScrolls: number[] = [];
      for (const sample of settledSamplesJ) {
        const boxes = sample.boxes ?? {};
        const inView = [...elIds].some((id) => {
          const b = boxes[id];
          return b && b.rendered[1] + b.rendered[3] > 0 && b.rendered[1] < viewportHeight;
        });
        if (inView) visibleScrolls.push(sample.scrollY);
      }
      if (visibleScrolls.length < 2) continue;
      const span = Math.max(...visibleScrolls) - Math.min(...visibleScrolls) + viewportHeight;
      const curH = Number.parseFloat((child.sizing?.minHeight ?? '0').replace('px', '')) || 0;
      if (span > curH + 400) {
        child.sizing = { ...(child.sizing ?? {}), minHeight: `${Math.round(span)}px` };
      }
    }
  }

  const kinetics: STDIRScrollTimeline[] = [];
  const parentOf = new Map<string, string | undefined>();
  // hx kosong ({}) boleh ter-emit bridge bila semua seri tersaring — jangan
  // biarkan ia meracuni kepemilikan (bug: hx {} pada q0/html membuat SEMUA
  // keturunan kehilangan track shelf; kartu mux lolos hanya karena rantai
  // orang tuanya putus — defek #3).
  const hasUsableHx = (el: CompactElement): boolean =>
    Boolean(el.hx) && Object.values(el.hx!).some((series) => series.length > 1);
  const withHx = new Set(elements.filter(hasUsableHx).map((item) => item.id));
  for (const element of elements) parentOf.set(element.id, element.p);
  const hxOwners = new Set<string>();
  for (const element of elements) {
    if (!hasUsableHx(element)) continue;
    let cursor: string | undefined = parentOf.get(element.id);
    let owned = true;
    while (cursor) {
      if (withHx.has(cursor)) { owned = false; break; }
      cursor = parentOf.get(cursor);
    }
    if (owned) hxOwners.add(element.id);
  }

  // Lengan geometri settle (urut progres) — hanya dipakai bila ≥2 stop.
  const settledSamples = (trace.metadata.settledGeometry ?? [])
    .slice()
    .sort((a, b) => a.progress - b.progress);
  const settledViewportHeight = trace.metadata.viewport?.[1] ?? 900;
  const settledUsable = settledSamples.length >= 2;
  // STAGE114A (A4): indeks opacity per stop dari lengan bersih (boxSampling pada
  // lengan referensi → metadata.expandedLayout). Hanya dipakai bila ada.
  const settledStopOpacity = new Map<string, Map<number, number>>();
  for (const sample of trace.metadata.expandedLayout ?? []) {
    for (const [id, box] of Object.entries(sample.boxes ?? {})) {
      if (box.opacity === undefined) continue;
      const value = Number.parseFloat(box.opacity);
      if (!Number.isFinite(value)) continue;
      const at = Math.round(sample.progress * 1000) / 1000;
      let byStop = settledStopOpacity.get(id);
      if (!byStop) settledStopOpacity.set(id, (byStop = new Map()));
      byStop.set(at, value);
    }
  }
  // Rentang scroll acuan stop settle (sama dengan applySettledGeometryTracks).
  const settledReferenceMax = Math.max(
    trace.metadata.totalScrollHeight - settledViewportHeight,
    ...settledSamples.map((sample) => sample.scrollY),
    1,
  );

  // ── Kunci geometri SETTLE: pose diam terakhir menggantikan pose masuk ──
  // Elemen ber-animasi masuk (ax) tercatat pada bbox pose masuk di s=0;
  // keadaan diam terukur (lengan settle, ≥2 stop terakhir sepakat) adalah
  // kotak yang dilihat pengguna dan yang difoto frame referensi. Simpul
  // absolute dikunci ke pose settle-nya (inset + size), dan pivot translate
  // hanya membawa drift antar stop relatif ke pose itu. Pin/sticky tidak
  // disentuh (mekanismenya sudah model lain, teruji di stop 0.25).
  const settledPose = new Map<string, { x: number; y: number; w: number; h: number }>();
  const settledOverridden = new Set<string>();
  // STAGE128C: simpul yang inset-nya disinkronkan ke `s0Sample` (bukan `lastSample`)
  // saat induk dipindahkan oleh `settledPose` — basis drift-nya adalah pose s=0.
  const settledSyncedToFirst = new Set<string>();
  // STAGE112A: simpul yang inset-nya dikunci ke pose settle DAN translasi
  // statisnya dikurangkan (staticPureTranslate) — konsumen drift perlu tahu
  // persis translasi mana yang sudah dibawa inset.
  const settledStaticSubtracted = new Set<string>();
  const lastSample = settledSamples[settledSamples.length - 1];
  const prevSample = settledSamples[settledSamples.length - 2];
  if (settledUsable && lastSample && prevSample) {
    // Stabilitas diukur pada offset LOKAL (relatif induk pada frame yang
    // sama) — kotak rendered selalu berbeda antar stop karena scroll ikut
    // memindahkan induknya; yang menentukan pose adalah posisi lokal + size.
    const localOf = (sample: SettledGeometrySample, id: string): [number, number, number, number] | null => {
      const box = sample.boxes[id];
      const parentId = byId.get(id)?.p;
      const parentBox = parentId ? sample.boxes[parentId] : undefined;
      if (!box || !parentBox) return null;
      return [box.rendered[0] - parentBox.rendered[0], box.rendered[1] - parentBox.rendered[1], box.rendered[2], box.rendered[3]];
    };
    const stableLocal = (id: string): boolean => {
      const a = localOf(lastSample, id);
      const b = localOf(prevSample, id);
      if (!a || !b) return false;
      return a.every((value, index) => Math.abs(value - b[index]!) <= 2);
    };
    for (const element of elements) {
      const parentId = element.p;
      if (!parentId || element.pin || stickyInfo.has(element.id)) continue;
      if (!stableLocal(element.id)) continue;
      const local = localOf(lastSample, element.id)!;
      // Kontrak layout s=0 mengukur viewport awal terhadap rect trace.
      // Elemen yang TERLIHAT di viewport awal tidak pernah dikunci: rect s=0
      // adalah klaim layoutnya, apa pun hasil pengukuran settle (elem_24/26
      // two26: paint.size 125.5×20 di dalam induk berotasi −7° — mengunci
      // AABB 127×35.1 lalu rotasi induk menerapkannya dua kali → delta h
      // +15.34). Di luar viewport awal tidak ada cek layout: kunci menang.
      const rect = element.rect;
      const vpWidth = trace.metadata.viewport?.[0] ?? 1440;
      const inInitialViewport = rect[1] < settledViewportHeight && rect[1] + rect[3] > 0 && rect[0] < vpWidth;
      if (inInitialViewport) continue;
      settledPose.set(element.id, {
        x: Math.round(local[0] * 10) / 10,
        y: Math.round(local[1] * 10) / 10,
        // Ukuran CSS pra-transform: offsetWidth/Height bebas rotasi. Kotak
        // rendered adalah AABB — menuliskannya sebagai width CSS pada simpul
        // di dalam induk berotasi memperbesar kotak dua kali (AABB → rotasi
        // lagi). Bila layout box tak tersedia, rendered tetap dipakai.
        w: lastSample.boxes[element.id]!.layout[2] > 0 ? lastSample.boxes[element.id]!.layout[2] : local[2],
        h: lastSample.boxes[element.id]!.layout[3] > 0 ? lastSample.boxes[element.id]!.layout[3] : local[3],
      });
    }
    const s0Sample = settledSamples[0];
    const applySettledPose = (node: STDIRNode, parentOverridden = false): void => {
      const pose = settledPose.get(node.id);
      const inset = node.layout?.inset;
      const round1 = (value: number): string => `${Math.round(value * 10) / 10}px`;
      let overriddenHere = false;
      if (pose && node.layout?.position === 'absolute' && inset && /left-\[-?\d/.test(inset) && /top-\[-?\d/.test(inset)) {
        // STAGE111: pose.x/y dari settledGeometry adalah kotak PASCA-transform
        // (getBoundingClientRect). Bila simpul membawa transform statis 2D murni
        // dengan translasi (mis. translate(-50%,-50%) → matrix(1,0,0,1,-616,-266)),
        // menimpa inset tanpa mengurangi translasi tsb menerapkan translasi DUA KALI.
        const el = byId.get(node.id);
        const mStatic = node.visual?.transform ? parseMatrix2D(node.visual.transform) : null;
        const staticPureTranslate =
          mStatic !== null &&
          Math.abs(mStatic.a - 1) <= 0.02 &&
          Math.abs(mStatic.d - 1) <= 0.02 &&
          Math.abs(mStatic.b) <= 0.01 &&
          Math.abs(mStatic.c) <= 0.01 &&
          (Math.abs(mStatic.e) > 0.5 || Math.abs(mStatic.f) > 0.5) &&
          (!el || el.states.length <= 1 || el.states.every((st) => st.t === el.states[0]?.t && !st.ax?.t));
        const adjX = staticPureTranslate ? pose.x - mStatic.e : pose.x;
        const adjY = staticPureTranslate ? pose.y - mStatic.f : pose.y;
        node.layout.inset = inset
          .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${round1(adjX)}]`)
          .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${round1(adjY)}]`);
        if (staticPureTranslate) settledStaticSubtracted.add(node.id);
        if (node.sizing) {
          // Jangan menghidupkan kembali kunci sizing yang sengaja dihapus:
          // teks inline ber-glyph sengaja tanpa width/minHeight (tuliskan
          // hanya kunci yang sudah ada — kartu two26 punya keduanya).
          if (node.sizing.width !== undefined) node.sizing.width = round1(pose.w);
          if (node.sizing.minHeight !== undefined) node.sizing.minHeight = round1(pose.h);
        }
        settledOverridden.add(node.id);
        overriddenHere = true;
      } else if (
        parentOverridden &&
        !pose &&
        node.layout?.position === 'absolute' &&
        inset &&
        /left-\[-?\d/.test(inset) &&
        /top-\[-?\d/.test(inset)
      ) {
        // STAGE120B: induk baru saja dipindahkan ke kerangka koordinat `settledGeometry`,
        // sedangkan anak absolute di viewport awal dilewati `settledPose` sehingga
        // inset-nya masih relatif terhadap `parent.rect` lama (abatable elem_21 rect.y=1615
        // vs sg0.y=182 → elem_22 terlempar -1433px). Sinkronkan inset anak ke posisi
        // lokal `settledGeometry` pada s=0 (fallback lastSample).
        const s0Local = s0Sample ? localOf(s0Sample, node.id) : null;
        const syncLocal = s0Local ?? localOf(lastSample, node.id);
        if (syncLocal) {
          const el = byId.get(node.id);
          const mStatic = node.visual?.transform ? parseMatrix2D(node.visual.transform) : null;
          const staticPureTranslate =
            mStatic !== null &&
            Math.abs(mStatic.a - 1) <= 0.02 &&
            Math.abs(mStatic.d - 1) <= 0.02 &&
            Math.abs(mStatic.b) <= 0.01 &&
            Math.abs(mStatic.c) <= 0.01 &&
            (Math.abs(mStatic.e) > 0.5 || Math.abs(mStatic.f) > 0.5) &&
            (!el || el.states.length <= 1 || el.states.every((st) => st.t === el.states[0]?.t && !st.ax?.t));
          const adjX = staticPureTranslate ? syncLocal[0] - mStatic.e : syncLocal[0];
          const adjY = staticPureTranslate ? syncLocal[1] - mStatic.f : syncLocal[1];
          node.layout.inset = inset
            .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${round1(adjX)}]`)
            .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${round1(adjY)}]`);
          if (staticPureTranslate) settledStaticSubtracted.add(node.id);
          if (s0Local) settledSyncedToFirst.add(node.id);
          else settledOverridden.add(node.id);
          const s0Box = s0Sample?.boxes[node.id];
          if (
            el &&
            s0Box &&
            (Math.abs(s0Box.rendered[0] - el.rect[0]) > 2 || Math.abs(s0Box.rendered[1] - el.rect[1]) > 2)
          ) {
            overriddenHere = true;
          }
        }
      }
      for (const child of node.children) applySettledPose(child, overriddenHere);
    };
    applySettledPose(rootNode);
  }

  // ── Induk berotasi: ukuran CSS anak & inset dari balik-matriks ──────────
  // rect trace = AABB pasca-transform. Menuliskan AABB sebagai ukuran CSS di
  // dalam induk berotasi memutar kotak dua kali (elem_24/26 two26:
  // paint.size 125.5×20 di dalam induk −7° → AABB 127×35.1 ditulis sebagai
  // width → AABB kedua 50.3px tinggi → delta h +15.34; elem_26 +11.05).
  // Aturan (satu tingkat; rantai rotasi bertingkat di luar jangkauan):
  //   ukuran CSS anak  = paint.size (kotak pra-transform terukur),
  //   inset anak       = M⁻¹·(pusat AABB anak − pusat AABB induk) − size/2,
  //   ukuran CSS induk = solusi [|a|W+|b|H=aw; |c|W+|d|H=ah] — AABB induk
  //                      tetap sama, pusatnya tetap, tapi kini dalam frame
  //                      pra-transform anak-anaknya.
  const paintSizeById = new Map<string, [number, number]>();
  for (const el of elements) {
    if (el.paint?.size) paintSizeById.set(el.id, [el.paint.size[0], el.paint.size[1]]);
  }
  {
    const nodesById = new Map<string, STDIRNode>();
    const collectNodes = (node: STDIRNode): void => {
      nodesById.set(node.id, node);
      for (const child of node.children) collectNodes(child);
    };
    collectNodes(rootNode);
    const rotationOf = (node: STDIRNode | undefined): Mat2D | null => {
      const m = parseMatrix2D(node?.visual?.transform ?? null);
      if (!m) return null;
      return Math.abs(m.b) > 0.01 || Math.abs(m.c) > 0.01 ? m : null;
    };
    const effectiveRotationOf = (id: string | undefined): Mat2D | null => {
      let cur = id;
      let rot: Mat2D | null = null;
      while (cur) {
        const own = rotationOf(nodesById.get(cur));
        if (own) {
          if (rot) return null; // rantai rotasi bertingkat di luar cakupan satu-tingkat
          rot = own;
        }
        cur = byId.get(cur)?.p;
      }
      return rot;
    };
    const invertAabbSize = (rect: [number, number, number, number], rot: Mat2D): [number, number] | null => {
      const absA = Math.abs(rot.a);
      const absB = Math.abs(rot.b);
      const absC = Math.abs(rot.c);
      const absD = Math.abs(rot.d);
      const detAbs = absA * absD - absB * absC;
      if (!Number.isFinite(detAbs) || Math.abs(detAbs) <= 0.05) return null;
      const w = (rect[2] * absD - rect[3] * absB) / detAbs;
      const h = (rect[3] * absA - rect[2] * absC) / detAbs;
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
      return [w, h];
    };
    const round1 = (value: number): number => Math.round(value * 10) / 10;
    const adjustedRotRoots = new Set<string>();
    for (const element of elements) {
      const parentId = element.p;
      if (!parentId) continue;
      const node = nodesById.get(element.id);
      const parentNode = nodesById.get(parentId);
      const parentRot = effectiveRotationOf(parentId);
      if (!node || !parentNode || !parentRot) continue;
      if (rotationOf(node)) continue;
      const parentElement = byId.get(parentId);
      if (!parentElement) continue;
      const cssSize = paintSizeById.get(element.id) ?? invertAabbSize(element.rect, parentRot);
      if (!cssSize) continue;
      const ccX = element.rect[0] + element.rect[2] / 2;
      const ccY = element.rect[1] + element.rect[3] / 2;
      const pcX = parentElement.rect[0] + parentElement.rect[2] / 2;
      const pcY = parentElement.rect[1] + parentElement.rect[3] / 2;
      const dx = ccX - pcX;
      const dy = ccY - pcY;
      const det = parentRot.a * parentRot.d - parentRot.b * parentRot.c;
      if (!Number.isFinite(det) || Math.abs(det) < 0.01) continue;
      const localCx = (parentRot.d * dx - parentRot.c * dy) / det;
      const localCy = (-parentRot.b * dx + parentRot.a * dy) / det;
      // Ukuran CSS induk dari sistem AABB (hanya bila rantai rotasi satu-tingkat):
      // AABB = [|a|W + |b|H; |c|W + |d|H] — solusi memakai nilai MUTLAK.
      const grandParentId = parentElement.p;
      const grandParentElement = grandParentId ? byId.get(grandParentId) : undefined;
      const parentIsDirectRotRoot = rotationOf(parentNode) !== null;
      const parentCss = invertAabbSize(parentElement.rect, parentRot);
      const parentCssW = parentCss?.[0] ?? Number.NaN;
      const parentCssH = parentCss?.[1] ?? Number.NaN;
      const parentUsable =
        (!parentIsDirectRotRoot || effectiveRotationOf(grandParentId) === null) &&
        Number.isFinite(parentCssW) && Number.isFinite(parentCssH) &&
        parentCssW > 0 && parentCssH > 0;
      const inset = node.layout?.inset ?? '';
      if (
        parentUsable &&
        node.layout?.position === 'absolute' && /left-\[-?\d/.test(inset) && /top-\[-?\d/.test(inset)
      ) {
        // Anak: pusat lokal = setengah ukuran CSS induk BARU + offset lokal
        // terukur; inset = pusat lokal − setengah ukuran CSS anak.
        const childCenterX = parentCssW / 2 + localCx;
        const childCenterY = parentCssH / 2 + localCy;
        node.layout.inset = inset
          .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${round1(childCenterX - cssSize[0] / 2)}px]`)
          .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${round1(childCenterY - cssSize[1] / 2)}px]`);
        // STAGE112A: inset ditulis ulang di frame pra-transform induk (pusat
        // AABB) — pengurangan translasi statis dari applySettledPose tidak
        // berlaku lagi di sini.
        settledStaticSubtracted.delete(node.id);
        if (node.sizing) {
          // Ukuran CSS pra-transform: paint.size adalah pengukuran eksplisit
          // — tulis meski kunci sebelumnya dihapus (teks ber-glyph), karena
          // AABB matematika rotasi mensyaratkan kotak pra-transform ini.
          node.sizing.width = `${round1(cssSize[0])}px`;
          node.sizing.minHeight = `${round1(cssSize[1])}px`;
        }
        settledOverridden.add(node.id);
      }
      if (parentIsDirectRotRoot && parentUsable && parentNode.sizing && !adjustedRotRoots.has(parentNode.id)) {
        adjustedRotRoots.add(parentNode.id);
        // Induk: jangkar PUSAT AABB — inset baru = pusat AABB − origin
        // grandparent − setengah ukuran CSS baru. AABB hasil rotasi kotak
        // baru tetap sama (pusat dipertahankan), tetapi kini ukuran CSS-nya
        // benar dalam frame pra-transform anak-anaknya.
        const parentInset = parentNode.layout?.inset ?? '';
        if (grandParentElement && parentNode.layout && /left-\[-?\d/.test(parentInset) && /top-\[-?\d/.test(parentInset)) {
          const newInsetX = round1(pcX - parentCssW / 2 - grandParentElement.rect[0]);
          const newInsetY = round1(pcY - parentCssH / 2 - grandParentElement.rect[1]);
          parentNode.layout.inset = parentInset
            .replace(/left-\[-?\d+(?:\.\d+)?px\]/, `left-[${newInsetX}px]`)
            .replace(/top-\[-?\d+(?:\.\d+)?px\]/, `top-[${newInsetY}px]`);
        }
        if (parentNode.sizing.width !== undefined) parentNode.sizing.width = `${round1(parentCssW)}px`;
        if (parentNode.sizing.minHeight !== undefined) parentNode.sizing.minHeight = `${round1(parentCssH)}px`;
        settledOverridden.add(parentNode.id);
      }
    }
  }

  // ── Konsistensi deteksi terkunci: SATU predikat untuk dua konsumen ────────
  // toNode mengemisikan `position:fixed` lewat cabang p===1; suppress trek
  // kompensasi (`lm`) selama ini membaca fixedSubtreeIds — dua detektor yang
  // tidak saling mengunci. Locomotive elem_7: p=1 di 80 state → fixed
  // diemisikan, `fixedSubtreeIds` tidak menerimanya (dy −225 < 500) → trek
  // wrapper `lm` 0→5698 (= maxScroll) tetap terpasang di atas kunci CSS.
  // Predikat disalin kata-per-kata dari cabang p isPinnedFixed agar emisi dan
  // supresi tidak bisa saling mendahului lagi.
  const pinnedEmissionIds = new Set<string>();
  for (const el of elements) {
    if (el.style?.pos === 'sticky') continue;
    if (el.states.length > 0 && (el.states.length >= 2 || el.style?.pos === 'fixed') && el.states.every((s) => s.p === 1)) {
      pinnedEmissionIds.add(el.id);
    }
  }

  // STAGE112A: indeks simpul FINAL (setelah applySettledPose + blok induk
  // berotasi) — translasi statis `visual.transform` dibaca dari sini oleh
  // arm drift settle.
  const nodesById = new Map<string, STDIRNode>();
  {
    const indexNodes = (node: STDIRNode): void => {
      nodesById.set(node.id, node);
      for (const child of node.children) indexNodes(child);
    };
    indexNodes(rootNode);
  }

  // STAGE128C: cegah pin bersarang — hanya kontainer terluar yang menjadi akar
  // pin (GSAP `pin: true` atau wrapper kompensasi `lm`), keturunannya ikut bergerak
  // bersama induk tanpa memancarkan `pin: true` tambahan.
  const pinnedContainerIds = new Set<string>();
  for (const el of elements) {
    if (
      el.style?.pos !== 'fixed' &&
      el.style?.pos !== 'sticky' &&
      !fixedSubtreeIds.has(el.id) &&
      !stickyInfo.has(el.id) &&
      !stickySubtreeIds.has(el.id) &&
      (el.role === 'container' || el.role === 'card') &&
      el.states.filter((st) => st.p === 1).length >= 3
    ) {
      pinnedContainerIds.add(el.id);
    }
  }
  const pinnedSubtreeIds = new Set<string>();
  for (const el of elements) {
    for (let cursor = el.p; cursor; cursor = byId.get(cursor)?.p) {
      if (pinnedContainerIds.has(cursor)) {
        pinnedSubtreeIds.add(el.id);
        break;
      }
    }
  }

  for (const element of elements) {
    if (element.states.length === 0) continue;
    let timeline = buildTracks(element, element.states, trace.metadata.totalScrollHeight, heroMedia, heroAnchor, hxOwners, scrollScale, fixedSubtreeIds, new Set(stickyInfo.keys()), fixedHideIds, childHideIds, stickySubtreeIds, stickyInertIds, pinnedEmissionIds, isTransformScroll, unreliableLmIds, settledStopOpacity, pinnedSubtreeIds);
    // Elemen yang posisi viewport-nya dimiliki CSS (root fixed/evidence,
    // root sticky, sticky inert) tidak boleh menerima drift settle: offset
    // "anak terkunci − induk menggulir" adalah kompensasi scroll, bukan gerak
    // (brittany elem_2: header sticky, viewport-y 0 konstan di 80 state,
    // drift settle 0→2959.6 = maxScroll → hero terdorong keluar viewport
    // di stop 0.25+). Anak-anak DI DALAM root tetap diproses — gerak
    // internalnya nyata (kartu marquee two26 di dalam body fixed).
    if (settledUsable && !stickyInfo.has(element.id) && !element.pin && !fixedRootIds.has(element.id) && !stickyInertIds.has(element.id)) {
      timeline = applySettledGeometryTracks(
        timeline,
        element,
        element.p ? byId.get(element.p) : undefined,
        settledSamples,
        trace.metadata.totalScrollHeight,
        settledViewportHeight,
        settledOverridden.has(element.id) ? 'last' : settledSyncedToFirst.has(element.id) ? 'first' : false,
        // STAGE112A: drift relatif ke pose statis inset (rect − translasi
        // statis yang dikurangkan), lihat staticTranslateOfTransform.
        staticTranslateOfTransform(nodesById.get(element.id)?.visual?.transform),
        settledStaticSubtracted.has(element.id),
      );
    } else if (settledUsable && (fixedRootIds.has(element.id) || fixedHideIds.has(element.id) || childHideIds.has(element.id))) {
      // STAGE114: elemen terkunci-viewport — kotak settle per stop mengalahkan
      // state sweep yang path-dependent / ter-dekimasi (lihat reconcileLockedTrackAtStops).
      timeline = reconcileLockedTrackAtStops(timeline, element, settledSamples, settledReferenceMax, scrollScale, settledViewportHeight);
    }
    if (timeline) kinetics.push(applyMeasuredPinRange(timeline, element.pin, scrollScale));
    for (const triggerTimeline of buildTriggerTimeline(element, scrollScale)) kinetics.push(triggerTimeline);
  }

  // STAGE112B: pemilik `x-window` — dokumen itu sendiri yang bergulir ke kanan.
  // Gerak sumbu-X tidak tercatat di `states` (hanya `y`) dan `lm` memerlukan
  // induk ter-retensi yang diam, sementara body ikut bergulir → tanpa ini
  // kandidat diam. Elemen yang MENGALIR bersama window (anak langsung akar
  // gulir: body/html; atau akar trace bila keduanya tidak ter-retensi) mendapat
  // track translateX 0 → −rentang sepanjang progres — model "panggung fixed +
  // track" STAGE108. Elemen terkunci (p=1 di semua state / position:fixed)
  // tidak digerakkan; elemen yang sudah punya track translateX sendiri
  // dibiarkan (dua track kanal sama saling menimpa).
  const horizontalWindowRange = trace.metadata.scrollDriver?.driver === 'x-window'
    ? (trace.metadata.scrollDriver.horizontal?.range ?? 0)
    : 0;
  if (horizontalWindowRange > 0) {
    const scrollRoot = elements.find((el) => el.tag === 'body') ?? elements.find((el) => el.tag === 'html');
    const isAncestorOfScrollRoot = (id: string): boolean => {
      for (let cursor = scrollRoot?.p; cursor; cursor = byId.get(cursor)?.p) if (cursor === id) return true;
      return false;
    };
    const ownsTranslateX = new Set(
      kinetics.flatMap((timeline) => timeline.tracks.filter((track) => track.property === 'translateX').map((track) => track.targetId.replace(/__wrap$/, ''))),
    );
    for (const el of elements) {
      const flows = scrollRoot
        ? el.p === scrollRoot.id || (!el.p && el !== scrollRoot && !isAncestorOfScrollRoot(el.id))
        : !el.p;
      if (!flows || el.states.length === 0) continue;
      if (el.states.every((st) => st.p === 1) || el.style?.pos === 'fixed' || pinnedEmissionIds.has(el.id) || ownsTranslateX.has(el.id)) continue;
      const track: STDIRTrack = {
        targetId: el.id,
        property: 'translateX',
        pivots: [{ progress: 0, value: 0 }, { progress: 1, value: -horizontalWindowRange }],
      };
      const existing = kinetics.find((timeline) => timeline.id === `tl_${el.id}`);
      if (existing) existing.tracks.push(track);
      else kinetics.push({ id: `tl_${el.id}`, triggerId: el.id, start: 'top bottom', end: 'bottom top', scrub: true, tracks: [track] });
    }
  }

  // Pilar 2: track yang menargetkan simpul media ter-koalesensi (atau simpul
  // shadow ter-prune) tidak boleh ikut: target tak ada di pohon → GSAP diam,
  // tetapi validasi ST-DIR gagal karena targetId tak resolve. Sanitasi di
  // sumber, bukan tambalan runtime.
  const treeIds = new Set<string>();
  const collectTreeIds = (node: STDIRNode): void => {
    treeIds.add(node.id);
    for (const child of node.children) collectTreeIds(child);
  };
  collectTreeIds(rootNode);
  const sanitizedKinetics = kinetics
    .map((timeline) => ({
      ...timeline,
      tracks: timeline.tracks.filter((track) =>
        treeIds.has(track.targetId.replace(/__wrap$/, ''))),
    }))
    .filter((timeline) => timeline.tracks.length > 0);

  // Rail #5: setelah kanonikalisasi tidak boleh ada track yang menunjuk id
  // terbuang. Assertion di sumber — target media harus host kanonik, shadow
  // internal tidak dirender dan tidak dianimasikan.
  const droppedTrackTargets = new Set<string>();
  for (const timeline of sanitizedKinetics) {
    for (const track of timeline.tracks) {
      const targetId = track.targetId.replace(/__wrap$/, '');
      if (mediaGraph.droppedIds.has(targetId)) droppedTrackTargets.add(targetId);
    }
  }
  if (droppedTrackTargets.size > 0) {
    throw new Error(
      `[stdir] target kinetics menunjuk id yang dibuang kanonikalisasi: ${[...droppedTrackTargets].join(', ')}`,
    );
  }

  // Mode measured: pastikan setiap induk dari anak absolute terposisi,
  // supaya koordinat parent-relative tidak melompat ke leluhur lain.
  const ensurePositioned = (node: STDIRNode): void => {
    if (node.children.some((child) => child.layout?.position === 'absolute') && !node.layout?.position) {
      node.layout = { ...(node.layout ?? {}), position: 'relative' };
    }
    for (const child of node.children) ensurePositioned(child);
  };
  ensurePositioned(rootNode);

  const spec: STDIRSpec = {
    version: '2.0',
    theme,
    root: rootNode,
    kinetics: sanitizedKinetics,
    metadata: {
      title: trace.metadata.title,
      url: trace.metadata.url,
      viewport: trace.metadata.viewport,
      totalScrollHeight: trace.metadata.totalScrollHeight,
      renderingParadigm: trace.metadata.renderingParadigm,
      layoutMode,
      sampledAt: trace.metadata.sampledAt,
      generatedBy: 'deterministic',
      ...(trace.metadata.scrollDriver ? { scrollDriver: trace.metadata.scrollDriver } : {}),
    },
  };

  if (trace.interactions?.length) spec.interactions = trace.interactions;
  const rawTimeTracks = deriveTimeTracks(trace);
  if (rawTimeTracks.length > 0) spec.timeTracks = rawTimeTracks;
  // STAGE116 (Invariant I4): rekonsiliasi timeTracks vs scroll-tracks terhadap settledGeometry.
  const i4Repairs = reconcileTimeTracksAgainstSettled(spec, trace);
  const timeTracks = spec.timeTracks ?? [];
  // STAGE112B: mesin status INTERAKSI yang menguasai visibility/opacity sebuah
  // simpul (atau turunannya) tetap berkuasa — jangan kunci tersembunyi secara
  // statis (menu hover yang dibuka lewat interaksi).
  {
    // HANYA mesin status interaksi: track waktu (opacity/transform) tidak bisa
    // membuat elemen `visibility:hidden` tampak di sumber — track opacity
    // "warisan" (fade entrance leluhur) pada thumbnail tersembunyi garonzi1925
    // dulu membuka kembali elemen yang menyembunyikannya.
    const owned = new Set<string>();
    for (const graph of spec.interactions ?? []) {
      for (const state of Object.values(graph.states)) {
        for (const [id, value] of Object.entries(state)) {
          if ('visibility' in value.style || 'opacity' in value.style) owned.add(id);
        }
      }
    }
    if (owned.size > 0) {
      const mark = (node: STDIRNode): boolean => {
        let isOwned = owned.has(node.id);
        for (const child of node.children) isOwned = mark(child) || isOwned;
        if (isOwned) owned.add(node.id);
        return isOwned;
      };
      mark(rootNode);
      const unhide = (node: STDIRNode): void => {
        if (node.visual?.visibility === 'hidden' && owned.has(node.id)) delete node.visual.visibility;
        for (const child of node.children) unhide(child);
      };
      unhide(rootNode);
    }
  }
  // Interaction-owned properties and time tracks cannot also be scroll scrubs.
  const interactionProperties = new Map<string, Set<string>>();
  for (const graph of spec.interactions ?? []) for (const [id, value] of Object.entries(graph.states[graph.initial] ?? {})) {
    const props = interactionProperties.get(id) ?? new Set<string>();
    for (const prop of Object.keys(value.style)) props.add(prop);
    interactionProperties.set(id, props);
  }
  spec.kinetics = spec.kinetics.map(timeline => ({ ...timeline, tracks: timeline.tracks.filter(track => {
    const props = interactionProperties.get(track.targetId);
    return !props?.has(track.property) && !(props?.has('transform') && /^(translate|scale|rotate|skew)/.test(track.property)) &&
      !timeTracks.some(t => t.targetId === track.targetId && t.property === track.property);
  }) })).filter(t => t.tracks.length > 0);
  // STAGE114: pin di dalam lapisan transform yang tidak berada di origin viewport
  // memakai `pinType: 'transform'` (setelah sanitasi track agar bukti statis
  // dibaca dari pohon akhir).
  spec.kinetics = applyTransformPinType(spec.kinetics, { root: rootNode });

  // ── Keadaan awal kanal scrub HARUS tertulis di style ─────────────────────
  // `tl.set(target, {...}, 0)` di runtime tidak dijamin ter-render pada
  // playhead 0 (zero-duration tween di posisi 0 + scrub: GSAP hanya merender
  // tween yang "mulai"). pudding elem_91: overlay krem 1440x900 terukur
  // opacity 0 di s=0, hanya hidup di pivot scrub — dirender OPAK, menutup
  // 24/24 label (elem_9 "VICE" dll). Bakar pivot pertama (progress 0) timeline
  // scrub ke visual simpul; scrub GSAP menimpa style inline saat berjalan,
  // jadi tidak ada konflik. Timeline ber-trigger dikecualikan: nilai from-nya
  // hanya berlaku SAAT PICU (immediateRender:false), bukan keadaan s=0.
  {
    const nodeById = new Map<string, STDIRNode>();
    const indexNodes = (node: STDIRNode): void => {
      nodeById.set(node.id, node);
      for (const child of node.children) indexNodes(child);
    };
    indexNodes(rootNode);
    for (const timeline of spec.kinetics) {
      if (timeline.isTrigger) continue;
      for (const track of timeline.tracks) {
        if (track.property !== 'opacity') continue;
        const first = track.pivots[0];
        if (!first || first.progress !== 0 || typeof first.value !== 'number') continue;
        const node = nodeById.get(track.targetId);
        if (!node || node.visual?.opacity !== undefined) continue;
        node.visual = { ...node.visual, opacity: first.value };
      }
    }
  }
  const invariants = reconcileAndAuditSTDIR(spec, trace, {
    measuredInset: options.measuredInset,
    priorRepairs: i4Repairs,
  });
  const validation = validateSTDIR(spec);
  const { count, depth } = countNodes(rootNode);

  const report: BuildReport = {
    nodeCount: count,
    depth,
    timelineCount: sanitizedKinetics.length,
    trackCount: sanitizedKinetics.reduce((sum, timeline) => sum + timeline.tracks.length, 0),
    typeScale: theme.typography.typeScale,
    scaleRange: theme.scaleRange,
    m4Pass: theme.scaleRange >= 10,
    capturedFamilies,
    validation,
    lockedCompensationTracks: invariants.lockedCompensationTracks,
    duplicateTextNodes: invariants.duplicateTextNodes,
    inlineGlyphHosts: [...inlineGlyphHosts],
    synthesizedSegmentHosts: [...synthesizedSegmentHosts],
    invariants,
  };


  return { spec, report };
}
