import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { parseMatrix2D } from '../probe/matrix.js';
import { nativeStickyEvidence } from './kinetics-builder.js';

export interface AnchoringOptions {
  fixedGuard?: 'strict' | 'allow-constant-transform' | 'sensor-anchored' | 'cb-aware';
  fixedSubtree?: 'per-element' | 'root-only';
  stickySupport?: 'off' | 'detect';
}

export interface AnchoringClassification {
  cbAwareActive: boolean;
  isTransformScroll: boolean;
  fixedRootIds: Set<string>;
  transformStageIds: Set<string>;
  evidenceFixedIds: Set<string>;
  evidenceFixedY: Map<string, number>;
  fixedHideIds: Set<string>;
  childHideIds: Set<string>;
  fixedSubtreeIds: Set<string>;
  stickyInfo: Map<string, { top: number }>;
  stickyMt: Map<string, number>;
  stickySubtreeIds: Set<string>;
  stickyInertIds: Set<string>;
  unreliableLmIds: Set<string>;
}

/**
 * Invarian I3: elemen `position: fixed` di dalam leluhur ber-transform/filter/contain
 * (`el.cb` non-null) tidak pernah menjadi viewport-fixed.
 */
export function hasNonViewportFixedCb(el: CompactElement): boolean {
  return el.style?.pos === 'fixed' && Boolean(el.cb);
}

// Tag inline (phrasing content): bukan containing block yang stabil untuk sticky.
const INLINE_TAGS = new Set(['span', 'a', 'em', 'strong', 'i', 'b', 'u', 's', 'small', 'label', 'code']);

/**
 * STAGE116B — Klasifikasi penjangkaran viewport (fixed, evidence-fixed,
 * transform-scroll stage, sticky Fase G & native sticky STAGE114, sticky inert,
 * baked constant `lm`, dan child nav-hide) diekstrak dari `buildSTDIR()`.
 */
