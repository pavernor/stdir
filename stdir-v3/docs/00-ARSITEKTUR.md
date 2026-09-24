# 00 — Arsitektur ST-DIR v3

## 1. Mengapa bukan Playwright lagi

Playwright/CDP meninggalkan jejak yang murah dideteksi (`navigator.webdriver`,
pola CDP `Runtime.evaluate`, headless fingerprint, koordinat klik nanah-tunggal).
Di kohor kita, 15/93 situs memblokir probe sebelum sensor bekerja. v3 memindahkan
**autoritas input ke level OS** (event X11 asli ⇒ `isTrusted=true`) dan
**autoritas pengukuran ke dalam halaman** (ekstensi, bukan debugger eksternal).

## 2. Komponen & tanggung jawab

```
┌─────────────────────────────────────────────────────────────────────┐
│ pipeline/run_site.py  (CONDUCTOR — satu proses per situs)           │
│  - state machine: WAIT_PILOT → HANDOFF → SCRUB → DONE               │
│  - menulis trace-v3.jsonl + meta.json                               │
└──────┬──────────────────────────────┬───────────────────────────────┘
       │ unix socket (newline-JSON)   │ spawn + env DISPLAY=:N
       │                              │
┌──────▼─────────────┐   ┌────────────▼──────────────────────────────┐
│ orchestrator/      │   │ Xvfb :10 + fluxbox + profil Chrome khusus │
│ display.py, pool.py│   │  └─ google-chrome --load-extension=...    │
└────────────────────┘   │      │                                    │
                         │      │ stdio (framing 4-byte LE)          │
┌────────────────────────│──────▼────────────────────┐               │
│ pilot/navigator.py     │  native_host/stdir_host.py│               │
│ FASE 3a: klik anti-bot │  FASE 3b: jembatan NM ⇄   │               │
│ via Bézier (bezier.py) │  conductor socket         │               │
│ SCROLL = FORBIDDEN     │                           │               │
└────────────────────────│───────────────────────────┘               │
                         │  chrome.runtime.connectNative             │
┌────────────────────────▼───────────────────────────────────────────┐
│ extension/ (di dalam halaman)                                       │
│  stealth/90-webgl-spoof.js   FASE 2 — MAIN world, document_start    │
│  content/00-timefreeze.js    FASE 4 — bekukan jam V8                │
│  content/01-sensor.js        FASE 4 — snapshot DOM (4 atribut)      │
│  content/02-scroller.js      FASE 3b — scrub Δy=25px 'instant'      │
└─────────────────────────────────────────────────────────────────────┘
```

## 3. Pemisahan otoritas (intinya Fase 3)

| Kapabilitas | PyAutoGUI (pilot) | Ekstensi (sensor) |
|---|---|---|
| Klik / ketik (fase anti-bot) | ✅ satu-satunya yang boleh | ❌ |
| Scroll vertikal | ❌ **dilarang keras** (docs/03 §2) | ✅ `window.scrollTo({behavior:'instant'})` |
| Scroll horizontal (shelf) | ❌ | ✅ `scrollLeft` per kontainer |
| Bekukan waktu animasi | — | ✅ pump deterministik |
| Baca DOM/computed style | ❌ | ✅ |
| Koordinat → layar | ✅ (dikoreksi offset viewport dari `SCAN`) | — |

## 4. Alur data satu situs

1. Conductor menyalakan `Xvfb :10` + `fluxbox` + Chrome (profil terisolasi,
   ekstensi v3 termuat, `STDIR_SOCKET` diwariskan ke host NM).
2. Host NM terhubung ke conductor socket → `HELLO`.
3. Conductor menjalankan **pilot** (in-process, thread utama): aksi deklaratif
   per situs (tunggu, klik koordinat/templat, ketik) memakai kursor Bézier.
4. `PILOT_DONE` → conductor mengirim `BEGIN_EXTRACTION {step:25, pumpMs:16}`.
5. Ekstensi: `T.freeze()` → `SCAN` (docHeight, daftar h-scroller, offset viewport)
   → loop: `scrollTo(y)` → settle → `pump(16ms)` → snapshot → `FRAME(+_PART)`.
   Setelah vertikal selesai, scrub tiap h-scroller (`HFRAME`).
6. `DONE` → conductor menutup: meta.json, teardown Chrome/WM/Xvfb.

Kunci koordinat: `SCAN.viewport` membawa `screenX/screenY` Chrome di dalam
Xvfb ⇒ pilot bisa mengoreksi klik *page-coords → screen-coords* kapan pun
(berkaca dari halaman yang tombolnya baru muncul setelah interaksi awal).

## 5. Kontrak keluaran

`trace-v3.jsonl` — satu baris per posisi gulir:

```json
{"type":"FRAME","y":0,"tv":812.5,"parts":1,
 "viewport":{"screenX":0,"screenY":87,"innerW":1920,"innerH":993},
 "nodes":[{"t":"h1","r":[98,120,1244,96],"c":"head__title",
           "s":{"textAlign":"center","fontSize":"96px","letterSpacing":"-0.02em"}}]}
```

`HFRAME` memakai `pos:{index,scrollLeft}` untuk kontainer horizontal.
`meta.json` memuat `SCAN`, status akhir, dan konfigurasi efektif — cukup untuk
mereproduksi sesi.

## 6. Batasan (jujur, dan rencana mitigasinya)

| Batasan | Dampak | Mitigasi |
|---|---|---|
| `new Date()` (konstruktor) tidak dibekukan | animasi berbasis `Date` bisa jalan | jarang dipakai animasi; pantau di sensor (F: timestamp drift) |
| CSS animation/transition mengikuti jam kompositor | `clip-path` transition bisa tertangkap setengah jalan | settle 2×+pump; baca `transition` di sensor untuk koreksi waktu (F5 COLLINS) |
| Raster WebGL tetap llvmpipe meski `getParameter` dipalsukan | fingerprint render-level (hash tekstur, timing draw) masih beda | roadmap: dummy Xorg driver w/ GPU riil / virgl (docs/02 §4) |
| Chrome branded ≥136 mengabaikan `--load-extension` | ekstensi tak termuat | pakai Chromium distro / Chrome for Testing (`make check` memperingatkan) |
| NM limit ~1MB/pesan | frame besar terpotong | chunking `FRAME_PART` @400 nodes (docs/05 §4) |
| Turnstile varian per situs | pilot perlu aksi manual | format aksi deklaratif di `sites.yaml` |
