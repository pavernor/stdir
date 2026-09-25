/**
 * Canonical Media Graph (Tahap 3) — satu kotak media = satu simpul kanonik.
 *
 * Modul ini menaikkan `coalesceMediaClusters` (Atomic Compound Media) menjadi
 * graf eksplisit dengan peran (host/poster/content/shadow-internal) dan
 * geometri per-fase.  Kontrak fase adalah koreksi dari evidence packet
 * (docs/MEDIA_LIFECYCLE_PLAN.md §3.1):
 *
 *   Jangan pernah mencampur geometri fase-ready milik host dengan geometri
 *   fase-loading milik layer.  Pada COLLINS, slot DOM yang sama adalah `img`
 *   poster saat loading `[344,97, 903,01]` dan `mux-player` saat ready
 *   `[333,5, 987,1]`; selisih (11,47, −84,1) adalah dua fase dari satu slot,
 *   bukan offset shadow internal (semua internal Δ 0, transform none).
 *
 * `phases.ready` (= `settledBox` representatif) adalah otoritas layout;
 * `phases.loading` adalah bukti paint-state.  Modul ini murni (tanpa impor
 * Node) agar aman dipakai builder maupun adapter evaluator.
 */
import type { CompactElement } from '../probe/types.js';
import {
  carriesVideo,
  coalesceMediaClusters,
  isMediaVisual,
  isShadowNodeId,
  settledBox,
  type Box,
  type MediaCoalesceResult,
} from './media-coalesce.js';

export type MediaKind = 'image' | 'video' | 'mux-player' | 'canvas';

/** Rail #2: aturan per-media, bukan global. */
export type MediaReadyRule = 'fill-host' | 'preserve-measured-inset';

/**
 * Rail #1: readiness dan animation TIDAK boleh tercampur.
 *
 * readiness = keadaan media (loading → ready; swap elemen saat hidrasi).
 * animation = keadaan visual slot (initial → settled; reveal/scroll F4).
 *
 * COLLINS hero: readiness.delta = (−11,47, +84,09) (morf img→mux-player),
 * animation.kind = static.
 * Kartu shelf: readiness.delta ≈ 0, animation.delta = (0, −173,77, 0, +173,77)
 * dengan kind = reveal — ukuran reveal TIDAK boleh dibaca sebagai ukuran
 * video final.
 */
export interface CanonicalMediaPhases {
  readiness: {
    /** Kotak fase loading (poster di q-path yang sama). Bukti paint. */
    loading: Box;
    /** Kotak pertama saat media siap (slot host) — frame layout untuk layer. */
    ready: Box;
    /** ready − loading. */
    delta: Box;
    /** True bila slot berganti elemen saat hidrasi (mis. img → mux-player). */
    swap: boolean;
    /** content.rect − ready (inset terukur layer; `preserve-measured-inset`). */
    contentInset: Box;
  };
  animation: {
    initial: Box;
    /** settledBox rep — termasuk pertumbuhan reveal. */
    settled: Box;
    delta: Box;
    kind: 'static' | 'reveal';
  };
  classification: {
    loadingToReady: 'readiness' | 'static';
    readyToSettled: 'animation:reveal' | 'static';
  };
}

export interface CanonicalMediaLifecycle {
  initial: 'poster' | 'content' | 'fallback';
  ready: 'content' | 'poster' | 'fallback';
  timeout: 'poster' | 'fallback';
  error: 'poster' | 'fallback';
  /** Rail #2: per-media. reveal tanpa swap → preserve-measured-inset. */
  readyRule: MediaReadyRule;
  /** Warna host terukur (mis. rgb(204,204,204)) — bukan repaint baru. */
  fallbackColor?: string;
}

export interface CanonicalMediaLayer {
  nodeId: string;
  /** Elemen sumber di trace (id asli) — untuk memetakan motion referensi saat
   *  `nodeId` sintetis (`__content`/`__poster`) tidak ada di referensi. */
  sourceNodeId: string;
  src?: string;
  rect: Box;
  inShadow: boolean;
}

export interface CanonicalContentLayer extends CanonicalMediaLayer {
  mediaType: 'image' | 'video';
}

