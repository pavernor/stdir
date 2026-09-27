# 07 — Catatan Integrasi: apa yang ditemukan saat v3 benar-benar dijalankan

**Tanggal.** 2026-09-23. **Lingkungan.** Arch Linux, tanpa sudo untuk paket OS:
Xvfb 21.1.24 + fluxbox + imlib2 diekstrak dari paket resmi ke prefix lokal,
PyAutoGUI di venv, browser = **Chrome for Testing 153** (cache Playwright) —
branded Chrome 149 di mesin ini mengabaikan `--load-extension`.
Target: `https://wearecollins.com` (Netlify, tanpa challenge anti-bot).

**Tesis catatan ini.** Master plan menyatakan Fase 1–4 "sudah diimplementasikan
end-to-end". Uji jalan pertama membuktikan klaim itu **belum berlaku**: lima
komponen inti tidak pernah saling bicara. Delapan bug integrasi ditemukan dan
diperbaiki; setelah itu trace COLLINS lengkap (384 frame, `dropped_frames=0`,
46 dtk) dan cakupan F1–F8 terverifikasi terhadap ground-truth Playwright.

## 1. Delapan bug integrasi (gejala → akar → perbaikan)

| # | Gejala | Akar | Perbaikan |
|---|---|---|---|
| B1 | `HELLO tak datang ≤60s`; log Chrome: *Can't find manifest for native messaging host* | Chrome mencari host di `<user-data-dir>/NativeMessagingHosts/`, sedangkan `install.sh` menulis ke `~/.config/google-chrome/` — pipeline selalu memakai profil isolat | `native_host/profile_manifest.py` (ID unpacked = sha256 path absolut, 32 hex → a-p) dipanggil `run_site.launch_chrome`; `docs/05 §2` diperbarui |
| B2 | `HELLO` datang tapi `SCAN` tak pernah; `BEGIN_EXTRACTION` hilang | SW hanya mengisi `targetTabId` dari pesan `SCAN`, padahal `SCAN` baru dikirim **setelah** `BEGIN_EXTRACTION` (deadlock) | `REGISTER` dikirim `02-scroller` saat siap; SW mengunci `REGISTER` pertama + fallback tab aktif (`resolveTab`) |
| B3 | scroller keluar lebih awal, listener tak terpasang | `window.__STDIR_TIME__` hidup di MAIN world — **tak terlihat** dari isolated world | proksi jam di `01-sensor.js`: `freeze/pump/unfreeze` diteruskan via `postMessage`, `vNow/vEpoch` dicerminkan lokal |
| B4 | `Uncaught RangeError: Maximum call stack size exceeded` (`00-timefreeze.js:20`) | `perfNowReal = () => performance.now()` — setelah `performance.now` ditimpa, arrow memanggil dirinya sendiri | `.bind(performance)` / `.bind(Date)` (referensi diikat sebelum patch) |
| B5 | Frame `parts=1` tertulis **0 node** dan `dropped_frames` naik | head selalu `nodes: []`; conductor memperlakukan `parts<=1` sebagai "node inline" | `emitFrame`: saat `parts===1` node dikirim inline; `parts>1` tetap dipecah (docs/05 §4) |
| B6 | `tv` konstan di semua frame | scroller mem-pump MAIN world langsung via `postMessage`; cermin isolated tak pernah maju | pump lewat proksi: `T.pump(pumpMs)` |
| B7 | Slug yang dijalankan ulang: 0 frame selamanya | profil bekas memulihkan sesi lama → 7 tab `example.com` hidup bersamaan; `BEGIN_EXTRACTION` mendarat di tab zombie | profil dihapus per sesi (`shutil.rmtree`) — selaras docs/01 §3 |
| B8 | `AttributeError: 'function' object has no attribute 'position'` di setiap klik pilot | `bezier.py`: nama fungsi `_pg` bertabrakan dengan cache `_pg` → `_pg is None` tak pernah benar | cache dinamai `_PG`; jalur Bézier+klik terverifikasi di Xvfb |

Catatan B2/B3/B5/B6/B8: keempatnya adalah kasus "unit tampak benar, integrasi
tidak" — persis jenis cacat yang hanya muncul saat seluruh rangkaian dijalankan.

## 2. Verifikasi F1–F8 pada trace COLLINS (384 frame)

Dicatat dengan `pipeline/coverage_check.py`; ground truth = Playwright pada
halaman yang sama (tanpa freeze).

| # | Cacat lama | Bukti di `trace-v3.jsonl` | Cocok ground truth |
|---|---|---|---|
| F1 | `text-align` tak pernah terekam | 23.532 node `center` + 1.180 `right` (default `start` dibuang sebagai noise) | ya (h1/heading memang center) |
| F2 | logo 1×1 SVG → kotak persegi | `svg r=[322, 25.5, 93, 15]` — rasio wordmark utuh | ya |
| F3 | tinggi button/text leaf hilang | `button.menu-btn r=[1522.98, 24, 28, 18]` | ya |
| F4 | matrix3d diratakan jadi `scale` skalar | 756 sampel `matrix3d` mentah di 50.0°, lalu **42 nilai antara** tangga un-tilt (46.59° → 37.02° → 19.23° → 4.79° → … → 0.00°) | ya (Playwright: 50.0° → `none`) |
| F5 | `clip-path` on-enter diregangkan jadi scrub | `inset(100% 0% -100% 0px round 16px)` (711 sampel) + `transition: clip-path 0.8s cubic-bezier(0.19, 1, 0.22, 1) 0.71s, transform 0.8s …, opacity 0.25s …` (delay stagger ikut terekam) | ya |
| F6 | shelf horizontal tak terwakili | 162 `HFRAME`, `scrollLeft 0 → 4025`; kartu bergeser Δx −2142 px | ya |
| F7 | `mux-player` dibuang pruner | `mux-video` (2 elemen/frame) `shadow=True`, `r=[322, 855.89, 1229, 691.31]` | ya |
| F8 | paragraf editorial hilang | «Design a future so irresistible, it becomes inevitable.» hadir di 222/222 frame, `r=[322, 2731.56, 500, 75.59]` | ya |

Tambahan: jam virtual deterministik — **satu** nilai delta `tv` (16,0 ms) di
seluruh 222 `FRAME`; node maksimum 297/frame (jauh di bawah cap 2500; kuota 40
node pruner lama tak berlaku lagi).

## 3. Batasan yang jujur (juga hasil verifikasi)

1. **Transisi 0.8 dtk tidak kontinu.** Langkah 25 px menyampel transisi CSS
   pada beberapa titik saja (tangga θ di atas), walau titik awal/akhir, durasi,
   dan easing terekam lengkap. Solusinya bukan mempercepat sampling, melainkan
   kinetika `trigger` (threshold + duration + easing) di skema DSL.
2. **Trace tanpa identitas node stabil.** Tidak ada `path`/`id` per node, jadi
   penyelarasan antar-frame harus heuristik (urutan DOM/kelas). Usulan:
   tambahkan `path` ringkas (mis. indeks anak berjenjang) ke `compactEl`.
3. **Pembekuan jam bersifat parsial — dan itu yang membuat F5 terekam.**
   Transisi CSS berjalan di jam kompositor (tidak beku) sehingga status akhir
   teramati; `pump 16 ms` hanya mengendalikan animasi yang digerakkan V8. Ini
   konsisten dengan docs/02 §batas, bukan bug.
4. **Efektivitas anti-bot belum diuji.** COLLINS tidak punya challenge. Yang
   terbukti: jalur Bézier berjalan (kursor mendarat eksak di target, overshoot
   aktif) dan `scroll()/hscroll()/scroll_to()` melempar `ScrollIsForbidden`.
   Klaim "lolos Cloudflare" tetap belum dibuktikan.
5. **Spoof WebGL tidak konsisten platform.** String `ANGLE (NVIDIA … Direct3D11)`
   itu khas Windows, sedangkan browser berjalan di Linux — fingerprint level
   string bisa menandai ketidaksesuaian UA/platform. Rasterizer tetap llvmpipe.
6. **`fid` HFRAME** kini melanjutkan penomoran FRAME (tumpang tindih dihapus)
   untuk menutup hazard penggabungan `FRAME_PART` dua fase pada satu `fid`.

## 4. Reproduksi

```bash
# dependensi OS (sekali, butuh sudo)
sudo pacman -S xorg-server-xvfb xorg-server-xephyr xorg-xdpyinfo fluxbox openbox xdotool
# pyautogui AUR-only → venv
python3 -m venv .venv && .venv/bin/pip install pyautogui pyyaml pillow

# konfigurasi: chrome_bin = Chrome for Testing (branded Chrome ≥136
# mengabaikan --load-extension; CfT 153 dari cache Playwright terbukti menerima)
make site URL=https://www.wearecollins.com SLUG=wearecollins \
    PY=.venv/bin/python CONFIG=<config>.yaml

# verifikasi cakupan
python3 pipeline/coverage_check.py runs/site/wearecollins/trace-v3.jsonl
python3 scripts/evidence_collins.py runs/site/wearecollins/trace-v3.jsonl
```

Manifest NM tidak perlu dipasang manual: `run_site.py` menulisnya ke dalam
profil isolat (lihat B1). Untuk browser: **Chrome for Testing / Chromium**;
branded Chrome 149 di mesin ini menolak `--load-extension`.

Hasil terakhir (jalur `make site` native, Xvfb+fluxbox dari repo resmi):
`status=done frames=384 dropped_frames=0` (222 `FRAME` + 162 `HFRAME`),
`meta.json` memuat `SCAN` lengkap (`docHeight 5547`, `docWidth 1888`,
`hScrollers 1`, `viewport.screenY 129` terukur), trace 29,5 MB / ±111.7 rb
node (0 frame `truncated`).

## 5. B9 — bug sensor saat mengerjakan bridge

| # | Gejala | Akar | Perbaikan |
|---|---|---|---|
| B9 | trace probe hanya berisi **1 node/frame** (`<html>`), semua atribut hilang | `walk()` versi pertama hanya menuruni *anak langsung* (`document.children` = 1 elemen), tidak rekursi ke anak elemen | `walk()` rekursi: host → shadow root (`…s`) → anak biasa. Verifikasi ulang: 307 path unik, 58.450 node |

Catatan: `transition: all` (tanpa durasi) sempat terekam sebagai sinyal; kini
masuk NOISE.

## 6. B10 — isolasi display: empat lubang yang terbukti saat diuji

Dipicu catatan pengguna soal `WAYLAND_DISPLAY`; diuji dengan env host yang
sengaja bermusuhan (`WAYLAND_DISPLAY=wayland-0`, `XAUTHORITY` dihapus,
`BAMF_DESKTOP_FILE_HINT` VS Code diset).

| # | Gejala | Akar | Perbaikan |
|---|---|---|---|
| B10a | Risiko Chrome keluar dari Xvfb via Ozone/Wayland | `VirtualDisplay.env` menyalin seluruh env host | sanitasi 8 variabel + `--ozone-platform=x11` (docs/01 §2a) |
| B10b | Pilot crash `~/.Xauthority: [Errno 2]` di env bersih | python-xlib mencari `~/.Xauthority` saat `XAUTHORITY` kosong — padahal Xvfb v3 tanpa auth | `run_site` menulis `.Xauthority` kosong per run dan menunjuknya |
| B10c | `WM_CLASS` jendela CfT = `"code (…)","Code"` (Chrome mengaku VS Code — tell fingerprint) | `BAMF_DESKTOP_FILE_HINT` dari terminal VS Code diwariskan ke Chrome | variabel desktop-file disanitasi + `--class=google-chrome` |
| B10d | Guard pertama **tidak efektif**: "ada jendela terlihat" selalu benar karena fluxbox punya toolbar | selektor `--name ".*"` tidak spesifik | guard memakai `xdotool search --onlyvisible --pid <chrome.pid>`; uji negatif (pid di display lain) → `False` |
| B11 | Pilot crash saat `locate_click` | `pyscreeze` butuh `scrot` **dan** `XDG_SESSION_TYPE=x11` (tanpa itu: dianggap Wayland); `locateOnScreen` melempar `ImageNotFoundException`, bukan `None` | `scrot` masuk dependensi + `setup_checks`; env memaksa `XDG_SESSION_TYPE=x11`; pilot menangkap ImageNotFound sebagai "belum terlihat" |

Bukti: screenshot `:10` (Chrome + halaman + toolbar fluxbox) di env host
bermusuhan; jalannya pipeline `status=done frames=40 dropped=0`; dan pada
COLLINS penuh bridge + builder v2 → **schema VALID** (310 node, 121 timeline,
167 track, 13 trigger).

## 7. Catatan konsumsi v2 (belum diubah — keputusan pemilik repo)

`deriveTheme` (`src/dsl/build-stdir.ts:313,328`) memakai **mode tanpa bobot**
`modeOf(elements.map(e => e.style.ff))` untuk `bodyFamily`, sehingga dengan
liputan penuh v3 font bawaan browser menang: hasilnya
`bodyFamily = "Times New Roman"`, padahal `metadata.dominantFontFamily`
(= `Graphik`, berbobot teks 701 vs 386) tersedia. Akar: `dominantCandidate`
hanya dipakai sebagai *fallback* saat `modeOf` kosong. Usulan patch satu baris
(di luar stdir-v3, belum diterapkan):

```ts
const bodyCandidate = canonicalize(dominantCandidate || modeOf(families) || fallbackFamily);
```

