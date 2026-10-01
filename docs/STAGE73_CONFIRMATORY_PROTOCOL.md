# STAGE73 — Protokol Konfirmatori Gate v16

Status: **DRAFT — membeku sebelum perekaman kohor baru** (lihat §8).
Terkaits: `docs/STAGE72_CALIBRATION_PROTOCOL.md`, `runs/vai-track/`
(terutama `heldout-vai-hold.md`, `notes.md`), lock v16 (commit `f1f5d19`).
Tanggal draf: 2026-09-30.

## 0. Alasan adanya protokol ini

Fase G (lock v10/v11, sticky) dan Fase H (lock v12, drift) memakai
`mux-home` dan `written-in-the-stars` sebagai input keputusan evaluator.
Menurut STAGE72 §5 Fase C (baris 125–132), situs yang dipakai memperbaiki
metode beralih status menjadi data pengembangan. Akibatnya:

- Lock v16 berstatus **terkalibrasi-dev**: non-regresi verdict pada 30
  pasang kalibrasi + diskriminasi fixture (PASS→FAIL pada 4 varian buggy,
  kontrol `pretx` tetap PASS). Ini bukan bukti konfirmatori.
- Sensitivitas flow 8/8 berasal dari **satu fixture** (d-c-flow): 8 simpul
  pada 2 subtree yang berbagi penyebab — bukan 8 eksperimen independen.
- Kalibrasi 30 pasang berhenti pada level verdict; semua pasang
  dev/held-out sudah memiliki otherHIGH, sehingga verdict FAIL→FAIL tidak
  membuktikan spesifisitas kanal baru (FP tambahan bisa tersembunyi di
  bawah FAIL yang sama).

Dokumen ini membekukan klaim, unit analisis, aturan keputusan, dan
prosedur labeling **sebelum** kohor baru direkam, agar hasilnya dapat
dipakai sebagai bukti konfirmatori.

## 1. Klaim yang diuji — dan batasnya

**Klaim utama (hipotesis konfirmatori):** pada situs yang belum pernah
dipakai mengambil keputusan metode, gate v16 mendeteksi kegagalan
sintesis kelas anchor-flow (referensi stabil-viewport, kandidat ikut
scroll tanpa translasi sendiri) dan kegagalan geometri per-akar
(pergeseran kotak pada scroll awal) dengan tidak menambah false positive
pada kontrol bersih.

**Cakupan klaim (in-scope):**

- gerak: pinned/sticky, natural flow, transform konstan pada scroll
  vertikal;
- geometri: posisi x/y kotak pada scroll awal (s=0), toleransi 8 px;
- viewport: 1440×900 desktop;
- situs dengan sensor P4 lengkap (ekor 0, `scrollClamped`, cakupan 1.0).

**Di luar cakupan (out-of-scope, dinyatakan eksplisit di laporan):**

- ukuran kotak (w/h) dan geometri sepanjang scroll (s>0);
- breakpoint mobile/tablet;
- halaman dengan cakupan sensor parsial (mis. foodnia 41%) — bagian yang
  tidak teramati tidak dinilai bersih, melainkan BUKTI-KURANG;
- transform non-affine dan canvas/WebGL internal.

## 2. Status data (per 2026-09-30)

| Status | Situs/artefak | Dasar |
|---|---|---|
| dev | COLLINS, foodnia, moremedia-r, wearecollins, fixture-d | STAGE72 |
| dev/regresi (mantan held-out) | mux-home, written-in-the-stars, tarot | dipakai Fase G/H & lock v14; STAGE72 §5 Fase C |
| dikecualikan dari konfirmatori | seluruh kohor 91-situs (`runs/bench`, `runs/bench2`) | pernah membenarkan generator/compiler/font |

Beban pembuktian "belum pernah dipakai" ada pada usulan situs baru: tidak
boleh muncul di `runs/` mana pun.

## 3. Unit analisis dan pelaporan

1. Hierarki unit: **situs → arm → akar (root) → subtree → simpul**.
   Sensitivitas/spesifisitas dilaporkan per level; simpul se-subtree
   **bukan** unit independen (berkelompok, penyebab bersama) dan tidak
   boleh di-pool sebagai n binomial.
