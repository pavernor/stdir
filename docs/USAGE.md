# Cara Pakai — jalur resmi & jaminan anti-error

Dokumen ini adalah resep resmi penggunaan toolchain ST-Research. Semua kelas
error lapangan yang pernah ditemukan (Fase 4.7–4.9) sudah dikunci dengan test
atau self-check; **jalur di bawah adalah satu-satunya jalur yang dijamin**.

## 1. Resep demo satu situs

```bash
# 1) Probe URL → trace terukur (aset/font tertangkap, time-arm, graf interaksi)
npx tsx src/probe/run.ts --url https://contoh.com/ --out runs/demo/contoh --channel chrome \
  --time-window 1500 --time-runs 3 \
  --interaction-discover \
  --dense-step 25 --max-elements 200 --max-keyframes 80 --max-text-length 0

# 2) Trace → spec ST-DIR (validasi schema otomatis)
npx tsx src/dsl/run.ts --trace runs/demo/contoh/trace.json --out runs/demo/contoh/stdir.json

# 3) Spec → komponen React (+ font scaffold + artifact.json ber-hash)
npx tsx src/compiler/run.ts --spec runs/demo/contoh/stdir.json --out src/generated/contoh-det

# 4) Build + serve + verifikasi KONTRAK (playground HARUS baru; port harus bebas)
npx tsx scripts/demo-run.ts --spec-dir runs/demo/contoh --slug contoh --suffix -det \
  --playground playground-contoh --port 4190 --offline --channel chrome
```

Alternatif presisi: ganti `--interaction-discover` dengan
`--interaction-plan fixtures/contoh-interactions.json` (lihat §3). Plan eksplisit
menang bila keduanya diberikan (mencegah graf ganda di scope yang sama).

Anggaran simpul (`--max-elements`, default 200) adalah plafon, bukan target.
Untuk halaman padat ber-scroller, naikkan sampai **tidak ada pemotongan**:
`runs/demo/ref-two26` (two26.studio) memakai `--max-elements 600` karena 200
memotong simpul struktural (`main`) dan memindahkan seluruh kerangka dokumen.

Catatan:

- `--time-runs N` mereplikasi jendela load dan memilih ramp terbaik per target
  (best-of-N) — meredam variasi entrance antar-load; jendela tetap tidak pernah
  digabung. Setelah ≥2 run load, replikasi berhenti lebih awal bila signature
  ramp settled antar-run dalam epsilon (`metadata.timeSampling.earlyExit`).

- Dense scan default **coarse→fine adaptif**: sweep kasar (4× `--dense-step`),
  lalu refine hanya di segmen yang fingerprint state-nya berubah. Segmen tenang
  tidak diisi ulang. Audit: `metadata.denseAdaptive`. Legacy even spacing:
  `--no-dense-adaptive`. Progress pin tidak masuk fingerprint: sampel kasar
  sudah membawa `actualY`; mengisi ulang setiap pin akan membatalkan skip.

- Fase tempel terverifikasi ≥80px ditulis `element.pin` `[y0,y1,s0,s1]` dan
  `state.pp` (0–1 di dalam fase). Ini bukan klaim baru: `p` / `pv` / `pvc`
  tidak berubah. Builder hanya memakai rentang itu untuk memperpanjang pin
  GSAP yang memang sudah akan diemit, dan hanya bila semua pivot sudah
  berada di dalamnya.

- `--deep-webgl` (opsional, default mati) membuka halaman kedua untuk kanal
  tangkapan WebGL dalam: GLSL penuh tiap shader, inventaris tekstur/FBO, log
  pass per frame, dan dump piksel akhir-frame → `webgl-deep.json`,
  `WEBGL-DEEP.md`, `assets/webgl/`. Halaman utama tidak disentuh; dengan flag
  mati tidak ada satu berkas pun yang berubah. Biaya: satu page load tambahan
  per target. Ringkasan masuk `trace.json` level atas (`webglDeep`, bukan
  `metadata` — tidak masuk prompt LLM). Lihat `docs/STAGE129_DEEP_WEBGL.md`.

