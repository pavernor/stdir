# STAGE77 — Kontrak Fixed-Stage / Timeline (gerbang masuk v2)

**Status:** sesi arsitektur §4 papan (`docs/STAGE76_PAPAN.md`) — BUKAN bugfix.
**Prasyarat terpenuhi:** R-A/B/C/D tutup (2026-11-18). Primitif replay
mengatur *apa yang diputar* (R-A gate, R-C time-arm); settle contract (R-D)
mengatur *kapan frame boleh jadi bukti*. Kontrak ini mengatur **bagaimana
scroll-jack/stage direpresentasikan dan diadili** — panggung tetap + fase
direplay — dan menjadi jembatan eksplisit ke scene penuh (scroll ≠ timeline
kamera).

## 1. Fakta arsitektur pada HEAD (masukan terukur)

| Komponen | Keadaan | Lokasi |
|---|---|---|
| Stop = pasangan (s, τ) | IMPLISIT: probe menggulir ke s (px kanonik §12) lalu memompa jam sintetis ke τ = `syntheticTargetMs(progress)` sebelum beku (`pumpUntilSynthetic` + `freezePage`) | `src/probe/scroll-sampler.ts` |
| Replay fase kandidat | IMPLISIT: host `[data-canvas-frames]` hard-swap NEAREST-FRAME pada stop px kanonik (scrollytelling = diskrit; blend linear membuat ghost) | `src/compiler/react-generator.ts` (runtime) |
| Inventaris fase | `visual.canvasFrames[]` per node: `[{progress (px), src}]` — band video multiphase cuberto: 8 host × 3–4 anchor | spec kohort75 |
| Paritas fase | BELUM DIADILI: hanya terlihat tidak langsung lewat visual-diff ber-stop | — |

## 2. Kontrak (BEKU)

### 2.1 Stop adalah titik 2D — (s, τ)

Setiap bukti ber-stop memasangkan **scroll aktual s** (px, §12-Celah-2) dan
**target jam sintetis τ** (ms). Keduanya direkam, direplay, dan dibekukan —
bukan scroll saja. Scroll ≠ clock: dua sumber progres dengan kontrak
masing-masing. Scene v2 memakai pasangan yang sama; eksekutor kamera hanya
pengganti panggung DOM.

### 2.2 Panggung tetap = node + jadwal fase

**Stage** = node dengan `visual.canvasFrames[]` (konten yang keadaannya
fungsi dari (s, τ)): rail = rentang [min(stop), max(stop)] dalam px kanonik;
**anchor fase** = setiap stop px pada jadwal node. Keadaan sah per anchor =
SATU frame fase yang tampak (hard-swap diskrit; campuran dua fase = defek —
semantik bab scrollytelling). Tidak ada deteksi heuristik panggung di DOM:
inventaris dibaca dari spec yang sudah terukur.

### 2.3 Replay deterministik (konsumsi R-A/R-C)

Untuk tiap anchor: gulir instan ke s (clamp [0, maxScroll]), settle, baca
fase tampak. Konteks mustahil (stop di luar maxScroll, host hilang) →
`unverified`; konteks terbangun dan fase TIDAK sesuai anchor → `fail` nyata;
sesuai → `pass`. Rumus konversi stop SATU SUMBER dengan runtime
(`raw ≤ 1 → fraksi × maxScroll`, lainnya px).

### 2.4 Metrik scene (seed v2)

- **`stage:phase-parity`** (baru, kontrak ini): fase tampak kandidat ==
  fase anchor, di semua anchor semua stage. Tanpa ini, evaluasi scene
  vacuous sejak hari pertama — "kamera bergerak tanpa scroll" tidak punya
  pembanding.
- Fidelitas visual ber-stop yang ada (visual-diff) tetap milik piksel;
  phase-parity adalah kanal STRUKTUR (fase mana yang tampak), independen
  dari ambang piksel.

## 3. Kriteria keluaran sesi (dari papan §4) — HASIL

1. **Kontrak + kanal evaluator** ✅ — komit `stage77` (kanal
   `stage:<id>:phase-parity`, replay deterministik, rumus konversi satu
   sumber dengan runtime; test e2e 5 kasus: pass 3/3 deterministik 2×,
   fase-salah=fail, anchor-mustahil=unverified, inventaris-nihil=not-applicable).
2. **Bukti end-to-end cuberto di v1-runtime** ✅
   (`runs/stage76/cuberto/contract.s77-{1,2}.json`): **8/8 host pass
   phase-parity — 24 anchor sesuai, identik 2× fresh-load**. Kontrak
   bekerja SEBELUM komponen 3D ditulis; fail keseluruhan tetap 2 (stop
   visual 0,00/0,25 pra-ada — di luar kanal stage).
3. **Jembatan v2 tertulis** ✅ — §2.1: eksekutor scene mengganti panggung
   DOM; kontrak (s, τ), replay, dan parity tidak berubah. Penggerak:
   `scroll` (px kanonik) · `stage` (u lokal panggung) · `clock` (R-C) —
   kamera v2 hanyalah konsumen progres `stage`/`clock` berikutnya.

## 4. Batas klaim pasca STAGE77

- Phase-parity menjamin STRUKTUR fase (fase mana tampak di anchor), bukan
  piksel — piksel tetap milik visual-diff.
- Fase yang tak punya anchor pada jadwal node tidak diadili (hanya anchor
  terekam yang direplay — edge yang tak terekam tidak pernah ditemukan,
  konsisten dengan kontrak interaksi "unrecorded edges are never invented").
- Panggung v1 = DOM (canvasFrames band). Scene penuh (WebGL) = eksekutor
  baru pada kontrak yang sama — klaim "v2 siap" menuntut bukti eksekutor
  scene dengan pola bukti yang sama (replay 2× deterministik + parity).

## Log

- 2026-11-18 — Kontrak dibekukan; kanal `stage:phase-parity` + bukti cuberto
  menjadi keluaran sesi.
- 2026-11-18 — Keluaran sesi terpenuhi (§3): 8/8 host × 24 anchor pass,
  deterministik 2× di v1-runtime; gerbang v2 melewati sesi arsitektur —
  perluasan scene penuh kini berdiri di atas kontrak + sertifikasi, bukan
  mata.
