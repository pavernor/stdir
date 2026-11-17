# Papan & Cakupan Beku — stage76 (gerbang v1 → v2)

**Tanggal pembekuan:** 2026-11-17
**HEAD saat beku:** `5711dc5` — "stage75: ringkasan kohort final"
**Status:** **BEKU.** Perubahan cakupan = amandemen dokumen ini dengan alasan
tertulis, bukan keputusan ad-hoc di tengah sesi.

## 0. Kenapa dokumen ini ada

Tanpa papan beku, setiap FAIL campur aduk: kegagalan **instrumen pengukuran**
(kanal belum ada / tidak deterministik) tidak bisa dibedakan dari kegagalan
**cakupan produk** (situs memakai mekanisme yang memang belum dituntaskan
di klaim v1). Akibatnya perbaikan bugfix menyusup ke wilayah arsitektur dan
sebaliknya — persis pola yang membuat stage75 butuh enam belas commit bukti
untuk satu kohort.

Aturan operasional: **setiap FAIL yang dilaporkan mulai hari ini wajib
bercap** `[v1]` atau `[v2]` + nomor residual (§3) atau `SCOPE-BARU`.

---

## 1. Batas produk (BEKU)

| | **v1 — DOM scroll-driven** (cakupan aktif) | **v2 — scene penuh** (belum dibuka) |
|---|---|---|
| Panggung | DOM + CSS + GSAP ScrollTrigger; satu scrollport dokumen (plus scroller internal yang sudah terekam `sw/cw`) | Canvas/WebGL/3D; scroll ≠ timeline kamera |
| Waktu | Scroll = progres tunggal `s ∈ [0,1]`; time-arm (wall-clock) sebagai kanal sekunder dengan kontrak determinisme | Timeline kamera/fase adalah tulang punggung; scroll hanya salah satu penggerak |
| Media | Host/layer lifecycle (`MEDIA_LIFECYCLE_PLAN.md`, lock v6); aset decode di halaman generated | Tekstur/video masuk scene lewat **kanal aset yang sama** (P0-B) |
| Interaksi | Replay interaksi dengan gate scroll+visibility (P0-A) | State scene + replay fase (kontrak P0-A diperluas) |
| Evaluasi | Kohort stage75: visual-diff ber-stop + null baseline + lift; kanal KTF/KVF/RCI | Skor visual scene tidak bisa disertifikasi tanpa settle jujur (P1-D) |

**Klaim v1 yang sah:** rekonstruksi halaman yang geraknya *digerakkan scroll*
pada DOM, dengan bukti ber-stop yang tervalidasi terhadap referensi settled.
**Tidak termasuk v1 (dilaporkan `SCOPE-BARU`, bukan FAIL):** WebGL/3D scene,
timeline kamera, fisika, shader prosedural, sintesis video.

**Aturan klasifikasi:** situs yang panggung utamanya scene penuh (mis. WebGL
berat) TIDAK diadili dengan standar v1; ia menunggu gerbang v2 (§4).

---

## 2. Klaim tersertifikasi pada HEAD (sinkron kontrak)

### 2.1 Kontrak yang berlaku

| Kontrak | Isi yang mengikat | Status |
|---|---|---|
| `docs/MEASUREMENT_CONTRACT.md` | rantai sensor → bridge → representasi → compiler; bukti anchoring `p/pv/pvc/pvo`; pin-progress `pin/pp/pinRange` (§14) | Beku 2026-09-30; §14 aditif 2026-11-12 |
| `docs/MEDIA_LIFECYCLE_PLAN.md` | lifecycle media host/layer; kalibrasi kanal; lock v6 (5/5 sumber OBSERVED, gate dev aktif) | Beku lock v6 |
| `docs/STAGE73_CONFIRMATORY_PROTOCOL.md` §8 | pembekuan sebelum kohor; kohor menguji aturan final | Dipatuhi stage75 |
| `docs/AGENT_POLICY.md` | routing subagent, protokol batch, reproduksi satu-perintah | Aktif |

### 2.2 Keadaan kohort stage75 pada HEAD (tabel FINAL, `runs/cohort75/SUMMARY.md`)