- `--offline` memblokir semua request eksternal; kontrak gagal bila halaman
  ternyata butuh jaringan.
- `demo-run` menolak playground yang sudah ada, memeriksa port, dan
  memverifikasi SHA-256 `artifact.json` sebelum build — artifact basi ditolak.
- `--channel chrome` wajib senada dengan probe: subset font dengan
  family/weight sama bisa berbeda lebar antar binary browser; verifikasi di
  binary lain mengukur halaman melawan font yang berbeda dari referensinya.
- Bukti: `<spec-dir>/proof/contract.json`, `verify.json`, `artifact.json`,
  `scroll_*.png`. Exit code ≠0 bila ada kontrak `FAIL`.

## 2. Mode discovery otomatis (tanpa plan)

`--interaction-discover` menjalankan dua lintasan (lihat `src/probe/discovery.ts`):

1. **Pre-pass (DOM mentah)** — memindai kandidat kontrol (`cursor:pointer`,
   bukan nav/header/footer/form/tautan nyata), mengklik tiap anggota cluster,
   dan mem-diff channel `opacity/transform/visibility/display/color/backgroundColor`
   + atribut `aria-*/data-*` pada scope seksi terdekat. Tinggi terpakai
   (`height`, ambang 8px) ikut: akordeon yang terbuka hanya karena kotak
   membesar terekam sebagai state, bukan hanya teksnya. Satu tombol saja
   bukan cluster (butuh ≥2 kontrol); plan eksplisit tetap bisa menargetnya.
   - Baseline diambil SETELAH scroll selesai (animasi entrance bukan diff).
   - Turunan yang hanya mewarisi warna/visibility di-dedup (ancestor yang dicat).
   - Interest per-cluster; cluster yang diff-nya terlalu luas di-skip dengan alasan.
2. **Record pass (terinstrumentasi)** — memastikan interest lolos prune, lalu
   menjelajah graf state dari initial: navigasi via reload + klik path yang
   sudah terekam, pembacaan state **stabil** (dua bacaan identik), filter target
   noisy (marquee/scrub kontinu tidak masuk state-machine), retry sekali untuk
   mismatch transien, dan penjagaan tanpa navigasi/scroll.

Hasilnya ditulis sebagai `runs/<slug>/discovery.json` (cluster, interest, alasan
skip). Kontrak keselamatan: tidak mengeklik form/tautan nyata; budget probe
terbatas; kegagalan bersuara (alasan per cluster, bukan graf kosong tanpa sebab).

## 3. Menulis interaction plan (mode presisi)

```json
[{
  "id": "nama-graf", "scope": "css-selector-tunggal", "initial": "s0", "settleMs": 1000,
  "targets": {
    "ctrl1": { "selector": ".tombol", "index": 1, "subtree": true },
    "slide0": { "selector": ".js-slide", "index": 0,
                "styles": ["opacity", "visibility", "display"],
                "attributes": ["data-active"], "subtree": true }
  },
  "steps": [ { "control": "ctrl1", "from": "s0", "to": "s1" } ]
}]
```

- `selector` + `index` untuk kelas utilitas berulang.
- `styles` hanya dari daftar putih; **`position` sengaja tidak boleh**
  (static/absolute swap referensi bergantung wrapper ter-prune → replay-nya
  memindahkan elemen). Bukti posisi tetap di kanal scroll-state (`ps`).
- `steps` rantai kontinu dari `initial`; edge `(from, control)` ganda ditolak.
- Untuk tab bebas-klik, tulis walk Euler seluruh edge
  (`fixtures/mistral-interactions.json`, 12 edge).

## 4. Jaminan: kelas error yang tidak bisa terulang

