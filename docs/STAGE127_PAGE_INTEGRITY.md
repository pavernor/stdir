# STAGE127 — Page Integrity: Probe Merusak Halaman yang Diukur & Merekam Halaman Error sebagai "Referensi"

**Status:** CLOSED — divalidasi hidup, lihat §6
**Date:** 2026-12-04
**Baseline HEAD:** `b5adac9` (branch `research/verifier-01`)

---

## 1. Insiden

Capture referensi **contentarchitecture.dev** untuk landing page Nodara (2026-12-03,
`research_bridge.py capture`, Chromium bawaan maupun `--channel chrome`) menghasilkan trace
**6 elemen, `scrollHeight=900`**: frame s=0 masih hero asli, frame berikutnya halaman error
bawaan Next.js ("This page couldn't load", tombol Reload/Back). Probe keluar **0**, lengan
referensi melapor **"5/5 settled on a clean load"**, `research_bridge.py lower` menerima trace
itu (`schema: VALID`, `status: completed`) dan menghasilkan `GeneratedPage.tsx` — rekonstruksi
halaman error. `stdir doctor` saat itu menjawab "ok".

Laporan awal menyalahkan sensor ("tidak mendeteksi dengan jelas"). Yang sebenarnya terjadi:
**halaman yang diukur runtuh di dalam browser probe**, dan tidak ada satu pun tahap yang
mendeteksinya.

## 2. Diagnosis

### 2.1 Reproduksi (1:1, 2026-12-04 pagi)

Probe asli tanpa perubahan, argumen sama dengan bridge:

```
[probe] reference frames: 5/5 settled on a clean load
[probe] arm-parity s=0 … elem_0<body> Δ[0,0,0,20413.8]
→ elements=6 scrollHeight=900   rawDomNodeCount=186   exit 0
```

Error aslinya tertangkap dengan instrumentasi eksternal (listener `pageerror` dari luar,
repo tidak disentuh):

```
TypeError: Cannot read properties of null (reading 'sibling')
    at it (…/_next/static/immutable/chunks/16n9e3l83wsh1.js:1:81429)   ← react-dom
    … MessagePort._ (scheduler)
→ React 19.3.0-canary (278794d7) → error boundary akar Next.js → "This page couldn't load"
```

Dipetakan ke source React commit itu: `updateSuspenseFallbackChildren` —
`current.child.sibling` dengan `current.child === null`. Timeline halaman utama: 6,6 dtk
kalibrasi wheel selesai → pre-sweep melompat instan ke y = 2041 → 4083 → 5104 → **crash
±8,2 dtk**. Lengan reference-frames (halaman segar, tanpa wheel) crash dengan error yang
sama di dtk 10,1. `https://contentarchitecture.dev/` menjawab 308 ke `www.` — tidak
berpengaruh (URL `www.` juga runtuh).

### 2.2 Pemicu: `src/probe/determinism.ts`

Script ini disuntikkan ke setiap halaman. Komentar kepalanya menyebut mode `free` "nol
perubahan perilaku", padahal di mode itu — mode yang aktif selama load, kalibrasi, dan
pre-sweep — untuk **id native**:

```js
window.clearTimeout   = (id) => { clearScheduled(id) || timers.delete(id); };  // no-op
window.clearInterval  = (id) => { clearScheduled(id) || timers.delete(id); };  // no-op
window.cancelAnimationFrame = (id) => { if (id < SYN_ID_BASE) return; … };    // no-op
```

Situs memakai pool konteks WebGL yang memanggil `loseContext()` 4 detik setelah pembuatan
kecuali `clearTimeout` berhasil saat konteks diambil, dan `LazyMount` yang membatalkan
`requestAnimationFrame` di cleanup efek. Di bawah probe: konteks yang sedang dipakai scene
hero mati pada detik ke-4 (terbukti langsung — situs tidak pernah sampai memanggil
`clearTimeout`/`cancelAnimationFrame` native: 6 event vs 226 pada kondisi tanpa script).

**Matriks eliminasi** — alur halaman utama probe dengan fungsi probe asli sampai pre-sweep,
tiap intervensi dinyalakan/dimatikan, 6–8 ulang per varian:

| Varian | Run valid | Crash React | Konteks scene aktif mati |
|---|---|---|---|
| tanpa intervensi | 6 | 0 | 0 |
| semua intervensi | 5 | 2 | 5 |
| hanya script determinisme | 4 | 2 | 4 |
| hanya `setInterval` diperbaiki | 8 | 3 | 8 |
| pembatalan + `setInterval` diperbaiki | 6 | 0 | 0 |
| **hanya pembatalan** diperbaiki | 8 | 0 | 0 |
| patch final (ruang-id + delegasi native) | 6 | 0 | 0 |

