# STAGE82 — Ekstraksi Pose 3D Otomatis (`canvasFrames` → `model.glb`, 0 Fit Manual)

**Status:** **TUTUP (§4 TERPENUHI, 2026-11-21)** — ekstraksi pose 3D otomatis multi-view (`scripts/stage82-pose-producer.mjs`, 0 fit manual) menerbitkan IR 3D murni `scene-ir-doordennis-3d.json` → validator **5/5 ✓** → bukti eksekutor R3F 3D murni (`GLTFScene`, `3.220` segitiga, `!frameDriven`) **PASS 4/4 ×2 deterministik** (`silhouetteIoU = 0,7744–0,8200 ≥ 0,70`, seluruh 4 kanal §3 PASS, 4/4 sudut rotasi cocok IR) + regresi **4 IR tersertifikasi lama PASS ×2 deterministik**.
**Tesis:** `canvasFrames` dari capture bukan sekadar fallback 2D (`FrameSwapLayer` STAGE81), melainkan **sinyal supervisi geometris** yang cukup bagi producer otomatis untuk mengekstrak **pose 3D nyata** (`camera`, `lights`, `anchors[].state.{rotationX, rotationY, rotationZ}`) pada aset `.glb` yang sama — **0 putaran fit manual**, dijalankan oleh eksekutor R3F murni (`GLTFScene`, tanpa `anchors[].frame`) di bawah kontrak `scene-ir/0.1`.

## 1. Prasyarat Geometris Terukur (`models/doordennis/model.glb`)

Inspeksi JSON-chunk GLB menunjukkan:
- BBox lokal mesh: `X ∈ [-39,02, 39,01]` (lebar `78,03`), `Y ∈ [-19,00, 18,98]` (tinggi `37,98`), `Z ∈ [0, 12]` (tebal `12`).
- `nodes[1].matrix` menerapkan `Rx(-90°)`: dalam ruang dunia `gltf.scene`, sumbu tinggi logo (`37,98`) berada pada **sumbu Z lokal**, bukan Y.
- Dalam urutan Euler standar Three.js `'XYZ'` (`R = Rx(rx) · Ry(ry) · Rz(rz)`), rotasi 2-DOF `(rotationX, rotationY)` **secara aljabar tidak dapat** menegakkan sumbu Z ke atas `(0, 1, 0)` sekaligus memutar logo ke sudut profil samping `90°`. Diperlukan sumbu ketiga opsional **`state.rotationZ`** (default `0`).

## 2. Ekstensi Aditif Minimal (`scene-ir/0.1`, Kompatibel Mundur)

- `playground-r3f/src/App.tsx`: dukungan opsional `anchors[].state.rotationZ` (default `0`, interpolasi linear identik dengan `rotationX`/`rotationY`) + ekspos `window.__proof.{rotationX, rotationZ}` untuk audit diskriminatif.
- `scripts/validate-scene-ir.mjs`: validasi tipe `number` bila `anchors[].state.rotationZ` hadir.
- **Nol delta mundur:** semua IR lama tanpa `rotationZ` menerima `0` (`Rz(0) = I`) — wajib dibuktikan lewat regresi ×2 pada `octopus`, `zacamil`, `honda`, dan `doordennis-band`.

## 3. Aturan Producer Otomatis (`scripts/stage82-pose-producer.mjs`)

1. **Masukan:** 4 anchor census-distinct STAGE81 (`scene-ir-doordennis-band.json`: `s = 0 / 0,3125 / 0,375 / 0,5`, frame referensi `anchor_00..03.png`) + `models/doordennis/model.glb`.
2. **Renderer offline:** Three.js lokal `0.180.0` (identik dengan eksekutor: centering `Box3` setara `<Center>`, `scale = 2,1`, `fov = 40`, `SRGBColorSpace`, `ACESFilmicToneMapping`, latar `#000000` menyamakan piksel alpha=0 pada PNG referensi).
3. **Tahap A — Auto-orientasi & auto-jarak kamera (deterministik dari `anchor_00`):**
   - Uji orientasi tegak kanonik `(rx, ry)` + putaran sumbu putar utama terhadap siluet `anchor_00.png` (pada aspek asli `672×600`, skor **binary silhouette IoU**) → pilih orientasi dengan IoU tertinggi.
   - Selesaikan jarak kamera `D` secara otomatis untuk viewport eksekutor (`960×600`) sehingga `ratio(anchor_00)` menyamai `ratio_ref(anchor_00)`.
4. **Tahap B — Sapuan Pose 3D per Anchor (`k = 0..3`):**
   - Sapuan kasar `360°` (langkah `5°`, 72 sudut) + penyempurnaan halus (`±6°`, langkah `1°`) + penyempurnaan tilt kecil bila meningkatkan **silhouette IoU** terhadap `anchor_0k.png` (`672×600`).
   - *Phase unwrapping* deterministik antar-anchor agar interpolasi scroll menempuh lintasan kontinu.
   - **Gerbang kejujuran (abstain):** bila IoU terbaik pada anchor mana pun `< 0,60` → gagalkan/abstain jujur, jangan menerbitkan pose tebakan.
5. **Tahap C — Kalibrasi cahaya 1D otomatis (0 fit manual):**
   - Sesuaikan faktor intensitas `lights.{ambient, key, fill}` secara otomatis terhadap luminans foreground `anchor_00` sehingga luminans rata-rata kandidat mengikuti referensi.