| Kelas error (kejadian nyata) | Jaring pengaman | Lokasi |
|---|---|---|
| Kontrol desktop tak terdeteksi (custom element; tombol mobile hidden) | Discovery kandidat `cursor:pointer` + plan eksplisit; klik mouse nyata | `discovery.ts`, `interactions.ts` |
| Diff discovery "terlalu luas" (120 = warna warisan) | Dedup warisan color/visibility + interest per-cluster + filter noisy | `discovery.ts` |
| State mismatch pasca-reload (entrance/scrollspy) | Baseline pasca-scroll, pembacaan stabil, filter target noisy, retry sekali | `discovery.ts` |
| Graf linear → klik tab dari state awal mati | Walk Euler 12 edge; verifikasi tiap edge di demo | `fixtures/*`, `demo-contract.ts` |
| Replay `position:static` melempar slide ke x=0 | `position` di luar daftar putih; validator + test | `behavior-types.ts`, `behavior-pipeline.test.ts` |
| Klik carousel ≠ state berubah / tidak reproducible | Recorder gagal-bersuara (no-change/navigasi/scroll drift/non-reproducible) | `interactions.ts` |
| Entrance selesai sebelum sampler dipasang | Init-script pra-navigasi + jendela per-stimulus | `early-time.ts` |
| Variasi entrance antar-load | `--time-runs N` + merger best-of-N (tanpa join lintas jendela) | `observed-time.ts` |
| Marquee tak-settle difabrikasi jadi entrance | Hanya ramp ber-ekor stabil yang di-emit | `observed-time.ts` |
| `kinetics.json` tak tersalin → build gagal | demo-run menyalin komponen + kinetics + aset + hls | `scripts/demo-run.ts` |
| Artifact basi membuat perbaikan tampak tak bekerja | SHA-256 spec/komponen/kinetics diverifikasi sebelum build | `compiler/run.ts`, `demo-run` |
| `/_astro/…` → 404 SPA-fallback text/html | Resolusi absolut + aset tertangkap; `coverage.json`; kontrak `--offline` | `build-stdir.ts`, `assets.ts` |
| Aset hilang karena race/navigasi/hotlink | Rantai fallback: request(+referer) → request polos → fetch konteks halaman (blob/anti-bot) | `assets.ts` |
| Wrapper kolaps 0×0 menyembunyikan nav fixed | Traversal menembus wrapper kolaps + reservasi + target discovery/plan dijamin | `dom-pruner.ts` |
| Panel non-aktif (`visibility:hidden`) hilang dari trace | Target yang dipilih menembus `visibility:hidden` (display:none tetap keluar) | `dom-pruner.ts` |
| Link rekonstruksi placeholder (`#`) | `href` terukur dari trace → `<a href>` nyata di halaman generated | `dom-pruner.ts`, `build-stdir.ts`, `react-generator.ts` |
| Klik terhalang `pin-spacer` (artefak pin GSAP) menutupi kontrol | Verifikasi menetralkan HANYA `pointer-events` spacer kosong (dicatat di detail kontrak); baseline scroll diukur ulang sebelum klik sukses | `demo-contract.ts` |
| Graf non-rantai (urutan probe discovery) gagal diverifikasi linier | Verifikator menjelajah graf: telusuri edge `from == state` saat ini; buntu → navigasi via edge terekam (BFS) | `demo-contract.ts` |
| Nav fixed `bottom-[…]` salah di viewport lain; stretch 6330px | Pin tepi-atas = `top-[0px]` + `h-[…]` + `overflow-hidden` | `guardrails.test.ts` |
| Mid-tween "tertangkap basah" jadi scrub palsu | Guard aliasing opacity | `guardrails.test.ts` |
| Probe menulis `wrapper.scrollTop` pada smooth-scroll proxy (ScrollSmoother): piksel bergeser, logika scroll situs tidak jalan → frame kosong yang tak pernah dilihat pengguna | Pemilik scroll ditetapkan dari **wheel tepercaya** (`calibrateScrollDriver`); aturan statis seri → window; tanpa heuristik id/kelas; bukti di `metadata.scrollDriver` | `scroll-sampler.ts`, `scroll-scroller.test.ts` |
| Intro mengunci scroll (snap ke 0) saat probe mulai mengambil sampel | Kalibrasi menunggu sampai offset **bertahan** (dua bacaan); terkunci sampai tenggat → `static-fallback` + alasan | `scroll-sampler.ts` |
| "Settle" = offset tercapai, padahal konten smooth-scroll masih bergerak | Konvergensi state terukur per sampel; sisa gerak & sampel tak-konvergen dicatat di `metadata.scrollSettle` | `scroll-sampler.ts` |
| Screenshot referensi mewarisi lag kanvas dari sweep probe sendiri (WebGL pulih 16–25 dtk) | Frame referensi dari load bersih per stop, stabil terhadap lantai ambient terukur (`metadata.referenceFrames`) | `captureSettledFrames` |
| Halaman galat (HTTP 402/5xx) atau dokumen lain terekam sebagai referensi | Navigasi ber-status ≥400 ditolak; arm frame mencocokkan judul + rentang scroll | `describeHttpFailure`, `describeDocumentMismatch` |
| Gerbang visual lolos untuk halaman kosong (ambang absolut 0.55; frame kosong vs galeri = 0.71–0.96) | Gerbang relatif terhadap **frame null terukur** (referensi stop lain + lapisan statis median): lift ≥ 0.25; referensi yang tak terbedakan dari null → `VACUOUS` = unverified | `visual-diff.ts`, `visual-diff.test.ts` |
| "Tidak ada FAIL" dilaporkan sebagai PASS | `contract.json.summary.verdict` ∈ pass / incomplete / fail; baris `[demo] VERDICT …` | `scripts/demo-run.ts` |
| Logo/nav fixed di pita atas di-anchor `bottom-[…]` di dalam induk fixed ber-transform → melayang Δy −820px (APC elem_2/3/4) | Pita atas di-anchor `top-[lockedY]` (benar pada viewport DAN kotak induk); paruh bawah tetap bottom/right | `build-stdir.ts`, `guardrails.test.ts` Guardrail 4 |
| Video streaming (Range `bytes=0-` → HTTP 206) ditolak listener, lalu fallback ikut gagal (`credentials:include` + `ACAO:*` = CORS terlarang; alasan tertimpa) → `<source>` tetap remote → offline FAIL (APC 4 video hero) | 206 full-tail ditulis utuh (content-range divalidasi), `Range: bytes=0-` pada request langsung, in-page retry `credentials:'omit'`, alasan per-upaya diakumulasi | `assets.ts`, `assets.test.ts` |
| Anchor/span inline di-emit `inline-block` → kotak line-height (26px) bukan kotak glyph (20px): Δh +6, Δy −3, Δx −20 (Brittany elem_24/25) | Plain `display:inline` eksplisit untuk teks/anchor inline; `inline-block` hanya media & node ber-transform | `react-generator.ts`, `react-generator.test.ts` 20b |
| Demo diverifikasi di binary browser berbeda dari probe (chrome vs chromium): subset font sama beda metrik (328px vs 312px) → Δx −20 palsu | `demo-run --channel` disamakan dengan probe; fallback ke bundled hanya dengan peringatan | `scripts/demo-run.ts`, `docs/USAGE.md` §1 |
| `innerText` induk (li) ikut tercetak di atas cucu absolut → teks pekerjaan bertumpuk (Brittany) | Copy induk membuang teks seluruh turunan yang dipertahankan, frasa terpanjang dulu, batas kata ("W" tidak memakan "Wij") | `build-stdir.ts`, `guardrails.test.ts` Guardrail 5 |
| Kuota prune membuang alamat footer dan ikon 14×24 di dalam tautan → kolom kosong, tombol jadi kotak warna (APC) | Reservasi copy `footer` + ikon aksi, sebelum sisa skor | `dom-pruner.ts`, `pruner-instrumented.test.ts` Test 3 |
| Situs `body { position: fixed }` + scroller internal: SELURUH dokumen masuk subtree fixed, track wrapper `lm` di-suppress, dan posisi terukur hilang tanpa jejak — kartu two26 bergeser −164px, judul klien turun +320px lalu tertimbun gambar (oklusi palsu 4/6) | Delta `lm` yang KONSTAN antar ≥2 state dibakar ke layout dengan predikat yang sama persis dengan suppression track; satu state ber-`lm` tidak pernah dibakar (itu offset scroll penuh, mis. `main` −12203px) | `build-stdir.ts` `bakedLm`, `build-stdir.test.ts` Test 12 |
| Referensi yang masih bergerak dipakai sebagai bukti → halaman dijatuhkan (atau diloloskan) oleh frame yang salah | Frame referensi dengan `lastStability < threshold` atau sumber `sweep` → stop `vacuous`; skor mentah tetap dilaporkan | `visual-diff.ts`, `visual-diff.test.ts` 2e/2f |
| Scroll container halaman (`overflow: hidden auto` ala Lenis/Webflow) diperlakukan sebagai klip: SELURUH isi bawah lipatan "terpotong" dan hilang dari trace — paragraf about two26 (189 karakter, 80px) tidak pernah jadi simpul walau frame referensi 0.25 menampilkannya | Klip dihitung **per sumbu** dan `auto\|scroll\|overlay` adalah viewport (isi dijangkau lewat scroll), bukan klip; hanya `hidden\|clip` yang membuang. Pre-sweep memakai aturan yang sama agar tidak menandai konten bawah-lipatan sebagai "terlipat" | `dom-pruner.ts` `hardClips`, `webgl-intelligence.ts` `hiddenByCollapse`, `pruner-instrumented.test.ts` Test 5 |
| SplitText ber-`charsClass` kustom (`about-char`) tidak dikenali → 157 anak per-karakter jadi node, builder menyusunnya sebagai grid 30 kolom (teks satu huruf per sel) | Token kelas yang berakhiran `char/word/line` (mis. `about-char`) diperlakukan sebagai pecahan SplitText; induk jadi satu simpul tipografi | `dom-pruner.ts` `SPLIT_TOKEN_RE`, `pruner-instrumented.test.ts` Test 6 |
| Komponen transform statis tanpa track settle: rotateZ 0,49° masuk CSS (ambang 0,01) tapi di bawah ambang track (0,5) → GSAP mengurai-ulang pose 3D, rotasi sisa −5,19° permanen, kartu marquee two26 bergeser dari mask-nya | Komponen rotasi/skew yang ada di pose statis wajib punya track menuju nilai settle terukurnya, sekecil apa pun (bila datanya ada dan bervariasi) | `build-stdir.ts` kanal ax, `build-stdir.test.ts` Test 16 |
| Sampel dense mencatat posisi mid-flight (scrub 0.8, lerp marquee, entrance berjalan) sementara frame referensi memotret keadaan DIAM → kandidat dibandingkan dengan fase referensi yang berbeda (two26 stop 0.5: kartu di [−378, 48] vs referensi [8, 91]) | Lengan geometri SETTLE: di tiap stop, datang lewat waypoint, tunggu offset bertahan + tenam 2,2 dtk, lalu rekam kotak rendered + clip-path tiap elemen ter-jembatan (`metadata.settledGeometry`). Builder: simpul yang pose diamnya stabil dikunci ke pose settle (inset + size, di luar viewport awal — kontrak layout s=0 menang bila bertabrakan), drift antar stop jadi pivot translate, nilai clip settle jadi pivot clipPath | `scroll-sampler.ts` `captureSettledGeometry`, `types.ts`, `build-stdir.ts` `applySettledGeometryTracks`, `build-stdir.test.ts` Test 15/17 |
| Screenshot kandidat diambil mid-flight (350–900 ms) sementara referensi direkam setelah diam → 0,50 terukur 0,51 walau DOM-nya sudah benar | Masa tenam kandidat disamakan dengan lengan referensi (2,5 dtk + ekor time-track) di SEMUA stop berskor | `scripts/demo-run.ts` |
| AABB pasca-transform ditulis sebagai ukuran CSS di dalam induk berotasi → kotak diputar dua kali (elem_24/26 two26: paint.size 125,5×20 dalam induk −7° → AABB 127×35,1 → render 50,3px, delta h +15,34) | Simpul dalam induk berotasi: ukuran CSS = paint.size / kotak layout settle; inset = M⁻¹·(pusat AABB anak − pusat AABB induk) − size/2; ukuran CSS induk = solusi [|a|W+|b|H=aw; |c|W+|d|H=ah], jangkar pusat AABB. Elemen di viewport awal tidak dikunci (kontrak layout s=0 menang) | `build-stdir.ts` pasca-proses rotasi, `build-stdir.test.ts` Test 19 |
| `&nbsp;` hasil serialisasi HTML + prefiks `xlink:` tanpa deklarasi ditolak parser XML `image/svg+xml` → naturalWidth 0 (marquee hero two26 gagal decode) | Entitas HTML bernama dipetakan ke bentuk numerik; `xmlns:xlink` disuntik bila body memakai prefiks xlink | `build-stdir.ts` blok svg, `build-stdir.test.ts` Test 18 |
| `<image href="https://cdn...">` di dalam `<img src="data:image/svg+xml">` tak pernah dimuat (SVG-in-img terisolasi dari semua subresource — 6 mask hover kartu two26) | Simpel svg ber-subresource eksternal dirender INLINE (`visual.svgInline`) dengan href terlokalisi ke aset tertangkap | `build-stdir.ts`, `types.ts` `svgInline`, `react-generator.ts` cabang svgInline |
| Kuota penanda terlipat pre-sweep (24) habis di `<tspan>` svg marquee hero → ilustrasi celah kata + pill ber-border layanan two26 tak pernah masuk trace (stop 0.75) | Elemen svg-namespace dilewati dari penanda DOM; kuota daun 48 + kuota terpisah 24 untuk akar svg terlipat & kontainer ber-paint/border; stamping reveal untuk semua elemen bertanda yang kini ter-render | `webgl-intelligence.ts` `preSweepScrollDom` |
| Situs dengan `<video>` ambient di fold awal tak pernah "diam": stabilitas frame mentah berhenti di lantai ambient (two26: 0.9269 — video figur pejalan) → `reference: frames settled` permanen unverified | Stabilitas diukur MENGECEUALIKAN bbox `<video>` terukur (dimasking pada kedua frame sebelum compare); screenshot tetap utuh. Catatan per frame: "stability excludes N ambient video region(s)" | `scroll-sampler.ts` `captureSettledFrames`, `visual-diff.ts` `maskDataUrlPairOnPage`, `visual-diff-gpu.test.ts` |
| Piksel video ambient ikut dinilai di stop berskor (kandidat tak mungkin cocok frame-per-frame dengan referensi) → lift 0.00/0.75 tertekan padahal konten statis benar | Scorer visual & baseline null sama-sama dimasking bbox video ambient terukur per stop (settledGeometry) — lift menilai rekonstruksi konten statis | `visual-diff.ts` `evaluateVisualDiff(ambientMaskFor)`, `scripts/demo-run.ts` |
| Jendela time-arm (default 1500 ms) habis sebelum entrance pasca-preloader (dua26: driver ready 2,5 dtk, pil hero muncul t≈6,4 dtk) → time-motion unverified + pil opacity 0 di s=0 | `--time-window` dinaikkan (two26: 12000) — entrance terekam sebagai timeTrack dan kandidat me-replay-nya dengan tail `delayMs+durationMs` | `probe/run.ts` flag, `early-time.ts`, `scripts/demo-run.ts` |
| Discovery berjalan dan mengukur nihil, tapi buktinya tak dipersistenkan (`interactionSource` hanya di-set bila ada graf) → kontrak tak bisa membedakan "sudah diukur, nihil" dari "tidak pernah diukur" → unverified permanen | Probe menyimpan `interactionSource='discovery'` + `interactionDiscovery {graphs, edges, skipped}` walau hasil nihil; kontrak membaca bukti itu (atau `discovery.json` di dir fixture) → `not-applicable` dengan detail pengukuran, bukan unverified | `extractor.ts`, `types.ts` `ProbeOutput`, `demo-contract.ts`, `scripts/demo-run.ts` |
| Elemen di dalam panggung `fixed` yang hanya ikut scroll dapat track "hide" sebesar offset penuh → kartu marquee two26 terlempar dua kali dan stop 0.5 kosong | Track hide hanya bila ada gerak **lokal terukur** (`lm` > 4px) terhadap induk yang dipertahankan; nol berarti gerak itu milik dokumen | `build-stdir.ts` `childHideIds`, `build-stdir.test.ts` Test 14 |