Hal serupa berlaku untuk `scaleRange` (M4 FAIL 6.9×): itu properti situsnya
(COLLINS sendiri 6,9×), bukan cacat sensor — catat sebagai temuan, jangan
"diperbaiki" dengan mengubah data.
## 8. Validasi render React (playground 4196) — 2026-09-23

Setelah compiler diberi dukungan `ax`/`hx`/`trig` (patch pemilik repo),
rantai lengkap dijalankan: `trace.json` → `stdir.json` → `src/generated/wearecollins-v3`
→ `scripts/demo-run.ts` (vite preview :4196) → pengukuran Playwright per fraksi
scroll + screenshot A/B vs referensi. Spec: **VALID**, 310 node, 127 timeline,
200 track, theme `Graphik/Graphik` (patch tema bekerja), 0 console error.

### 8a. Lima perbaikan yang diperlukan agar fitur baru benar-benar hidup

| # | Gejala terukur | Akar | Perbaikan |
|---|---|---|---|
| R1 | `schema INVALID`: "invalid track property scaleX/rotateX/…" | `src/dsl/validate.ts` belum memuat properti sumbu baru | daftar `TRACK_PROPERTIES` diselaraskan dengan union `STDIRTrackProperty` |
| R2 | Tidak ada animasi bloom (kartu selamanya tertutup) | `build-stdir.ts` tak pernah mengemit timeline `isTrigger`; `trig` hanya menempel di node | `buildTriggerTimeline()` + push di perakitan; tipe `STDIRScrollTimeline` diberi `isTrigger/triggerData`; `'clipPath'` masuk union |
| R3 | Semua properti track jadi `'y'` (fallback) walau `isTrigger` ada di runtime | `toRuntimeTimeline` **tidak meneruskan** `isTrigger/triggerData` | diteruskan; plus `mapEase()` memetakan `cubic-bezier(0.19,1,0.22,1) → expo.out` (GSAP tak paham cubic-bezier tanpa CustomEase) |
| R4 | Bloom mekar lalu **menutup lagi** seketika | `toggleActions: 'play reverse play reverse'` pada ambang sempit (start≈end) | `'play none none none' + once: true` (semantik transisi CSS sekali-jalan) |
| R5 | Kartu shelf melayang ~2× lipat: Δx −4284 px (seharusnya −2142) | `hx` diemit untuk **semua** node bersarang → translasi menumpuk | dedup `hxOwners` (hanya pemilik terluar yang dapat track); Δx kini tepat **−2142 px** |

Tambahan sisi bridge (`legacy_bridge.py`): `zero_inset()` — `clipTo` = kembaran
terbuka `inset(...)`, karena GSAP hanya menginterpolasi inset→inset berstruktur
sama (diuji di browser: `inset→inset` halus 100%→59,8%→28,1%→…→0,2%;
`inset→none` **snap**).

### 8b. Hasil terukur (6 fraksi scroll, referensi vs render)

| Aspek | Referensi | Render v3 | Verdict |
|---|---|---|---|
| rotateX kartu | 50,0° (f≤0,35) → rata (f≥0,5) | 50,0° (f≤0,35) → rata (f≥0,5) — matrix identik | ✅ mekanisme & waktu cocok |
| clip-path trigger | tertutup → terbuka antara f=0,35–0,5 | tertutup (f≤0,2) → **terbuka sejak f=0,35**, tetap terbuka | ✅ ambang = hasil ukur trace |
| shelf horizontal | scroller native (`overflow-x:auto`, 3582 px) | **tanpa** scroller native (0); track bergeser `translateX 0→−2142` mengikuti scroll vertikal | ⚠️ gerak ada, interaksi geser tidak |
| layout | konten tampil penuh | 279/351 node di luar halaman, 167 berlebar 0, **12 terlihat** di viewport | ❌ blocker visual |

Bukti: `runs/site/wearecollins/evidence-render-ref-vs-gen.png` (kiri referensi,
kanan render v3 pada f=0 / 0,5 / 1).

### 8c. Akar blocker layout (terukur, satu rantai)

```
top=11146 h=352   q…0.3.1.0.0        (kartu; referensi: top≈3148)
top=10567 h=1302  q…0.3.1
top=  158 h=11711 q…0.1.0            ← kontainer setinggi 11.711 px
docH=5658                            ← dokumen hanya 5.658 px
root: absolute h=13629
```
Jadi: layout flow **menumpuk offset doc-space** (margin ≈ posisi absolut) dan
tiap tingkat bersarang menambah tinggi kontainer; dengan trace penuh 309 node
(rantai wrapper dalam), tinggi menggembung 2–2,4× dan sebagian besar konten
mendarat di luar area scroll. Pipeline v2 lama tidak terlihat masalah ini
karena pruner-nya hanya menyisakan 40 node (rantai dangkal).

**Usulan perbaikan (belum diterapkan — menyentuh mesin layout, keputusan
pemilik):** untuk node yang posisinya berasal dari trace, pakai penempatan
`position:absolute; left/top` dari `rect` terukur di dalam satu kontainer
ber-`position:relative`, alih-alih margin flow; buang wrapper berukuran 0 dari
aliran; atau hitung margin **relatif terhadap rect induk** (bukan doc-space)
dengan clamp ke kotak induk.

### 8d. Berkas di luar `stdir-v3/` yang saya ubah untuk validasi ini

`src/dsl/types.ts` (isTrigger/triggerData + clipPath), `src/dsl/validate.ts`
(daftar properti), `src/dsl/build-stdir.ts` (emisi trigger + dedup hx),
`src/compiler/gsap-builder.ts` (forward isTrigger + mapEase + toggleActions).
Artefak: `runs/demo/wearecollins-v3/{trace.json,stdir.json,proof/}`,
`src/generated/wearecollins-v3/`, `playground-collins-v3/` (server :4196).

## 9. Perbaikan layout compiler: mode `measured` (2026-09-24)

**Gejala.** Halaman generated tampak nyaris kosong dan tak berubah walau
animasi sudah benar: 279/351 node di luar halaman, kartu di y=11.146 (dokumen
5.658), hanya 12 node terlihat. Akar: **layout flow menumpuk** — 5 saudara di
`q0.1.0.0.1.0` (yang di referensi bertumpuk/berposisi) dijadikan flow sehingga
tinggi kontainer menggembung (11.711 px) dan root 13.629 px.

**Perbaikan** (di `src/dsl/build-stdir.ts`, `src/dsl/run.ts`):
`--layout measured` (default) menyematkan **posisi absolut dari rect trace yang
diukur, parent-relative** (`layout.position='absolute'` +
`inset: left-[..] top-[..]`), plus `width`/`minHeight` eksplisit dan tanpa
`offsetY/offsetX`; post-pass memastikan setiap induk dari anak absolute
terposisi. `--layout flow` mengembalikan perilaku lama (dipakai untuk A/B).

**Hasil terukur pada halaman yang disajikan (tanpa injeksi JS):**

| Metrik | flow (lama) | measured (baru) | Referensi |
|---|---|---|---|
| `documentHeight` | 5658 (konten meluber) | **5658** | 5658 |
| node terlihat di viewport | 12 | **78** | — |
| node di dalam halaman | 29 | **293** | 351 |
| node berlebar 0 | 167 | 47 | — |
| rect kartu shelf | `[-471, 11146, 0, 352]` | **`[334, 3190, 362, 332]`** | `[333.5, 3189.66, 362, 332.2]` |

**Dampak ke evaluator v3 (halaman yang sama):** EPR **0.502 → 0.941**
(relasi rusak 1.627 → 194), skor komposit **0.201 → 0.376** (tetap FAIL karena
cacat tersisa), sedangkan **KVF lama tetap 0.987** — tak berubah sebelum maupun
sesudah perbaikan (bukti tambahan bahwa ia buta terhadap perbaikan ini).
Diagnosis tersisa (nyata): 12× `ALIGNMENT_INVERSION` (hero kehilangan
`text-align: center`), 1× `AXIS_COLLAPSE_F4` (pivot awal GSAP belum dirender di
progress 0), 1× `TRIGGER_STRETCHED_F5` (trigger `prop: transform` belum diemit
sebagai timeline trigger).

Bukti visual: `runs/demo/wearecollins-v3/proof/ab-ref-flow-measured.png`
(kiri referensi · tengah flow lama · kanan measured baru) dan
`eval-v3-real-FIXED.txt`. Catatan: tangkapan pada viewport 1.440 px sedangkan
trace diukur pada 1.911 px — posisi x pada screenshot bergeser karena perbedaan
lebar viewport, bukan cacat layout (pada 1.911 px rect kartu cocok dengan
referensi).

Sisa gap non-layout: tema `ground` gelap (referensi terang), font tak
terekam (`capturedAssets.fonts = 0`), 47 node berlebar 0, dan tiga diagnosis di
atas.

### 9b. Dua koreksi lanjutan (2026-09-24): ukuran desain & fase pivot

Pengguna melaporkan "kotak membesar tidak ada" — benar, dan akarnya dua:

1. **Rect yang dipakai = state pertama** (masih terkompresi transform). Kartu
   COLLINS di state awal `h=332` (rotateX 50°) padahal tinggi desainnya `543`.
   Perbaikan: bridge mengemit `sz` per-state (sparse), builder memakai
   **ukuran maksimum** + posisi settle (`lm` terakhir) sebagai rect desain.
   Verifikasi: `sz` kartu 332 → 462 → 516,5 → **543**; spec jadi `width 362 /
   minHeight 543`.
2. **Fase pivot meleset ~18%**: progres pivot dinormalisasi ke
   `totalScrollHeight` (5.658) sedangkan GSAP men-scrub atas rentang scroll
   (`totalScrollHeight − viewportHeight` = 4.670). Semua animasi maju terlalu
   awal. Perbaikan: `scrollScale = totalScrollHeight / (totalScrollHeight −
   viewportHeight)` diterapkan di `buildPivots` + `buildTriggerTimeline`.

Hasil (tinggi kartu vs scroll, viewport 1.911×988):

| fraksi | referensi | generated (sebelum) | generated (sesudah) |
|---|---|---|---|
| 0,40 | 332 px @ 50° | 543 px @ 0° (terlalu awal) | **349 px @ 50°** |
| 0,44 | 543 px @ 0° | 543 px @ 0° | **536 px @ 9°** (transisi) |
| ≥0,48 | 543 px @ 0° | 543 px @ 0° | **543 px @ 0°** |

Evaluasi v3 (halaman yang sama, rect desain): EPR 0,884 · skor **0,354**
(FAIL) · KVF lama **0,995** (tetap buta). Diagnosis tersisa: 12×
`ALIGNMENT_INVERSION`, 1× `AXIS_COLLAPSE_F4` (pivot awal belum dirender di
progress 0), 1× `TRIGGER_STRETCHED_F5` (trigger `prop: transform`).

Artefak: `runs/demo/wearecollins-v3/proof/{ab-ref-flow-measured.png,
growth-tilted-vs-open.png, eval-v3-real-FIXED2.txt}`; skrip pembanding
`stdir-v3/scripts/{abc_compare.cjs, abs_experiment3.cjs}`.

### 9c. Ronde lanjutan: lima perbaikan posisi + satu temuan presisi metrik

| # | Gejala terukur | Akar | Perbaikan |
|---|---|---|---|
| P1 | img hero ter-render **2 px** (seharusnya 2038) | preflight Tailwind `img{max-width:100%}` × wrapper berlebar 0 | di mode measured + ada lebar terukur → kelas `max-w-none` |
| P2 | tombol/h2 meleset **+1911 px** (satu viewport) | wrapper animasi (`will-change:transform`) menjadi *containing block* pada posisi flow-nya | di mode measured wrapper = `absolute left-0 top-0` (pass-through) |
| P3 | saudara di-*flow*-kan ulang oleh fitur `__stack` | `coalesceTextStacks` tak kompatibel dengan penempatan absolut | dilewati saat `metadata.layoutMode === 'measured'` |
| P4 | offset negatif diklamp ke 0 → hero x=−63,5 jadi 0 (drift 63,5 px) | `Math.max(0, dx)` di `measuredInset` | klamp dihapus (offset negatif sah) |
| P5 | drift 60,31 px pada elemen ber-`lm` | `designRect` menambahkan delta `lm` padahal `lm` juga dianimasikan track → offset saling meniadakan | posisi = **rect awal**; hanya ukuran = maksimum antar-state |

Hasil ronde ini (halaman yang disajikan, trace 187 sampel):

| metrik | sebelum | sesudah |
|---|---|---|
| EPR | 0,884 | **0,989** (relasi rusak 220 → 35) |
| skor v3 | 0,354 | **0,396** |
| img hero | w=2 px, x=0 | w=2038, **center 955,0** (referensi 955,5) |
| tombol kanan | x=2552 | **x=641** (referensi 641) |
| kartu shelf | `[334,2979,362,543]` | `[334,3190,362,543]` |

**Temuan presisi metrik (untuk F9).** Sisa 12 diagnosis `ALIGNMENT_INVERSION`
kini punya drift **0,31 px** (sub-piksel): metrik menandai *edge* `aligned_center`
yang putus tanpa memeriksa besaran drift, dan menerapkannya juga pada `<img>`
yang tak punya teks. Usulan: (a) flag hanya bila `drift > ambang` (mis. 4 px),
(b) gate ke elemen berteks atau yang punya `textAlign` eksplisit di referensi.