2. Dua tipe klaim dipisah tajam:
   - **non-regresi**: verdict per pasang (bukti lemah, syarat perlu);
   - **diskriminasi**: TP/FP/FN **per kanal** dibanding label adjudikasi
     (bukti utama).
3. Denominator kanal = **empat tingkat** (implementasi: `AnchorFlowCoverage`;
   relevansi ditentukan DARI REFERENSI saja — kandidat yang sparse/gagal
   diamati tidak mengeluarkan simpul dari denominator):
   (1) semua simpul referensi → (2a) relevansi-tak-terdeterminasi (sisi
   referensi) + (2b) tidak-relevan DITENTUKAN → (3) **relevan** (denominator)
   → (4a) terukur (clean/delegated/hits) + (4b) BUKTI-KURANG per alasan.
   Nol hit pada populasi relevan yang mayoritas BUKTI-KURANG tidak boleh
   dibaca sebagai kanal sukses.
4. Kalibrasi ulang wajib melaporkan **delta coverage** per kanal: BUKTI-KURANG
   yang menjadi terukur (dan apakah klasifikasinya benar), coverage yang
   hilang, serta FP/FN kanal baru — FAIL→FAIL pada verdict tidak cukup.
5. Audit independen sampel dari KEDUA kelompok: terukur DAN BUKTI-KURANG
   (blind spot terbesar justru di kelompok kedua).
6. "0 FP" wajib dilaporkan dengan n kontrol eksplisit: jumlah situs, arm,
   akar, dan simpul yang diperiksa, plus prosedur labeling-nya (§4).
7. Interval kepercayaan hanya pada unit independen (mis. per-situs);
   angka per-simpul dilaporkan apa adanya tanpa CI.

## 4. Label kebenaran (ground truth)

1. **Adjudikasi buta**: adjudikator membandingkan rekaman referensi vs
   kandidat per akar yang dipertanyakan, **tanpa** melihat
   verdict gate/diagnostik/kanal. Label: `positif` (kandidat salah
   secara visual pada mekanisme dalam cakupan §1), `negatif`, atau
   `tidak-layak-nilai` — selalu dengan alasan tertulis.
2. Label direkam ke `runs/stage73/adjudication.json` **sebelum**
   unblinding verdict evaluator (hash label dibekukan lebih dulu).
3. Fixture sintetis (d-c dan turunannya) tetap jangkar sensitivitas
   karena perilakunya diketahui *by construction*; label situs alami
   hanya dari adjudikasi buta.
4. Konflik antar-adjudikator (bila >1): direkam, tidak dirata-rata;
   dianalisis terpisah.

## 5. Kohor baru

Komposisi diusulkan (menunggu persetujuan sebelum perekaman):

- total **7 situs** — **AMANDEMEN A1 (revisi-3 kohor)**: kuota custom-media
  **TIDAK TERPENUHI** dari situs publik independen (lihat
  STAGE73_COHORT_CANDIDATES §A1); ≥1 shadow DOM (**S4 lume.land —
  terverifikasi runtime**); 1 halaman panjang >20.000 px (**S5 howvideo.works
  40.497px — terverifikasi runtime**); sisanya native/static;
- di antaranya ≥2 diperkirakan **bersih** (kalibrasi spesifisitas);
- **AMANDEMEN A2**: kelas C (containing-block ber-transform) TIDAK DIJAMIN
  pada kohor; jika tidak ditemukan → "tidak diuji pada kohor ini";
- kriteria: belum pernah direkam di `runs/` mana pun; replikat stabil
  (Δrep ≤ 0.04523 dari **replikasi referensi**, maksimal 2 percobaan);
  sensor P5 lengkap (produsen pvo wajib).

Aturan rotasi (mewarisi STAGE72 §5 Fase C): situs yang memicu perbaikan
kode/ambang/aturan → berstatus dev, diganti situs baru, dicatat di
§log-rotasi bawah. Kenaikan nomor lock tidak mengembalikan status
independen situs yang sudah terpakai.