6. **Keluaran:** `playground-r3f/public/scene-ir-doordennis-3d.json` (IR 3D murni, **tanpa `anchors[].frame`**, `fit.rounds = 0`, provenance IoU & sudut per anchor).

## 4. Kriteria Lolos STAGE82 (BEKU sebelum eksekusi)

1. `scene-ir-doordennis-3d.json` terbit otomatis (**0 edit tangan, 0 putaran fit manual**) dan lulus `validate-scene-ir.mjs` bersama 4 IR lama (**5/5 ✓**).
2. Eksekutor R3F **mode mesh 3D murni** (`GLTFScene`, `triangles > 0`, bukan `FrameSwapLayer`) lulus `scripts/stage82-doordennis-3d-proof.mjs` **×2 fresh-load deterministik** pada 4 anchor census-distinct (`s = 0 / 0,3125 / 0,375 / 0,5`):
   - **4 kanal struktural §3 (toleransi beku tidak diubah):** `ratio ±0,05`, `luminance ±8`, `centroidX ±0,08`, `centroidY ±0,08` terhadap 4 frame PNG referensi situs hidup;
   - **Bukti geometris diskriminatif:** binary silhouette IoU (aspek-normalisasi `672×600`) **≥ 0,70** pada setiap anchor;
   - **Bukti gerak diskriminatif:** sudut aktual `window.__proof.{rotationX, rotationY, rotationZ}` cocok deklarasi IR (`±0,05 rad`) dan benar-benar berubah antar-anchor.
3. **Regresi 4 IR tersertifikasi lama** (`octopus`, `zacamil`, `honda`, `doordennis-band`) seluruhnya tetap **PASS ×2 deterministik**.

## 5. Di Luar Cakupan (Tetap)

Bump `scene-ir/0.2` · rekonstruksi shader kaca/refraksi identik piksel (`doordennis` pakai material standar GLB) · `creche-the-tank` GPU nyata · integrasi compiler DOM (STAGE83).

## Log

- 2026-11-21 — Kontrak STAGE82 dibekukan sebelum implementasi (ekstraksi pose 3D otomatis `canvasFrames → model.glb`, 0 fit manual).
- 2026-11-21 — **STAGE82 TUTUP (§4 TERPENUHI)**:
  1. ✅ **Temuan metodologis multi-view (direkam)**: kalibrasi orientasi pada 1 frame tunggal (`anchor_00`) ambigu karena sisi solid (`Y-up`/`X-up`) dapat menutupi lubang siluet logo dengan skor semu lalu runtuh di `s=0,5` (`IoU=0,49`). Seleksi orientasi **multi-view** (objektif `0,5·min_k + 0,5·mean_k` pada skor `0,6·pixelIoU + 0,4·bboxIoU` berjarak bbox-invarian melintasi seluruh anchor sekaligus) secara deterministik menemukan orientasi kanonik **`Z-up(+pi/2X)`, `spinAxis = z`** (`distExec = 285,89`, `lights = {1,958, 3,133, 1,175}`) dengan **0 putaran fit manual**.
  2. ✅ **Validator**: `node scripts/validate-scene-ir.mjs` + `scene-ir-doordennis-band.json` + `scene-ir-doordennis-3d.json` = **5/5 ✓** (0 edit tangan).
  3. ✅ **Bukti 3D murni (`runs/stage82-doordennis-3d/proof.json`)**: `GLTFScene` (`isMesh3D = true`, `triangles = 3220`, `frameDriven = false`), **4/4 anchor PASS ×2 fresh-load, `deterministic = true`, `allPass = true`, `distinctAngles = 4`**:
     - `s = 0`: `IoU = 0,8097` (`bboxIoU = 0,8971`), `Δratio = 0,0000`, `Δlum = 0,00`, `Δcx = 0,0084`, `Δcy = 0,0023`, `Δrot = (0, 0, 0)`.
     - `s = 0,3125`: `IoU = 0,8200` (`bboxIoU = 0,8992`), `Δratio = 0,0129`, `Δlum = 4,08`, `Δcx = 0,0008`, `Δcy = 0,0002`, `Δrot ≤ 0,0205 rad`.
     - `s = 0,375`: `IoU = 0,8093` (`bboxIoU = 0,9190`), `Δratio = 0,0162`, `Δlum = 0,35`, `Δcx = 0,0038`, `Δcy = 0,0036`, `Δrot = (0, 0, 0)`.
     - `s = 0,5`: `IoU = 0,7744` (`bboxIoU = 0,8793`), `Δratio = 0,0074`, `Δlum = 2,01`, `Δcx = 0,0094`, `Δcy = 0,0074`, `Δrot = (0, 0, 0)`.
  4. ✅ **Regresi 4 IR tersertifikasi lama pasca penambahan `state.rotationZ` (default `0`)**: `octopus` (4/4 ×2 ✓), `zacamil` (×2 ✓), `honda` (×2 ✓), `doordennis-band` (4/4 ×2 ✓) — seluruhnya `deterministic = true`, `allPass = true`.
  5. ℹ️ **Batas jujur tetap dicatat**: material standar GLB abu-abu (`lambert2SG.001`) dipertahankan tanpa rekayasa shader kaca/refraksi biru situs hidup (§5); paritas yang disertifikasi adalah geometri 3D + 4 kanal struktural §3 + siluet IoU.