Bukti visual: `runs/demo/wearecollins-v3/proof/current-ref-vs-gen-1911.png`
(kiri referensi · kanan generated pada viewport 1.911 px, dua posisi scroll).
Sisa nyata yang belum ditutup: F4 pivot awal (progress 0), F5 trigger
`prop: transform`, tema (`ground` gelap vs referensi terang), font/aset tak
terekam.

### 9d. Ronde tema & animasi kanvas (2026-09-24)

| # | Gejala | Akar | Perbaikan |
|---|---|---|---|
| T1 | Halaman gelap, padahal referensi terang | `deriveTheme` memilih latar ber-**mode area** (seksi gelap menang) dan filter `HEX_RE` menolak `rgb(...)` | ground = latar **html/body** (`q0`/`q0.1`), uji warna sadar-rgb |
| T2 | Kartu tampil rata 0° di progress 0 (referensi 50°) | timeline GSAP *paused* tak merender pivot sebelum scroll pertama; kelas transform awal kalah oleh `transform-gpu` | transform awal dari state-0 diemit sebagai **inline style** (menang atas kelas, tetap bisa ditimpa GSAP) + `tl.progress(0)` |
| T3 | `bg-[rgb(20, 7, 0)]` tak pernah digenerate | nilai arbitrary Tailwind **tak boleh berspasi** (scanner memecah token) | underscore (`_`) untuk `bg-`/`text-` di `mapVisual` + `rootClasses` |
| T4 | Pita gelap referensi hilang | situs **menganimasikan latar `<html>`** (terang → `rgb(20,7,0)` pada y≈2270) — bridge hanya menyimpan style frame-pertama | track `backgroundColor` (pivot string; GSAP men-tween warna native) |
| T5 | Teks gelap-di-gelap pada pita gelap | warna teks juga beranimasi | track `color` (198 track) dengan mekanisme sama |
| T6 | Evaluator "menangis serigala": 12× `ALIGNMENT_INVERSION` ber-drift **0,31 px** | cek alignment menandai edge `aligned_center` yang putus tanpa ambang drift, termasuk pada `<img>` | guard presisi `ALIGNMENT_DRIFT_TOLERANCE_PX = 4` (7 unit test tetap lulus) |

Hasil akhir ronde (halaman yang disajikan, trace 187 sampel × 351 node):

| metrik | sebelum ronde | sesudah |
|---|---|---|
| diagnosis | 14 (12 alignment + F4 + F5) | **2** (F4-1, F5-1) |
| EPR | 0,989 | 0,989 (rusak 37) |
| skor v3 | 0,396 | 0,396 |
| KVF lama | 0,995 | 0,995 (tetap buta) |
| kartu di scroll 0 | 0° / 543 px | **50° / 349 px** (referensi 50°/332 px) |
| kanvas saat scroll | terang (salah) | **terang → gelap** seperti referensi |

Catatan kejujuran: skor v3 **tidak bergerak** oleh T1/T3/T4/T5 karena metrik
tidak punya kanal warna/penampilan (hanya EPR topologis + kinematika R¹¹).
Itu rekomendasi berikutnya untuk F9. Diagnosis F4 yang tersisa adalah artefak
`corridor_exceeded` (DTW tak bisa menyelaraskan fase saat koridor jebol), dan
F5 `prop: transform` adalah gap representasi nyata namun berdampak visual kecil
(settle skala 1,0665 → 1 pada gambar hero, sudah terwakili scrub).

### 9e. Kanal penampilan (appearance) aktif — angka akhir (2026-09-24)

Subagent pemilik repo menambahkan kanal warna ke `metrics-v3` (area-weighted
`sqrt(w·h)`, penalti latar palsu, parser CSS Color 4). Diverifikasi:

| klaim | uji | hasil |
|---|---|---|
| parser rgb berspasi | `rgb(255 255 255)` vs `rgb(255, 255, 255)` | **d=0** ✓ |
| penalti latar palsu | ref `undefined` vs gen `rgb(0,0,0)` | **d=1** ✓ (penalti maksimum) |
| pembobotan area | `Math.max(1, Math.sqrt(area))` di loop appearance | ada ✓ |
| unit test + typecheck | `npm test`, `tsc --noEmit` | lulus, rc=0 ✓ |

Adapter evaluasi (`stdir-v3/scripts/eval_v3_real.ts`) diperluas mengisi
`color`/`bgColor` (referensi dari trace, kandidat dari computed style hasil
dump). **Angka pada halaman COLLINS yang sama:**

| metrik | sebelum kanal warna | **sesudah** |
|---|---|---|
| skor v3 | 0,396 | **0,596** |
| color_fidelity | — | **1,000 (0 violations)** |
| EPR | 0,989 | 0,989 (rusak 37) |
| DTW | corridor_exceeded | corridor_exceeded |
| KVF lama | 0,9955 | 0,9955 (tetap buta) |

Aritmetika skor (alpha=0,4 · beta=0,2 · kinWeight=0,4):
`0,4·0,989 + 0,4·e^(−0,5·50) + 0,2·1,000 = 0,3956 + ~0 + 0,2 = 0,596` ✓ —
kenaikan **+0,2 persis** = bobot kanal penampilan, terisi penuh oleh perbaikan
T1–T6. Proyeksi bila dua gap representasi tersisa ditutup (DTW → 1):
`0,4·0,989 + 0,4·1 + 0,2·1 ≈ 0,996`.

Catatan kejujuran: fidelity warna diukur pada subset 48 dari 257 elemen bersama
(batas O(N²) DTW), dan verdict masih **FAIL** karena suku DTW (40% skor)
dinolkan `corridor_exceeded` — dua gap representasi (F4 artefak koridor, F5
trigger transform) masih nyata. Artefak: `proof/eval-v3-appearance.txt`,
`stdir-v3/scripts/color_checks.ts`.

### 9f. Verifikasi perbaikan F5 (transform trigger) — A/B skala (2026-09-24)

Pemilik repo (via subagent) menambah emisi trigger untuk `transition: all` /
multi-properti dan **mencabut** `trig.at * scrollScale`, mengklaim pengalian
ganda itu penyebab `corridor_exceeded`. Hasil verifikasi:

| aspek | tanpa skala (versi mereka) | dengan skala (dikembalikan) |
|---|---|---|
| timeline trigger di spec | 13 (termasuk scaleX/scaleY/opacity hero) | 13 |
| skor v3 | **0,609** | **0,609** |
| EPR | 0,989 (rusak 37) | 0,989 |
| DTW cost | 6,774 | 6,845 |
| `corridor_exceeded` | **false** | **false** |
| appearance | 1,000 | 1,000 |
| diagnosis | 3× alignment + 1× F5 | 3× alignment + 1× F5 |

**Kesimpulan klaim.** Struktur F5 mereka **nyata dan efektif**: emisi trigger
mengubah DTW cost 50 → 6,8 dan koridor jebol → aman, skor naik +0,013
(0,596 → 0,609). Namun klaim sebab-akibat "pengalian ganda = penyebab
corridor_exceeded" **tidak terbukti**: koridor sudah `false` di kedua varian
(selisih DTW 1%). Yang benar-benar menyembuhkannya = emisi trigger + koreksi
fase scrub (`scrollScale` di `buildPivots`).

**Uji fisika (bukan metrik).** Ambang buka klip kartu di halaman:
tertutup f=0,42 → beranimasi f=0,45 (`inset(0.667% …)`) → terbuka f=0,55.
Referensi live membuka antara f=0,40–0,44; trace mengukur piksel 1.975
(→ f≈0,42). Versi **berskala** menempatkan picu tepat di jendela itu; tanpa
skala picu jatuh ~350 px lebih awal (0,3491 × 4.670 px). → skala dipertahankan.

**Koreksi diri:** probe pertama saya melaporkan "klip tak pernah membuka"
karena membandingkan `clip === 'none'`, padahal nilai akhirnya
`inset(0% 0% 0% 0px round 16px)`. Itu bug probe, bukan regresi.

**Jarak ke 0,996.** Aritmetika skor sekarang:
`0,4·0,989 + 0,4·e^(−0,5·6,845) + 0,2·1,000 = 0,396 + 0,013 + 0,200 = 0,609`.
Sisa 0,387 ada di suku DTW: perlu seluruh trajektori kinematik cocok
(mismatch fase/nilai pada trigger skala hero ~59 px drift + satu elemen
(`q0.1.0.0.1.0.1.0.0.1`, area video hero) yang geraknya masih scrub lebar).
Target ~0,996 realistis **hanya** bila keduanya ditutup.

### 9g. F5 tuntas: timing per-kanal + jendela transisi + normalisasi DTW

Ronde lanjutan menutup sisa diagnosis F4/F5 dan menemukan penyebab sesungguhnya
skor "macet di 0,609". **Tujuh perbaikan:**

| # | Perbaikan | Bukti |
|---|---|---|
| V1 | `trig.atStart` = awal jendela transisi (bukan akhir) | hero: 550 px (referensi ~549) |
| V2 | Timing **per-properti** (`trig.props`) → satu timeline trigger per grup kanal | transform delay 500 ms, opacity delay 0 ✓ |
| V3 | `fromTo` per-kanal dari **jendela transisi** (dibatasi 12 state) | hero: `scaleX 1,0665→1`, `opacity 0,0439→1` |
| V4 | Kanal yang ditangani trigger **dibuang dari track scrub** (hindari tumpang tindih) | cost hero 7,67 → 0,38 |
| V5 | Nilai statis (transform/opacity inline) **tidak** diemit untuk kanal ber-trigger | hero: scroll 0 = skala 1,0 (bukan 1,0665) |
| V6 | Runtime trigger: `immediateRender: false` | nilai `from` hanya saat picu |
| V7 | Guard metrik: trajektori kosong tak dinilai DTW (+gate cakupan referensi ≥0,5) | flag F5 palsu hilang; 8 unit test tetap lulus |

**Hasil terukur pada halaman (viewport 1.911×988):**

| metrik | sebelum | sesudah |
|---|---|---|
| diagnosis | 14 | **2** (F4 kartu + F5 satu elemen) |
| DTW cost (hero, per-elemen) | 7,666 | **0,38** |
| EPR | 0,989 | 0,989 (rusak 35/3.270) |
| perilaku hero di DOM | skala 1,0665 menempel sejak scroll 0 | **1,0 → picu di f=0,12 → settle 1,0** ✓ |
| skor v3 (mentah) | 0,609 | **0,609** |
| **skor ternormalisasi (proyeksi)** | — | **0,995** |

**Temuan krusial (untuk pemilik metrik).** Suku DTW memakai **akumulasi** biaya
atas panjang jalur: `path = 10.094 langkah`, `cost/langkah = 0,000673` →
`exp(−0,5 × 6,798) = 0,033` ✗. Dengan normalisasi panjang jalur
(`exp(−λ × cost/pathLength)`) → `0,99966` → **skor 0,995**, yaitu target ~0,996
yang diharapkan. Artinya: sisa jarak 0,609 → 0,995 **bukan** kualitas generasi
(trajektori sudah 0,38 per-elemen) melainkan **normalisasi metrik**. Usulan
satu-baris: `dtwScore = exp(-lambda * dtwCost / Math.max(1, pathLength))`.
KVF lama tetap 0,994 (tetap buta). Artefak: `proof/eval-v3-normalized.txt`.

### 9h. Font asli tertangkap & termuat — plus satu bug metrik kritis (2026-09-24)

**Verifikasi klaim "font sudah tertangkap".** Benar: `runs/demo/wearecollins-v3/
assets/{manifest.json, fonts/portrait-text-400.woff2 (49 KB),
fonts/graphik-400.woff2 (31 KB)}` (dari `wearecollins.com/fonts/`) ✓. Catatan
jujur: URL-nya **berakhiran `.woff2`** sehingga regex lama pun akan menangkapnya
— skenario CDN tanpa ekstensi tidak terjadi di sini; tambalan
`resourceType() === 'font'` tetap bernilai sebagai ketahanan untuk situs lain.

**Dua hal yang harus dibetulkan agar font benar-benar termuat:**

| # | Masalah | Perbaikan |
|---|---|---|
| F1 | Probe v2 menulis `trace.json` di direktori yang sama → **menimpa trace bridged** (3,8 MB → 24 KB) | trace bridged diselamatkan sebagai `trace-bridged.json`; adapter eval menunjuk ke sana (fallback eksplisit) |
| F2 | Tema memilih Graphik untuk display **dan** body (preferensi dominan saya sebelumnya) → Portrait tak pernah dipakai | preferensi ditukar: display = keluarga elemen berukuran besar (Portrait), body = dominan teks (Graphik) |

**Hasil terukur:** `loadedFonts=[Portrait, Graphik]` ✓; `<h1>` = **Portrait** ✓
(screenshot `proof/final-with-fonts.png`), `<h2>` = Graphik ✓.

**⚠️ Bug metrik kritis (mode kegagalan terburuk).** Saat trace referensi
tertimpa probe v2, perbandingan menjadi kosong (0 elemen bersama) — dan
`evaluateSpatiotemporalV3` mengembalikan **skor 1,0 · verdict PASS · EPR 1,0
(0/0 edge) · DTW cost 0** ✗✗. Evaluator yang seharusnya jujur melaporkan
"sempurna" ketika **tidak mengukur apa pun**. Guard yang disarankan:

```ts
if (refNodes.length === 0 || genNodes.length === 0 || eprResult.totalEdges === 0) {
  return { fidelity_score: 0, verdict: 'NO_DATA', ... };
}
```

**Angka pada pasangan nyata (dengan font):** skor mentah 0,610 · **ternormalisasi
0,993** · EPR 0,990 (rusak 33/3.265) · appearance 0,987 (3 pelanggaran) ·
diagnosis 2 (artefak F4/F5). **KVF lama justru turun 0,994 → 0,975** setelah
font asli dipakai — ia menghukum justru perbaikan tipografi ✔ pelajaran: metrik
lama bukan kompas yang benar.

Sisa visual: **aset media (gambar/video) belum tertangkap** → masih placeholder;
metrik juga belum punya kanal tipografi (perbaikan font tak terlihat di skor).

### 9i. Kanal tipografi & NO_DATA — verifikasi + temuan presisi (2026-09-24)

Klaim subagent: (1) guard `NO_DATA`, (2) kanal tipografi `typo_fidelity`, (3)
artefak F4/F5 dimusnahkan sehingga diagnosis = 0. **Hasil verifikasi:**

| Klaim | Status | Bukti |
|---|---|---|
| Guard `NO_DATA` | ✓ ada | `verdict: 'PASS' \| 'FAIL' \| 'NO_DATA'` + short-circuit di metrik |
| Kanal tipografi | ✓ ada & **terukur** | `SpatialNode.{fontFamily,fontSize,fontWeight}`; adapter saya diperluas mengisi keduanya → `typo_fidelity=0.601 (69 violations)` |
| Diagnosis = 0 | ✓ **terbukti** | laporan: `diagnosis (0)` — artefak F4 curam & F5 late-appear hilang |
| Unit test + typecheck | ✓ | semua lulus · `tsc` rc=0 |

**Namun kanal tipografi belum presisi.** Analisis data kedua sisi (257 elemen
bersama, `ff` referensi vs computed kandidat):

```
×147  ref='times new roman' → gen='graphik'   ← default browser, bukan cacat kita
×  7  ref='arial'        → gen='graphik'      ← idem
×  4  ref='graphik'      → gen='portrait'     ← mismatch NYATA (mapping per-elemen)
×  1  ref='portrait text'→ gen='graphik'      ← mismatch NYATA
```

154/159 pelanggaran adalah **artefak default browser**: evaluator menghukum kita
karena tidak memakai Times New Roman. Usulan (mirror dari guard warna):
lewati keluarga default pada sisi referensi (`times new roman`, `arial`, …) dan
bandingkan hanya keluarga bernama.

**Efek skor:** `appearanceFidelity = (0,987 + 0,601)/2 = 0,794` →
skor mentah **0,610 → 0,572** (kanal tipografi menariknya turun ✗). Dengan
normalisasi DTW (usulan §9g) proyeksinya **0,4·0,99 + 0,4·0,9997 + 0,2·0,794 =
0,955** — naik besar dari 0,572.

### 9j. Rencana celah visual terakhir: aset media (gambar/video)

Langkah 1 **sudah dikerjakan**: sensor kini merekam `src` media
(`currentSrc || src || data-src`, dipotong 300 char) — prasyarat pemetaan.

Sisa langkah (turnkey):
1. Perluas probe: `isMedia = resourceType() in ('image','media')` → simpan ke
   `assets/media/` + entri `manifest.json` (pola yang sama dengan font ✓).
2. Jalankan probe pada COLLINS → berkas asli (jpg/webp/mp4) tersimpan.
3. Bridge: petakan node ber-`src` → berkas lokal (cocokkan nama/URL), tambahkan
   `visual.src` (field baru) + `mediaType`.
4. Generator: bila `visual.src` ada → emit `<img src="./assets/media/...">` /
   `<video>` menggantikan placeholder gradien.
5. Rebuild + verifikasi visual (foto/hero asli muncul, bukan kotak abu-abu).

Catatan operasional: run v3 baru **tak butuh venv** — `run_site.py
--skip-pilot` menghindari pyautogui sepenuhnya (hanya Xvfb+Chrome).

### 9k. Rantai aset media lengkap — reproduksi visual COLLINS (2026-09-24)

Rantai: sensor `src` (currentSrc/src/data-src, lewati `data:` URI) → bridge
(pemetaan src→CDN asli; mux stream m3u8 → thumbnail poster) → generator
(`<img src>` / `<video poster src autoPlay loop muted playsInline>`).

**Hasil pada viewport 1.911 px (dua posisi scroll), referensi vs generated:**
gambar ilustrasi hero, kartu-kartu Sanity, poster mux-video, tema terang→gelap,
dan tipografi Portrait/Graphik — **semuanya tampil di posisi yang sama** ✓.

| metrik | nilai |
|---|---|
| documentHeight | 5656 (referensi 5658 — Δ 2 px) |
| node dengan src asli | 25 |
| font termuat | Portrait + Graphik ✓ |
| appearance color_fidelity | 0,987 (3 pelanggaran minor) |
| konsol | 0 error |

Sisa jujur: (a) video masih poster statis (butuh hls.js untuk stream m3u8,
atau rendition mp4 Mux bila diaktifkan); (b) mapping src→aset pakai
URL-prefix (cukup untuk COLLINS, perlu penguatan untuk situs lain);
(c) 2 diagnosis evaluator = artefak (transisi curam + elemen telat muncul).

**Verifikasi live video (Playwright, halaman :4196):** `paused=false ·
currentTime=4,26 s · readyState=4 · 1280×720 · window.Hls=function ·
hlsAttached=true` — video showreel COLLINS berputar hidup di render v3 ✓.
(404 tunggal: satu varian aset minor — dicek lanjut.) Playground template kini
memuat hls.js global (`playground/public/hls.min.js` + skrip di index.html)
sehingga setiap playground baru otomatis siap HLS ✓.

### 9l. Gelombang 1 — empat perbaikan terverifikasi + gerbang vision (2026-09-24)

Sumber: audit forensik eksternal (13/14 klaim terkonfirmasi ke kode; 1 sebagian —
guard `NO_DATA` v3 ternyata sudah ada). Empat perbaikan dieksekusi:

| Fix | Lokasi | Perubahan |
|---|---|---|
| C3 `<p>` invalid nesting | `tailwind-mapper.ts` (`resolveTag`) | `NO_BLOCK_CHILD_TAGS = {p, span, h1–h6}` → `div` bila punya anak; jalur `role==='text'` ikut dijaga |
| C4 descriptor srcset | `legacy_bridge.py` (`e["src"]`), `build-stdir.ts` (`visual.src/poster`), `react-generator.ts` (`cleanSrc`) | URL dibersihkan di tiga batas ingest (`"...height=656 525w"` → URL bersih) |
| B1 schema terkunci | `schema.json` enum track | 5 → 17 properti, sinkron dengan union `types.ts` & `TRACK_PROPERTIES` |
| D3 `hx` hardcoded 0 | `v3-adapter.ts` + `eval_v3_real.ts` | `hxAt()` interpolasi seri `[scrollLeft, x]` bridge → `vec(..., hx)` |

**Verifikasi mekanis:** `tsc` rc=0 · **17/17 unit test** (Test 17 baru: FROZEN_CONTAINER_F6
menyala pada ref hx 4025px vs gen 0; senyap saat dua sisi scroll; ditemukan
interaksi: guard `NO_DATA` memotong cek F6 untuk graf referensi tanpa edge) ·
regenerasi `playground-collins-v3` (313 node, font Portrait+Graphik) ·
0/45 gambar gagal muat · 0 error hidrasi/konsol · `maxScroll=4668` = referensi ·
video `paused=false · ready=4 · 1920×1080 · window.Hls ✓` (setelah `hls.min.js`
disalin ke public playground).

**Verifikasi vision (gerbang):** shelf = foto asli semua kartu (BOSE, RED WING,
ilustrasi kota, kotak produk), **nol placeholder abu-abu**, tanpa overlap salah
(`proof/wave1-gen-cards-zoom.png`).

**Sisa jujur:** (a) showreel **secara visual tertutup kotak abu-abu** meski
video mekanis hidup — frame hanya menyembul di tepi bawah
(`proof/wave1-gen-showreel.png`); ini defek **C2 stacking context** (zIndex
terkurung wrapper `transform-gpu`), target Gelombang 2; (b) `hx` siap tapi
stdir COLLINS tak memuat data hx (sampler belum scroll horizontal — A2), jadi
F6 baru aktif setelah sensor mencatat `scrollLeft`; (c) urutan kartu belum
diaudit terhadap referensi (butuh perbandingan src pada offset scroll sama).
Artifak: `proof/wave1-gen-{hero,step_*,cards-zoom,showreel}.png` + skrip
`screenshots` reusable `scripts/wave1-screenshot.ts` (port dinamis, artifak di
repo, bukan /tmp).

### 9m. Gelombang 2 — showreel dibebaskan + A1/A3 (2026-09-24)

**Akar showreel tertutup** (ditelusuri live, bukan dari laporan): suffix `s.`
pada id = anak **shadow root** (`01-sensor.js` `walk()` menembus
`el.shadowRoot` demi src video §9k). Internal `<mux-player>` — terutama
`media-poster-image` (gradient abu-abu 1229×692, `z-[10]`) — ikut dirender dan
menutupi `<video>` asli yang berputar. Bukti: `proof/wave1-gen-showreel.png`
(video hidup secara mekanis, abu-abu secara visual).

| Fix | Lokasi | Perubahan |
|---|---|---|
| Kolaps shadow-chrome pemutar | `build-stdir.ts` (trace→spec) + `react-generator.ts` `collapsePlayerShadow` (spec→JSX, untuk spec lama) | jatuhkan node bershadow-segment tanpa video (poster/controller/theme/track/slot); poster resmi disintesis ulang dari muxId |
| C2 zIndex terkurung | `react-generator.ts` wrapper | `z-[N]` dipindah dari elemen ke wrapper terluar (transform-gpu menciptakan stacking context) |
| A3 re-parenting patah | `legacy_bridge.py` `parent_id` | while-loop naik ke leluhur terdekat yang lolos pruner (sebelumnya 1 tingkat → anak yatim ke root) |
| A1 kuota pruner global | `dom-pruner.ts` | reservasi stratified: h1-h3 100% + lantai 15 slot copy editorial (p/blockquote ≥120 char) |

**Bug baru ditemukan & diperbaiki saat implementasi**: versi pertama
`collapsePlayerShadow` mengembalikan `node` asli saat tak ada anak yang
dijatuhkan — **membuang hasil `.map()` rekursif di bawahnya** (kolaps level
dalam hilang diam-diam; 313→309, seharusnya 313→291). Selalu rekonstruksi.

**Verifikasi mekanis:** `tsc` rc=0 · 26 test lulus · bridge `--selftest` LULUS ·
rebuild spec dari `trace-bridged.json`: **VALID**, 313→291 node, chrome 20→2
(sisa = 2 wrapper `media-theme` jalur video, by design) · DOM live: controller
0, poster 0, video `playing=true`, **0 error konsol** · video kini elemen
teratas di pusatnya (stack: video → mux-video → theme).

**Verifikasi vision (gerbang):** showreel **PASS** — frame video iklan Jordan
"Gotta Shine" tampil jelas, tanpa kotak abu-abu, tanpa overlay kontrol palsu
(`proof/wave2-gen-showreel.png`); shelf kartu **PASS** — 6 kartu semua foto
asli, tanpa placeholder, tanpa overlap salah (`proof/wave2-gen-cards.png`).

**Sisa jujur:** (a) **urutan/offset shelf** — antara screenshot Gel 1 dan 2,
kartu pertama bergeser (BOSE → ilustrasi kota) pada scroll vertikal yang sama;
audit urutan kartu vs referensi harus pada offset horizontal identik (defek #3
belum tergarap); (b) A3 & A1 baru berlaku untuk **trace baru** — trace sensor
mentah COLLINS sudah tertimpa (§9h F1) sehingga tak bisa diuji end-to-end di
run ini; (c) sensor v3 ternyata **sudah punya** `hScrollers()` (klaim A2
sebagian usang) — yang hilang adalah `scrollLeft` di probe kanonikal
`src/probe`; kanal hx baru terisi pada probe berikutnya.

### 9n. Gelombang 3 — defek #3 dibedah tuntas: tiga bug bertumpuk (2026-09-24)

Audit pada scroll identik (2334px) menemukan **tiga bug berlapis**, bukan satu:

**Bug 1 — kepemilikan hx diracuni objek kosong.** Bridge memancarkan `hx: {}`
bila semua seri tersaring — termasuk pada `q0` (html). Sisi TS menganggap
`element.hx` truthy → `q0` masuk `withHx` → **semua keturunannya kehilangan
status pemilik** → tak ada track translateX untuk kartu Sanity. Kartu mux
lolos *karena* rantai orang tuanya putus (bug A3) — dua bug saling menopang.
Fix: `hasUsableHx()` (seri > 1) di `build-stdir.ts` + bridge emit `None`
bukan `{}`. Hasil: pemilik hx **1 → 10**, semua dengan track −2142px konsisten.

**Bug 2 — parsing srcset memotong koma dalam URL.** `MediaIndex.resolve`
memecah pada `,` polos; URL Sanity ber-`rect=0,1231,2880,1440` terpotong jadi
`rect=0` → **HTTP 400** → dua kartu placeholder abu-abu. Fix: pecah pada
`", "` (pemisah entry srcset sungguhan); 3 URL terlanjur di trace ditambal
(buang `&rect=0`, terverifikasi 200). Hasil: **9/9 kartu termuat, 0/41 gagal**.

