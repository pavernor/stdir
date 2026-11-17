# STAGE78 — Scene IR v0: WebGL sebagai eksekutor kontrak yang sama

**Status:** sesi perluasan scene penuh (paket ratifikasi 2026-11-18 — setelah
R-D dan STAGE77). **Tesis:** WebGL tidak butuh kontrak baru; ia butuh IR yang
mengekspresikan kontrak STAGE77 dan eksekutor yang mematuhinya. Yang berubah
hanyalah panggungnya (DOM band → canvas/WebGL); kontrak stop, replay, parity,
dan settle tetap.

## 1. Apa yang berbeda dari STAGE77 (dan apa yang tidak)

| Elemen kontrak | STAGE77 (v1, DOM) | STAGE78 (scene, WebGL) |
|---|---|---|
| Stop | (s, τ): px kanonik × jam sintetis | **identik** |
| Panggung | node `visual.canvasFrames[]` + jadwal stop | **scene IR**: stage + anchor berkeadaan |
| Replay | gulir instan → settle → baca fase | gulir instan → settle 2×rAF+80 → baca keadaan + census piksel |
| Paritas | fase tampak == fase anchor | **keadaan scene == keadaan anchor** (rotasi utama, toleransi 0,05 rad) |
| Settle | R-D streak/ambient pada piksel referensi | stabilitas census ganda (Δrasio non-latar < 0,002) |
| Keadaan sah | satu fase tampak (hard-swap) | keadaan terinterpolasi dari anchor IR (fungsi keadaan DEKLARATIF) |

**Penggerak terpisah** (kontrak STAGE77 §2.1 tetap): `scroll` = progres s;
`clock` = τ (dicatat per anchor; eksekutor v0 belum punya trek jam-driven —
τ dibawa penuh dalam IR agar replay (s, τ) sudah berbentuk final). `stage` =
progres lokal panggung u = s (rail penuh) untuk IR v0.

## 2. Scene IR v0 (skema)

```jsonc
{
  "version": "scene-ir/0",
  "stage": { "id": "scene-root", "kind": "webgl", "model": "models/octopus.glb" },
  "drivers": { "scroll": "document", "clock": "synthetic-reserved" },
  "anchors": [
    { "s": 0.0, "tau": 0, "state": { "rotationY": 0.0,      "rotationX": 0.0,    "posY": 0.0    } },
    { "s": 0.5, "tau": 0, "state": { "rotationY": 3.14159,  "rotationX": 0.25,   "posY": 0.35   } },
    { "s": 0.75, "tau": 0, "state": { "rotationY": 4.9,     "rotationX": 0.1768, "posY": 0.2475 } },
    { "s": 1.0, "tau": 0, "state": { "rotationY": 6.28318,  "rotationX": 0.0,    "posY": 0.0    } }
  ]
}
```

- Anchor `s=0.75` adalah **jekat diskriminatif** (rotY 4,9 ≠ interpolasi
  linear 0,75·2π = 4,712): eksekutor yang TIDAK mengonsumsi IR (koreografi
  hardcoded lama) pasti gagal di anchor ini — bukti pass di 0,75 = bukti
  kontrak dieksekusi, bukan kebetulan formula.
- Selain itu, harness menuntut `window.__SCENE_IR__` termuat di halaman;
  absen → seluruh anchor `unverified` (keadaan terukur bukan hasil kontrak).

- Anchor diurutkan naik per `s`; keadaan antar-anchor diinterpolasi linear
  (fungsi keadaan DEKLARATIF — eksekutor tidak mengarang gerak di luar IR).
- `rotationY` = kunci paritas; `rotationX`/`posY` = keadaan penuh yang ikut
  diterapkan (bukan bukti parity v0).
- IR disajikan sebagai `scene-ir.json` di root halaman — kontrak pergi dengan
  halaman, bukan tertanam di kode eksekutor.

## 3. Aturan pengadilan (frozen)

| Ambang | Nilai |
|---|---|
| Toleransi paritas rotasi | 0,05 rad |
| Settle konteks | 2×rAF + 80 ms (§13) + rotasi stabil dua-sampel (< 0,001 rad drift) |
| Settle piksel | dua census berjarak 250 ms, Δrasio non-latar < 0,002 |
| Konteks mustahil | s di luar [0,1] efektif / host canvas hilang → `unverified` |
| Konteks terbangun + keadaan salah | → `fail` nyata |
| Determinisme | seluruh anchor di-replay 2× fresh-load → hasil identik |

## 4. Kriteria keluaran sesi — HASIL

1. **IR v0 + eksekutor + harness** ✅ — komit STAGE78: `scene-ir.json`
   dikonsumsi halaman (kontrak pergi dengan halaman), fungsi keadaan
   deklaratif (interpolasi antar-anchor, tanpa gerak di luar IR), harness
   `scripts/scene-ir-proof.mjs` (replay `(s,τ)`, settle 2×rAF+80,
   stabilitas rotasi + census ganda).
2. **Bukti 2× deterministik** ✅ (`runs/scene-ir/proof.json`):
   **4/4 anchor pass, signature identik kedua run** — termasuk **jekat
   diskriminatif s=0,75: expected 4,9000 = measured 4,9000** (koreografi
   hardcoded lama akan mengukur 4,712 → fail); census piksel stabil di
   semua anchor. Pelajaran proses yang tercatat: run pertama memakai dist
   lama (build dilewati) dan berperingkat 3/3 pass — **bukti tanpa jekat
   diskriminatif tidak membedakan eksekutor-IR dari kebetulan formula**;
   jekat 0,75 + gate `__SCENE_IR__` + run-abstain (4 unverified jujur saat
   IR absen) menutup celah itu.
3. **Batas jujur** ✅ — §4: eksekutor-seed (IR v0, satu model, fungsi
   keadaan sederhana); rekonstruksi scene penuh dari situs nyata menuntut
   pipeline capture→IR dengan pola bukti yang sama.

## Catatan sesi (jujur)

Sketsa wiring `zacamil.glb` yang belum ter-commit hilang saat
`reset --hard` rekonsiliasi push (pra-penulisan, tidak tertanding reflog).
`zacamil.glb` (5,5 MB, untracked) selamat; menjadi kandidat IR kedua setelah
eksekutor terbukti pada `octopus.glb`.

## Log

- 2026-11-18 — Skema IR v0 + ambang pengadilan dibekukan sebelum bukti.
- 2026-11-18 — Keluaran sesi terpenuhi (§4): WebGL (R3F) terbukti eksekutor
  kontrak yang sama — 4/4 anchor parity pass, deterministik 2×, jekat
  diskriminatif 0,75 terlalu 4,9; gate IR-absen = abstain jujur teruji.
  Jalan ke depan: capture→IR untuk scene nyata (zacamil.glb kandidat) dengan
  pola bukti identik.