## 6. Desain evaluasi

1. **Faktorial 2×2 generator × evaluator** pada artefak + referensi yang
   sama: generator {pre-M1M2 (`current`), post M1+M2+G+H} × evaluator
   {pre-v16 (diagnostik saja), v16 gate}. Efek generator vs evaluator
   dipisah; keduanya tidak boleh diubah serentak tanpa sel faktorial ini.
2. **Robustness ambang & granularitas**: sweep
   `GEOMETRY_GATE_MIN_DISPLACED` ∈ {1..5} × variasi granularitas
   representasi (kedalaman pruning ±1..2) pada fixture + kohor baru;
   laporan: flip-rate keputusan per akar. Ini menguji kestabilan keputusan
   gate terhadap granularitas DOM, kelemahan yang diakui pada ambang 3
   (kalibrasi awal = akar positif-terkecil fixture).
3. **Audit alat ukur independen**: pada sampel akar terstratifikasi
   (positif/negatif/UNMEASURED), pengukuran langsung
   `getBoundingClientRect` per frame sepanjang trajektori oleh pihak
   yang tidak melihat output sensor; selisih > 2 px terhadap sensor →
   investigasi instrumen sebelum klaim apa pun.
4. **Kontrol bersih**: situs bersih harus tetap PASS di bawah gate v16;
   kehilangan PASS = temuan mayor yang menunda klaim.

## 7. Aturan keputusan (dibekukan bersama protokol ini)

- `VIEWPORT_ANCHOR_FLOW`: per-simpul, severity HIGH.
- `GEOMETRY_DISPLACEMENT`: per-akar-terluar HIGH bila `displaced ≥ 3`
  (`GEOMETRY_GATE_MIN_DISPLACED`).
- Promosi/penurunan kanal mengikuti STAGE72 §4 (HC threshold dkk.).
- Perubahan apa pun pada kode/ambang/aturan setelah pembekuan
  membatalkan status konfirmatori kohor yang sedang berjalan.

## 8. Pembekuan

**Pra-beku (boleh masuk sekarang, sebelum lock):**

1. ~~Patch akuntansi readiness pada `diagnoseAnchorFlow`~~ — **SELESAI
   2026-09-30, empat-tingkat** (`AnchorFlowCoverage`; verdict identik
   terverifikasi ulang seluruh arm fixture-d + situs). Termasuk deret
   **frame-jangkar** (visual − translasi-sendiri, kedua sisi): delta
   kalibrasi NOL pada semua pasangan beku; kontrol slide jadi
   relevan+terukur+hit (MEASUREMENT_CONTRACT §6–7).
2. Patch pelaporan tiga-lapis di runner evaluasi (TP/FP/FN/BUKTI-KURANG per
   kanal per level unit) — coverage masuk artefak fixture-d/heldout; runner
   stage73 wajib format §9.
3. Kontrak pengukuran Tahap A (`docs/MEASUREMENT_CONTRACT.md`):
   bridge meneruskan `style.pos`/`state.ps` + `cb`/`sc`; sensor P5 merekam
   containing-block/scrollport. **Terimplementasi 2026-09-30, terbukti aditif
   murni (sha256 root+kinetics identik); cb terverifikasi terekam di rantai
   rekaman fixture kontrol.** Klasifikasi builder default BELUM berubah —
   arm `sensor-anchored` lolos kontrol 13/13 (MEASUREMENT_CONTRACT §7) dan
   menunggu kalibrasi 30 pasang sebelum keputusan promosi (kontrak §5).
4. **KEPUTUSAN `p:1` — pemisahan p/pv disetujui validator untuk kalibrasi
   pra-beku (bukan pembekuan final)**: bukti lokal ≠ benar sepanjang rentang.
   Semantik temporal terimplementasi (MEASUREMENT_CONTRACT §10): `pv` =
   bukti titik; `pvc`/`pfc` = interval bukti/kontradiksi dari seri mentah;
   aturan clean = cakupan proporsional + tanpa kontradiksi; sticky-sesaat =
   klaim saja. Kasus pembeda 4/4 lulus. Konsumsi pv (bersama reprobe +
   kalibrasi final 30 pasang) menunggu langkah roadmap di bawah.