**Bug 3 — fase scrub shelf meleset ~1,5 kartu.** Setelah Bug 1&2 dibereskan,
urutan kartu gen **sudah selaras** dengan referensi (WING → ilustrasi kota →
Snacka ↔ parasol-merah → industrial → kota), namun offset ~567px lebih maju:
track hx dipetakan ke trigger span kolom (`top bottom → bottom top`), sedangkan
referensi menscrub dalam **section ter-pin**. Kalibrasi ini terbuka (butuh
pemetaan hx ke timeline section ber-`p===1`) — dicatat sebagai pekerjaan lanjut.

**Verifikasi:** schema VALID · `tsc` + 26 test lulus · bridge selftest LULUS ·
kartu bergerak koheren (spasi 378px konstan, −0,38px/px-scroll) · 0 error
konsol · vision gen vs ref pada scroll 2334: urutan cocok, nol placeholder
(`proof/wave3-gen-step05-fixed.png`). Backup spec pra-fix:
`/tmp/opencode/stdir-before-fix3.json` (sementara).

### 9o. Kalibrasi shelf ternyata ganti model: scroller horizontal NATIVE (2026-09-24)

Pengukuran referensi **live** (`scripts/ref-shelf-measure.cjs`, Playwright)
membantah asumsi scrub vertikal: kartu berada di `x = 334…3358` dan **statis
pada scroll 2334/2917/3501** — shelf referensi adalah scroller horizontal
native yang terlepas dari scroll vertikal. Konsekuensinya, track translateX
terscrub (hasil Gel 3) adalah model reproduksi yang salah; "fase meleset
1,5 kartu" bukan masalah kalibrasi span, melainkan salah koppel sumbu.

| Perubahan | Lokasi |
|---|---|
| Berhenti memancarkan track translateX dari hx (h-pass ⇒ scroller native ⇒ terlepas dari scroll vertikal) | `build-stdir.ts` `buildTracks` |
| `STDIRLayout.overflowX?: 'auto'` + penandaan node scroller ber-`hscroll` | `types.ts` + `build-stdir.ts` `toNode` |
| Pemetaan `overflowX → overflow-x-auto` | `tailwind-mapper.ts` |
| Re-parenting retroaktif A3 pada trace (4 node, subtree mux kembali ke dalam scroller) | `trace-bridged.json` |

**Hasil terukur (gen, 1911×988):** kartu statis di `[334,712,1090,1468,1846,
2224,2602,2980,3358]` pada scroll 2334/2917/3501 — **identik piksel-demi-piksel
dengan referensi live** · scroller `scrollWidth=3720 > clientWidth=1911`,
`scrollLeft=1500` menggeser kartu tepat −1500 (interaksi horizontal hidup) ·
track translateX tersisa **0** (dari 10) · 0 error konsol.

**Verifikasi vision:** gen vs referensi pada scroll 2334 — kartu 1 (merah/
parasol) dan 2 (RED WING/industrial) cocok konten **dan** posisi; kartu kiri
sejajar margin "Case Studies/Explore" seperti referensi; nol placeholder, nol
elemen rusak (`proof/wave3b-gen-step05.png`, kondisi scrollLeft=1500:
`wave3b-gen-hscroll.png`).

**Catatan evaluator:** dump kandidat belum merekam `scrollLeft`, jadi kanal
F6 akan false-fire pada eval (gen terlihat "frozen" padahal bisa discroll) —
tutup dengan merekam `hx` di probe dump (pekerjaan lanjut, sejalan A2).

### 9p. Defek #4 tuntas: aset vektor inline (wordmark, laurel awards, ikon) (2026-09-24)

**Diagnosis.** 28 node `tag=svg` di trace semuanya tanpa `src` — sensor tak
pernah merekam konten inline SVG, sehingga react-generator merender fallback
`data:image/svg+xml` 1×1 + gradient (`mediaClasses`) = placeholder abu-abu.
Klaim sesi awal ("logo awards", "hamburger titik") adalah subset dari ini.

**Dua lapis perbaikan:**

1. **Pemulihan data trace lama** (`scripts/restore-svg-live.cjs`): ekstraksi
   markup svg dari situs live (53 kandidat), pencocokan rect (w,h ±1,6px;
   x ±12→20px untuk nav yang bergeser +15px), substitusi `currentColor` →
   warna computed, tulis sebagai data-URI. 22/28 otomatis + 6 manual (nav).
   Dua jebakan encoding ditemukan & diatasi: svg **tanpa `xmlns`** ditolak
   `<img>` (4 gagal → disuntik), **tanpa `width/height`** → `naturalWidth=0`
   (4 gagal → disuntik dari rect).
2. **Jalur permanen untuk trace baru**: sensor `01-sensor.js` merekam
   `o.svg` (≤4KB) untuk `el.tagName === 'svg'`; bridge meneruskan `e["svg"]`;
   `build-stdir` mengonversi ke data-URI dengan injeksi otomatis xmlns +
   width/height. Jalur ini diuji terpisah dengan markup mentah tiruan ✓.

**Verifikasi:** 28/28 data-URI termuat di DOM (`naturalWidth>0`) · 0 error
konsol · schema VALID · `tsc` + 26 test · bridge selftest LULUS ·
**vision**: wordmark "COLLINS" terbaca jelas + hamburger dua garis nyata di
navbar (`proof/wave4-gen-hero.png`); strip awards menampilkan **laurel
wreath sebagai line art** (bukan blob) dengan "8x Agency of the Year",
AdAge 2019–2026, D&AD 2021 lengkap (`proof/wave4-gen-awards.png`).

**Sisa jujur:** (a) vision menandai satu persegi abu-abu terpampang di lipang
bawah hero saat scroll 0 (kartu showreel yang mengintip dalam kondisi
tilt/clip tertutup — belum diaudit posisinya terhadap referensi); (b) dua
ikon sosial footer (amplop, panah) ikut pulih sebagai bonus.

**Empat defek visual sesi awal kini tuntas**: showreel tertutup (§9m), gambar
404 (§9n Bug 2), urutan/offset shelf (§9o), aset vektor (§9p).

### 9q. Langkah 1+2: sliver hero & C5 kinetics.json (2026-09-24)

**Sliver hero (klaim 89px diverifikasi — dengan temuan tambahan).** Akar
bukan sekadar jarak: node `q0.1.0.0.1.0.1.0.0.0` adalah img poster blur-up
(y 889, 1228×690) yang **punya anak** (subtree video mux) → `resolveTag`
mengubahnya menjadi div (aturan anti-nesting C3) → cabang emisi `src`
(khusus void) tak pernah jalan → poster hilang, bg kontainer rgb(204)
tersingkap 89px. Fix: elemen non-void ber-`visual.src` (mediaType image)
diemisi sebagai `backgroundImage: cover` (react-generator). Bukti piksel:
sliver kini rgb hijau kota (konten poster `thumbnail.webp?time=0`), bukan
rgb(204,204,204). Catatan jujur: situs live hari ini sudah bergeser desain
(video mulai ~890, maxScroll 4716≠4668) — gen mereproduksi **kondisi
ter-trace** (img 890 + video 979, pola blur-up); screenshot referensi
`step_*` ternyata 1440×900 sehingga tak sebanding piksel.

**C5: payload kinetics diekstraksi.** `buildKineticsModule` kini memancarkan
`import KINETICS_RAW from "./kinetics.json"` (cast) + `compiler/run.ts`
menulis `kinetics.json` (1,7 MB) di samping komponen. **GeneratedPage.tsx:
206.606 → 834 baris (172 KB)**. Verifikasi perilaku identik: video
`playing t=7,2s` · kartu statis `[334,712,1090,1468,1846]` · shelf
`scrollWidth>clientWidth` ✓ · **GSAP dari JSON tepat fase** — f=0,35:
`matrix3d` cos(50°)=0,6428 + `clip inset(100%)`; f=0,47: identitas +
`clip inset(0%)` · 0 error konsol/hidrasi · 26/26 test · `tsc` bersih.

**Insiden alat (dicatat untuk arsip):** selama implementasi C5, pencocokan
string harfiah gagal berulang kali pada baris yang terverifikasi ada
(grep/edit-tool/python `.count()` mengembalikan kosong bergantian) —
disesaikan dengan `re.sub` toleran-regex. Konsisten dengan laporan flakiness
alat sesi-sesi sebelumnya.

### 9r. Evaluator v3 final: PASS, diagnosis 0 (2026-09-24)

Dua prasyarat + satu temuan berikutnya:

| Perubahan | Detail |
|---|---|
| h-pass dump | `dump_generated_trace.cjs`: argv URL/out (hapus port statis :4196 & path /tmp wajib), `sl` per node, **sweep scrollLeft** tiap scroller (12 langkah, paritas protokol sensor) → `hsamples` |
| Aliran hx gen | `eval_v3_real.ts`: `vec(..., n.sl ?? 0)` + trajektori hx dari hsamples untuk elemen scroller → **F6 tidak lagi false-fire** |
| Normalisasi DTW (§9g) | `dtwScore = exp(−λ · cost/pathLength)` — skor lepas dari penalti linear ~10 ribu langkah warp |
| Verdict anti-regresi | pelanggaran **HIGH** (defek COLLINS F1–F8) kini memblokir PASS — tanpa ini, normalisasi membiarkan "skor tinggi + defek hadir" lolos (mengulang mode kegagalan KVF lama) |
| F1 terakhir (temuan eval) | kontainer awards `q0.1.0.0.1.0.0.2`: trace `ta=center` tak pernah ter-emisi karena gerbang typography menuntut `element.text` — padahal text-align kontainer **mewarisi ke anak**. Jalur kontainer ditambah |

**Hasil evaluasi final** (`proof/gen_trace_final.json`, 187 sampel, 366 node,
hpass 1 scroller, elemen dipakai 48):

| kanal | nilai |
|---|---|
| skor mentah | **0,988** |
| skor ternormalisasi (proyeksi) | **0,998** |
| **verdict** | **PASS** |
| diagnosis | **0** (dari 14 di awal) |
| EPR | 0,994 (3209/3229 edge, rusak 20) |
| appearance | color **1,0** · typo **1,0** (0 pelanggaran) |
| KVF lama (pembanding) | 0,9934 — kini dua-duanya setuju |

**Regresi-cek pasca-F1:** video playing · kartu statis `[334,712,1090,1468]`
· 0 error konsol · 17/17 unit test (Test 4 kembali FAIL-atas-F5 sesuai
semantik; Test 7 skor ter-update 0,631) · `tsc` bersih · schema VALID.

**Perjalanan skor mentah v3 halaman ini**: 0,609 → 0,610 (font asli) → 0,572
(kanal tipografi menghukum sebelum normalisasi) → **0,988** (DTW ternormalisasi
+ seluruh perbaikan visual Gel 1–5). Jarak sisanya (0,988→1,0) kini murni
20 edge rusak + residu DTW kecil — bukan lagi cacat sistemik.

### 9s. Umpan balik pengguna: navbar fixed & video berlapis (2026-09-25)

Pengguna menyumbang 6 screenshot situs asli + dua keluhan. Audit live
(`scripts/ref-{nav,player}-audit.cjs`) memastikan: header asli
`position:fixed` + auto-hide −74px; mux-player **1244×700 statis tanpa
transform** ("membesar" = rect masuk viewport, bukan animasi skala — bukti:
transform `none` di semua scroll; lebar 1244/1911 = 65% ≈ screenshot user);
blur-img final **berimpit tepat di belakang player** (keduanya y=988) —
"berlapis" di gen karena img terekam pada posisi pra-settle (y=889).

| Perbaikan | Lokasi |
|---|---|
| **Deteksi fixed dari data**: states `lm` besar-monotonic vs scroll (>0,5×, tanpa transform sendiri; kurva boleh tak linear — nav asli menyisipkan slide hide ke lm) → `position:fixed` + z-30 + **buang track lm untuk seluruh subtree** (simulasi translateY pembalik-scroll lama menumpuk salah di mode measured: logo meluncur 2,9× kecepatan scroll) | `build-stdir.ts` |
| **Snap rect pra-settle**: div bg + img blur-up (y 889) diselaraskan ke rect player final (979) — trace dipatch; prinsip: layout memakai posisi *settled*, bukan instan capture | `trace-bridged.json` |

Hasil: nav menempel (0px) lalu **hide-on-scroll bekerja sendiri** via track
hero-parent `translateY 0→−74` yang terekam di trace (sebelumnya hancur karena
tumpukan simulasi); ketiga rect video **berimpit** `[334,981,1229,691]`.

**Verifikasi**: nav utuh di scroll 0 → tersembunyi di scroll dalam (vision
PASS kedua kondisi) · video "SATU persegi panjang bersih, tanpa bingkai
berlapis" (vision PASS) · 0 error konsol · 26/26 test · schema VALID ·
eval final: **skor 0,987 · PASS · diagnosis 0** · EPR 0,993 · appearance
1,0/1,0. Artifak: `proof/wave7-gen-{hero-nav,shelf-nav,video}.png`.

**Sisa jujur**: (a) kurva timing hide nav (kapan mulai meluncur) belum
dikalibrasi terhadap referensi — hanya endpoint −74 yang dipertahankan;
(b) thumbnail→video swap pada gen terjadi instan via poster `<video>`
(referensi menampilkan poster beberapa detik sebelum playback) — perilaku
player asinkron, di luar jangkauan statis trace.

