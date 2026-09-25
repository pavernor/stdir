/**
 * Atomic Compound Media Coalescing (Pilar 2) — satu aturan, dua konsumen:
 * builder (membentuk AST kanonik) dan adapter evaluator (menyusun graf
 * referensi dengan kontrak yang sama, agar node fallback yang dilebur tidak
 * dilaporkan sebagai MISSING_TOPOLOGICAL_NEIGHBOR).
 *
 * Murni — tanpa impor Node — agar aman dipakai di konteks evaluator.
 */
import type { CompactElement } from '../probe/types.js';

export type Box = [number, number, number, number];

const MEDIA_VISUAL_TAGS = new Set([
  'img', 'video', 'mux-player', 'mux-video', 'media-poster-image', 'picture', 'canvas',
]);

export const MEDIA_COALESCE_OVERLAP = 0.6;

export function isMediaVisual(el: CompactElement): boolean {
  return el.atomic === 1 || el.media === 1 || el.mediaType === 'video' || MEDIA_VISUAL_TAGS.has(el.tag);
}

/** Kotak "settled": posisi rect + delta lm terakhir, ukuran maksimum antar-state. */
export function settledBox(el: CompactElement): Box {
  const last = el.states[el.states.length - 1];
  const lm = last?.lm ?? [0, 0];
  let width = el.rect[2];
  let height = el.rect[3];
  for (const state of el.states) {
    if (state.sz) {
      width = Math.max(width, state.sz[0]);
      height = Math.max(height, state.sz[1]);
    }
  }
  return [el.rect[0] + lm[0], el.rect[1] + lm[1], width, height];
}

export function boxArea(box: Box): number {
  return Math.max(0, box[2]) * Math.max(0, box[3]);
}

/** Rasio tumpang-tindih terhadap kotak terkecil (1 = salah satu terkandung). */
export function overlapRatio(a: Box, b: Box): number {
  const xOverlap = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const yOverlap = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const smallest = Math.min(boxArea(a), boxArea(b));
  return smallest > 0 ? (xOverlap * yOverlap) / smallest : 0;
}

/**
 * IoU sejati (irisan / gabungan). Dipakai untuk klasterisasi: rasio-terhadap-
 * terkecil akan menelan ikon kecil yang sah menumpuk di atas video/foto
 * (rasio 1.0), sedangkan IoU-nya mendekati nol. Poster↔video dengan offset
 * ~90 px tetap ≈ 0,77 sehingga ambang 0,6 aman.
 */
export function unionIou(a: Box, b: Box): number {
  const xOverlap = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const yOverlap = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const intersection = xOverlap * yOverlap;
  const union = boxArea(a) + boxArea(b) - intersection;
  return union > 0 ? intersection / union : 0;
}

export function isShadowNodeId(id: string): boolean {
  return id.replace(/^q/, '').split('.').some((seg) => /^\d+s$/.test(seg));
}

/**
 * Dua node berada di slot logis yang sama — bukan sekadar kotak yang
 * bertumpuk. IoU saja berbahaya: carousel/crossfade/overlay dapat menaruh dua
 * media independen di kotak identik, dan keduanya harus tetap dua logical
 * media. Relasi yang diizinkan:
 *   - q-path sama (morf elemen: img → mux-player memakai slot yang sama);
 *   - leluhur/keturunan lewat prefix q-path (termasuk anak shadow `…s`);
 *   - sibling dengan peran komplementer (satu poster `img`/`media-poster-image`
 *     + satu pembawa video) di parent yang sama — pola compound media.
 * Dua video bersaudara yang bertumpuk TIDAK memenuhi relasi ini.
 */