export interface CanonicalMedia {
  /** Id sintetis stabil: `media:<hostId>`. */
  id: string;
  hostId: string;
  hostTag: string;
  kind: MediaKind;
  poster?: CanonicalMediaLayer;
  content?: CanonicalContentLayer;
  lifecycle?: CanonicalMediaLifecycle;
  phases: CanonicalMediaPhases;
  /** Internal shadow yang tidak pernah menentukan layout final (poster resmi &
   *  content dikecualikan — keduanya punya peran kanonik sendiri). */
  shadowInternalIds: string[];
  playbackId?: string;
  /** Anggota klaster atomik asal (diagnostik). */
  memberIds: string[];
}

export interface CanonicalMediaGraph {
  media: CanonicalMedia[];
  /** Setiap node media-visual → id kanoniknya. */
  byNodeId: Map<string, string>;
  hostIds: Set<string>;
  /** Node yang tidak boleh dirender ulang sebagai simpul terpisah. */
  droppedIds: Set<string>;
  /** Hasil koalesensi mentah — konsumen simetris (evaluator) memakai ini. */
  atomic: MediaCoalesceResult;
}

const STREAM_SRC_RE = /stream\.mux\.com|\.m3u8|\.mp4/;
const THUMBNAIL_RE = /image\.mux\.com|thumbnail/;