| Situs | Verdict | pass/fail/unverified/vacuous | Lift visual (0,00→1,00) | Unverified |
|---|---|---|---|---|
| brittanychiang | **pass** | 63/0/0/0 | 0.7543 0.7271 0.7224 0.6898 0.6636 | - |
| cuberto | fail | 67/16/0/0 | 0.1868 0.131 0.6022 0.3437 0.7202 | - |
| howvideo | fail | 25/1/0/0 | 0.8599 0.4756 0.5403 0.8607 0.2145 | - |
| locomotive | fail | 14/1/1/2 | ? 0.2379 0.5536 0.992 0.7093 | reference: frames settled |
| lume-land | fail | 40/1/1/1 | 0.69 0.4717 0.6891 0.2634 0.1889 | reference: frames settled |
| overreacted | **pass** | 36/0/0/0 | 0.8726 0.8473 0.807 0.7958 0.7963 | - |
| pudding-ew | fail | 64/3/0/0 | 0.8602 0.6205 0.0432 0.206 0.2234 | - |

Bukti per situs: `runs/cohort75/<site>/proof/{verify,visual-diff}.json` +
screenshot ber-stop. Klaim tambahan yang sudah ada buktinya di HEAD:

- cuberto stop 0,50 **near-perfect 0,9889 (lift 0,60)** via pumpUntilIdle —
  bukti `22b27e6`/`dcae2ed`; 0,75 & 1,00 PASS. Stop 0,00/0,25 masih fail
  (varian pemuatan → residual P0-C).
- pudding-ew stop 0,25 PASS lift +0,62; stop dalam membaik (`78cf4be`).
- lengan referensi: pompa hingga jadwal sintetis berhenti — fase slideshow
  deterministik (`aab4493`); trek expand doc-position dari sampel settle
  untuk scroll-jack (`7e29cbe`).

### 2.3 Aturan frasa klaim (mengikat laporan/paper)

- **Boleh:** "brittanychiang & overreacted PASS penuh pada kontrak HEAD";
  "cuberto 0,50 near-perfect (bukti commit)"; "stop X = vacuous karena
  referensi belum settled (jujur)".
- **Tidak boleh:** "pipeline PASS di seluruh kohort"; "cuberto lolos" (16 fail
  kanal masih ada); "skor visual locomotive tersertifikasi" (frames settled =
  unverified); angka lift tanpa menyebut null baseline dan arm.

---

## 3. Papan residual — wajib tutup sebelum 3D (v2)

Semua residual di bawah dipakai ulang oleh scene penuh lewat **kanal yang
sama** (state/replay, aset media, timeline sintetis, sertifikasi visual).
Menutupnya sekali = dua kali dipakai. Urutan P0 bukan preferensi, tapi
prasyarat pengukuran bersama.

### R-A (P0) — Kontrak replay interaksi (superlist / pola pudding) — **TUTUP 2026-11-18**

Kontrak: `docs/STAGE76_R-A_REPLAY_CONTRACT.md`. Komit: `88fd7d5`, `fa6d335`,
`bc9f1ec`; bukti: `runs/stage76-ra-summary.json`, `runs/stage76/*/contract.ra{1,2}.json`.
Kriteria: (1) kontrak+implementasi ✅; (2) replay 2× fresh-load deterministik
pada superlist (4/4 edge ter-gate) & pudding-ew (2/2 edge ter-gate, 2 PASS)
✅; (3) kalibrasi-delta two26 nol + jalur legacy aditif ✅. Temuan jujur:
defek kartu elem_73/74 superlist (89→119px, kanal layout `[v1]`) kini
terbaca; varians discovery pudding dilaporkan dengan bukti skip.

### R-B (P0) — Media decode (`.mov` / MIME / offline) — **TUTUP 2026-11-18**

Kontrak: `docs/STAGE76_R-B_MEDIA_DECODE.md`. Komit: `2116a0c`, `fbca60b`;
bukti: `runs/stage76/{howvideo,cuberto}/contract.rb{1,2}.json`,
`runs/stage76/howvideo/{coverage,decode-report}.json`. Kriteria:
(1) kebijakan beku + remux HLS→mp4 (ffmpeg `-c copy`) + tool kohor lama ✅;
(2) 0 decode gagal offline 2× — cuberto **3/3 video ter-decode**, howvideo
not-applicable jujur (hero = band frame) ✅; (3) coverage membawa verdict
decode per aset (38 native + 1 remuxed + 5 intermediate, unresolved 1→0) ✅.

### R-C (P0) — Time-arm `played:false` (cuberto 14×) — determinisme load — **TUTUP 2026-11-18**