Gabungan: pembatalan rusak → **7/17 crash, 17/17 konteks aktif mati**; pembatalan utuh →
**0/26, 0/26** (Fisher dua-sisi p ≈ 0,002). Chrome sistem (`--channel chrome`): 1/3 crash,
tanda sama. Crash-nya stokastik; konteks mati terjadi di semua run bermasalah.

Riwayat: `clearTimeout`/`clearInterval` rusak **sejak script pertama kali disuntikkan**
(`5a5864c`, 16 Nov 2026, stage75); `cancelAnimationFrame` ikut sejak STAGE113 (`00a20d5`,
26 Nov 2026).

### 2.3 Mengapa pipeline melapor "selesai / OK"

| Tahap | Celah |
|---|---|
| `stdir doctor` | Hanya prasyarat lingkungan; `chromium.executablePath()` cuma mengembalikan *path*. Tidak pernah meluncurkan browser. |
| `extractor.ts` penjaga HTTP | Hanya 402/403/5xx. Halaman error sisi klien = HTTP 200. |
| seluruh alur probe | Tidak ada `pageerror` / `console.error` / `unhandledrejection` di mana pun. |
| `trace-contract.ts` P1–P7 | Hanya invariant struktural; trace 6 elemen → `VALID`. |
| `settled-frames.ts` penjaga STAGE126 | `expect.scrollRange` dihitung dari tinggi halaman utama yang **sudah runtuh** (→ 0) → syarat `> 3·vh` tidak terpenuhi → penjaga mati. `expect.title` diambil sebelum crash. |
| `extractor.ts` arm-parity | **Sudah mengukur** Δ tinggi body = 20.413,8 px, hanya dicetak sebagai info. |
| `run.ts` / `research_bridge.py` | Exit selalu 0 → `status: completed`; `checked_trace` menerima trace ≥ 1 elemen. |

Ini bukan kasus pertama: komentar STAGE126 (6371f31, 30 Nov) mencatat kejadian yang sama di
situs lain (*switchblade*, stop 0.75/1.0 pada 2/2 run) — penjaga dipasang hanya di lengan.

## 3. Perubahan

### 3.1 `determinism.ts` — pembatalan setara native

Id sintetis timer diberi ruang angka sendiri (`SYN_ID_BASE + …`, sebelumnya id mode `pump`
adalah angka kecil yang bisa bertabrakan dengan id native); pembatalan kini
`clearScheduled(id) || native(id)`. Mode `pump`/`freeze` tidak berubah semantiknya.

**Tidak diubah** (keputusan terbuka, §7): `setInterval` mode `free` tetap hanya menyala
sekali; exception di dalam callback rAF/timer tetap ditelan.

### 3.2 `page-integrity.ts` (baru) — perekam, aturan, titik pemeriksaan

- `INSTALL_PAGE_INTEGRITY_SCRIPT`: listener `window` `error` + `unhandledrejection`
  (murni observasi, tidak mengubah perilaku).
- `assessPageIntegrity` (murni, tanpa DOM) — lihat §4.
- Empat titik pemeriksaan di `runProbe`: **load**, **pre-sweep (sebelum prune)**,
  **dense-scan**, **sebelum tulis trace** (snapshot media bisa berlangsung menit-an).
  Runtuh → `PageIntegrityError` → exit ≠ 0, ditulis `<out>/integrity-failure.json`.
- **Baseline dibaca dua kali.** Bacaan pertama di `domcontentloaded` (dokumen respons yang
  baru selesai di-parse); bila halaman utuh pada titik `load`, keadaan pasca-load (hidrasi
  selesai) menggantikannya sebagai baseline. Tanpa bacaan awal, keruntuhan yang terjadi
  **sebelum warmup selesai** lolos: terukur di situs asli dengan script lama — baseline
  pasca-load sudah error page (186 node, rentang 0), hanya penanda `#__next_error__` yang
  menangkap.
- Metadata `pageIntegrity` (baseline, tiap titik pemeriksaan, error tak tertangkap) + baris
  telemetri `[probe] integrity : …`.

### 3.3 `init-script.ts` (baru) + `detectRenderingParadigm`

Init script produksi dirakit di satu tempat. Patch `getContext` kini mencatat jenis konteks
di `__probeCanvasContexts`; `detectRenderingParadigm` **membaca registri** itu. Versi lama
memanggil `canvas.getContext('webgl2') || …` pada setiap canvas — pada canvas yang belum
diinisialisasi efek situs panggilan itu **membuat** konteks WebGL2 dengan atribut probe yang
kemudian diwarisi renderer situs (terukur: 15 konteks dalam satu loop 70 ms; total 30 vs 15).