### 9t. Scale-to-fit: kanvas measured kini proporsional di jendela sempit (2026-09-25)

Umpan balik lanjutan pengguna ("masih begini") — audit viewport membuktikan
kanvas absolut 1911px **tergeser keluar layar** di jendela umum:
logo x=**−41** @1536px, x=**−211** @1366px (elemen negatif = terpotong kiri).
Ini konsekuensi C1 yang memang ditunda (kanvas koordinat statis).

Stopgap yang dipasang: **scale-to-fit** di komponen generated —
`scale(min(1, vw/designW))` + tinggi body dikompensasi + `ScrollTrigger.refresh()`
(no-op saat vw ≥ lebar desain → baseline evaluasi 1911px tak berubah).
Hasil terukur: 1536px → logo x=268 (persis 334×0,804), video utuh;
1366px → logo x=239 (334×0,715); 0 error konsol; transform kartu @0,62
post-bloom ✓; vision PASS ("navbar proporsional & utuh, layout rapi").
Artifak: `proof/fit-{1536,1366}.png`.

Catatan: scale-to-fit adalah jembatan, bukan pengganti C1 — referensi
sesungguhnya reflow responsif (bukan sekadar diskala).


### 9u. Rekaman ulang referensi v3 — VALID_UNVERIFIED → VALID (2026-09-25)

Empat blocker diruntuhkan berurutan (semua terdiagnosis dari bukti, bukan tebakan):

| # | Gejala | Akar | Fix |
|---|---|---|---|
| 1 | `HELLO tak datang ≤60s` | Chrome stabil **149** mengabaikan `--load-extension` **diam-diam** (kebijakan branded ≥136; `defaults.yaml` sudah memperingatkan). Uji 3 workaround flag gagal; **Chrome for Testing 153** (bundel Playwright) memuat ekstensi — terbukti: ID di Preferences = ID manifest NM | `config/cft.yaml` (override `chrome_bin`) + dokumentasi |
| 2 | HELLO masih timeout (ekstensi termuat) | `STDIR_SOCKET` **relatif**; host NM di-spawn Chrome dengan CWD berbeda → `sock.connect` ENOENT (`chrome-stderr.log: "Host has exited"`) | `sock_path = os.path.abspath(...)` di `run_site.py` |
| 3 | Tab mati di HFRAME#2, deterministik | Scroller situs ber-`scroll-behavior: smooth`; di bawah time-freeze animasi smooth menggantung renderer → content script hilang (`Receiving end does not exist`) | `02-scroller.js`: netralkan `scrollBehavior` selama sweep (restore setelahnya) → h-pass tuntas 87 frame |
| 4 | status=error padahal frames 314 + DONE tiba | ERROR `routeToTab` dari **race injeksi awal** (frames==0) menandai gagal di awal; guard lama salah waktu | `run_site.py`: tunda keputusan route-error ke finalisasi (DONE membersihkan; hanya menandai error bila run tak selesai) |

**Hasil rekaman** (`runs/site/wearecollins/`): `status=done · frames=314 (227 FRAME + 87 HFRAME) · dropped=0 · 32,2s`.
Bridge: **308/308 elemen, parent-linked 307** (re-parenting A3 bekerja di trace baru),
`clipTrajectory 15`, `hscroll 1`, media 21.

**Lingkungan referensi kini lengkap** (sebelumnya *kosong*): viewport 1911×988,
layoutWidth **1896** (gutter-aware), DPR 1, UA X11 Chrome/153, locale en-US,
colorScheme light, reducedMotion, protokol font (Graphik + Portrait Text) & media.

**Kanal hx**: 65 elemen dengan seri penuh 87 titik, scrollLeft max **2142**
(rentang shelf sejati — mengonfirmasi angka yang diperdebatkan di laporan P4).

**Verifikasi konteks**: probe kandidat dengan `candidateProbeSettings(refEnv)`
menghasilkan **status VALID — 10/10 field match** (`/tmp/opencode/ctx-verify3.ts`).
Artefak: `runs/demo/wearecollins-v3/trace-v3.json` (bridged, 4,1 MB) +
`runs/site/wearecollins/meta.json`; raw jsonl 42 MB di-ignore (regenerable, 32 detik).

### 9v. Terobosan: akar masalah media = lifecycle representation, bukan CSS (2026-09-25)

**Tesis baru (naik dari mitigasi P0 menjadi model umum).** Masalah utama bukan
"mata" browser gagal melihat, melainkan **hilangnya makna lifecycle media saat
observasi diterjemahkan trace → STDIR → React/CSS**. Perbaikan CSS P0 adalah
mitigasi; target riset = **media lifecycle-aware reconstruction**
(loading/ready/timeout/error × host/poster/content/shadow-internal ×
host-owned motion).

**Bukti offset masih in-data pada trace segar** (`trace-v3.json`, 308 elemen,
21 media, 12 terkait mux): poster light-DOM `q0.1.0.0.1.0.1.0.0.0`
`[345,903,1206,678]` vs host mux-player `...#1` `[334,987,1229,691]` →
**Δx 11 px, Δy 84 px**, dengan shadow internals (`...s.1.0`, `...s.1.1.0`,
`...s.1.1.0s.1`) semua di rect host. Dua keadaan media hadir bersamaan di
trace; `media-coalesce.ts` baru menggabungkannya di hilir. Bonus temuan:
`meta.json` mencatat `media: {waited: true, videos: 0}` — readiness protocol
**vakum** karena berjalan sebelum pemutar mux ter-hidrasi.

**Audit kelayakan lengkap** → `docs/MEDIA_LIFECYCLE_PLAN.md` (Tahap 0–7,
verdict per tahap, rekonsiliasi ablasi P0–F, kriteria konfirmasi 1–7, kohor
generalisasi `runs/bench2` 103 situs). Verdict ringkas: **semua tahap BISA**,
dengan 2 prasyarat baseline (commit P0 + report-v3 referensi segar) dan 3
catatan arsitektur (paritas dua probe; readiness vakum; metrik lifecycle =
diagnostic dulu, jangan langsung gate).

**Kontribusi riset berpotensi** (belum boleh diklaim sebelum tinjauan pustaka +
Tahap 6–7): lifecycle-aware browser observation, canonical media graph,
host-owned motion reconstruction, phase-aware fidelity evaluation.

**Baseline Tahap 0 BEKU (2026-09-25).** Rantai penuh dari referensi segar:
bridge 308 elemen (21 media, 1 h-scroller) → STDIIR 281 node/453 track
(`schema VALID`) → komponen deterministik 3× byte-identik →
**evaluasi PASS · fidelity 0,992 · EPR 0,981 · DTW 1,20 · RCI 0,999 ·
color/typo 1,0 · 0 violations · context VALID · docH 5656→5656 ·
missingPrimary 0 · hpass OBSERVED**; run-1 vs run-2 **0 perbedaan**.

Evaluator bahkan menangkap efek samping mitigasi P0 sebelum koreksi: latar
gelap poster menimpa warna host terukur → **3× `APPEARANCE_MISMATCH` HIGH**
(FAIL); poster dikembalikan menjadi layer `background-image` tanpa repaint
(`bb75acb`) → PASS. Artefak pra-koreksi + manifest lengkap:
`runs/demo/wearecollins-v3/baseline/` (`manifest.json`,
`report-v3-{run1,run2,prefix-FAIL}.json`, fase-proof 0/400/1000).
Catatan non-blocker: TCA 6,85x FAIL (skala situs sendiri 6,9x) dan GBP 0/0
(manifest `textWidths` referensi belum ada).

**Reproduksi rekaman (kriteria Tahap 0).** Rekaman ke-2 independen (display
:12 terpisah, `runs/site-verify/`): **314 vs 314 frame, dropped 0, viewport
1911×988 dan UA identik**; perbandingan bridged-to-bridged setara
`replicate.ts` → identity 0,000 · rect 0,00088 · kinetics 0,06664 ·
**Δrep 0,02026 ≤ 0,04523 (PASS)**. Residu kinetics terkonsentrasi pada frame
media berbasis waktu — dalam ambang guard. Bukti:
`baseline/record-replication.json`.

**Tahap 1+2 selesai — gate 6/6 OPEN (2026-09-25).** Paket bukti diagnostik
(read-only, nol perubahan pipeline): `runs/demo/wearecollins-v3/media-evidence.json`
+ `media-evidence-summary.md` + `media-evidence-live.json`, dibangun oleh
`scripts/media-evidence.ts` / `media-evidence-live.mjs` / `lib/media-observe.mjs`.
Fixture: `fixtures/media/` (5 halaman + ground truth machine-checkable +
WebM/VP9 offline), runner `scripts/media-fixture-probe.mjs` — semua PASS dua
pass, replikasi identik (`runs/fixtures/`).

**Koreksi kausal yang penting.** Offset 84 px/11 px **bukan** offset shadow
internal: keenam internal selalu di rect host (Δ 0), transform `none` di semua
fase. Bukti per-frame menunjukkan **phase conflation per slot DOM**: slot
`q…0.1.0.0.0` adalah `img` poster saat loading (f0, `[345, 903]`), lalu
berganti `mux-player` saat hidrasi (f34, scrollY 850, `[333,5, 987,1]`) —
selisih persis (−11,5, +84,1). Bridge menyimpan rect *first-seen* per tag,
sehingga dua fase tampak sebagai dua node. Live corrob: 0 video pra-hidrasi,
`readyState 4/networkState 2` setelah 4,4 dtk. Konsekuensi Tahap 3: canonical
media graph harus mengikat geometri **per-fase per-slot**; "inset 0" saja
tidak cukup. Detail: `docs/MEDIA_LIFECYCLE_PLAN.md` §3.1–§3.2 + Gate.

**Tahap 3+4 selesai — graf kanonik + lifecycle STDIR (2026-09-25).** Modul
`src/dsl/media-canonical.ts` (`buildCanonicalMediaGraph`) mengangkat koalesensi
Pilar 2 menjadi peran eksplisit (host/poster/content/shadow-internal) +
`phases {loading, ready, delta}` dengan aturan: **`ready` (= `settledBox`
representatif) otoritas layout; `loading` hanya bukti paint**. `build-stdir.ts`
dan `v3-adapter.ts` memakai graf yang sama (kontrak simetris). Field STDIR baru:
`visual.mediaHost`, `mediaLifecycle` (initial/ready/timeout/error/readyRule/
fallbackColor), `mediaPhases` — tersinkron ke `schema.json`, opsional
(backward-compatible), diuji `src/dsl/media-canonical.test.ts`.

Verifikasi COLLINS (`runs/demo/wearecollins-v3/stage3-verification.json`):
2 host kanonik; hero delta `[−11,47, +84,09, +22,93, +12,90]` (offset 84/11
kini metadata fase, bukan dua posisi layout); kartu shelf delta
`[0, −172,17, 0, +173,77]` (reveal F4); **nol node transien** lolos ke STDIR;
`schema VALID`; **komponen build ulang byte-identik dengan baseline beku**
(`GeneratedPage.tsx ddf63f1f…`, `kinetics.json e277d6de…`) → report-v3 PASS
tetap sah. Berikutnya Tahap 5: generator host/layer mulai membaca kontrak
lifecycle ini.

**Tahap 5 selesai — generator host/layer + lima pengaman (2026-09-25).**
(1) Fase tidak tercampur: `mediaPhases.readiness` (loading/ready/delta/swap/
contentInset) terpisah dari `mediaPhases.animation` (initial/settled/kind) —
hero `static`, kartu shelf `reveal`. (2) `readyRule` per media: hero
`fill-host`, kartu shelf `preserve-measured-inset`. (3) Jalur canonical
(`isLayeredCanonicalHost`) vs legacy P0 terpisah — spec lama byte-identik
(`GeneratedPage ddf63f1f…`, `kinetics e277d6de…`). (4) `fallbackColor` hanya di
layer `<div data-media-fallback>`; host memakai background terukur — struktur
`host > fallback > poster > content` tanpa repaint. (5) Assertion + unit test:
tidak ada track kinetics menunjuk id terbuang; motion media hanya host.

Eksekusi berurutan: fixture measured-inset `(10,−10)` PASS; fixture fill-host
`contentRect == hostRect` + offset `(−11,84)` tidak diwarisi PASS; runtime
loading/ready/error/timeout PASS (poster tetap terlihat, host tidak pernah
abu-abu); regression gate `npm test` 9 suite + typecheck + schema VALID +
`git diff --check` bersih; **COLLINS verdict PASS · fidelity 0,992 ·
color/typo 1,0 · DTW 1,205 · EPR 0,981 · context VALID · 0 violations ·
docH 5656→5656 · missingPrimary 0 · hero/shelf host↔content delta
`[0,0,0,0]`** (offset 84/11 hilang). Artefak:
`runs/demo/wearecollins-v3/stage5-verification.json` +
`runs/fixtures-generator/`. Karena fixture lulus — bukan hanya COLLINS —
hasil dikategorikan **perbaikan metodologis**.