Kontrak: `docs/STAGE76_R-C_TIME_ARM.md`. Komit: `9cc409c` + fix; bukti:
`runs/stage76/cuberto/contract.rc{1,2}.json`. Kriteria: (1) replay
deterministik satu sumber rumus dengan runtime ✅; (2) cuberto 2×:
**68/68 pass via replay, identik 2×** — 14 fail pra-R-C terurai sebagai
konteks-replay (hipotesis `c41a140` terkonfirmasi mekanistik); fail
keseluruhan 16→2 (sisa = defek visual pra-ada) ✅; (3) `played:false`
tidak lagi otomatis fail — 4 kasus terkunci test e2e ✅; kalibrasi two26
nol delta ✅.

- **Definisi:** kanal waktu kandidat masih dipengaruhi varian pemuatan situs:
  14 fail time pada cuberto terdokumentasi sebagai varian load (`c41a140`).
  Lengan visual sudah ditangani (jadwal sintetis + pumpUntilIdle,
  `dcae2ed`/`22b27e6`); lengan waktu belum punja kontrak determinisme yang
  setara: video `played:false` saat pemeriksaan jalan = bukan fakta halaman,
  tapi fakta pemuatan.
- **Kenapa dulu:** timeline/raf sintetis adalah tulang punggung scrub 3D —
  kontrak "pompa sampai jadwal berhenti" (`aab4493`) harus berlaku juga di
  kanal waktu, bukan hanya visual.
- **Kriteria tutup:**
  1. arm waktu memakai pump/timeline sintetis yang sama dengan arm visual
     (satu sumber determinisme, bukan dua);
  2. cuberto: 2× fresh-load → hasil time-arm stabil (atau variasi tercatat
     sebagai batas, dengan penyebab aset, bukan scheduler);
  3. `played:false` saat verify = UNVERIFIED eksplisit (bukan fail kanal)
     sampai kontrak pemuatan dipenuhi.

### R-D (P1) — `reference: frames settled` (locomotive / lume / rive) — **TUTUP 2026-11-18**

Kontrak: `docs/STAGE76_R-D_FRAMES_SETTLED.md`. Komit: `6096028`; bukti:
`runs/stage76/{locomotive,lume-land}/{contract.rd1,rd2,settle-evidence}.json`.
Kriteria: (1) kolom Unverified KOSONG — locomotive **pass 5/5 stable**,
lume-land **vacuous jujur** (ambient terukur level 0,9884/amplitudo 0,0025
+ offset-adjusted 7770→7591), deterministik 2× ✅; (2) protokol beku + 4
kasus unit test ✅; (3) timebox dipatuhi — lift tidak disentuh ✅.

- **Definisi:** stop di mana referensi belum settled menjadi `vacuous` dan
  klaim fidelitas diblokir (`src/eval/visual-diff.ts` ~L371–395: dua kasus —
  `lastStability < threshold` = vacuous; streak 3× belum tercapai =
  provisional, skor dinilai tapi bukan bukti). locomotive, lume-land, dan
  (sebelumnya) pudding-ew punya kolom Unverified ini; rive
  (`playground-cn-rive`) satu kelas.
- **Kenapa P1 (bukan P0):** tidak meracuni pengukuran bersama seberat A–C,
  tetapi **tanpa settle jujur, skor visual scene v2 tidak bisa
  disertifikasi** — gerbang v2 membutuhkannya.
- **Kriteria tutup:**
  1. protokol settle referensi (streak-3 / settled-arm) tercapai pada
     locomotive & lume-land → kolom Unverified kosong di kohor ulang;
  2. stop yang tetap tidak settle dilaporkan vacuous jujur + penyebab
     (loop animasi tak berujung vs settle yang butuh waktu lebih lama);
  3. determinisme settle 2× (bukan kebetulan satu run).

### Urutan & aturan kerja papan

1. R-A → R-B → R-C (P0, wajib sebelum apa pun di v2); R-D boleh paralel
   setelah P0 mulai jalan. **R-A · R-B · R-C · R-D TUTUP 2026-11-18** —
   seluruh papan residual tuntas; **gerbang v2 (§4) TERBUKA**.
2. Satu residual = satu sesi bukti; commit per bukti (pola stage75:
   `stage76: bukti R-* — …`).
3. Perubahan yang menyentuh perilaku pengukuran wajib kalibrasi-delta
   (`MEASUREMENT_CONTRACT.md` §5) sebelum dianggap tutup.
4. Papan ini tidak menerima residual baru tanpa capping `[v1]`/`[v2]`
   dan kasus bukti konkret.

---

## 4. Gerbang masuk v2 — sesi arsitektur fixed-stage / timeline

**Bukan bugfix.** Ini sesi arsitektur yang menghasilkan kontrak baru, dengan
kasus bukti cuberto scroll-jack: panggung tetap + replay fase.