### 3.4 Lengan reference-frames (`settled-frames.ts`)

- `expect.scrollRange` dari nilai **terbesar** antara kalibrasi (`windowMax`) dan pasca-sweep
  — penjaga STAGE126 tidak lagi mati ketika halaman utama yang runtuh.
- Judul dokumen **kosong** setelah kedatangan = runtuh (`reason: 'title'`) — ui error bawaan
  Next.js tidak membawa `<title>`.
- Keputusan STAGE126 **dipertahankan**: kolaps di lengan setelah satu percobaan ulang =
  frame unstable/vacuous, bukan kegagalan capture; kini juga peringatan P8 + baris log.

### 3.5 Kontrak `P8_PAGE_INTEGRITY` (`trace-contract.ts`)

Error bila `pageIntegrity.collapsed`; peringatan untuk error tak tertangkap, frame lengan
yang runtuh, dan — untuk trace pra-STAGE127 tanpa bukti integritas — kontradiksi rentang
(kalibrasi `windowMax` vs tinggi akhir).

### 3.6 `stdir doctor` (`crates/stdir-cli`)

Pemeriksa Chromium benar-benar memeriksa berkasnya ada; keluaran menyatakan lingkup
("prasyarat lingkungan saja — capture tidak diuji"), JSON menambah `scope` +
`captureTested: false`.

## 4. Definisi aturan (`assessPageIntegrity`)

Runtuh bila **salah satu** berikut:

1. penanda error page terverifikasi ada di DOM — saat ini hanya `#__next_error__`
   (fallback bawaan error boundary akar Next.js; diverifikasi dari chunk produksi). Hanya
   penanda yang terverifikasi dari source kerangka kerjanya yang didaftarkan;
2. **rentang gulir runtuh** (≤ 50% baseline, baseline ≥ 1 viewport) **DAN** **node DOM runtuh**
   (≤ 30% baseline, baseline ≥ 50 node) **DAN** (**judul berubah** ATAU **teks error**);
3. error tak tertangkap tercatat **DAN** teks error **DAN** (rentang ATAU node runtuh) —
   error boundary bersarang yang hanya mengganti sebagian halaman.

Sinyal tunggal (hanya penyusutan rentang, hanya DOM menyusut, hanya judul berubah, hanya
uncaught error) **tidak fatal** — probe dipakai di situs yang sangat beragam; false positive
yang fatal lebih mahal daripada satu peringatan. Rentang hasil sweep ikut diadili sebagai
`extraRanges`.

Dua pagar tambahan terhadap positif palsu:

- **Gerbang URL** — aturan 2 dan 3 hanya berlaku bila dokumen tidak berpindah URL (tanpa
  hash). Halaman antar-alamat yang digantikan aplikasi, atau SPA yang berpindah rute saat
  digulir, bukan keruntuhan. Aturan 1 (penanda) berlaku selalu.
- **Jendela `load`** (acuan = dokumen yang baru di-parse): perubahan judul **saja** tidak
  cukup — perlu teks error, atau judul berubah disertai error tak tertangkap. Dokumen yang
  sah pun bisa berganti judul saat hidrasi.

## 5. Tes & bukti pembeda

- `src/probe/determinism.test.ts` (baru, masuk rantai `npm test`): 9 pemeriksaan — pembatalan
  native di mode `free`, argumen aneh, pemisahan ruang id, timer/rAF sintetis di `pump`,
  penangguhan `freeze` → `unfreeze`. **9/9 pada script baru; terhadap script `HEAD` gagal di
  pemeriksaan pertama** (`clearTimeout` tidak mencegah callback).
- `probe-fixtures.test.ts` (18 lolos, semula 10): aturan murni (penanda / tiga sinyal /
  boundary bersarang / sinyal tunggal, jendela load tanpa bukti error, dan URL berubah tidak
  fatal), kontrak P8, dan enam fixture Chromium:
  7) halaman error sisi klien HTTP 200 berpenanda → `runProbe` menolak sebelum prune, bukti
  ditulis, tanpa trace; 8) tanpa penanda → tiga sinyal; 8b) runtuh **sebelum warmup selesai**
  tanpa penanda dan tanpa error yang dilaporkan → ditangkap di titik `load`; 9) error jinak →
  capture berhasil + peringatan; 10) runtuh hanya di lengan → vacuous + 2 peringatan P8;
  11) deteksi render tidak membuat konteks.
- `npm test` lengkap: 36 suite, exit 0.

## 6. Validasi hidup (`https://www.contentarchitecture.dev/`, 2026-12-04)

