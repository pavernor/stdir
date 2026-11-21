# Scene IR `scene-ir/0.1` — Skema Kontrak Stabil

**Status:** DIBEKUKAN 2026-11-19 (ratifikasi STAGE80: "bekukan scene-ir/0.1
(+ background per-anchor) sebagai kontrak stabil"). Eksekutor sah: R3F
(`playground-r3f`, `?ir=` + `?model=`). Perubahan yang memecah kompatibilitas
= versi `scene-ir/0.2` + kontrak baru, bukan edit diam-diam.

## 1. Bentuk

```jsonc
{
  "version": "scene-ir/0.1",          // wajib, literal
  "stage": {                           // wajib
    "id": string,                      //   id panggung
    "kind": "webgl",                   //   enum
    "model": string                    //   path aset relatif BASE_URL (1 model utama)
  },
  "drivers": {                         // wajib
    "scroll": "document" | "none",     //   penggerak utama: scroll dokumen / tanpa
    "clock": "wall" | "synthetic" | "unused" | "synthetic-reserved",
    "arming": "none" | "click" | string
  },
  "camera": {                          // wajib untuk scroll:none
    "position": [x, y, z],
    "target":   [x, y, z],
    "fov": number
  },
  "background": "#rrggbb",             // opsional — warna latar default
  "lights": { "ambient": n, "key": n, "fill": n },  // opsional
  "anchors": [                         // wajib, ≥1, urut naik per kunci urutan
    {
      "s": number,                     //   wajib utk scroll-driver (px fraksi 0–1)
      "tau": number,                   //   wajib (ms jam sintetis; 0 bila pasif)
      "state": {                       //   wajib utk mode mesh 3D (opsional bila `frame` dipakai)
        "rotationY": n, "rotationX": n, "rotationZ": n, "posY": n
      },
      "background": "#rrggbb",         //   opsional, DISKRIT per-anchor
      "frame": "frames/.../a.png"      //   opsional, DISKRIT per-anchor (kanal stage-band STAGE77/81)
    }                                  //   (semantik nearest-anchor — beku)
  ],
  "ambientBand": {                     // opsional (scene ambient; pola R-D)
    "ratio": [min, max], "luminance": [min, max],
    "centroidX": [min, max], "centroidY": [min, max]
  },
  "modelsInventory": string[],         // opsional (aset era/lapisan lain)
  "reference": { "dir": string, "census": string },  // opsional (provenance)
  "fit": { "rounds": n, "tolerance": string, "source": string, "convergence": string }
}
```

## 2. Semantik beku

1. **Stop = (s, τ)** — dua sumber progres terpisah (STAGE77 §2.1). τ pasif
   tetap direkam (bentuk kontrak dipertahankan untuk trek jam-driven).
2. **Background per-anchor = DISKRIT (nearest-anchor)**: pada s, background
   = anchor terdekat. Rotasi/posY antar-anchor diinterpolasi linear.
   Alasan: semantik fase situs = pergantian panggung diskrit, bukan blend.
3. **Fungsi keadaan deklaratif**: eksekutor tidak mengarang gerak di luar
   anchor. Fallback jadwal bawaan hanya saat IR gagal dimuat, dan run
   tanpa IR = `unverified` di harness (abstain jujur).
4. **Paritas struktural** (registry per kasus, frozen sebelum bukti):

| Kasus | Kanal | Ambang | Bukti |
|---|---|---|---|
| honda-wing-mark (scroll) | ratio ±0,05 · luminans ±8 · centroid ±0,08 · census vs situs hidup | `runs/stage80-honda/proof.json` — pass ×2 deterministik |
| zacamil (clock, ambient) | census di dalam `ambientBand` | `runs/stage79-zacamil/proof.json` — pass ×2 deterministik |
| octopus (scroll, sintetis) | parity keadaan ±0,05 rad + jekat diskriminatif | `runs/scene-ir/proof.json` — pass ×2 deterministik |
| doordennis (scroll, kanal band) | ratio ±0,05 · luminans ±8 · centroid ±0,08 · 4 anchor census-distinct vs frame capture | `runs/stage81-doordennis/band-proof.json` — pass ×2 deterministik |
| doordennis (scroll, mesh 3D otomatis) | ratio ±0,05 · luminans ±8 · centroid ±0,08 · silhouette IoU ≥ 0,70 · rotasi ±0,05 rad | `runs/stage82-doordennis-3d/proof.json` — pass ×2 deterministik |

## 3. Eksemplar yang membuktikan skema

| IR | Panggung | Driver | Status |
|---|---|---|---|
| `scene-ir.json` | octopus.glb (sintetis) | scroll | certified (STAGE78, regresi ×2 ✓) |
| `scene-ir-zacamil.json` | zacamil.glb (coloniazacamil, clock+arming) | clock | certified (STAGE79, regresi ×2 ✓) |
| `scene-ir-honda.json` | a.glb — emblem 1948 (honda scroll hybrid) | scroll | certified (STAGE80, regresi ×2 ✓) |
| `scene-ir-doordennis-band.json` | `backgroundSequenceCanvas` band + `model.glb` (doordennis, producer otomatis 0 fit) | scroll | certified (STAGE81, 4 anchor census-distinct ×2 ✓) |
| `scene-ir-doordennis-3d.json` | `model.glb` mesh 3D murni (doordennis, pose 3D diekstrak otomatis dari `canvasFrames`, 0 fit) | scroll | certified (STAGE82, IoU 0,77–0,82 + 4 kanal ×2 ✓) |

Validasi mesin: `node scripts/validate-scene-ir.mjs` (mengecek ketiganya
+ kandidat baru terhadap aturan §1, termasuk keberadaan berkas `anchors[].frame`).

## 4. Aturan versi

- Field opsional baru yang mempertahankan kompatibilitas mundur terhadap IR
  tersertifikasi = tambahan aditif di `0.1` (dicatat di dokumen ini +
  bukti ulang IR lama ×2 hijau): `anchors[].background` (STAGE80),
  `anchors[].frame` (STAGE81 — mode stage-band `FrameSwapLayer`), dan
  `anchors[].state.rotationZ` (STAGE82 — default `0` untuk orientasi penuh
  SO(3) pada aset Z-up, nol delta pada 4 IR lama).
- Pemisahan formal `stage.kind` (band vs mesh) atau perubahan semantik
  gerak/kamera/background = `scene-ir/0.2` + kontrak baru + bukti ulang
  (pola STAGE77→80).

## Log

- 2026-11-19 — Skema dibekukan dari tiga IR yang sudah tersertifikasi
  (bukan dirancang maju); validator mesin mengikat dokumen ini.
- 2026-11-21 — `anchors[].frame` (ekstensi opsional aditif `0.1` untuk
  kanal stage-band STAGE77/81) dicatat resmi bersama bukti ulang ×2 hijau
  pada ketiga IR 3D lama (`fbe90a2`) + bukti 4-kanal ×2 pada
  `scene-ir-doordennis-band.json` (4 anchor census-distinct, 0 fit).
- 2026-11-21 — `anchors[].state.rotationZ` (opsional aditif `0.1`,
  default `0`, Euler `'XYZ'`) dicatat resmi bersama bukti 3D murni
  `scene-ir-doordennis-3d.json` (STAGE82, 0 fit, `IoU 0,77–0,82`, 4 kanal ×2)
  dan regresi 4 IR tersertifikasi lama ×2 hijau.