const qpathOf = (id: string): string => id.replace(/^q/, '').replace(/#\d+$/, '');
const rectOf = (element: CompactElement): Box => [
  element.rect[0],
  element.rect[1],
  element.rect[2],
  element.rect[3],
];
const deltaOf = (loading: Box, ready: Box): Box => [
  Math.round((ready[0] - loading[0]) * 100) / 100,
  Math.round((ready[1] - loading[1]) * 100) / 100,
  Math.round((ready[2] - loading[2]) * 100) / 100,
  Math.round((ready[3] - loading[3]) * 100) / 100,
];

function kindOf(tag: string, mediaType?: string): MediaKind {
  const lower = tag.toLowerCase();
  if (lower === 'mux-player') return 'mux-player';
  if (lower === 'video' || lower === 'mux-video' || mediaType === 'video') return 'video';
  if (lower === 'canvas') return 'canvas';
  return 'image';
}

function playbackIdOf(...urls: Array<string | undefined>): string | undefined {
  for (const url of urls) {
    const match = url ? /(?:stream|image)\.mux\.com\/([A-Za-z0-9]+)/.exec(url) : null;
    if (match) return match[1];
  }
  return undefined;
}

/** Semua keturunan (light DOM `.` maupun shadow `s`) dari sebuah id. */
function descendantsOf(elements: CompactElement[], id: string): string[] {
  return elements
    .filter((el) => el.id.startsWith(`${id}.`) || el.id.startsWith(`${id}s`))
    .map((el) => el.id);
}

export function buildCanonicalMediaGraph(elements: CompactElement[]): CanonicalMediaGraph {
  const atomic = coalesceMediaClusters(elements);
  const media: CanonicalMedia[] = [];
  const byNodeId = new Map<string, string>();
  const hostIds = new Set<string>();

  // ── klaster video: host + poster + content + internal ─────────────────────
  for (const cluster of atomic.clusters) {
    const representative = cluster.representative;
    const canonicalId = `media:${representative.id}`;
    const hostQ = qpathOf(representative.id);

    // Poster = layer img di slot q-path yang sama (fase loading), fallback ke
    // img thumbnail non-shadow mana pun.  Di COLLINS hero ini `…0.0.0`
    // (y=903 saat loading) sedangkan `#1` host adalah slot yang sama setelah
    // morf img→mux-player (y=987).
    // Poster: img di slot yang sama → img/media-poster-image ber-thumbnail →
    // media-poster-image apa pun (representasi poster custom/mux-shadow).
    const posterMember = cluster.members.find(
      (member) => member.tag === 'img' && qpathOf(member.id) === hostQ,
    ) ?? cluster.members.find(
      (member) => (member.tag === 'img' || member.tag === 'media-poster-image') && THUMBNAIL_RE.test(member.src ?? ''),
    ) ?? cluster.members.find((member) => member.tag === 'media-poster-image');
    const contentMember = cluster.members.find(
      (member) => (member.tag === 'video' || member.tag === 'mux-video') && STREAM_SRC_RE.test(member.src ?? ''),
    ) ?? cluster.members.find((member) => member.tag === 'video' || member.tag === 'mux-video');

    // Fase dipisah (rail #1): `ready` = kotak pertama saat media siap (frame
    // layout), `settled` = settledBox repr (termasuk pertumbuhan reveal).
    const ready = rectOf(representative);
    const settled = settledBox(representative);
    const loading = posterMember ? rectOf(posterMember) : ready;
    const sizeGrowth = Math.abs(settled[2] - ready[2]) > 2 || Math.abs(settled[3] - ready[3]) > 2;
    const animationKind: 'static' | 'reveal' = sizeGrowth ? 'reveal' : 'static';
    const swapped = Boolean(posterMember && posterMember.tag !== representative.tag);
    // Layer tidak boleh memakai id host (duplikat data-node → layer tertolak
    // pruner, konten hilang). Kasus nyata: overlay beberapa video+img dalam
    // satu klaster — content member = representatif itu sendiri.
    const posterNodeId = posterMember
      ? (posterMember.id !== representative.id ? posterMember.id : `${representative.id}__poster`)
      : undefined;
    const contentNodeId = contentMember
      ? (contentMember.id !== representative.id ? contentMember.id : `${representative.id}__content`)
      : undefined;
    const poster = posterMember && posterNodeId
      ? {
          nodeId: posterNodeId,
          sourceNodeId: posterMember.id,
          ...(posterMember.src ? { src: posterMember.src } : {}),
          rect: rectOf(posterMember),
          inShadow: isShadowNodeId(posterMember.id),
        }
      : undefined;
    const content = contentMember && contentNodeId
      ? {
          nodeId: contentNodeId,
          sourceNodeId: contentMember.id,
          ...(contentMember.src ? { src: contentMember.src } : {}),
          rect: rectOf(contentMember),
          inShadow: isShadowNodeId(contentMember.id),
          mediaType: kindOf(contentMember.tag, contentMember.mediaType) === 'image' ? 'image' as const : 'video' as const,
        }
      : undefined;
    const shadowInternalIds = cluster.members
      .filter(
        (member) =>
          isShadowNodeId(member.id) &&
          member.id !== posterMember?.id &&
          member.id !== contentMember?.id,
      )
      .map((member) => member.id);

    const videoBearing = carriesVideo(representative) || Boolean(contentMember);
    const lifecycle: CanonicalMediaLifecycle | undefined = videoBearing && content
      ? {
          initial: poster ? 'poster' : 'content',
          ready: 'content',
          timeout: poster ? 'poster' : 'fallback',
          error: poster ? 'poster' : 'fallback',
          // Rail #2: reveal/pertumbuhan ukuran bukan readiness → jangan paksa
          // layer mengisi kotak settled; pertahankan inset terukur.
          readyRule: animationKind === 'reveal' ? 'preserve-measured-inset' : 'fill-host',
          ...(representative.style?.bg ? { fallbackColor: representative.style.bg } : {}),
        }
      : undefined;
    const contentInset: Box = content
      ? [
          Math.round((content.rect[0] - ready[0]) * 100) / 100,
          Math.round((content.rect[1] - ready[1]) * 100) / 100,
          Math.round((content.rect[2] - ready[2]) * 100) / 100,
          Math.round((content.rect[3] - ready[3]) * 100) / 100,
        ]
      : [0, 0, 0, 0];

    media.push({
      id: canonicalId,
      hostId: representative.id,
      hostTag: representative.tag,
      kind: kindOf(representative.tag, representative.mediaType),
      ...(poster ? { poster } : {}),
      ...(content ? { content } : {}),
      ...(lifecycle ? { lifecycle } : {}),
      phases: {
        readiness: {
          loading,
          ready,
          delta: deltaOf(loading, ready),
          swap: swapped,
          contentInset,
        },
        animation: {
          initial: ready,
          settled,
          delta: deltaOf(ready, settled),
          kind: animationKind,
        },
        classification: {
          loadingToReady: swapped ? 'readiness' : 'static',
          readyToSettled: animationKind === 'reveal' ? 'animation:reveal' : 'static',
        },
      },
      shadowInternalIds,
      ...(playbackIdOf(representative.src, poster?.src, content?.src)
        ? { playbackId: playbackIdOf(representative.src, poster?.src, content?.src)! }
        : {}),
      memberIds: cluster.members.map((member) => member.id),
    });

    hostIds.add(representative.id);
    byNodeId.set(representative.id, canonicalId);
    for (const member of cluster.members) {
      byNodeId.set(member.id, canonicalId);
      for (const descendant of descendantsOf(elements, member.id)) {
        byNodeId.set(descendant, canonicalId);
      }
    }
  }

  // ── media mandiri (tanpa klaster): host = dirinya sendiri ────────────────
  for (const element of elements) {
    if (!isMediaVisual(element)) continue;
    if (byNodeId.has(element.id) || atomic.droppedIds.has(element.id)) continue;
    const canonicalId = `media:${element.id}`;
    const rect = rectOf(element);
    const kind = kindOf(element.tag, element.mediaType);
    const videoBearing = kind === 'video' || kind === 'mux-player' || element.mediaType === 'video';
    const posterSrc = element.poster?.trim().split(/\s+/)[0];
    // Layer media tunggal (native video/img tanpa klaster) tidak punya node
    // terpisah di trace. Beri id sintetis deterministik agar jalur host/layer
    // tetap dapat dirender dan diperiksa (host = wrapper, content = layer).
    const contentNodeId = `${element.id}__content`;
    const posterNodeId = `${element.id}__poster`;
    const lifecycle: CanonicalMediaLifecycle | undefined = videoBearing
      ? {
          initial: posterSrc ? 'poster' : 'content',
          ready: 'content',
          timeout: posterSrc ? 'poster' : 'fallback',
          error: posterSrc ? 'poster' : 'fallback',
          readyRule: 'fill-host',
          ...(element.style?.bg ? { fallbackColor: element.style.bg } : {}),
        }
      : undefined;
    media.push({
      id: canonicalId,
      hostId: element.id,
      hostTag: element.tag,
      kind,
      ...(posterSrc
        ? { poster: { nodeId: posterNodeId, sourceNodeId: element.id, src: posterSrc, rect, inShadow: isShadowNodeId(element.id) } }
        : {}),
      content: {
        nodeId: contentNodeId,
        sourceNodeId: element.id,
        ...(element.src ? { src: element.src } : {}),
        rect,
        inShadow: isShadowNodeId(element.id),
        mediaType: element.mediaType === 'video' ? 'video' : 'image',
      },
      ...(lifecycle ? { lifecycle } : {}),
      phases: {
        readiness: { loading: rect, ready: rect, delta: [0, 0, 0, 0], swap: false, contentInset: [0, 0, 0, 0] },
        animation: { initial: rect, settled: rect, delta: [0, 0, 0, 0], kind: 'static' },
        classification: { loadingToReady: 'static', readyToSettled: 'static' },
      },
      shadowInternalIds: [],
      memberIds: [element.id],
    });
    hostIds.add(element.id);
    byNodeId.set(element.id, canonicalId);
    for (const descendant of descendantsOf(elements, element.id)) {
      if (!byNodeId.has(descendant)) byNodeId.set(descendant, canonicalId);
    }
  }

  // Node yang dilebur tetapi tidak terpetakan (mis. keturunan jauh) tetap
  // diarahkan ke klaster terdekat agar coverage audit tidak bolong.
  for (const droppedId of atomic.droppedIds) {
    if (byNodeId.has(droppedId)) continue;
    const owner = media.find((entry) =>
      entry.memberIds.some((memberId) => droppedId.startsWith(`${memberId}.`) || droppedId.startsWith(`${memberId}s`)),
    );
    if (owner) byNodeId.set(droppedId, owner.id);
  }

  return { media, byNodeId, hostIds, droppedIds: atomic.droppedIds, atomic };
}