**Uji pembeda — pemicu kemarin direproduksi terhadap penjaga baru.** Probe yang sudah
diperbaiki dijalankan dengan script determinisme **lama** (`HEAD b5adac9`) ditukar masuk lewat
pembungkus eksternal (repo tidak disentuh). Hasil: `exit 1`, tanpa `trace.json`:

```
[probe] PAGE INTEGRITY: dokumen diganti oleh error page sisi klien (HTTP 200) saat pre-sweep:
  error-marker:#__next_error__; scroll-range 20414→0px; dom-nodes 4755→186;
  title "Agent-Ready Sanity Kit for Next.js & Astro | The Content Arc…"→""; error-page text;
  uncaught: TypeError: Cannot read properties of null (reading 'sibling')
```

`integrity-failure.json` mencatat baseline sehat (4.755 node, rentang 20.414 px) — persis
insiden 3 Des, kini ditolak dalam ±40 detik alih-alih menjadi trace "valid". Kemarin:
`elements=6 scrollHeight=900`, exit 0. Bukti lokal: `runs/stage127/old-trigger/` (diabaikan
git). Dari dua uji ini, satu run runtuh **sebelum baseline pasca-load terbaca** (baseline
sudah 186 node/rentang 0, hanya penanda yang menangkap) — itulah yang melahirkan bacaan awal
di `domcontentloaded` dan titik pemeriksa `load` (§3.2, fixture 8b).

**Uji positif — jalur pemakai sesungguhnya.** `research_bridge.py capture --url
https://www.contentarchitecture.dev/ --viewport 1440x900` dengan repo yang sudah diperbaiki:

```
[probe] integrity : utuh di 4 titik pemeriksaan (baseline: 4755 node, rentang 20414px)
[probe] reference frames: 5/5 settled on a clean load
[probe] arm-parity s=0 … maks |Δ| x=0 y=0 w=0 h=0
[probe] capture : elements=200 of 5102 nodes, scrollHeight=21314px, screenshots=5
[probe] contract: VALID (errors=0, warnings=0)
{"status": "completed", …}   exit=0
```

Trace: 0 error tak tertangkap, 0 unhandledrejection, 5 frame referensi stabil, 0 penanda
halaman error. Kemarin dengan URL dan argumen yang sama: 6 elemen / 900 px. Hasil capture
tersimpan (tahan lama, di luar `/tmp`) di
`/home/alvn/Documents/work/Potal IOT/.design/mobbin-stdir/2026-12-04-contentarchitecture/reference/`
(`trace.json`, `dense.json`, `screenshots/`, `assets/`, `bridge.json`); log:
`runs/stage127/bridge-capture.log`. Durasi ±13 menit (snapshot media dominan).

## 7. Residu & keputusan terbuka

1. **`setInterval` mode `free` hanya menyala sekali** dan **exception dalam callback
   rAF/timer ditelan** — dua residu determinisme yang belum setara native. Memperbaikinya
   mengubah karakteristik pengukuran halaman ber-ticker (animasi kembali bergerak saat
   sweep) → layak sebagai A/B tersendiri dengan env toggle, bukan ikut perubahan ini.
2. **Implikasi cohort**: semua capture sejak 16 Nov 2026 berjalan dengan pembatalan yang
   rusak. Efeknya ke situs yang tidak bergantung pada pembatalan kemungkinan kecil, tetapi
   belum diukur — uji regresi pada benchmark yang ada direkomendasikan sebelum membandingkan
   angka pra/pasca-STAGE127.
3. **Bridge (`research_bridge.py`, di vault skill)**: exit ≠ 0 dari probe sudah cukup membuat
   `capture`/`reconstruct` gagal (tidak ada `bridge.json` "completed"), tetapi `lower` masih
   menerima trace lama yang merupakan halaman error; validasi kelayakan trace di
   `checked_trace` belum ditambahkan (berkas itu di luar repo ini).
4. Jalur tepat dari "konteks hilang / rAF basi" sampai `current.child === null` di React
   canary tidak ditelusuri sampai akar.

## 8. Artefak

- Log mentah eksperimen pagi (harness eliminasi, ndjson timeline, bukti pool WebGL) berada
  di `/tmp/opencode/ca-diag/` dan **hilang karena reboot mesin 14:40**; angka di §2 disalin
  dari hasil yang tercatat saat eksperimen. Yang dapat direproduksi: tes §5 dan validasi §6.
- `runs/stage127/old-trigger/integrity-failure.json` + `probe-stderr.log` — bukti uji pembeda.
- `runs/stage127/bridge-capture.log`, `runs/stage127/npm-test-final.log` — log validasi.
- `/tmp/opencode/stdir-check/old-trigger.mts` + `determinism-old.ts` — pembungkus uji pembeda
  (sementara; intinya tercakup fixture 7/8/8b).