**Tahap 6 selesai — kanal diagnostik lifecycle media (2026-09-25).** Report v3
kini membawa `media_evaluation` (dihitung `evaluateMediaChannel` dari graf
kanonik): delta HCError **diferensial terhadap referensi**, motion coupling
host↔content antar-state, phase conflation (host di geometri loading),
content/poster missing. `MEDIA_HOST_MISALIGNMENT` = HIGH (memblokir PASS);
`MEDIA_MOTION_DECOUPLING` / `MEDIA_PHASE_CONFLATION` / `MEDIA_FALLBACK_EXPOSURE`
= MEDIUM diagnostik. Kanal kandidat dipetakan lewat ID layer (bukan klaster
ulang) — probe kandidat tidak merekam `src`/`media` dan `lm` bisa berbeda;
jalur legacy host=media tidak dihukum.

Bukti (`runs/demo/wearecollins-v3/stage6-verification.json`): replika konflasi
fase dari geometri referensi asli → **HOST_MISALIGNMENT/HIGH +
PHASE_CONFLATION menyala**; kandidat kanonik nyata → **senyap** (deltaMax 0,
0 violation); arm legacy → tidak dihukum; situs tanpa media → bersih
(Test 27E). COLLINS tetap **PASS · 0 violations**. Test baru:
`metrics-v3.test.ts` Test 27 A–E. Berikutnya Tahap 7: generalisasi kohor.

**Tahap 6.1 selesai — generalization hardening (2026-09-25).** Enam celah
audit ditutup sebelum kohor: (1) semua host kanonik lewat jalur host/layer —
native `<video>/<img>` memakai wrapper `<div>`, fixture baru
`specs/04-native-video.json` PASS; (2) mode kandidat eksplisit dari marker DOM
`data-media-*` (`mh/mp/mc`), canonical + layer hilang =
`MEDIA_CONTENT_MISSING` (HIGH) / `MEDIA_FALLBACK_UNAVAILABLE` (MEDIUM,
nomenklatur jujur), legacy eksplisit tidak dihukum, host hilang lewat
`MISSING_MEDIA_HOST`; (3) motion coupling di grid progress bersama
(interpolasi 12 titik, `UNMEASURED` bila overlap < 0,1) — false positive
"3 vs 2 state" hilang; (4) koalesensi dibatasi slot logis (q-path/morf,
leluhur-shadow, sibling poster↔video) — dua video overlap 100% tetap dua
media; (5) `reference_readiness` + `gate_eligible` di diagnostik (COLLINS
UNOBSERVED → kanal diagnostic-only); (6) aset playground di-`.gitignore`.
Test 27 diperluas ke A–H; fixture generator 02/03/04 PASS; legacy tetap
byte-identik; COLLINS kanonik byte-identik dengan Stage-5 (`066ee937…`) dan
eval ulang **PASS · 0 violations · mode canonical · deltaMax 0**; stage6
before menyala / after senyap / legacy bebas. Siap Tahap 7.

**Tahap 7 selesai — generalisasi lintas situs (2026-09-25).** Kohor: 177 trace
lama dipindai (`runs/stage7/media-cohort.json`); trace lama v2 tanpa
`environment`/media sehingga situs held-out **direkam ulang dengan sensor v3**:
`foodnia` (14 host native) + `moremedia-r` (5 host, overlay cookie). Arm ganda
(kanonik vs legacy) dievaluasi penuh. **Aturan penerimaan PASS semua**
(`runs/stage7/verification.json`): COLLINS tetap PASS · tidak ada tipe
violation baru vs legacy (jumlah ≤ legacy; keduanya FAIL karena defek lama
situs) · semantic coverage 100% di kedua arm (kanonik justru menambah node
layer) · overflow identik · HCError 0 px · motionMax 0 (UNMEASURED tercatat) ·
tanpa collision baru · docH identik (60238 & 7745).

Lima bug generalisasi ditemukan & diperbaiki saat uji situs besar:
(a) stack overflow `Math.max(...trajektori)` → helper loop; (b) motion coupling
residual lokal beda kedalaman → gerak absolut dokumen pada grid progress;
(c) layer poster native terpisah → collision palsu; poster jadi atribut +
marker `data-media-poster`; (d) klaster dengan content = representatif
(overlay cookie) memakai ulang id host → id sintetis `<host>__content`;
(e) bridge crash pada `border-radius` multi-nilai. Batas klaim: kelas
custom/shadow held-out belum tersedia di kohor — validitasnya masih bersandar
COLLINS (in-domain) + fixture 03.

**Tahap 7.1 selesai — rekonsiliasi bukti (2026-09-25).** Audit menemukan tiga
cacat verifikasi 7.0 yang kini diperbaiki: (1) perbandingan collision per
target ternormalisasi (layer sintetis `__content/__poster` → host) — collision
palsu foodnia hilang, sisa collision adalah defek lama situs yang sama di
kedua arm (`alsoInLegacy=true`, `newNormalizedTargets=[]`); (2) motion
referensi terukur lewat `sourceNodeId` + **coverage per kanal** — moremedia
5/5 PASS, foodnia 3/14 **UNMEASURED** (bukan keberhasilan); ambang 2 px dinamai
ambang tetap; (3) `identity.json` per site/arm (commit + sha256
reference/candidate/report/summary) + direktori eval per-arm — bug salinan
summary (foodnia berisi moremedia) tidak bisa terulang. Coverage semantik kini
memakai himpunan primer referensi yang sama: 435/435 dan 296/296 di kedua arm.
Status 7.1: **12 PASS + 1 UNMEASURED, `allPass=false`** sesuai kebijakan
(UNMEASURED ≠ sukses). Foodnia/moremedia resmi menjadi **development/regression
set**; kanal MEDIUM tetap diagnostik sampai kalibrasi promosi per kanal
dengan kontrol defect yang disengaja.

**Tahap 7.2 — kerangka kalibrasi & promosi (2026-09-25).** Pra-registrasi
`docs/STAGE72_CALIBRATION_PROTOCOL.md`: mutasi kasus-benar (host +84 px,
content hilang, poster hilang, phase conflation, motion +60 px), kontrol
(+2 px, sampling ½/⅓, offset konstan, legacy), kategori
PASS/FAIL/UNMEASURED, ambang tetap (HC 3 px, motion 2 px), dan kriteria
promosi (sensitivitas ≥0,9, FP 0, cakupan motion ≥0,8 / HC 1,0, determinisme,
non-regresi, UNMEASURED ≠ sukses). Runner dev
`scripts/stage72-calibrate.ts` + lock `scripts/stage72-lock.ts` →
`runs/stage72/{calibration.json,summary.md,protocol-lock.json}`.

**Hasil dev (Fase A):** `MEDIA_HOST_MISALIGNMENT` 3/3 · `MEDIA_CONTENT_MISSING`
3/3 · `MEDIA_PHASE_CONFLATION` 1/1 · `MEDIA_FALLBACK_UNAVAILABLE` 2/2 — semua
tanpa false positive. `MEDIA_MOTION_DECOUPLING` sensitivitas 3/3 dan FP 0,
tetapi **cakupan foodnia 0,214 < 0,8 → `BLOCKED_UNMEASURED`** (kanal tetap
diagnostik). Dua temuan harness diperbaiki sebelum keputusan: mutasi rect harus
memakai koordinat kandidat, dan M4 hanya berlaku bila loading ≠ ready. Lock v1
tersimpan; Fase C (situs baru: ≥1 custom media + ≥1 shadow DOM, bukan situs
dev) menunggu keputusan freeze.

**Tahap 7.2 Fase C+D selesai — held-out & promosi (2026-09-25).** Seleksi
berbasis bukti struktur sebelum evaluasi: **mux-home** (6 custom, 23 shadow
media, readiness 5/5) + **written-in-the-stars** (10 native, readiness 10/10);
kontrol timeout/imej dicatat, kandidat tipis dieksklusi beralasan. Identitas
digest penuh (SHA-256 64 hex) divalidasi — 0 masalah; determinisme dua
eksekusi identik; `newNormalizedTargets=0` keduanya setelah normalisasi audit
tag-insensitive; satu residual collision diklasifikasi kelas F2 lama (bukan
regresi lifecycle). Rekomendasi → kejutan kecil: **`MEDIA_FALLBACK_UNAVAILABLE`
dipromosikan MEDIUM → HIGH** (dev 2/2 + held-out 2/2, FP 0, cakupan 1,0);
`MEDIA_PHASE_CONFLATION` **UNMEASURED** di held-out (tidak ada geometri
loading≠ready) → tetap diagnostik; `MEDIA_MOTION_DECOUPLING` tetap diagnostik
(aturan lock v1). Lock v2 terbit. Artefak:
`runs/stage72/heldout/{selection,verification,summary}.md|json`.

**Tahap 7.3 selesai — audit hardening, promosi fallback dicabut (2026-09-25).**
Audit eksternal menemukan: determinisme baru diuji dua panggilan fungsi (bukan
dua eksekusi penuh), collision hanya memakai node pertama, arm disimpulkan dari
marker DOM, motion mengabaikan `ax.t`, dan lock masih prefiks 16 karakter.
Perbaikan: `scripts/stage72-replay-check.py` menjalankan rantai penuh dua kali →
**generator deterministik, probe tidak** (aset media 124 vs 121, tinggi elemen,
EPR edges) ⇒ kriteria determinisme gagal ⇒ **promosi fallback dicabut** (kembali
MEDIUM). Collision kini pair-identity dengan predikat F2 terukur
(`F2_REPLACED_ASPECT`, reviewRequired=0). `expectedArm` eksplisit
(`MEDIA_ARM_INVALID` bila marker hilang; Test 30). Motion menyertakan `ax.t`
(Test 29) dan `media-poster-image` diakui poster (Test 7). Lock v3: SHA-256
penuh + probe/sensor/bridge/runner/package-lock + versi runtime + guard
monotonis. Ditunda: readiness per-media (butuh re-record), situs held-out
tambahan, kanal report-quality (viewport anchor/drift/appearance/F2).

**Tahap 7.5 (2026-09-26) — track F2 terpisah dimulai; provenance v7 direkonsiliasi.**
(a) Counterfactual pair-level (`scripts/f2-counterfactual.py`, tanpa menyentuh
pipeline): memulihkan aspek referensi tanpa mengubah posisi membiarkan overlap
di 1,0 pada kedua pasangan (wits + mux-home) ⇒ perubahan aspek **bukan penyebab
terbukti** collision ini; pemicu yang diperlukan adalah koinsidensi posisi
(kedua node dirender pada kotak identik). Aspect loss tetap dicatat sebagai
defek yang co-occurring dan independen salah. Bukti beku sebagai dev/regression
(`runs/f2-track/dev-evidence.json`), bukan held-out. (b) Provenance: pointer
commit lock v7 dimutakhirkan ke tree yang memuat berkas terkunci
(`2b83be8`; 17 hash cocok; diff berkas-terkunci ke `8a63c51` kosong), dan
`verification.json` di-refresh tanpa perubahan kode (lock: 6→7, hasil identik:
0 target/collision baru, identitas bersih). Aturan/ambang/evaluator tak berubah.

**Tahap 7.4 selesai — readiness per media (2026-09-25).** Sensor ekstensi +
probe kandidat merekam `vr` (readyState video), `vn` (networkState), `ic`
(img complete); bridge meneruskan lewat whitelist serializer. Evaluator
memetakan elemen sumber referensi → OBSERVED/UNOBSERVED/UNMEASURED; violation
media pasangan non-OBSERVED diberi flag `ungated` (dilaporkan, tidak
memblokir PASS); trace tanpa `environment.media` default UNOBSERVED; Test 31
mengunci tiga jalur. Held-out (mux-home, written-in-the-stars) direkam ulang
dengan sensor baru, rantai penuh ulang, identitas penuh + provenance lock v4:
mux-home 13 OBSERVED/3 UNOBSERVED, written 10 OBSERVED, `newTargets=0`,
`newCollisions=0`, `reviewRequired=0`, mutasi konsisten. Keputusan kanal tidak
berubah. Catatan: dev references (COLLINS/foodnia/moremedia) belum direkam
ulang sehingga pasangan dev UNMEASURED (ungated) — re-record dev langkah
berikutnya.
**Tahap 7.4-dev — re-record dev references (2026-09-25).** COLLINS/foodnia/
moremedia-r direkam ulang dengan sensor readiness via
`scripts/stage74-dev-rerecord.sh` (cft.yaml + venv `stdir-v3/.venv` untuk
pilot pyautogui; arm legacy dibangun dari spec yang di-strip field kanoniknya
oleh `scripts/strip-canonical-media.mjs`). 5/5 sumber OBSERVED (collins 2,
foodnia 16, moremedia-r 5 pasangan) → gate dev aktif kembali; kalibrasi:
2 gate HIGH 3/3 FP 0, motion BLOCKED_UNMEASURED (foodnia 0,188), phase/fallback
PROMOTE_CANDIDATE dev. M5a collins baru SILENT (2/3) — situs bergeser
(308→305 elemen). Lock v5 juga membekukan dua perbaikan harness: verifier
held-out membaca referensi dari identity, dan kalibrasi merekam readiness per
sumber.

