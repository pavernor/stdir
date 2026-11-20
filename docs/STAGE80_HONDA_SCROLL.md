# STAGE80 — Capture→IR kasus kedua: honda-wing-mark (scroll-driven hybrid)

**Status:** sesi generalisasi (ratifikasi 2026-11-18): "dua eksekutor scene
nyata, satu kontrak, bukti deterministik 2× — maka capture→IR bukan demo satu
kasus." **Bukan deepen zacamil**: kamera asli/piksel-exact coloniazacamil
tidak dikejar; cuberto 0,00/0,25 tetap di luar; scene produksi menunggu ≥2
situs nyata di bawah kontrak yang sama.

## 1. Kasus kedua (terkunci dari survey, sebelum coding)

| | zacamil (STAGE79) | **honda-wing-mark (STAGE80)** |
|---|---|---|
| URL | coloniazacamil.com | global.honda/jp/wingmark/ |
| docH | 900 (tanpa scroll) | **14639 live / 22262 (trace kohor)** |
| Driver | clock murni + arming | **scroll-driven hybrid DOM+WebGL** |
| Canvas | 1 | **5** |
| Aset tertangkap | 1 model (5,5 MB) | **8 model (emblem Honda per era)** |
| Bukti recon | — | `runs/stage80-honda/recon/scroll_{0,0.25,0.5,0.75,1}.png` (emblem 3D 1948 → tunnel 1968; state berubah per scroll) |

Recon menunjukkan: emblem 3D (logos Honda sejarah) + speed-lines WebGL +
lapisan DOM (teks sejarah JP, penanda era). Scene berubah per scroll —
`(s, τ)` dengan τ pasif benar-benar diuji di sini.

## 2. Higienis pra-sesi (dilakukan)

- `zacamil.glb` sha256 **identik** dengan `runs/demo/zacamil/assets/models/
  model.glb` yang sudah ter-track (`45e5c2a54e4aaace…`) → commit biaya blob
  nol (git dedupe).
- `runs/stage79-zacamil/reference/` diselaraskan: hanya `tau0.png`
  (mid/end tidak terbentuk — partial); `reference/samples/` sisa iterasi
  lama dihapus; STAGE79 §4 dikoreksi.

## 3. Keluaran sesi (BEKU sebelum implementasi)

1. **Referensi**: anchor scroll `[0, 0.25, 0.5, 0.75, 1.0]` → screenshot
   TER-CLIP ke bbox canvas (layer WebGL saja — lapisan DOM teks di luar
   eksekutor scene, dideklarasikan) + census per anchor, fresh-load.
2. **IR `scene-ir/0.1`** (`scene-ir-honda.json`): `drivers.scroll =
   "document"`; stage model = emblem glb teridentifikasi; anchors (s, state)
   dengan pose kamera/model di-fit terhadap referensi (putaran terbatas,
   provenance dicatat); backdrop dideklarasikan di IR. (Per-aturan versi
   SCENE_IR_SCHEMA §4: background per-anchor = field opsional kompatibel →
   tetap 0.1, tervalidasi 3/3.)
3. **Paritas struktural** (ambang sama dengan STAGE79 §3 — tidak diubah):
   ratio ±0,05, luminans ±8, centroid ±0,08, settle census ganda. `τ` pasif
   (0) tetap direkam di setiap anchor (bentuk kontrak dipertahankan).
4. **Bukti**: replay 2× fresh-load → pass di semua anchor + deterministik;
   abstain jujur bila arming/aset di luar jangkauan.

## 5. Status sesi (checkpoint 2026-11-18, jujur)

1. ✅ Referensi 5 anchor ter-capture ter-clip + census (bervariasi bermakna
   per stop: 87,7 → 46,3 → 45,3 → 31,2 → 50,9).
2. ✅ **Emblem scroll-0 teridentifikasi**: `models/honda/a.glb` = badge
   lonjong "HONDA" 1948 (`identify/contact_sheet.png`); 7 model lain =
   emblem era berikutnya, pada posisi dunia berbeda.
3. ✅ Eksekutor IR-parametrik (`?ir=` + `?model=`) — satu eksekutor,
   banyak IR/panggung; 8 model honda termuat + terrender di R3F.
4. ⬜ **Belum**: pose anchor di-fit (`scene-ir-honda.json` memuat tebakan
   awal + catatan), paritas struktural 2×, klaim "kontrak lolos" honda —
   langkah pertama sesi berikutnya (pola terbukti di zacamil: fit 4
   putaran + proof 2×).

## 6. Batas jujur (dideklarasikan di §4, tetap berlaku)

- Lapisan DOM teks sejarah/era (wilayah compiler DOM yang sudah ada).
- Speed-lines partikel: dicoba sebagai backdrop dideklarasikan; bila
  paritas luminans tak tercapai tanpa partikel nyata → batas jujur
  "kanal efek partikel" dicatat (bukan mengoprek ambang).
- Otomasi ROUTES zacamil + inspeksi clip glb → lampiran opsional setelah
  STAGE80 hijau.

## Log

- 2026-11-18 — Kasus terkunci dari survey aset kohor; keluaran sesi
  dibekukan sebelum implementasi.