5. **Daftar kunci (lock) diperluas — seluruh jalur produksi bukti**:
   dokumen protokol, `src/eval/vai-diagnostics.ts`, `src/eval/v3-adapter.ts`,
   `src/eval/metrics-v3.ts`, `src/probe/scroll-sampler.ts` (produsen klaim p),
   `src/probe/extractor.ts` (produsen pv/pvc/pfc), `src/probe/types.ts`,
   `src/dsl/build-stdir.ts` (arm generator), `stdir-v3/pipeline/legacy_bridge.py`,
   `stdir-v3/extension/content/01-sensor.js`, dan runner evaluasi + konfigurasi
   viewport/langkah sampling yang menentukan bukti (denseStepPx dsb.).

### Roadmap pra-beku → kohor (dengan bukti selesai per langkah)

| # | Langkah | Bukti selesai |
|---|---|---|
| 1 | Semantik temporal pv + aturan clean | ✅ kontrak §10 + implementasi pvc/pfc |
| 2 | Kasus pembeda (pinned-lalu-jatuh; sticky sesaat; slide fase animasi) | ✅ 4/4 (runs/stage73/p-marker-validation.json) |
| 3 | Konsumsi pv → reprobe → kalibrasi | **revisi putusan validator**: 756 confirmed = hasil instrumen SEMENTARA; tiga celah validitas ditutup (kontrak §12: rentang-global pergi–kembali; koordinat px kanonik; guard kontradiksi universal + Test 8); pembeda 6/6 rantai penuh; kalibrasi ulang 13 pasang identik-transisi. **Sisa: audit langkah 4 membuktikan LABEL benar** |
| 4 | Audit sampel terukur DAN BUKTI-KURANG | label independen mendukung perubahan status, bukan sekadar kenaikan coverage |
| 5 | Pembekuan STAGE73 | kontrak, kriteria, arm, seluruh produsen bukti terkunci (§8.5) |
| 6 | Evaluasi 7 situs baru | adjudikasi buta, denominator lengkap, hasil negatif dilaporkan |
5. Semua patch di atas bersifat **observabilitas/definisi-saja**: setiap
   perubahan diverifikasi dengan delta kalibrasi eksplisit (verdict, hits,
   coverage per tingkat) — bukan sekadar FAIL→FAIL.

**Beku:** tulis `runs/stage73/protocol-lock.json` berisi commit hash +
sha256 **seluruh jalur produksi bukti (daftar §8.5 — jangan memakai daftar
pendek lama)**: dokumen protokol ini, `docs/MEASUREMENT_CONTRACT.md`,
`src/eval/vai-diagnostics.ts`, `src/eval/v3-adapter.ts`,
`src/eval/metrics-v3.ts`, `src/probe/scroll-sampler.ts` (klaim p),
`src/probe/extractor.ts` (pv/pvc/pfc), `src/probe/types.ts`,
`src/dsl/build-stdir.ts` (arm generator), `stdir-v3/pipeline/legacy_bridge.py`,
`stdir-v3/extension/content/01-sensor.js`, runner evaluasi, DAN konfigurasi
sampling yang menentukan bukti (`denseStepPx`, settle, viewport — kontrak
lingkungan P0). Setelah beku: hanya kalibrasi/evaluasi/adjudikasi. Temuan →
catatan, bukan perubahan aturan (perubahan = protokol baru + kohor baru).

## 9. Template laporan hasil

- Tabel per kanal × level unit: TP / FP / FN / UNMEASURED.
- Verdict per pasang + diff terhadap evaluator pre-v16.
- Flip-rate robustness (§6.2) dan hasil audit alat ukur (§6.3).
- Daftar adjudikasi + tingkat agreement.
- Pernyataan eksplisit: klaim mana yang didukung hasil, mana yang tidak,
  dan batas cakupan §1 diulang kata-katanya.

## Log rotasi

(kosong — diisi setiap situs berpindah status)