- **Prasyarat:** R-A, R-B, R-C tutup (R-D minimal berjalan).
- **Masukan yang sudah ada di HEAD:**
  - lengan referensi pompa-until-idle dengan jadwal sintetis (`aab4493`);
  - trek expand doc-position dari sampel settle untuk scroll-jack
    (`7e29cbe`);
  - bukti pumpUntilIdle cuberto near-perfect di stop 0,50 (`22b27e6`).
- **Kontrak yang harus keluar dari sesi:**
  1. panggung tetap (fixed stage): scroll-jack direpresentasikan sebagai
     panggung yang tidak bergerak + fase yang direplay — bukan pin heuristik;
  2. pemisahan penggerak: scroll ≠ timeline (kamera/waktu); keduanya sumber
     progres dengan kontrak masing-masing (jembatan eksplisit ke scene penuh);
  3. replay fase deterministik (konsumsi R-A/R-C), dengan keadaan sah per
     fase;
  4. definisi metrik scene: apa yang diukur saat "kamera bergerak tanpa
     scroll" — tanpa ini evaluasi v2 vacuous sejak hari pertama.
- **Keluaran sesi:** dokumen kontrak (`docs/STAGE77_FIXED_STAGE.md` —
  **TERPENUHI 2026-11-18**) + satu kasus bukti end-to-end (cuberto) yang
  menunjukkan kontrak bekerja di v1-runtime sebelum komponen 3D ditulis —
  **8/8 host × 24 anchor phase-parity pass, deterministik 2×**
  (`runs/stage76/cuberto/contract.s77-{1,2}.json`).

---

## 5. Aturan kerja papan (disiplin sesi)

1. **Cakupan dulu, ukur kemudian.** Tidak ada run kohor baru sebelum klaim
   dicap v1/v2.
2. **Satu residual = satu bukti = satu commit.** Bukti dulu, perbaikan
   metodologis diklasifikasikan eksplisit (bukan perbaikan kasus lokal).
3. **Kalibrasi mengikat.** Perubahan kanal yang mengubah keputusan wajib
   menunjukkan delta terukur + masuk akal (kontrak §5), bukan "kira-kira
   lebih baik".
4. **Jujur pada vacuous.** Stop yang tidak bisa disertifikasi dilaporkan
   vacuous dengan penyebab; vacuous bukan kegagalan eval, ia sinyal
   instrumen yang belum siap.

## Log

- 2026-11-18 — **STAGE77 (sesi arsitektur fixed-stage) tuntas**: kontrak
  stop-2D (s, τ) + panggung tetap + phase-parity terbeku dan terbukti di
  v1-runtime (cuberto 8/8 host × 24 anchor, identik 2×). Rantai lengkap
  sesuai pakat: R-D (sertifikasi visual) → STAGE77 (kontrak v2) —
  perluasan scene penuh kini di atas keduanya.
- 2026-11-18 — **R-D tutup — PAPAN RESIDUAL TUNTAS, GERBANG v2 TERBUKA**:
  kolom Unverified kosong (locomotive pass 5/5; lume-land vacuous-ambient
  jujur + offset-adjusted); kontrak settle (stable/ambient/unstable +
  sticky-offset) siap dipakai ulang scene v2 sebagai dasar sertifikasi
  visual. Sesi berikutnya: arsitektur fixed-stage/timeline (§4).
- 2026-11-18 — **R-C tutup (P0 TUNTAS)**: time-arm replay deterministik;
  14 fail cuberto terurai jujur → kanal waktu 68/68 pass via replay
  (identik 2×), fail keseluruhan 16→2 (sisa visual pra-ada); kalibrasi
  two26 nol delta. Gerbang v2 (§4) kini hanya menunggu R-D berjalan.
- 2026-11-18 — **R-B tutup**: kebijakan decode media beku; remux HLS→mp4
  terbukti (h264 2,8 MB); evaluator kini mengukur decode video offline
  (lubang "video hitam lolos check gambar" ditutup); bukti 2× kedua situs.
- 2026-11-18 — **R-A tutup**: kontrak gate replay terbeku + teruji; bukti
  pasangan deterministik 2× (superlist & pudding-ew, gate 100% terpasang);
  kalibrasi-delta two26 nol; temuan jujur: defek elem_73/74 superlist
  (`[v1]` kanal layout) + varians discovery pudding terlacak.
- 2026-11-17 — Dibekukan di HEAD `5711dc5`: batas v1/v2 (§1), klaim kohort
  stage75 final (§2), papan residual R-A–R-D (§3), gerbang v2 fixed-stage
  (§4), aturan kerja (§5).
