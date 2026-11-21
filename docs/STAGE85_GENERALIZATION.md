# STAGE85 — Uji Generalisasi Producer Generik `src/scene/` Lintas 4 Rezim Nyata & Terkontrol

**Status:** **TUTUP — SELURUH 4 REZIM LULUS ×2 DETERMINISTIK** (2026-11-21, lanjutan STAGE84 `f096e06`; bukti: `runs/stage85-generalization/proof.json`).
**Tesis:** Producer generik `src/scene/producer.ts` (`--mode auto`, tanpa hardcoding situs dan tanpa edit parameter per kasus) mampu mengambil keputusan tepat lintas rezim yang berbeda secara kualitatif:
1. **Naik otomatis ke `3d-mesh` (0 fit manual)** lintas sumbu kanonik yang berbeda (`Z-up` maupun `Y-up`) ketika `.glb` tunggal memang menjelaskan siluet `canvasFrames` (`minIoU ≥ 0,60`).
2. **Fallback jujur ke `band`** (dengan `fallbackReason` terekam eksplisit, nol pose 3D halusinasi) ketika adegan berlatar opak penuh (`maxRatio ≥ 0,85`, siluet biner tak terseparasi — `honda-wing-mark-history`, `locomotive`) atau aset terkompresi tanpa dekoder (`KHR_draco_mesh_compression`) tidak dapat dijelaskan oleh satu mesh 3D sederhana.
3. Seluruh keluaran (baik `3d-mesh` maupun `band`) lulus validasi skema `scene-ir/0.1`, kompilasi `src/compiler/run.ts --scene-ir`, dan bukti replay **×2 fresh-load deterministik**.

## 1. Matriks Generalisasi 4 Rezim & Hasil Terverifikasi

| Rezim | Kasus | Karakteristik Masukan | Keputusan `mode=auto` Terverifikasi | Hasil Bukti ×2 Deterministik |
|---|---|---|---|---|
| **R1 — Z-up Live 3D** | `doordennis.nl` | Canvas transparan + 1 `.glb` Z-up (`Rx(-90°)`) + `stdir.json` (40 node DOM) | **`3d-mesh`** (`Z-up(+pi/2X)`, `spinAxis=z`, `minIoU=0,7744`) | **PASS 4/4 ×2** (`runs/stage84-hybrid/proof.json`; 3.220 segitiga live + DOM hit-test `<h3>`) |
| **R2 — Y-up Held-Out 3D** | `octopus.glb` (terkontrol, 4 pose Y-up) | 4 frame referensi Y-up ter-render + `octopus.glb` (18.560 segitiga, 2 klip animasi) | **`3d-mesh`** (`Y-up(0)`, `spinAxis=y`, `minIoU=0,9796`, `minBboxIoU=1,0`, 0 fit) | **PASS 4/4 ×2** (`IoU 0,9750–0,9829`, `Δratio ≤ 0,0009`, `Δlum ≤ 0,07`, `Δcentroid ≤ 0,0012`, `ΔrotY ≤ 0,0001`) |
| **R3 — Multi-Emblem Live Opak** | `honda-wing-mark-history` (5 stop live `runs/stage80-honda/reference/`) | Canvas latar merah opak (`maxRatio=1,0`) + 8 `.glb`; `s=0,5` se-fase dengan `0,25` | Seleksi 4 anchor distinct (`0 / 0,25 / 0,75 / 1`, abstain `0,5`, `minPairwise=2,465`) → **fallback jujur `band`** (`maxRatio=1 >= 0,85`) | **PASS 4/4 ×2** (`phaseParity=true`, `Δ=0` di 4 kanal §3 termasuk `0,75` & `1,0`) |
| **R4 — Kohor Nyata + Draco GLB** | `locomotive.ca/en` (`runs/cohort75/locomotive/trace.json` + `stdir.json`) | Trace kohor mentah tanpa census tertanam + 5 `canvasFrames` (`maxRatio=0,9758`) + 4 `.compressed.glb` (Draco) + `stdir.json` (200 node DOM, 8 media, 1 timeline GSAP) | Census otomatis + seleksi 4 distinct (`0 / 0,2501 / 0,5 / 1`, `minPairwise=2,894`) → **fallback jujur `band`** (`maxRatio=0,9758 >= 0,85`; juga terlindungi guard Draco) + build hybrid `stdir.json` | **PASS 4/4 ×2** (`phaseParity=true`, `domNodes=200`, `Δ=0` di 4 kanal §3, Vite build 2,09s) |

## 2. Tiga Perbaikan Umum yang Ditemukan oleh Uji Out-of-Distribution (Bukan Per-Kasus)

Pengujian lintas 4 rezim mengungkap tiga celah arsitektural umum yang langsung ditutup di kode generik:
1. **Gerbang separabilitas siluet (`src/scene/producer.ts`):** Frame berlatar penuh opak (`maxRefRatio ≥ 0,85`, ditemukan pada `honda-wing-mark-history` dan `locomotive`) membuat masker biner `r+g+b > 24` menjadi seluruh layar sehingga kamera jarak sangat dekat menghasilkan IoU semu (`0,76–1,00`). Kini ditolak dini secara O(1) dan dialihkan jujur ke `band` dalam `mode === 'auto'` (atau abstain eksplisit dalam `mode === '3d'`).
2. **Penangkapan galat loader 3D (`src/scene/producer.ts`):** Kegagalan `GLTFLoader` seperti ekstensi kompresi `KHR_draco_mesh_compression` tanpa `DRACOLoader` (ditemukan pada `runs/cohort75/locomotive/assets/models/*.compressed.glb`) ditangkap deterministik di `mode === 'auto'` menjadi fallback jujur `band` dengan `fallbackReason` asli (`mode === '3d'` tetap menolak eksplisit).
3. **Kepatuhan kontrak `drivers.clock` (`src/compiler/scene-builder.ts`):** `SceneStage.tsx` sebelumnya memutar `gltf.animations` tanpa syarat meskipun `SCENE_IR.drivers.clock === 'unused'`, yang mematahkan determinisme pada GLB beranimasi (`octopus.glb` memiliki 2 klip). Kini `AnimationMixer` hanya aktif bila `drivers.clock === 'wall'` (diverifikasi oleh uji unit `src/scene/scene.test.ts`).

## Log

- 2026-11-21 — Kontrak STAGE85 dibekukan sebelum eksekusi; penemuan galat Draco pada `runs/cohort75/locomotive/trace.json` memotivasi pengerasan fallback jujur di `src/scene/producer.ts`.
- 2026-11-21 — Eksekusi perdana `scripts/stage85-generalization-proof.mjs` menemukan dua bug umum tambahan: kebocoran animasi wall-clock pada `octopus.glb` (R2) dan celah IoU semu berlatar opak pada `honda` (R3). Keduanya ditutup secara umum di `src/compiler/scene-builder.ts` dan `src/scene/producer.ts`.
- 2026-11-21 — Eksekusi ulang `npm run typecheck`, `npm test`, dan `node scripts/stage85-generalization-proof.mjs`: **allRegimesPass=true** (R1–R4 seluruhnya PASS ×2 deterministik, 0 pelonggaran toleransi §3). **STAGE85 TUTUP.**