export function classifyAnchoring(params: {
  trace: ProbeOutput;
  elements: CompactElement[];
  byId: Map<string, CompactElement>;
  childrenOf: Map<string, CompactElement[]>;
  roots: CompactElement[];
  options: AnchoringOptions;
  designRect: (el: CompactElement) => [number, number, number, number];
  bakedLm: Map<string, [number, number]>;
}): AnchoringClassification {
  const { trace, elements, byId, childrenOf, roots, options, designRect, bakedLm } = params;

  // Trace lama tanpa `containingBlock: 'explicit'` tetap 100% jalur legacy (nol delta).
  const cbRecorded = trace.metadata?.observability?.containingBlock === 'explicit';
  const cbAwareActive =
    options.fixedGuard === 'cb-aware' ||
    (cbRecorded && options.fixedGuard === undefined);

  const isFixedElement = (el: CompactElement): boolean => {
    // Invarian I3: elemen fixed di dalam leluhur ber-transform/filter/contain
    // tidak pernah menjadi viewport-fixed.
    if (hasNonViewportFixedCb(el)) return false;
    const sts = el.states;
    if (cbAwareActive) {
      if (el.style?.pos === 'fixed' && !el.cb) {
        const switchedPos = sts.some((st) => st.ps !== undefined && st.ps !== 'fixed');
        const contradicted = (el.pfc?.length ?? 0) > 0;
        if (!switchedPos && !contradicted) {
          if ((el.pvc?.length ?? 0) > 0) return true;
          const pvo = el.pvo ?? [];
          if (pvo.length > 0 && pvo.every((span) => span[3] - span[2] <= 2)) return true;
          const withLm = sts.filter((st) => st.lm && st.y !== undefined);
          if (withLm.length >= 2) {
            const dy = (withLm[withLm.length - 1]!.y ?? 0) - (withLm[0]!.y ?? 0);
            const dlm = (withLm[withLm.length - 1]!.lm?.[1] ?? 0) - (withLm[0]!.lm?.[1] ?? 0);
            if (dy >= 200 && dlm > 0 && dlm / dy > 0.5) return true;
          }
          // Jika halaman memang pendek/sparse tetapi `pos='fixed'` murni tanpa cb & tanpa pfc:
          if (sts.length >= 2 && sts.every((st) => st.p === 1)) return true;
        }
      }
      // Elemen non-fixed pada trace cb-recorded tetap tunduk pada guard ketat
      // (kecuali bukti pvo/pvc di jalur evidenceFixedIds di bawah).
      if (el.style?.pos && el.style.pos !== 'fixed') return false;
    }
    if (sts.length < 50) return false;
    const withLm = sts.filter((st) => st.lm && st.y !== undefined);
    if (withLm.length < 50) return false;
    const first = withLm[0]!;
    const last = withLm[withLm.length - 1]!;
    const dy = (last.y ?? 0) - (first.y ?? 0);
    const dlm = (last.lm?.[1] ?? 0) - (first.lm?.[1] ?? 0);
    if (dy < 500 || dlm <= 0) return false;
    if (options.fixedGuard === 'sensor-anchored') {
      // Kontrak A: fakta anchoring sensor = syarat perlu; transform
      // (konstan/berubah) diizinkan sebagai animasi di atas jangkar.
      if (el.style?.pos !== 'fixed') return false;
    } else if (options.fixedGuard === 'allow-constant-transform') {
      // Fase D arm: transform boleh ada asal KONSTAN (identik di semua state).
      if (new Set(sts.map((st) => st.t ?? '')).size > 1) return false;
    } else if (!sts.every((st) => !st.t && !st.ax)) return false;
    // bergerak mengikuti scroll (rasio besar — parallax biasanya < 0,5×)
    // dan jauh melebihi tinggi elemen sendiri; kurva boleh tak linear
    // (nav asli menyisipkan slide hide-on-scroll ke dalam lm).
    return dlm / dy > 0.5 && dlm > el.rect[3] * 2;
  };
  const fixedRootIds = new Set(elements.filter(isFixedElement).map((el) => el.id));

  // STAGE108: driver transform-scroll (halaman 100vh yang di-scroll via translate elemen).
  // Panggung full-viewport (elem yang menutupi ≥90% lebar & ≥80% tinggi viewport) harus di-pin
  // fixed agar tidak hanyut saat window di-scroll; root tetap minHeight=totalScrollHeight.
  const isTransformScroll = trace.metadata.scrollDriver?.driver === 'transform';
  const transformStageIds = new Set<string>();
  if (isTransformScroll) {
    const vwT = trace.metadata.viewport?.[0] ?? 1440;
    const vhT = trace.metadata.viewport?.[1] ?? 900;
    for (const el of elements) {
      // Panggung 100vh: selebar viewport DAN tingginya ≈ viewport (0.8–1.2×vh) — elemen
      // setinggi dokumen (body pembawa spacer scroll) bukan panggung dan tidak boleh di-pin.
      if (el.rect[2] >= vwT * 0.9 && el.rect[3] >= vhT * 0.8 && el.rect[3] <= vhT * 1.2) transformStageIds.add(el.id);
    }
    // Pin HANYA elemen terluar. Setiap position:fixed membentuk stacking context yang
    // MENGISOLASI mix-blend-mode descendant dari latar yang dilukis di luar konteks itu
    // (dixonbaxi: h1 "Ask us anything." = teks terang + blend difference terhadap latar
    // <main>; saat main dan div panggung di-pin terpisah, h1 hanya me-blend latar transparan
    // induknya → teks putih di atas latar terang = hilang). Satu konteks terluar memuat
    // latar + teks, dan seluruh isi panggung tetap terkunci viewport lewat leluhur itu.
    for (const id of [...transformStageIds]) {
      let cursor = byId.get(id)?.p;
      while (cursor) {
        if (transformStageIds.has(cursor)) {
          transformStageIds.delete(id);
          break;
        }
        cursor = byId.get(cursor)?.p;
      }
    }
  }

  // Bukti jangkar (pvo/pvc): elemen yang viewportY-nya TERVERIFIKASI stabil
  // melintasi ≥60% rentang scroll adalah fixed — meski klaim CSS-nya tak
  // terlihat (mis. anak leluhur fixed yang tak lolos prune: tombol Menu,
  // dialog cookie). Tanpa jalur ini mereka diemit absolute dan ikut hanyut.
  const evidenceFixedIds = new Set<string>();
  const evidenceFixedY = new Map<string, number>();
  const fixedHideIds = new Set<string>();
  // Anak leluhur terkunci (mis. konten nav fixed) yang menyembunyikan diri
  // dengan translasi lokal: tetap absolute di dalam leluhur, hanya butuh
  // track translateY (bukan posisi fixed).
  const childHideIds = new Set<string>();
  {
    const maxScroll = Math.max(0, trace.metadata.totalScrollHeight - (trace.metadata.viewport?.[1] ?? 900));
    if (maxScroll > 0) {
      for (const el of elements) {
        if (fixedRootIds.has(el.id)) continue;
        if (hasNonViewportFixedCb(el)) continue;
        const spans = el.pvo && el.pvo.length > 0 ? el.pvo : el.pvc ?? [];
        if (spans.length > 0) {
          const covered = spans.reduce((sum, span) => sum + Math.max(0, span[1] - span[0]), 0);
          // Tuple = [scrollStart, scrollEnd, anchorYMin, anchorYMax]: kunci
          // sejati butuh ENVELOPE sempit (yMax−yMin ≤ 2), bukan sekadar
          // cover ≥ 0,6 — figur fixture punya interval panjang ber-envelope
          // lebar (−512..735) dan sempat salah dipromosikan fixed.
          const narrow = spans.every((span) => span[3] - span[2] <= 2);
          if (narrow && covered / maxScroll >= 0.6) {
            const ys = spans.map((span) => span[2]);
            if (Math.max(...ys) - Math.min(...ys) <= 2) {
              evidenceFixedIds.add(el.id);
              evidenceFixedY.set(el.id, ys[0] ?? 0);
              continue;
            }
          }
        }
        // Jalur states: viewportY konstan pada ≥60% sampel juga berarti
        // terkunci — pvo mensyaratkan elemen TERLIHAT, jadi elemen terkunci
        // di luar viewport (menu tertutup di y=-259, logo di y=-48) tak
        // pernah terverifikasi padahal trajektorinya membuktikan lock.
        const ys = (el.states ?? [])
          .map((st) => st.y)
          .filter((y): y is number => typeof y === 'number');
        // Tanpa states & tanpa induk: elemen di atas origin dokumen (y<0)
        // adalah overlay terkunci (menu tertutup) — rect-nya sudah posisi
        // viewport, dan clamp top-0 akan menampakkan isi menu di hero.
        const tagName = (el.tag ?? '').toLowerCase();
        const isStructural =
          tagName === 'section' || tagName === 'main' || tagName === 'article' ||
          tagName === 'header' || tagName === 'footer' || tagName === 'video' || tagName === 'canvas';
        if (!el.p && !isStructural && ys.length === 0 && el.rect[1] < -8) {
          evidenceFixedIds.add(el.id);
          evidenceFixedY.set(el.id, el.rect[1]);
          continue;
        }
        if (ys.length < 8) continue;
        const buckets = new Map<number, number>();
        for (const y of ys) {
          const key = Math.round(y / 2) * 2;
          buckets.set(key, (buckets.get(key) ?? 0) + 1);
        }
        let bestKey = 0;
        let bestCount = 0;
        for (const [key, count] of buckets) {
          if (count > bestCount) {
            bestCount = count;
            bestKey = key;
          }
        }
        if (bestCount / ys.length >= 0.6) {
          // STAGE120B: elemen CSS `position: sticky` yang fase kuncinya hanya
          // mencakup <60% rentang scroll halaman adalah sticky mid-page
          // (domain sticky natif, mis. abatable elem_181/166 17%, pudding-ew
          // elem_7 14%), BUKAN `position: fixed` permanen; sebaliknya sticky
          // penuh-halaman (howvideo elem_50: 96% halaman) tetap diterima.
          if (el.style?.pos === 'sticky') {
            const lockedS = (el.states ?? [])
              .filter((st) => typeof st.y === 'number' && typeof st.s === 'number' && Math.round(st.y / 2) * 2 === bestKey)
              .map((st) => st.s);
            const lockedSSpan = lockedS.length >= 2 ? Math.max(...lockedS) - Math.min(...lockedS) : 0;
            if (lockedSSpan < 0.6) continue;
          }
          const viewportH = trace.metadata.viewport?.[1] ?? 900;
          const lockedOutside = bestKey + el.rect[3] < 4 || bestKey > viewportH - 4;
          const lockedFromStart = bestCount === ys.length;
          evidenceFixedIds.add(el.id);
          if (lockedOutside && !lockedFromStart) {
            // Pola nav-hide: mulai di posisi dokumen (terlihat), lalu terkunci
            // DI LUAR viewport. Fixed pada posisi awal + track translateY
            // menutup jurangnya (sticky native mati di wrapper harness yang
            // ber-overflow-hidden, dan fixed di level kunci menghilangkan
            // keadaan awal yang benar).
            fixedHideIds.add(el.id);
            evidenceFixedY.set(el.id, el.rect[1]);
          } else {
            evidenceFixedY.set(el.id, bestKey);
          }
          continue;
        }
      }
      for (const id of evidenceFixedIds) fixedRootIds.add(id);
    }
  }

  // Promosi lock v10: root-only adalah DEFAULT (opt-out eksplisit
  // 'per-element' mengembalikan fixed bersarang per-elemen).
  if ((options.fixedSubtree ?? 'root-only') === 'root-only') {
    // Fase D arm: hanya root terluar yang fixed; keturunannya tetap absolute
    // terukur di dalam root (lm track-nya sudah dibuang via fixedSubtreeIds).
    for (const id of [...fixedRootIds]) {
      let ancestor = byId.get(id)?.p;
      while (ancestor) {
        if (fixedRootIds.has(ancestor)) { fixedRootIds.delete(id); break; }
        ancestor = byId.get(ancestor)?.p;
      }
    }
  }
  // Sinkronkan: keturunan yang gugur dari root-only tidak boleh diemit fixed.
  for (const id of [...evidenceFixedIds]) {
    if (!fixedRootIds.has(id)) evidenceFixedIds.delete(id);
  }
  const fixedSubtreeIds = new Set<string>();

  // Fase G: deteksi sticky dari bentuk trajektori (flow → kunci ±8 px pada
  // ≥30% rentang → lepas). Sticky menang atas fixed: pin permanen salah di
  // zona lepas, flow salah di zona kunci (wits q0.1.4: 146 absolute + 2 fixed
  // dari 149 inversi). Keturunan sticky tetap absolute (mewarisi kekakuan
  // dari leluhur, seperti DOM asli) — hanya akarnya yang diemisikan sticky.
  const stickyInfo = new Map<string, { top: number }>();
  const stickyMt = new Map<string, number>();
  // STAGE114: akar sticky natif (bukti CSS + fase kunci terverifikasi) yang juga
  // membawa transform non-translasi sendiri — residual `lm` seluruh subtree-nya
  // adalah artefak skala (lihat `unreliableLmIds`).
  const nativeScaledStickyRoots: string[] = [];
  if ((options.stickySupport ?? 'detect') === 'detect') {
    const stickyVy = (el: CompactElement, st: { lm?: [number, number]; ax?: { t?: [number, number, number] }; y?: number }): number => {
      const axt = st.ax?.t?.[1] ?? 0;
      return el.rect[1] + (st.lm?.[1] ?? 0) + axt - (st.y ?? 0);
    };
    for (const el of elements) {
      if (el.rect[2] <= 0 || el.rect[3] <= 0) continue;
      // Sticky CSS murni digerakkan scroll (tanpa transform sendiri); elemen
      // ber-transform (widget fixed dengan animasi keluar, parallax) memakai
      // jalur fixed/trigger. Tanpa pengecualian ini q0.1.20 moremedia
      // (t/ax di 256/271 state) terdeteksi palsu dan menggeser 15 simpul.
      if (el.states.some((st) => st.t || st.ax)) continue;
      // Sticky butuh containing block yang stabil: bukan induk inline
      // (span/a/… — posisi statis tak terdefinisi; wits q0.1.4.5.0.1.0.0.0
      // meleset 87 px) dan bukan baris flex (saudara sejalur horizontal:
      // anak sticky menjadi flex-item justify:between — q0.1.20 moremedia
      // terlempar +136 px). Deteksi baris dari geometri trace.
      const parentEl = el.p ? byId.get(el.p) : undefined;
      if (parentEl && INLINE_TAGS.has(parentEl.tag)) continue;
      // STAGE103: invarian containing-block top — kotak CSS sticky tidak pernah bisa
      // berada di atas tepi atas containing block-nya sendiri pada s=0 (spesifikasi
      // CSS). Bila el.rect[1] < parentEl.rect[1] - 4, el BUKAN sticky murni di dalam
      // parent (kasus ottoobjects: anak elem_76/93..97 di rect[1]=121..381 dengan
      // parent di 1089px terdorong turun +1088.5px saat dipromosikan).
      if (parentEl && el.rect[1] < parentEl.rect[1] - 4) continue;
      const siblings = el.p ? (childrenOf.get(el.p) ?? []) : [];
      const band = (r: [number, number, number, number]): [number, number] => [r[1], r[1] + r[3]];
      const [y0, y1] = band(el.rect);
      const rowSibling = siblings.some((sib) => {
        if (sib.id === el.id) return false;
        const [a, b] = band(sib.rect);
        const overlap = Math.min(y1, b) - Math.max(y0, a);
        if (overlap < Math.min(el.rect[3], sib.rect[3]) * 0.5) return false;
        return Math.abs(sib.rect[0] - el.rect[0]) > 10;
      });
      if (rowSibling) continue;
      // Kunci warisan bukan kunci sendiri: lewati bila leluhur mengunci
      // (sticky terdeteksi / fixed / ber-transform — mis. anak widget fixed
      // q0.1.20 moremedia mewarisi trajektori kunci lalu lolos saat induknya
      // dikecualikan). Hanya sumber-kunci terluar yang dimodelkan; keturunan
      // mewarisi secara alami seperti DOM.
      let inherited = false;
      let cursor: string | undefined = el.p;
      while (cursor) {
        const anc = byId.get(cursor);
        if (!anc) break;
        if (stickyInfo.has(cursor) || fixedRootIds.has(cursor) || anc.states.some((st) => st.t || st.ax)) { inherited = true; break; }
        cursor = anc.p;
      }
      if (inherited) continue;
      const sts = el.states.filter((st) => typeof st.y === 'number');
      if (sts.length < 50) continue;
      const total = (sts[sts.length - 1]!.y ?? 0) - (sts[0]!.y ?? 0);
      if (total < 500) continue;
      const vys = sts.map((st) => stickyVy(el, st));
      const sorted = [...vys].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1]!;
      let best = 0; let bestI = 0; let bestJ = 0;
      let runI = 0;
      for (let k = 0; k <= vys.length; k++) {
        if (k < vys.length && Math.abs(vys[k]! - med) <= 8) continue;
        if (k - runI > best) { best = k - runI; bestI = runI; bestJ = k - 1; }
        runI = k + 1;
      }
      if (best < 2) continue;
      const lockSpan = (sts[bestJ]!.y ?? 0) - (sts[bestI]!.y ?? 0);
      if (lockSpan / total < 0.3) continue;
      const released = vys.some((v, idx) => (idx < bestI || idx > bestJ) && Math.abs(v - med) > 8);
      if (!released) continue; // terkunci penuh tanpa lepas = domain fixed
      stickyInfo.set(el.id, { top: Math.round(med) });
    }
    // Pola nav-hide: fase flow singkat lalu ekor terkunci panjang dengan
    // viewportY konstan. Detektor utama mensyaratkan lockSpan/total ≥ 0,3 —
    // pada data nyata viewportY saat kunci itu KONSTAN (lockSpan ≈ 0), jadi
    // pola paling umum di web lolos. Di sini `top` = level kunci langsung
    // (viewportY konstan), bukan med stickyVy.
    for (const el of elements) {
      if (stickyInfo.has(el.id)) continue;
      if (fixedHideIds.has(el.id)) continue;
      if (fixedRootIds.has(el.id) && !evidenceFixedIds.has(el.id)) continue;
      if (el.states.some((st) => st.t || st.ax)) continue;
      const parentEl = el.p ? byId.get(el.p) : undefined;
      if (parentEl && INLINE_TAGS.has(parentEl.tag)) continue;
      if (parentEl && el.rect[1] < parentEl.rect[1] - 4) continue;
      let inherited = false;
      let cursor: string | undefined = el.p;
      while (cursor) {
        const anc = byId.get(cursor);
        if (!anc) break;
        if (stickyInfo.has(cursor) || anc.states.some((st) => st.t || st.ax) || (fixedRootIds.has(cursor) && !evidenceFixedIds.has(cursor))) {
          inherited = true;
          break;
        }
        cursor = anc.p;
      }
      if (inherited) continue;
      const ys = el.states.map((st) => st.y).filter((y): y is number => typeof y === 'number');
      if (ys.length < 8) continue;
      const buckets = new Map<number, number>();
      for (const y of ys) {
        const key = Math.round(y);
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
      let lockY = 0;
      let lockCount = 0;
      for (const [key, count] of buckets) {
        if (count > lockCount) {
          lockCount = count;
          lockY = key;
        }
      }
      if (lockCount / ys.length < 0.5) continue;
      // Harus ada fase flow (bergerak): terkunci-dari-awal = domain fixed.
      if (!ys.some((y) => Math.abs(y - lockY) > 8)) continue;
      stickyInfo.set(el.id, { top: lockY });
    }

    // STAGE114 — bukti sticky NATIF. Detektor trajektori di atas sengaja menolak
    // elemen yang membawa transform sendiri dan mensyaratkan ≥50 state; keduanya
    // bukan alasan mengabaikan klaim CSS `position: sticky` dari sensor ketika
    // fase kunci TERVERIFIKASI (`pin`).
    const maxScrollPx = Math.max(1, (trace.metadata.totalScrollHeight ?? 0) - (trace.metadata.viewport?.[1] ?? 900));
    const coarseStepPx = trace.metadata.denseAdaptive?.coarseStepPx ?? 100;
    for (const el of elements) {
      if (el.style?.pos !== 'sticky') continue;
      if (stickyInfo.has(el.id) || fixedRootIds.has(el.id)) continue;
      if (el.rect[2] <= 0 || el.rect[3] <= 0) continue;
      const parentEl = el.p ? byId.get(el.p) : undefined;
      if (!parentEl || INLINE_TAGS.has(parentEl.tag)) continue;
      if (el.rect[1] < parentEl.rect[1] - 4) continue;
      const siblings = childrenOf.get(el.p!) ?? [];
      const [y0, y1] = [el.rect[1], el.rect[1] + el.rect[3]];
      const rowSibling = siblings.some((sib) => {
        if (sib.id === el.id) return false;
        const [a, b] = [sib.rect[1], sib.rect[1] + sib.rect[3]];
        const overlap = Math.min(y1, b) - Math.max(y0, a);
        if (overlap < Math.min(el.rect[3], sib.rect[3]) * 0.5) return false;
        return Math.abs(sib.rect[0] - el.rect[0]) > 10;
      });
      if (rowSibling) continue;
      let inherited = false;
      for (let cursor = el.p; cursor; cursor = byId.get(cursor)?.p) {
        const anc = byId.get(cursor);
        if (!anc) break;
        if (stickyInfo.has(cursor) || fixedRootIds.has(cursor) || anc.states.some((st) => st.t || st.ax)) { inherited = true; break; }
      }
      if (inherited) continue;
      const evidence = nativeStickyEvidence(el, parentEl, { maxScrollPx, coarseStepPx });
      if (!evidence) continue;
      stickyInfo.set(el.id, { top: evidence.top });
      if (el.states.some((st) => st.t || st.ax)) nativeScaledStickyRoots.push(el.id);
    }
    for (const id of stickyInfo.keys()) {
      fixedRootIds.delete(id);
      evidenceFixedIds.delete(id);
    }
    // STAGE120B: keturunan non-fixed di dalam leluhur sticky mewarisi kekakuan
    // secara alami dari induknya — bukti `ys` konstan pada anak `position:
    // relative`/`absolute` di dalam sticky (pudding-ew elem_87 di elem_7;
    // abatable elem_167 di elem_166) adalah warisan sticky, BUKAN `position:
    // fixed` permanen yang bertahan melintasi seluruh halaman.
    for (const id of [...fixedRootIds]) {
      const el = byId.get(id);
      if (el?.style?.pos === 'fixed') continue;
      for (let cursor = el?.p; cursor; cursor = byId.get(cursor)?.p) {
        if (stickyInfo.has(cursor)) {
          fixedRootIds.delete(id);
          evidenceFixedIds.delete(id);
          break;
        }
      }
    }
    // Seperti root-only pada fixed: hanya sticky TERLUAR yang diemisikan.
    for (const id of [...stickyInfo.keys()]) {
      let ancestor = byId.get(id)?.p;
      while (ancestor) {
        if (stickyInfo.has(ancestor)) { stickyInfo.delete(id); break; }
        ancestor = byId.get(ancestor)?.p;
      }
    }
    // Kompensasi margin-top sticky: posisi statis elemen = atas-konten induk
    // + tinggi saudara sticky yang mendahului (mereka kembali in-flow).
    stickyMt.clear();
    const stickyGroups: CompactElement[][] = [...childrenOf.values(), roots];
    for (const group of stickyGroups) {
      if (!group.some((el) => stickyInfo.has(el.id))) continue;
      const first = group[0]!;
      const parent = first.p ? byId.get(first.p) : undefined;
      const parentDocY = parent ? designRect(parent)[1] : 0;
      let cursor = 0;
      for (const el of group) {
        if (!stickyInfo.has(el.id)) continue;
        const rect = designRect(el);
        const raw = Math.round(rect[1] - (parentDocY + cursor));
        const mt = raw < 0 ? Math.round(rect[1] - parentDocY) : raw;
        stickyMt.set(el.id, mt);
        cursor += mt + rect[3];
      }
    }
  }

  if (fixedRootIds.size > 0) {
    const markDescendants = (id: string): void => {
      fixedSubtreeIds.add(id);
      for (const kid of childrenOf.get(id) ?? []) markDescendants(kid.id);
    };
    for (const id of fixedRootIds) markDescendants(id);
  }
  const stickySubtreeIds = new Set<string>();
  if (stickyInfo.size > 0) {
    const markStickyDescendants = (id: string): void => {
      stickySubtreeIds.add(id);
      for (const kid of childrenOf.get(id) ?? []) markStickyDescendants(kid.id);
    };
    for (const id of stickyInfo.keys()) markStickyDescendants(id);
  }

  // ── Sticky yang INERT di dalam panggung fixed ────────────────────────────
  const stickyInertIds = new Set<string>();
  for (const id of stickyInfo.keys()) {
    let ancestor = byId.get(id)?.p;
    while (ancestor) {
      if (fixedRootIds.has(ancestor)) { stickyInertIds.add(id); break; }
      ancestor = byId.get(ancestor)?.p;
    }
  }

  // STAGE114: residual `lm` keturunan panggung sticky natif BER-SCALE bukan gerak.
  const unreliableLmIds = new Set<string>();
  for (const rootId of nativeScaledStickyRoots) {
    if (stickyInertIds.has(rootId)) continue;
    const markUnreliable = (id: string): void => {
      for (const kid of childrenOf.get(id) ?? []) {
        unreliableLmIds.add(kid.id);
        markUnreliable(kid.id);
      }
    };
    markUnreliable(rootId);
  }

  // ── Koreksi `lm` KONSTAN yang track-nya pasti dibuang ────────────────────
  // STAGE120C: jangan membakar `lm` yang:
  //  (a) berasal dari keturunan leluhur ber-skala/ber-rotasi (residual origin
  //      skala seperti -W/2, -H/2 pada nesilnoble elem_19 → elem_52 -708,-438),
  //  (b) tidak hadir di state s=0 ketika s=0 ada (lm yang baru muncul saat
  //      animasi scroll berjalan bukanlah koreksi pose s=0 yang konstan).
  const stateScalesOrRotates = (st: CompactElement['states'][number]): boolean => {
    if (st.ax?.s && st.ax.s.some((v) => Math.abs(v - 1) > 0.015)) return true;
    if (st.ax?.r && st.ax.r.some((v) => Math.abs(v) > 1)) return true;
    const m = parseMatrix2D(st.t ?? null);
    if (!m) return false;
    return Math.abs(m.b) > 0.002 || Math.abs(m.c) > 0.002 || Math.abs(m.a - 1) > 0.015 || Math.abs(m.d - 1) > 0.015;
  };
  const hasScaledOrRotatedAncestor = (el: CompactElement): boolean => {
    for (let cur = el.p; cur; cur = byId.get(cur)?.p) {
      const anc = byId.get(cur);
      if (!anc) break;
      if (anc.states.some(stateScalesOrRotates)) return true;
    }
    return false;
  };
  for (const el of elements) {
    if (!fixedSubtreeIds.has(el.id) && !stickyInfo.has(el.id)) continue;
    if (stickyInertIds.has(el.id) || unreliableLmIds.has(el.id)) continue;
    if (hasScaledOrRotatedAncestor(el)) continue;
    if (el.states[0]?.s === 0 && !el.states[0].lm) continue;
    const withLm = el.states.filter((state) => state.lm);
    if (withLm.length < 2) continue;
    const xs = withLm.map((state) => state.lm![0]);
    const ys = withLm.map((state) => state.lm![1]);
    if (Math.max(...xs) - Math.min(...xs) > 1) continue;
    if (Math.max(...ys) - Math.min(...ys) > 1) continue;
    if (Math.abs(xs[0]!) < 0.5 && Math.abs(ys[0]!) < 0.5) continue;
    bakedLm.set(el.id, [xs[0]!, ys[0]!]);
  }

  // Anak dari leluhur terkunci yang "kabur ke atas" (konten nav yang
  // menyembunyikan diri saat scroll): trajektori y turun dari terlihat ke
  // luar viewport TANPA gerak flow (leluhurnya fixed) → butuh track hide.
  {
    const viewportH = trace.metadata.viewport?.[1] ?? 900;
    for (const el of elements) {
      if (fixedRootIds.has(el.id) || fixedHideIds.has(el.id) || stickyInfo.has(el.id) || stickySubtreeIds.has(el.id)) continue;
      const sts = (el.states ?? []).filter((st) => typeof st.y === 'number');
      if (sts.length < 2) continue;
      const firstY = sts[0]!.y ?? 0;
      const lastY = sts[sts.length - 1]!.y ?? 0;
      if (lastY >= firstY - 8) continue;
      if (firstY + el.rect[3] < 4) continue;
      if (lastY + el.rect[3] > 4) continue;
      let pinnedAncestor = false;
      let cursor: string | undefined = el.p;
      while (cursor) {
        if (fixedRootIds.has(cursor) || evidenceFixedIds.has(cursor)) {
          pinnedAncestor = true;
          break;
        }
        cursor = byId.get(cursor)?.p;
      }
      if (!pinnedAncestor) continue;
      if (lastY > viewportH * 0.5) continue;
      if (!sts.some((st) => Math.abs(st.lm?.[1] ?? 0) > 4)) continue;
      childHideIds.add(el.id);
    }
  }

  return {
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
  };
}