## 5. Verifikasi menyeluruh (wajib sebelum klaim apa pun)

```bash
npm test            # unit + regresi + e2e discovery offline (fixture lokal)
npx tsc --noEmit    # typecheck
```

Bila menyentuh pipeline: jalankan ulang **trace → spec → compiler → demo-run**
(hash-check menolak spec lama) dan baca baris `[demo] contract …`.

Cara membaca hasil demo-run (urutan wajib):

1. `[demo] TRACE-CONSISTENT …` dan `[demo] REFERENCE-FAITHFUL …` — **dua klaim
   berbeda**. `TRACE-CONSISTENT` hanya berarti halaman cocok dengan trace yang
   direkam darinya. `REFERENCE-FAITHFUL ESTABLISHED` baru boleh disebut sebagai
   "mirip situs hidup", dan hanya muncul bila seluruh baris `reference: …`
   PASS serta tidak ada pemeriksaan `vacuous`.
2. `[demo] VERDICT …` — hanya `PASS` yang boleh dilaporkan sebagai lulus;
   `INCOMPLETE` berarti ada kontrak `UNVERIFIED` (disebutkan satu per satu).
3. Baris `reference: …` — bila `scroll driver` atau `frames settled` tidak
   PASS, semua kontrak layout/visual hanyalah konsistensi-diri terhadap trace.