export function sameLogicalSlot(a: CompactElement, b: CompactElement): boolean {
  const qpath = (id: string): string => id.replace(/^q/, '').replace(/#\d+$/, '');
  const parentPath = (q: string): string => (q.includes('.') ? q.slice(0, q.lastIndexOf('.')) : '');
  const qa = qpath(a.id);
  const qb = qpath(b.id);
  if (qa === qb) return true;
  if (qa.startsWith(`${qb}.`) || qb.startsWith(`${qa}.`)) return true;
  if (qa.startsWith(`${qb}s`) || qb.startsWith(`${qa}s`)) return true;
  const isPosterLike = (el: CompactElement): boolean => el.tag === 'img' || el.tag === 'picture' || el.tag === 'media-poster-image';
  const isVideoCarrier = (el: CompactElement): boolean =>
    el.tag === 'video' || el.tag === 'mux-video' || el.tag === 'mux-player' || el.mediaType === 'video';
  if (parentPath(qa) !== '' && parentPath(qa) === parentPath(qb)) {
    return (isPosterLike(a) && isVideoCarrier(b)) || (isPosterLike(b) && isVideoCarrier(a));
  }
  return false;
}

export function carriesVideo(el: CompactElement, byId?: Map<string, CompactElement>, seen?: Set<string>): boolean {
  if (el.tag === 'video' || el.tag === 'mux-video' || el.tag === 'mux-player' || el.mediaType === 'video') {
    return true;
  }
  if (!byId) return false;
  const visited = seen ?? new Set<string>();
  if (visited.has(el.id)) return false;
  visited.add(el.id);
  for (const child of byId.values()) {
    if (child.p !== el.id) continue;
    if (carriesVideo(child, byId, visited)) return true;
  }
  return false;
}

function videoRank(el: CompactElement): number {
  return el.tag === 'mux-player' ? 0 : el.tag === 'mux-video' ? 1 : el.tag === 'video' ? 2 : 3;
}

const STREAM_SRC_RE = /stream\.mux\.com|\.m3u8|\.mp4/;
const THUMBNAIL_RE = /image\.mux\.com|thumbnail/;

export interface MediaCluster {
  representative: CompactElement;
  members: CompactElement[];
}

export interface MediaCoalesceResult {
  clusters: MediaCluster[];
  /** Id anggota yang dilebur ke representatif (tidak boleh dirender ulang). */
  droppedIds: Set<string>;
}

/**
 * Kelompokkan node media yang menempati kotak visual yang sama (IoU sejati
 * ≥ 0.6 pada kotak settled; poster↔video ber-offset ~90px ≈ 0.77). Ikon kecil
 * di atas media tidak ikut karena IoU-nya mendekati nol. Klaster tanpa pembawa
 * video tidak disentuh: gambar bertumpuk yang disengaja bukan target fase ini.
 *
 * Representatif dipilih deterministik: non-shadow dahulu, lalu
 * mux-player > mux-video > video > gambar, lalu area terbesar. Poster & stream
 * disatukan ke simpul kanonik (kontrak: 1 kotak media = 1 simpul).
 */
export function coalesceMediaClusters(elements: CompactElement[]): MediaCoalesceResult {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const candidates = elements.filter(isMediaVisual);
  const groupOf = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (groupOf.get(root) !== undefined && groupOf.get(root) !== root) root = groupOf.get(root)!;
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) groupOf.set(rb, ra);
  };
  for (const candidate of candidates) if (!groupOf.has(candidate.id)) groupOf.set(candidate.id, candidate.id);
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const a = candidates[i]!;
      const b = candidates[j]!;
      if (unionIou(settledBox(a), settledBox(b)) >= MEDIA_COALESCE_OVERLAP && sameLogicalSlot(a, b)) {
        union(a.id, b.id);
      }
    }
  }

  const grouped = new Map<string, CompactElement[]>();
  for (const candidate of candidates) {
    const root = find(candidate.id);
    const group = grouped.get(root) ?? [];
    group.push(candidate);
    grouped.set(root, group);
  }

  const clusters: MediaCluster[] = [];
  const droppedIds = new Set<string>();
  for (const group of grouped.values()) {
    if (group.length < 2) continue;
    const videoMembers = group.filter((el) => carriesVideo(el, byId));
    if (videoMembers.length === 0) continue;
    const representative = [...videoMembers].sort((a, b) => {
      const shadowDelta = Number(isShadowNodeId(a.id)) - Number(isShadowNodeId(b.id));
      if (shadowDelta !== 0) return shadowDelta;
      const rankDelta = videoRank(a) - videoRank(b);
      if (rankDelta !== 0) return rankDelta;
      return boxArea(settledBox(b)) - boxArea(settledBox(a));
    })[0]!;

    const stream = group.map((el) => el.src).find((src) => Boolean(src && STREAM_SRC_RE.test(src)));
    const poster = representative.poster
      ?? group.map((el) => el.poster).find(Boolean)
      ?? group.map((el) => el.src).find((src) => Boolean(src && THUMBNAIL_RE.test(src)));
    if (stream) representative.src = stream;
    if (!representative.poster && poster) representative.poster = poster;
    representative.mediaType = 'video';
    representative.media = 1;

    clusters.push({ representative, members: group });
    for (const member of group) {
      if (member.id === representative.id) continue;
      // Leluhur representatif tidak dibuang (mis. mux-video di shadow mux-player).
      if (representative.id.startsWith(`${member.id}.`) || representative.id.startsWith(`${member.id}s`)) continue;
      droppedIds.add(member.id);
    }
  }

  // Keturunan anggota yang dilebur ikut keluar (chrome internal player).
  if (droppedIds.size > 0) {
    for (const element of elements) {
      for (const droppedId of droppedIds) {
        if (element.id.startsWith(`${droppedId}.`) || element.id.startsWith(`${droppedId}s`)) {
          droppedIds.add(element.id);
          break;
        }
      }
    }
  }

  return { clusters, droppedIds };
}