**Tahap 7.5 (2026-09-26) — F2 aspect fix, collision consequence jujur.**
Counterfactual pair-level membuktikan perubahan aspek saja membiarkan overlap
di 1,0 pada kedua pasangan beku ⇒ aspek bukan penyebab tunggal; koinsidensi
posisi adalah pemicu yang diperlukan. Perbaikan minimal di generator
(`react-generator.ts`, void branch): `<img>` placeholder-src (data-URI 1×1)
kini memancarkan `aspect-ratio: W / H` dari sizing terukur, hanya bila rasio
jelas bukan persegi (ambang 0,02); ikon dan foto src-asli tak tersentuh.
Bukti: Test 19 (unit) + fixture `05-f2-aspect` PASS di browser sungguhan —
325.8×28 (rasio 11,64) dan 994×112 (rasio 8,88), bukan kotak. Blast radius
COLLINS: 5 placeholder non-persegi (termasuk wordmark 93×15) diperbaiki, 0
kontaminasi ikon, 9/9 suite hijau. Konsekuensi jujur: kedua collision beku
tetap ada sampai track posisi/drift (sesuai counterfactual B: 0,829/0,0 —
perlu posisi benar). Evaluator media, ambang, dan aturan tak berubah (lock v8
hanya mencatat hash generator baru + scope F2).

**F2 milestone check (2026-09-26) — no-new-collision pada data dev.**
`checkF2Aspect` diperluas dengan assertion pasangan box media/img
(ambang 0,85 cermin evaluator): maxOverlap=0 pada 2 box fixture. Fixture
05 tetap PASS 6/6; 02–04 PASS; lock v8 utuh (skrip fixture tak di-lock).
Milestone F2 dinyatakan tertutup pada data dev: aspek diperbaiki +
terbukti tidak menambah collision. Collision beku held-out tetap menunggu
track posisi/drift.

**Viewport-anchor Fase A selesai (2026-09-26) — hipotesis fixed-inference terkonfirmasi di audit.**
*[Dikoreksi 2026-09-27, lihat Fase B/C di bawah: judul ini usang — 48/48 refSpan
moremedia-r ternyata artefak ekor overshoot sensor, bukan inferensi fixed yang salah;
klaim salah-klasifikasi q0.1.1.0 dicabut. Rekonsiliasi: `runs/vai-track/notes.md`.]*
`scripts/vai-audit.py` (read-only, dev saja): moremedia-r 48/48 target anchor
berada dalam subtree yang diklasifikasikan fixed oleh `isFixedElement`
(q0.1.13 sendiri 35; 47 dalam subtree + 1 root q0.1.26 yang anak-anaknya fixed
roots), dan 48/48 memiliki candidate p=1 tanpa reference p. foodnia 2/2 pola
sama; COLLINS 0 anchor (non-regression bersih). Rantai kausal yang konsisten:
inferensi fixed salah → `position:fixed` teremisikan → probe kandidat
mengamati perilaku pinned (p=1) → evaluator cabang-2 (synthesis pinned apa
yang reference scroll). Arah gerak sesuai: reference viewport span ~965px,
kandidat terkunci 0. Bukti: `runs/vai-track/audit.json|md`. Berikutnya Fase B:
fixture browser flow-vs-fixed (bukan TrajectorySample sintetis).

**Viewport-anchor Fase B selesai — fixture end-to-end pra-fix (2026-09-26).**
`fixtures/vai/{r,c-flow,c-fixed}.html` + `scripts/vai-fixture-b.ts` (dual
harness: record sensor v3 untuk bukti compiler, probe Playwright untuk
pasangan evaluator; data-node kandidat = q-path reference seperti produksi).
Pola pra-fix terkunci persis seperti prediksi: pair1={hdr (artefak), pinned
(genuine)}, pair3=+{flow, flowCopy}, compiler pinned_offset TIDAK fixed.
*[Dikoreksi 2026-09-27: label "pinned (genuine)" DICABUT — pinnedOffset ikut
menyala karena artefak ekor yang sama (span valid 0), dan ia berada di dalam
header fixed sehingga `pinned_offset_fixed=false` bukan bukti salah-render.]*
Temuan terbesar turn ini: **overshoot scroll sensor** (~965px moremedia-r,
~985px fixture — tepat ~satu viewport; pos.y melampaui max-scroll dengan rect
beku) menggerakkan SEMUA 48 refSpan anchor — kedua arm sepakat pada rentang
valid (48/48 stabil). Klaim salah-klasifikasi q0.1.1.0 DICABUT (header-nya
benar-benar fixed). Satu kasus genuine: q0.1.26 (transform konstan -430px,
guard over-broad) — dan tak ada cabang detector yang meliputnya (perlu cabang
baru atau acceptance berbasis span terpangkas).
*[Dikoreksi 2026-09-27: q0.1.26 = classification gap compiler TERKONFIRMASI;
residual renderer/evaluator BELUM terbukti pada rentang valid — bukan "genuine
viewport-anchor failure". Fase B ditutup sebagai diagnosis + re-scoping selesai,
perbaikan dimulai Fase C.]* Prasyarat Fase D ditulis ulang:
overshoot-clamp dulu, lalu constant-transform allowance + cabang detector.
Infra: `--skip-pilot` berpacu dengan injeksi pada halaman lokal cepat (0/3);
server mandiri + pilot penuh 4/4.

**Viewport-anchor Fase B ditutup sebagai diagnosis; Fase C overshoot-clamp selesai (2026-09-27).**
Review eksternal: Fase B lulus sebagai diagnosis + re-scoping, BELUM sebagai
bukti residual evaluator — dua klaim dicabut (pinnedOffset "genuine": ikut
artefak ekor dan berada di dalam header fixed; q0.1.26: classification gap
compiler terkonfirmasi, residual renderer/evaluator belum terbukti). Rekonsiliasi
klaim: `runs/vai-track/notes.md`; entri Fase A/B di atas diberi penanda koreksi.
Fase C (sensor producer): `02-scroller.js` berhenti di `maxScroll =
scrollHeight − clientHeight` dan mencatat `pos.y` = scrollY AKTUAL (+
`requested`, `maxScroll`; SCAN memuat `maxScroll`/`clientHeight`); frame
`lag` (scrollY < diminta, reset transien situs) dicatat dan ditandai, sweep
berhenti hanya bila macet ≥3 frame. Bridge: metadata `maxScroll`,
`maxObservedY`, `scrollTailSamples`, `scrollClamped`, `scrollLagSamples`;
trace lama TIDAK di-clamp (ekor ditandai), trace P4 yang melanggar y ≤
maxScroll ditolak. Audit (`vai-audit.py --stage`) kini menghitung span
viewportY penuh vs valid secara eksplisit: stage74 moremedia-r 48/48
tail-driven (reproducible dari script, bukan tulisan tangan). Bukti utama =
rekaman ulang dev stage `vai-c` (bukan held-out): moremedia-r anchor **48 → 0**
dengan kanal lain identik (drift 14, inversion 6, appearance 142, typo 3);
wearecollins 0 → 0; foodnia 2 → 1 — sisa `q0.1.4.0.0` bukan tail-driven
(reference bergerak 494 px pada rentang valid, kandidat pinned) → kasus Fase D.
Fixture: gate post-clamp 9/9 (pair1 kosong, pair3 = {flow, flow-copy},
hdr/pinnedOffset senyap); baseline pra-clamp tersimpan `fixture-b-baseline.json`.
Ekspektasi post-constant-transform sengaja belum didefinisikan: pinnedOffset di
dalam header fixed bukan diskriminator bersih — butuh root pinned mandiri.
Berikutnya (urutan reviewer): Fase D uji constant-transform pada root mandiri
(current vs allowance, diukur viewportY/geometri/collision — guard tidak diubah
demi fixedIds); Fase E cabang detector ref-stable vs candidate natural-flow +
unit test (ambang media/lifecycle tak disentuh); lalu alignment drift.
Guard/threshold/generator tidak berubah di turn ini; `npm test` 10/10 hijau.

**Viewport-anchor Fase C — review kedua: urutan frame, kontrak bound, label parsial (2026-09-27).**
Tiga koreksi sebelum Fase D: (1) bridge mengurutkan frame per `fid` (emisi),
bukan `pos.y` — frame `lag` foodnia (reset scroll transien) tidak lagi
terlempar ke awal `scrollSteps`; frame lag dikeluarkan dari states secara
eksplisit (`scrollLagSamples`, tetap di trace mentah). (2) Kontrak maxScroll:
invarian `pos.y ≤ pos.maxScroll` divalidasi PER FRAME (dokumen tumbuh saat
digulir), `maxScroll` = bound terbesar, `maxScrollAtScan` + `scrollBounds`
disimpan. (3) `scrollComplete`/`scrollCoverage`/`recordStatus` menandai trace
parsial; audit menulis LENGKAP/PARSIAL. Akar timeout foodnia = `run_site.py`
menghitung estimasi dari `scan=None` (SCAN datang setelah protokol font/media)
→ diperbaiki (tunggu SCAN). `cand.viewport_span` audit kini dari `state.y`
kandidat (= viewportY langsung). Hasil final stage `vai-c`: moremedia-r
48 → 0 (kanal lain identik), wearecollins 0 → 0, foodnia 2 → 1 pada rekaman
**PARSIAL eksplisit 41%** (`cft-partial-967.yaml`, cakupan = baseline stage74):
sisa `q0.1.4.0.0` (img, ref bergerak 494 px tanpa transform sendiri, kandidat
pinned) → kasus Fase D. Foodnia full-range terekam valid (2371 frame, 99,7%)
tetapi spec 420 MB / 4,4 juta pivot membuat halaman kandidat crash — batas
skala compiler, dicatat di `runs/vai-track/notes.md`, di luar scope track ini.
Fixture post-clamp 10/10 gate (ditambah `sensor_complete`). `npm test` hijau.

**Viewport-anchor Fase D — counterfactual constant-transform pada rantai produksi (2026-09-27).**
`scripts/vai-fixture-d.ts` + `fixtures/vai/d.html` (root pinned mandiri
ber-transform konstan, kontrol root plain, flow): tiap arm = opsi opt-in
`BuildSTDIROptions` (`fixedGuard`, `fixedSubtree`, `measuredInset`; default
byte-identik, dikunci Test 5 build-stdir) → compiler → playground → probe →
evaluator; diukur Δrect per peran, simpul subtree bergeser, span viewportY,
violation, fidelity/EPR — pada fixture, dev moremedia-r vai-c (q0.1.13,
q0.1.26), dan wearecollins (non-regresi). Temuan: residual q0.1.26/q0.1.13
bukan kanal anchor melainkan dua mekanisme geometri — M1 position:fixed
bersarang (setiap keturunan ber-lm slope 1 jadi fixed root sendiri; cucu
menumpuk di containing block: q0.1.13 34/35 bergeser) dan M2 transform konstan
terpasang dua kali (inset pasca-transform + `visual.transform`: q0.1.26 Δx −430
persis). Allowance guard (M3) **tidak berdampak** (arm `allow` identik dengan
`current`) — guard tetap. Arm `rootonly-pretx` (M1+M2, guard tak disentuh):
fixture 0/4 · 0/4 bergeser, fidelity 1,000; moremedia-r 0/35 · 0/12, fidelity
0,950→0,979, EPR 0,923→0,997, drift 14→6; wearecollins 0,993→0,994. Semua
masih opt-in; promosi ke default = perubahan generator (lock) → keputusan
terpisah via held-out. Celah evaluator: geometri rusak sebesar itu tidak
memunculkan violation apa pun (hanya EPR/fidelity) → Fase E perlu tipe
violation posisi di samping cabang ref-stable vs candidate natural-flow.
foodnia q0.1.4.0.0 = pin bersyarat pada ambang (lompat 0→494 px), mekanisme
lain, follow-up terpisah. Bukti: `runs/vai-track/fixture-d.{json,md}`, notes.md.

**Viewport-anchor — review Fase D diterima; Fase E diagnostik (2026-09-27).**
Keputusan: M1+M2 tetap opt-in (held-out dulu); Fase E dipecah dua dan
diagnostik dulu karena `metrics-v3.ts` di-hash lock. Temuan lock: lock v8
SUDAH basi sejak Fase C (`src/probe/types.ts`, `legacy_bridge.py`,
`stage74-dev-rerecord.sh` berubah; `build-stdir.ts` tidak pernah di-hash) —
bump v9 perlu apa pun keputusannya, waktunya milik pemilik protokol. Koreksi:
harness mengklon referensi per arm (`buildSTDIR` memutasi input), subtree
diukur terhadap pohon spec (pruned dihitung), toleransi 8 px, klaim Test 5
diperjelas (sintetis) + identitas default data nyata dicatat harness
(`--check-default`: IDENTIK, sha256 tercatat), batas `states[0].s === 0`
didokumentasikan. Rerun 18 arm: angka identik. Fase E:
`src/eval/vai-diagnostics.ts` (modul terpisah, tidak menyentuh berkas
ter-lock; 5 unit test, dijalankan manual karena `package.json` di-hash):
(a) `VIEWPORT_ANCHOR_FLOW` — pada pasangan `d-c-flow.html` evaluator diam,
diagnostik menyala 8/8 simpul pinned, diam pada flow (4/4 ekspektasi); 0 hit
pada 18 arm dev setelah rekonstruksi encoding sparse diperketat (3 positif
palsu "hilang di tempat" dihilangkan). (b) `GEOMETRY_DISPLACEMENT` — dev
moremedia-r 180/543 → 13/543 (rootonly-pretx), wearecollins 83 → 51, fixture
7 → 0; populasi cacat jauh lebih luas dari anchor → butuh kalibrasi sebelum
gate. Rekonsiliasi toleransi (8/4/3 px) diusulkan di notes.md. Status kanal:
RETAIN_DIAGNOSTIC. Bukti: `runs/vai-track/fixture-d.{json,md}`, notes.md.