4. Baris `visual:<p>` — baca `lift` dan sumber `null`, bukan skor mentahnya.
   `VACUOUS` / `REFERENCE-UNSTABLE` = stop itu tidak membawa bukti (frame
   referensi diambil saat situs masih bergerak); ia keluar dari pass/fail, dan
   skor mentah di detail hanya untuk diagnosis.
5. `reference provisional` — streak 3× belum tercapai tetapi frame terakhir
   identik dan di atas ambang: stop tetap dinilai, klaim fidelitas tetap
   diblokir oleh `reference: frames settled`.

Audit pemilik scroll untuk satu situs (bukti, tidak mengubah apa pun):

```bash
npx tsx scripts/scroll-driver-audit.ts --url https://contoh.com/ --out runs/demo/contoh/scroll-driver-audit
```

## 6. Batas jujur (dan statusnya)

| Batasan | Status | Cara mengatasi / alasan |
|---|---|---|
| Plan interaksi ditulis operator | **Selesai (opt-in)** | `--interaction-discover`: diferensial probing + rekam graf otomatis; plan eksplisit tetap tersedia untuk presisi |
| Variasi entrance antar-load | **Diredam** | `--time-runs N` + best-of-N; tidak bisa nol (pengukuran hidup) |
| Media tak-tertangkap butuh jaringan | **Sangat dikurangi** | Rantai fallback + `coverage.json`; `--offline` sebagai bukti; DRM/streaming tetap mustahil |
| Link placeholder | **Selesai** | `href` terukur dipancarkan; navigasi nyata di halaman hasil |
| Replay = snapshot gaya (bukan JS referensi) | **Sesuai desain** | Menjalankan ulang JS situs bukan tujuan (hukum/etika + ketidakstabilan); daftar putih diperluas seperlunya; `position` dikecualikan |
| Discovery terbatas pada kontrol yang bisa diklik & state snapshot | **Batas metode** | Drag/canvas-editor/text-input/scrollspy tidak dimodelkan sebagai state-machine; cluster yang tidak diskret di-skip bersuara |
| Pemilik scroll (scroll-container) | **Selesai (terukur)** | Kalibrasi wheel + fallback statis bersuara; lihat §4. Pre-sweep, time-arm, dan lompatan kanvas memakai pemilik yang sama. Kontainer tanpa selektor ditolak — tidak jatuh diam ke `window.scrollTo` |
| Konten WebGL (galeri/globe/kanvas) | **Pekerjaan terpisah** | Hanya snapshot kanvas; pipeline DOM tidak mereproduksi adegan WebGL, dan stop yang didominasi kanvas akan FAIL di gerbang visual — itu hasil yang benar, bukan bug gerbang |
| Kontrak layout | **Cakupan terbatas** | Hanya viewport awal (baris `coverage: layout contract`); elemen di bawah lipatan hanya tercakup lewat stop visual |
| Kontrak = konsistensi trace→halaman | **Sesuai desain** | PASS berarti halaman cocok dengan trace; fidelitas terhadap situs bergantung pada baris `reference: …`. Sejak verdict ganda, klaim itu eksplisit: `TRACE-CONSISTENT` vs `REFERENCE-FAITHFUL` |
| Beban ke situs target | **Perlu perhatian** | Satu probe = banyak load penuh (halaman utama, time-arm, arm frame). Untuk iterasi pengembangan gunakan trace/aset yang sudah terekam, jangan memprobe ulang situs pihak ketiga berkali-kali |
| M4 type-scale | **Metrik, bukan blocker** | Peringatan build; memengaruhi evaluator, bukan halaman hasil |
| Form/routing | **Di luar cakupan** | Form sengaja tidak diklik (keselamatan); routing halaman tunggal |

## 7. Bukti sesi terakhir (mistral.ai, 2026-10-08)

- **Graf plan** (`runs/demo/mistral-i`): 4 state / 12 edge; kontrak demo 27/27
  PASS (12 edge + 10 time-track + media + offline + pin + runtime), docHeight
  6378 px, 0 console error.
- **Graf discovery otomatis** (`runs/demo/mistral-auto`, tanpa plan manusia):
  cluster slider ditemukan dari `cursor:pointer`; 4 state / **12 edge** —
  identik dengan graf plan; spec schema VALID; compiler memancarkan
  `applyRecordedBehavior`; **demo-run browser 28/28 PASS** (12 edge, 11
  time-track, media, offline, pin, runtime), docHeight 6378 px, 0 console error.
- Discovery memvalidasi dirinya sendiri: no-op (klik tab aktif) dibuang,
  scrollspy di-skip bersuara (`discovery.json`), 0 navigasi/0 scroll drift.
- Fixture e2e offline (`fixtures/tab-widget.html`): cluster → interest →
  prune-guarantee → graf 3-state/6-edge → validator; masuk `npm test`.
- Aset: 12/12 ref + 56 media manifest tertangkap, 0 unresolved; kontrak
  `--offline` PASS.