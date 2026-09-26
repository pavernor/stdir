# Media Lifecycle-Aware Reconstruction — Rencana Implementasi & Audit Kelayakan

**Tanggal:** 2026-09-25
**Status:** Terobosan dicatat; rencana siap dieksekusi — Tahap 0 belum boleh dilewati
**Pendamping:** `docs/COLLINS_DIAGNOSIS.md`, `docs/COLLINS_REMEDIATION.md`,
`stdir-v3/docs/07-CATATAN-INTEGRASI.md` §9r–§9u

**Tesis.** Masalah utama bukan "mata" browser gagal melihat, melainkan **hilangnya
makna lifecycle media saat observasi diterjemahkan dari trace → STDIR → React/CSS**.
Perbaikan CSS P0 yang sekarang ada di working tree adalah mitigasi; target
sesungguhnya adalah **media lifecycle-aware reconstruction** sebagai model umum.

---

## 0. Verdict kelayakan (ringkas)

| Tahap | Isi | Verdict |
|---|---|---|
| 0 | Bekukan baseline | **SELESAI (2026-09-25)** — PASS, 2× evaluasi identik, manifest beku (§3.0) |
| 1 | Media evidence packet | **SELESAI (2026-09-25)** — gate 6/6 OPEN; tooling read-only, 0 perubahan pipeline (§3.1) |
| 2 | Fixture media minimal | **SELESAI (2026-09-25)** — 5 fixture, semua PASS 2×, replikasi identik (§3.2) |
| 3 | Canonical media graph | **SELESAI (2026-09-25)** — `media-canonical.ts`, fase per-slot, nol node transien (§3.3) |
| 4 | STDIR lifecycle fields | **SELESAI (2026-09-25)** — `mediaHost`/`mediaLifecycle`/`mediaPhases`, schema VALID, komponen byte-identik (§3.4) |
| 5 | Generator host/layer | **SELESAI (2026-09-25)** — canonical vs legacy terpisah; fixture 5.1–5.3 & COLLINS 5.5 lulus (§3.5) |
| 6 | Validasi lifecycle | **SELESAI (2026-09-25)** — `media_evaluation` diferensial; baseline menyala, kanonik senyap (§3.6) |
| 6.1 | Generalization hardening | **SELESAI (2026-09-25)** — 6 celah audit ditutup + fixture native; syarat Tahap 7 (§3.6b) |
| 7.5 | F2 aspect fix | **SELESAI (2026-09-26)** — counterfactual: aspek bukan penyebab; aspect-ratio untuk placeholder img; fixture 05 PASS browser; lock v8 (§3.7e) |
| 7 | Generalisasi | **SELESAI (2026-09-25)** — kohor 177 trace, 2 situs native dev-set; audit 7.1: 12 PASS + 1 UNMEASURED (§3.7) |
| 7.1 | Rekonsiliasi bukti | **SELESAI (2026-09-25)** — collision per-target, motion coverage, identitas artefak, coverage semantik set referensi (§3.7) |
| 7.2 | Kalibrasi promosi kanal | **KERANGKA + DEV SELESAI (2026-09-25)** — protokol pra-registrasi, mutation runner, kalibrasi 5 kanal, lock v1; motion `BLOCKED_UNMEASURED` (§3.7b) |
| 7.3 | Audit hardening | **SELESAI (2026-09-25)** — replay penuh: generator deterministik, probe tidak → promosi fallback DICABUT; collision pair + predikat F2; arm eksplisit; motion `ax.t`; lock v3 (§3.7d) |
| 7.4 | Readiness per media | **SELESAI (2026-09-25)** — `vr/vn/ic` sensor+bridge+probe; gate per pasangan; held-out re-record bersih; lock v4; dev references menyusul (§3.7e) |

**Tiga catatan arsitektur yang wajib diingat** (detail di §3 dan §5):

1. **Dua probe, satu kontrak.** Referensi direkam ekstensi Chrome
   (`stdir-v3/extension/content/01-sensor.js`), kandidat direkam Playwright
   (`src/probe/`). Setiap field lifecycle harus dicerminkan di kedua arm —
   pola ini sudah tertulis di kepala `src/probe/protocol.ts`
   ("ubah keduanya bersamaan").
2. **Readiness protocol bisa vakum.** `runs/site/wearecollins/meta.json` mencatat
   `media: {waited: true, videos: 0, images: 1}` — waiting berjalan **sebelum**
   pemutar mux ter-hidrasi, jadi "media siap" tidak pernah benar-benar diuji
   untuk shadow player. Ini bukan bug fatal, tetapi bukti langsung bahwa
   lifecycle belum menjadi dimensi observasi.
3. **Jangan langsung memasukkan metrik lifecycle ke skor gate.** Usulan
   pengguna benar: diagnostic channel dulu; promosi ke gate hanya setelah lulus
   di ≥2 situs non-COLLINS tanpa regresi.

---

## 1. Bukti baseline kuantitatif (dari artefak yang ada)

Referensi segar (commit `8370a65`): `runs/site/wearecollins/` — status `done`,
314 frame (227 FRAME + 87 HFRAME), `dropped=0`, konteks **VALID 10/10**,
viewport 1911×988, layoutWidth 1896, DPR 1, font Graphik + Portrait Text.

Trace bridged terbaru: `runs/demo/wearecollins-v3/trace-v3.json` — 308 elemen,
21 node media, 12 di antaranya terkait mux, 1 scroller horizontal
(`sw=4053`, `cw=1911`, `scrollLeft max 2142`).

**Offset transient masih hidup di dalam trace** (konfirmasi persis angka di
laporan investigasi):

| Node | Peran | Rect (x, y, w, h) | Δ terhadap host |
|---|---|---|---|
| `q0.1.0.0.1.0.1.0.0.0` | poster img (light DOM) | `[345, 903, 1206, 678]` | Δx **+11**, Δy **−84** |
| `q0.1.0.0.1.0.1.0.0.0#1` | mux-player (host) | `[334, 987, 1229, 691]` | — |
| `...0#1s.1.0` | mux-video (shadow, `atomic=1`) | `[334, 987, 1229, 691]` | 0 |
| `...0#1s.1.1.0` | media-poster-image (shadow) | `[334, 987, 1229, 691]` | 0 |
| `...0#1s.1.1.0s.1` | img poster (shadow) | `[334, 987, 1229, 691]` | 0 |

Pola yang sama muncul di kartu shelf mux (`y≈3242` vs `y≈3243`). Artinya:
**dua keadaan media (pra-settle dan settled) masih hadir bersamaan di trace**;
`media-coalesce.ts` baru menggabungkannya di hilir. Kontrak "1 kotak media =
1 simpul kanonik" belum berlaku di titik observasi — persis akar yang
dirumuskan.

Catatan tambahan: `metadata.media` di trace bridged **null**, sedangkan
`meta.json` hanya menyimpan agregat lingkungan. Tidak ada satu pun tempat di
pipeline yang menyimpan *per-node* phase, host, atau relasi poster↔content.

**Status P0 di working tree** (`git diff --stat`: 16 file, +471/−48) sudah
memuat:

- `react-generator.ts` — `isMuxPlayerNode()` snap `top/left → 0`,
  `videoPoster()` fallback poster + warna gelap, `data-media-layer` pada wrapper;
- `gsap-builder.ts` — track `x`/`y` untuk `data-media-layer` **dilewati**;
- `build-stdir.ts` — `suppressColor` untuk media, `fontFamily` terukur,
  `scrollExtent`;
- `legacy_bridge.py` — buang `color` warisan pada media host, inventaris
  scroller H-pass;
- `v3-adapter.ts` — `measuredPaintedColor()`.

Ini berarti **Baseline "raw media nodes + current generator" (pra-P0) sudah
tidak sama dengan working tree sekarang**. Rekonsiliasi varian ablasi ada di §4.

---

## 2. Yang sudah ada vs yang hilang (gap analysis)

| Kapabilitas | Sudah ada | Lokasi | Yang masih hilang |
|---|---|---|---|
| Atomic media boundary | ✅ | `01-sensor.js` `atomicMediaHost`/`mediaMeta` (L68–99) | phase, relasi host→layer |
| Metadata media (src/poster/objectFit) | ✅ | `src/probe/types.ts` L108–115 | `mediaHost`, `readyState`, `networkState`, `isShadowInternal` eksplisit |
| Coalescing media (IoU ≥ 0.6) | ✅ | `src/dsl/media-coalesce.ts` | output graf, bukan sekadar `droppedIds` |
| Deteksi shadow internal | ✅ | `isShadowNodeId()` | peran semantik (`poster`/`content`/`internal`) |
| Clip reveal channel | ✅ | `build-stdir.ts`, `legacy_bridge.py` | — |
| Kinetics sanitasi track ke node mati | ✅ | `build-stdir.ts` | aturan host-owned motion eksplisit |
| Violation media collision | ✅ | `metrics-v3.ts` (L470–536, L1340) | HCError, motion coupling, fallback exposure |
| Readiness protocol | ⚠️ vakum utk shadow | `protocol.ts`, `01-sensor.js` L231–251 | observer lifecycle, bukan snapshot tunggal |
| Fixture media minimal | ❌ | — | 6 fixture + ground truth |
| Per-node phase di trace | ❌ | — | `loading/ready/timeout/error` |
| Tipe canonical media | ❌ | — | host/poster/content/internal |
| Field lifecycle di STDIR | ❌ | `STDIRVisual` L66–70 hanya `src/mediaType/poster` | `mediaHost`, `mediaLifecycle`, `readyRule` |
| Host/layer di generator | ⚠️ khusus mux | `react-generator.ts` | struktur umum `[data-media-host] > poster + content` |
| Motion host-owned | ⚠️ skip x/y | `gsap-builder.ts` | pemetaan layer→host, bukan skip |
| Baseline eval v3 utk referensi baru | ❌ | `runs/eval/wearecollins-v3/report.json` masih v2 (24 Sep) | report-v3 PASS |

---

## 3. Rencana per tahap

### Tahap 0 — Bekukan baseline

**Tujuan.** Baseline reproducible sebelum satu baris perubahan berikutnya.

**Langkah.**
1. Commit/perlakukan P0 yang ada di working tree sebagai **bagian dari
   baseline** (jangan campur dengan perubahan lifecycle nanti). Kalau ragu,
   simpan diff-nya: `git diff > /tmp/opencode/p0.diff`.
2. Rekam baseline 2× untuk uji reproduksibilitas:
   ```bash
   # rekam referensi (32 dtk/run) — pola §9u
   python3 stdir-v3/pipeline/run_site.py --site wearecollins --out runs/site
   # bandingkan Δrep terhadap ambang 0.04523
   ```
3. Regenerasi rantai penuh untuk referensi segar dan **simpan report-v3 pertama**:
   ```bash
   python3 stdir-v3/pipeline/legacy_bridge.py runs/site/wearecollins/trace-v3.jsonl \
     -o runs/demo/wearecollins-v3/trace.json --meta runs/site/wearecollins/meta.json
   npx tsx src/dsl/run.ts --trace runs/demo/wearecollins-v3/trace.json \
     --out runs/demo/wearecollins-v3/stdir.json
   npx tsx src/compiler/run.ts --spec runs/demo/wearecollins-v3/stdir.json \
     --out src/generated/wearecollins-v3
   EVAL_OUT_DIR=runs/eval-v3 npx tsx src/eval/run.ts --variants wearecollins-v3
   ```
4. Tulis manifest baseline ke `runs/baseline-2026-09-25/manifest.json`:
   commit hash, `git diff` hash, env meta, report-v3, screenshots 0/400/1000,
   trace bridged + stdir + component path.

**Kriteria selesai.** Dua rekaman baseline berturut-turut berbeda ≤ toleransi
rep; report-v3 tersimpan dengan verdict + diagnosis; manifest lengkap.

**STATUS: SELESAI 2026-09-25.** Hasil eksekusi:

| Langkah | Hasil |
|---|---|
| P0 dibekukan | commit `9c99423` (mitigasi), `94a8d24` (provider), `d179f01` (dokumen); koreksi warna fallback `bb75acb` |
| Bridge referensi segar | 308 elemen, 21 media, 1 h-scroller, layoutWidth 1896 |
| STDIIR | 281 node, 453 track, `schema VALID` |
| Komponen | deterministik 3× compile byte-identik (`sha256 ddf63f1f…`) |
| Evaluasi run-1 & run-2 | **verdict PASS** · fidelity 0,992 · EPR 0,981 · DTW 1,20 · RCI 0,999 · color/typo 1,0 · **0 violations** · context **VALID** · docH 5656→5656 · missingPrimary 0 · hpass OBSERVED |
| Reproduksibilitas pipeline | run-1 vs run-2: **0 perbedaan** (diff numerik/struktural rekursif); summary identik; 3× compile byte-identik |
| Reproduksibilitas rekaman | rekaman ke-2 (independen, display terpisah): 314 vs 314 frame, viewport/UA identik, **Δrep = 0,02026 ≤ 0,04523 → PASS** (`baseline/record-replication.json`) |
| Manifest | `runs/demo/wearecollins-v3/baseline/manifest.json` (+ 2 report, 2 summary, 3 fase-proof, replication report) |

**Temuan proses yang penting:** versi pertama mitigasi P0 menimpa warna host
terukur dengan latar gelap `rgb(12,10,10)`; evaluator menangkapnya sebagai
**3× `APPEARANCE_MISMATCH` HIGH** (host `rgb(204)` + dua node pemutar
transparan) sehingga verdict FAIL. Poster kini murni layer `background-image`
dan warna host terukur dipertahankan → verdict PASS. Ini bukti pertama bahwa
kanal appearance v3 sudah peka terhadap deviasi paint media — bekal untuk
`MEDIA_FALLBACK_EXPOSURE` di Tahap 6. Artefak pra-koreksi disimpan sebagai
`baseline/report-v3-prefix-FAIL.json`.

**Catatan non-blocker:** TCA 6,85x FAIL (skala tipe situs referensi sendiri
6,9x — target M4 bukan gate) dan GBP 0/0 (manifest `textWidths` referensi
belum ada untuk rekaman segar).

**Supersesi artefak:** `runs/demo/wearecollins-v3/trace.json` (kanonik untuk
evaluasi) kini berasal dari bridge yang sudah dibekukan; perantara §9u
`trace-v3.json` tetap diarsipkan sebagai artefak historis (media host di sana
masih membawa warna warisan `style.c` yang sekarang dibuang by design).

**Verdict: SELESAI.** Risiko raw 42 MB di-ignore git tetap berlaku: baseline
yang diarsipkan adalah trace bridged + meta + report + manifest, raw tetap
regenerable 32 dtk.

---

### Tahap 1 — Media evidence packet (diagnostik, tanpa perubahan visual)

**Tujuan.** Setiap node media punya phase, peran, dan host candidate; nol node
tanpa klasifikasi.

**Langkah.**
1. Definisikan tipe `MediaObservation` (usulan pengguna, disesuaikan dengan
   field yang sudah ada) di `src/probe/types.ts` — sebagai **turunan**, bukan
   pengganti `CompactElement`.
2. Klasifikasi fase di dua tempat:
   - **Sensor ekstensi** (`01-sensor.js`): tambahkan `MutationObserver`/
     re-cek ringan saat SCAN untuk membedakan pemutar yang belum ter-hidrasi
     (`videos: 0` → catat `phase: 'unmounted' | 'loading'`), plus snapshot
     `readyState`/`networkState` saat frame pertama.
   - **Playwright** (`src/probe/extractor.ts` + `protocol.ts`): cermin yang sama
     (komentar kontrak sudah ada di kepala `protocol.ts`).
3. Petakan peran di bridge (`legacy_bridge.py`): tandai `mediaHost`,
   `isShadowInternal`, `posterRef`, `contentRef` berdasarkan `atomic`,
   `shadow`, dan `carriesVideo` — supaya hilir tidak menebak dari pola id.
4. Tulis laporan diagnostik `runs/demo/wearecollins-v3/media-evidence.json`
   (skrip baru `stdir-v3/scripts/media_evidence.py`, pola `evidence_collins.py`).

**Output yang diharapkan (COLLINS).**
```
logical media: hero
  host:    q0.1.0.0.1.0.1.0.0.0#1        phase=ready   rect=[334,987,1229,691]
  poster:  q0.1.0.0.1.0.1.0.0.0          phase=loading rect=[345,903,1206,678]
  content: ...#1s.1.0 (mux-video)       phase=ready   rect=[334,987,1229,691]
  shadow:  ...#1s.1.1.0, ...#1s.1.1.0s.1   role=internal
```

**Kriteria selesai.** 100% node media punya phase + peran; tidak ada node media
tanpa host candidate; tidak ada perubahan visual/kinetik pada halaman generated
(tahap ini murni observasi).

**Verdict: BISA.** Bukti pendukung: 21 node media sudah membawa `atomic`,
`shadow`, `src`, `poster`, `objectFit`; yang kurang hanya penamaan eksplisit.

**Risiko.** Menambah snapshot pra-ready berpotensi mengganggu determinisme
time-freeze. Mitigasi: ambil phase **sekali di SCAN**, bukan per frame; jangan
ubah urutan frame.

**STATUS: SELESAI 2026-09-25** (tanpa perubahan pipeline; gate 6/6 OPEN).

- **Tooling (read-only):** `scripts/media-evidence.ts` (builder, reuse
  `media-coalesce.ts`), `scripts/media-evidence-live.mjs` (probe Playwright),
  `scripts/lib/media-observe.mjs` (satu kontrak observasi).
- **Output:** `runs/demo/wearecollins-v3/media-evidence.json`,
  `media-evidence-summary.md`, `media-evidence-live.json`.
- **Isi:** 2 logical video (lm-1 hero, lm-2 kartu shelf), 11 image media,
  23 node media-visual; setiap node punya peran (host/poster/content/
  shadow-internal/image) dan setiap video punya fase loading/ready/settled.
- **Hero terukur:** loading `img` f0@scrollY 0 rect `[345, 903, 1206.1, 678.4]`
  → ready `mux-player` f34@850 `[333.5, 987.1, 1229, 691.3]` → settled f37
  `[333.5, 988, …]`; offset loading→ready `(-11.5, +84.1, +22.9, +12.9)`;
  offset poster terhadap host-ready `(+11.5, -84.1, …)`. Semua transform = none.
- **Live corroboration:** 0 video sebelum hidrasi (`afterLoad`, `heroLoading`),
  siap `readyState 4 / networkState 2` setelah 4.420 ms — mengonfirmasi
  temuan readiness vakum di `meta.json`. Situs live sudah bergeser dari
  rekaman (lebar pemutar 1244 vs 1229); trace beku tetap otoritas geometri.

**KOREKSI HIPOTESIS (penting untuk Tahap 3).** Offset 84 px/11 px **bukan**
offset child shadow internal: keenam shadow internal selalu berada di rect
host (Δ 0) dan tidak ada transform aktif. Yang terjadi adalah **phase
conflation per slot DOM**:

1. slot `q…0.1.0.0.0` pada frame 0–33 adalah `img` poster (fase loading);
2. saat hidrasi (frame 34, scrollY 850) slot yang sama berganti menjadi
   `mux-player` (fase ready);
3. container-nya menjalani animasi masuk scroll-linked, sehingga geometri
   *first-seen* (loading) berbeda dari geometri *settled* (ready);
4. bridge menyimpan rect first-seen per tag, jadi dua fase tampak sebagai dua
   node dengan rect berbeda — selisihnya persis (11,5 px, 84,1 px).

Konsekuensi desain Tahap 3: canonical media graph harus mengikat **geometri
per-fase per-slot** (loading vs ready, geometri settled otoritatif untuk
layout) dan tidak boleh mencampur geometri host fase-ready dengan geometri
layer fase-loading. "Paksa inset 0" dan "host-owned motion" saja tidak cukup
tanpa aturan fase ini.

---

### Tahap 2 — Fixture media minimal

**Tujuan.** Memisahkan akar di probe vs bridge vs STDIR vs generator vs runtime
tanpa selalu menguji situs kompleks.

**Langkah.**
1. Buat `fixtures/media/` berisi 6 halaman HTML mandiri dengan
   `data-testid` dan **ground truth tertulis** di `fixtures/media/GROUND_TRUTH.md`:
   | # | Fixture | Kasus |
   |---|---|---|
   | 1 | `native-video.html` | `<video>` polos, autoplay muted loop |
   | 2 | `poster-video.html` | poster + video, poster terekam pra-settle |
   | 3 | `mux-like.html` | custom element ber-shadow, poster + video di dalam shadow |
   | 4 | `shadow-widget.html` | web component shadow, konten bukan media (kontrol negatif) |
   | 5 | `late-ready.html` | video baru `src` setelah 800 ms (lifecycle loading→ready) |
   | 6 | `error-poster.html` | `src` 404 + poster valid (fallback) |
2. Runner: `scripts/media-fixture-probe.mjs` (Playwright, pola
   `stdir-v3/scripts/mux_probe.cjs`) — probe rect/phase per fixture, output
   `runs/fixtures/<name>/observation.json`, lalu bandingkan ke ground truth.
3. Jalankan juga rantai penuh (bridge → build → compile → eval) untuk fixture
   1–3; fixture 4–6 cukup sampai evidence packet (belum perlu generate).

**Ground truth contoh** (fixture 2):
```
hostRect    = [0, 0, 1200, 680]
posterRect  = [0, 0, 1200, 680]      # pra-settle boleh berbeda; settled harus sama
contentRect = [0, 0, 1200, 680]      # ready
shadowInternals = non-primary
```

**Kriteria selesai.** Setiap fixture menjawab: stage mana yang kehilangan
informasi? (probe → bridge → STDIR → generator → runtime).

**Verdict: BISA.** Tidak ada dependensi jaringan eksternal; semua file lokal.

**STATUS: SELESAI 2026-09-25.** Implementasi aktual (5 fixture sesuai
permintaan):

| Fixture | Ground truth kunci | Hasil terukur |
|---|---|---|
| `01-native-video` | 1 host; video mengisi host | PASS — offset `[0,0,0,0]`, 0 internal |
| `02-poster-video` | poster attr ada; ready mengisi host | PASS — posterAttr ada, `readyState 4`, offset 0 |
| `03-shadow-media-element` | 1 host; internal non-primary; loading offset (11,−84); ready mengisi host | PASS — offset loading `[11,−84,0,0]` → ready `[0,0,0,0]`; 2 internal in-shadow |
| `04-delayed-loading` | fase loading teramati (tanpa sumber), lalu ready | PASS — readyState `0` → `4`, poster attr ada |
| `05-error-poster` | error + poster tetap; tanpa gray fallback | PASS — errorCode `4`, poster ada, host `rgba(0,0,0,0)` |

- **Tooling:** `scripts/media-fixture-probe.mjs` + `scripts/lib/media-observe.mjs`;
  aset offline `fixtures/media/assets/test-video.webm` (VP9, aman untuk
  Chromium) + `poster.png`; ground truth machine-checkable
  `fixtures/media/ground-truth.json`.
- **Output:** `runs/fixtures/pass{1,2}/…` (loading/ready/observation/verdict),
  `runs/fixtures/summary.md|json`, `runs/fixtures/replication.json`.
- **Determinisme:** dua pass penuh identik setelah field volatil (timestamp/
  currentTime) distrip → `__allEqual: true`.

---

### Gate Tahap 1–2 (sebelum Tahap 3)

Terekam di `media-evidence.json` → `gate`, dan di
`media-evidence-summary.md`. Status 2026-09-25: **OPEN (6/6)**.

| Check | Syarat | Bukti |
|---|---|---|
| `hosts-identified` | setiap media punya host | 2 video + 11 image, inventory 23 node |
| `roles-distinguishable` | poster/ready/shadow terbedakan | lm-1 & lm-2: poster+content+3 internal |
| `loading-ready-geometry` | geometri loading & ready tersedia | f0/f34/f37 (hero), f0/f34/f89 (kartu) |
| `fixtures-deterministic` | fixture reproduksi deterministik | semua PASS; replikasi identik |
| `offset-cause-demonstrated` | penyebab 84/11 terbukti | morph `img→mux-player` f34; Δ `(−11.5,+84.1)` |
| `baseline-pass-unchanged` | baseline PASS tidak berubah | verdict PASS; diff pipeline sejak `bb75acb` = none |

---

### Tahap 3 — Canonical media graph

**Tujuan.** Satu simpul kanonik per kotak media, dengan peran eksplisit.

**Langkah.**
1. Modul baru `src/dsl/media-canonical.ts` (murni seperti `media-coalesce.ts`):
   ```ts
   export interface CanonicalMedia {
     id: string;                 // simpul host
     hostId: string;
     kind: 'image' | 'video' | 'mux-player' | 'canvas';
     poster?: { src: string; rect?: Box };
     content?: { src?: string; rect?: Box; mediaType: 'image' | 'video' };
     lifecycle: {
       initial: 'poster' | 'content' | 'fallback';
       ready:   'content' | 'poster' | 'fallback';
       timeout: 'poster' | 'fallback';
       error:   'poster' | 'fallback';
     };
     geometryRule: 'fill-host' | 'preserve-inset';
     shadowInternalIds: string[];
   }
   ```
2. `buildCanonicalMediaGraph(elements)` = pemanfaatan ulang
   `coalesceMediaClusters()` + klasifikasi peran dari Tahap 1
   (`mediaHost`, `isShadowInternal`, `posterRef`, `contentRef`), **bukan**
   heuristik baru.
3. Konsumen: `build-stdir.ts` memakai graf ini untuk memilih simpul yang
   dirender (host) dan menandai anak-anaknya; `v3-adapter.ts` memakai graf yang
   sama untuk sisi referensi (kontrak simetris — sudah jadi pola di
   `media-coalesce.ts`).
4. Aturan keras: **host menentukan posisi & clip; poster/content hanya paint
   layer; shadow internal tidak pernah menentukan layout final.**

**Kriteria selesai.** Untuk COLLINS, jumlah simpul media kanonik = jumlah kotak
media visual (perkiraan: hero 1 + kartu shelf 6 + section images N); nol node
transien lolos ke STDIR; offset 84 px tidak lagi direpresentasikan sebagai dua
posisi.

**Verdict: BISA.** `media-coalesce.ts` sudah melakukan 90% pekerjaan
pengelompokan; `build-stdir.ts` sudah memanggilnya; tinggal mengangkat
"drop" menjadi "graf berperan".

**STATUS: SELESAI 2026-09-25.**

- Modul baru `src/dsl/media-canonical.ts` (`buildCanonicalMediaGraph`):
  peran eksplisit (host/poster/content/shadow-internal), `lifecycle`,
  `geometryRule`, `playbackId`, `byNodeId`/`hostIds`/`droppedIds`, dan
  `phases {loading, ready, delta}`.
- **Aturan fase (koreksi Tahap 1) diterapkan:** `ready = settledBox(rep)`
  adalah otoritas layout; `loading` diambil dari poster di q-path yang sama
  (first-seen) dan hanya menjadi bukti paint. Shadow internal tidak pernah
  menentukan layout final.
- `build-stdir.ts` mengonsumsi graf (bukan koalesensi mentah);
  `v3-adapter.ts` memakai fungsi yang sama sehingga kontrak referensi↔kandidat
  simetris (nilai `droppedIds` identik dengan sebelumnya — nol perubahan
  perilaku evaluator).
- Test baru `src/dsl/media-canonical.test.ts` (3 test) masuk `npm test`.
- **Verifikasi COLLINS:** 2 host kanonik; hero `delta = [−11.47, +84.09, …]`;
  kartu shelf `delta = [0, −172.17, 0, +173.77]` (reveal F4 terekam sebagai
  fase, bukan layout); **nol node transien** (poster loading & internal shadow
  tidak lolos ke STDIR); `schema VALID`. Artefak:
  `runs/demo/wearecollins-v3/stage3-verification.json`.

---

### Tahap 4 — STDIR lifecycle-aware

**Tujuan.** Skema dapat mengekspresikan lifecycle secara eksplisit.

**Langkah.**
1. `src/dsl/types.ts` → `STDIRVisual`:
   ```ts
   mediaHost?: boolean;
   mediaLifecycle?: {
     initial: 'poster' | 'content' | 'fallback';
     ready: 'content' | 'poster' | 'fallback';
     readyRule: 'fill-host';
     fallbackColor?: string;
   };
   ```
   (`src`, `mediaType`, `poster` sudah ada di L66–70.)
2. `src/dsl/schema.json` — tambah field opsional; jaga `additionalProperties`
   tetap seperti sekarang; jalankan `npx tsx scripts/validate-specs.ts`.
3. `src/dsl/build-stdir.ts` — emisi field dari graf kanonik; `fallbackColor`
   dari `bg` host hanya bila berbeda dari ground (pola `suppressColor` yang
   sudah ada).
4. Field lama tetap dipertahankan (backward-compatible): spec lama tanpa
   lifecycle harus tetap valid dan tetap render.

**Kriteria selesai.** `schema VALID` untuk spec baru & lama; spec COLLINS
memuat `mediaHost` + `mediaLifecycle` untuk hero dan kartu shelf; unit test
baru di `src/dsl/build-stdir.test.ts` mengunci bentuk field.

**Verdict: BISA.** Pola penambahan field + sinkron schema + test sudah
dilakukan berkali-kali (`scrollExtent`, `fontFamily`, `suppressColor`,
`clipPath`).

**STATUS: SELESAI 2026-09-25.**

- `src/dsl/types.ts`: `STDIRMediaLifecycle`, `STDIRMediaPhases` dan field
  `visual.mediaHost` / `mediaLifecycle` / `mediaPhases`.
- `src/dsl/schema.json` disinkronkan (objek lifecycle + fase array 4 angka).
- `build-stdir.ts` mengemit field hanya untuk host kanonik (2 di COLLINS);
  spec lama tanpa lifecycle tetap valid (field opsional).
- **Bukti tidak ada regresi visual:** komponen hasil build ulang
  **byte-identik** dengan baseline beku —
  `GeneratedPage.tsx sha256 ddf63f1f…`, `kinetics.json e277d6de…` — sehingga
  report-v3 PASS yang dibekukan tetap sah. Generator baru akan mulai memakai
  field ini di Tahap 5.

---

### Tahap 5 — Generator host & layer

**Tujuan.** Struktur yang diminta pengguna menjadi aturan umum:
```
<div data-media-host>
  <img data-media-poster />
  <video data-media-content />
</div>
```
**Aturan layout:** host `relative overflow-hidden`; poster & content
`absolute inset-0 w-full h-full object-cover` (object-fit dari trace).
**Aturan motion:** GSAP hanya pada host; transform wrapper shadow transien
tidak pernah diterapkan.

**Langkah.**
1. `src/compiler/react-generator.ts`: emisi host/layer bila
   `visual.mediaHost` + `mediaLifecycle` ada. Patch P0 (`isMuxPlayerNode`
   snap `top/left 0`, `videoPoster`) menjadi **fallback** untuk spec lama
   (tanpa lifecycle), bukan jalur utama.
2. Peta `layerToHost: Map<string, string>` dari graf kanonik; diteruskan ke
   builder runtime.
3. `src/compiler/gsap-builder.ts`: ganti "skip x/y untuk `data-media-layer`"
   menjadi "retarget track layer → host" (opacity/color tetap di layer bila
   memang miliknya). Ini hipotesis H3.
4. Unit test: struktur JSX host/layer, tidak ada node media ganda, motion
   tidak diterapkan ke internal.

**Kriteria selesai.** Di browser, `videoRect ≈ hostRect` untuk semua media di
semua state scroll; GSAP timeline tidak memuat target ber-id shadow yang
terbuang; 0 error konsol.

**Verdict: BISA — dengan catatan.** Mode *measured* membuat tiap node
`absolute left-0 top-0` dengan rect terukur; layer harus **mengalahkan**
posisi terukur itu (`inset: 0`) tanpa mengubah posisi host. Interaksi ini harus
diuji di fixture 2 & 3 lebih dulu (Tahap 2) sebelum COLLINS. Inilah alasan
Tahap 2 tidak boleh dilewati.

**STATUS: SELESAI 2026-09-25** — dengan lima pengaman yang ditetapkan:

| Rail | Implementasi |
|---|---|
| 1. Fase tidak tercampur | `mediaPhases.readiness` (loading/ready/delta/swap/contentInset) vs `mediaPhases.animation` (initial/settled/delta/kind); hero `kind=static`, kartu shelf `kind=reveal` |
| 2. `readyRule` per media | hero `fill-host`; kartu shelf `preserve-measured-inset` (dipilih dari data: pertumbuhan ukuran antar-state = animation) |
| 3. Canonical vs legacy | `isLayeredCanonicalHost` = `mediaHost && mediaLifecycle && mediaPhases`; jalur P0 (`isMuxPlayerNode`, `videoPoster`) hanya aktif tanpa lifecycle |
| 4. Host tidak dicat ulang | `fallbackColor` hanya pada `<div data-media-fallback>`; host memakai background terukur; struktur `host > fallback > poster > content` |
| 5. Target kinetics | assertion `build-stdir` + unit test: tidak ada target id terbuang; motion media hanya host kanonik |

**Urutan eksekusi 5.1–5.5 (semua lulus):**

- **5.1 Fixture measured inset** (`runs/fixtures-generator/02-poster-video.json`):
  offset layer `(10,−10)` dipertahankan; `inset: 0` tidak dipaksa; host
  `rgb(204,204,204)` tidak dicat ulang; fallback layer sendiri; satu layer per
  peran.
- **5.2 Fixture fill host** (`runs/fixtures-generator/03-shadow-media-element.json`):
  `contentRect == hostRect`; offset shadow transien `(−11,84)` tidak diwarisi;
  GSAP hanya menarget host (`targets={q3.0#1}`).
- **5.3 Runtime lifecycle** (fixture 5.2, empat konteks terpisah): loading →
  poster terlihat, readyState 0; ready → readyState ≥2, video mengisi host;
  error (abort) → `errorCode` terisi, poster tetap terlihat; timeout (stall) →
  readyState 0, poster tetap; host tidak pernah abu-abu/gelap di semua keadaan.
- **5.4 Regression gate:** `npm test` 9 suite + typecheck hijau; schema VALID;
  `git diff --check` bersih; **legacy byte-identik** — spec COLLINS yang
  dilepas field kanonik mem-build `GeneratedPage ddf63f1f…` dan
  `kinetics e277d6de…` yang sama persis dengan baseline beku, sehingga report
  v3 lama tetap sah.
- **5.5 COLLINS:** verdict **PASS** · fidelity 0,992 · color/typo 1,0 ·
  DTW 1,205 · EPR 0,981 · context VALID · **0 violations** · docH
  5656→5656 · missingPrimary 0 · semantic 236/236 · **hero & shelf
  host↔content delta `[0,0,0,0]`** · offset 84/11 hilang · host bg `null`
  (tidak dicat ulang) · tanpa `COMPOUND_MEDIA_COLLISION` / mismatch baru.
  Artefak: `runs/demo/wearecollins-v3/stage5-verification.json`.

**Klasifikasi hasil (sesuai keputusan pengguna):** karena fixture 5.1–5.3
lulus — bukan hanya COLLINS — perubahan ini masuk kategori **perbaikan
metodologis**, bukan perbaikan kasus lokal.

---

### Tahap 6 — Validasi lifecycle

**Tujuan.** Gejala tidak bisa lagi lolos tanpa terdeteksi.

**Metrik (diagnostic channel dulu):**
```
HCError      = max(|Δhost.x|, |Δhost.y|, |Δhost.w|, |Δhost.h|)   # host vs content
MotionError  = mean(|Δhost.x − Δcontent.x| + |Δhost.y − Δcontent.y|)  # antar-frame
Fallback     = durasi/eksposur fallback abu + apakah poster tetap ada saat error
Collision    = sudah ada: COMPOUND_MEDIA_COLLISION
```
Usulan nama violation (konsisten dengan gaya yang ada):
`MEDIA_HOST_MISALIGNMENT`, `MEDIA_MOTION_DECOUPLING`,
`MEDIA_FALLBACK_EXPOSURE`, `MEDIA_PHASE_CONFLATION`.

**Langkah.**
1. `src/eval/metrics-v3.ts` + `v3-adapter.ts`: hitung 4 kanal di atas per
   logical media (dari graf kanonik kedua arm); masukkan ke report sebagai
   `mediaDiagnostics` — **belum** ke `score`/`verdict`.
2. `src/eval/metrics-v3.test.ts`: test sintetis (host=content → 0; offset 84 px
   → violation; motion berbeda → coupling error).
3. Setelah fixture + COLLINS lulus: promosikan `MEDIA_HOST_MISALIGNMENT` dan
   `COMPOUND_MEDIA_COLLISION` sebagai HIGH (memblokir PASS) — mekanisme verdict
   anti-regresi sudah ada; kanal lain tetap diagnostic sampai ada 2 situs
   non-COLLINS.

**Kriteria selesai.** Baseline pra-perbaikan **terdeteksi** (metrik menyala),
pasca-perbaikan **senyap**, tanpa menaikkan false positive di situs tanpa media.

**Verdict: BISA.** Integrasi violation v3 sudah mapan; yang baru hanya
perhitungan.

**STATUS: SELESAI 2026-09-25.**

- **Kanal baru:** `media_evaluation` di report v3 (`metrics-v3.ts`
  `evaluateMediaChannel`) + adapter `buildMediaChannelInput` (Tahap 6).
  Semua perbandingan **diferensial terhadap arm referensi**, sehingga inset
  terukur yang sah tidak dihukum.
- **Diagnostik per logical media:** `host_content_delta_error` (HCError
  diferensial), `motion_coupling_error` (rata-rata |Δhost − Δcontent| antar
  state), `phase_conflation`, `content_missing`, `poster_missing`; agregat
  `host_content_delta_max`, `motion_coupling_max`, `phase_conflation_count`,
  `content_missing_count`, `poster_missing_count`.
- **Kebijakan severity:** `MEDIA_HOST_MISALIGNMENT` = **HIGH** (memblokir
  PASS; `COMPOUND_MEDIA_COLLISION` sudah HIGH); `MEDIA_MOTION_DECOUPLING`,
  `MEDIA_PHASE_CONFLATION`, `MEDIA_FALLBACK_EXPOSURE` = **MEDIUM**
  (diagnostik — promosi menunggu ≥2 situs non-COLLINS).
- **Deteksi berbeda arm:** kanal media sengaja **tidak menuntut** klaster
  kandidat diulang (probe kandidat tidak merekam `src`/`media` dan `lm` bisa
  berbeda) — layer dipetakan lewat ID yang dirender; jalur legacy (host=media)
  tidak dihukum.
- **Bukti (stage6-verification.json):** replika konflasi fase dari geometri
  referensi asli → `MEDIA_HOST_MISALIGNMENT/HIGH` + `MEDIA_PHASE_CONFLATION`
  menyala; kandidat kanonik nyata → **senyap** (deltaMax 0); arm legacy →
  **tidak dihukum**; situs tanpa media → tidak ada violation (Test 27E).
- **COLLINS:** verdict PASS · 0 violations · `media_evaluation.diagnostics`
  delta max 0 · phaseConflation 0 · content/poster missing 0.
- **Test:** `metrics-v3.test.ts` Test 27 A–E. **Kriteria "baseline menyala,
  perbaikan senyap" terpenuhi.**

---

### Tahap 6.1 — Generalization hardening

Audit eksternal menemukan enam celah generalisasi sebelum Tahap 7. Semua
ditutup (read-only terhadap data; perubahan hanya di kode/uji/fixture):

1. **Native `<video>`/`<img>` kini selalu jalur host/layer.** Sebelumnya
   `isLayeredCanonicalHost` mensyaratkan tanda `-` pada tag, sehingga host
   native tidak pernah masuk jalur kanonik. Kini semua host ber-lifecycle
   memakai jalur host/layer; tag yang digantikan (video/img/picture/canvas/
   svg/iframe) memakai wrapper `<div>`, custom element mempertahankan tag
   referensi. Fixture baru: `fixtures/media/specs/04-native-video.json`
   (host wrapper div + layer poster/content, `content-fills-host`,
   `content-ready`, src plain lewat atribut).
2. **Mode evaluator eksplisit.** Probe kandidat merekam marker DOM
   `data-media-*` (`mh/mp/mc/mf` pada `CompactElement`). Mode = `canonical`
   bila host bertanda `mh`; `legacy` bila host ada tanpa marker; `absent` bila
   host hilang. Konsekuensi: **canonical + content hilang =
   `MEDIA_CONTENT_MISSING` (HIGH)**, canonical + poster hilang =
   `MEDIA_FALLBACK_UNAVAILABLE` (MEDIUM, nomenklatur jujur — durasi/opasitas
   eksposur belum diukur), sedangkan legacy eksplisit tidak dihukum. Host
   hilang ditangkap kanal topologi (`MISSING_MEDIA_HOST`).
3. **Motion coupling pada grid progress bersama.** Kedua trajektori
   diinterpolasi ke 12 titik progress yang sama (bukan indeks state), dan
   hasilnya `UNMEASURED` (null, bukan violation) bila rentang progress bersama
   < 0,1. False positive "3 state vs 2 state" hilang; decoupling nyata tetap
   menyala.
4. **Koalesensi dibatasi slot logis.** Union hanya bila IoU ≥ 0,6 **dan**
   relasi slot: q-path sama (morf), leluhur/keturunan (termasuk `s` shadow),
   atau sibling komplementer poster↔video. Dua video independen/bersaudara
   dengan overlap 100% tetap dua logical media (kontrol negatif Test 5).
   Konsekuensi: layer media tunggal mendapat id sintetis deterministik
   (`<hostId>__content`, `<hostId>__poster`) agar tetap bisa dirender dan
   diperiksa.
5. **Readiness referensi berstatus.** `media_evaluation.diagnostics` membawa
   `reference_readiness` (`OBSERVED`/`UNOBSERVED`/`TIMEOUT`) dan
   `gate_eligible`; bila referensi tidak teramati (COLLINS: `videos: 0`),
   kanal media menjadi diagnostic-only dan tidak memblokir PASS.
6. **Housekeeping:** aset `playground/public/fixtures/` (salinan runtime
   fixture) masuk `.gitignore`.

**Regresi yang dijalankan setelah hardening:** `npm test` (9 suite, Test 27
A–H) · typecheck · `git diff --check` · fixture generator 02/03/04 PASS ·
legacy byte-identik (`GeneratedPage ddf63f1f…`, `kinetics e277d6de…`) ·
COLLINS kanonik **byte-identik** dengan Stage-5 (`066ee937…`) sehingga
temuan geometri Stage-5 tetap sah · evaluasi ulang: **PASS · 0 violations ·
mode canonical · deltaMax 0 · readiness UNOBSERVED → gate_eligible false** ·
stage6-verification: **before menyala (HIGH+MEDIUM), after senyap, legacy
tidak dihukum**.

---

### Tahap 7 — Evaluasi generalisasi

**Langkah.**
1. Pilih kohor media dari `runs/bench2` (103 situs): skrip seleksi
   `scripts/select-media-cohort.mjs` (cari `video`/`mux`/`shadow` di trace).
   Target: 2 native video, 2 custom media, 1 shadow DOM, 1 image-heavy,
   1 scroll-animation, 1 static (kontrol negatif).
2. Urutan: fixture → COLLINS → native video → custom media → shadow → held-out.
3. Aturan penerimaan (ditetapkan sebelum evaluasi):
   - perbaikan COLLINS tetap bekerja; verdict v3 PASS tidak regresi;
   - semantic coverage tidak turun; missing primary nodes tidak naik;
   - overflow tidak naik;
   - `HCError ≤ 2 px` (DPR 1, keadaan settled);
   - `MotionError ≤ noise floor` yang diukur dari 2× baseline catch
     (usulan awal ≤ 1 px mean; diperketat bila noise floor lebih rendah);
   - nol `COMPOUND_MEDIA_COLLISION`.

**Verdict: BISA.** Biaya ± 2–3 menit/situs (rekam 32 dtk + rantai penuh);
kohor dan runner tersedia.

**STATUS: SELESAI 2026-09-25.**

**Kohor** (`runs/stage7/media-cohort.json`): 177 trace lama dipindai
(`runs/bench2` + `runs/bench`). Trace lama adalah v2 (40 simpul, tanpa
`environment`/media) sehingga kelas custom/shadow tidak terdeteksi di sana;
kelas tersebut sudah tercakup COLLINS (custom + shadow, in-domain) dan fixture
03. Situs held-out dipilih dan **direkam ulang dengan sensor v3**:
`foodnia` (14 media host native) dan `moremedia-r` (5 host, termasuk overlay
cookie multi-video). Kontrol image-heavy/static tidak butuh eval ulang: tanpa
field kanonik di spec, generator byte-identik dengan jalur legacy
(dibuktikan `ddf63f1f/e277d6de`).

**Bugs generalisasi yang ditemukan & diperbaiki** (justru oleh situs besar):
1. `Math.max(...trajektori)` stack overflow pada halaman ~1 juta sampel →
   helper loop `maxOf/minOf` di `metrics-v3.ts`.
2. Motion coupling membandingkan residual lokal di kedalaman berbeda (host div
   bergerak 749 px, child video residual 0 — bukan decoupling) → gerak absolut
   dokumen (jumlah `lm` leluhur) pada grid progress bersama.
3. Host native/replaced memancarkan layer poster `<img>` terpisah → dua simpul
   media bertumpuk + `COMPOUND_MEDIA_COLLISION` palsu; poster kini atribut pada
   video + marker `data-media-poster` (evaluator menerima marker).
4. Klaster yang content member-nya = representatif (overlay cookie) memakai
   ulang id host → layer duplikat ditolak pruner (konten hilang); kini id
   sintetis `<host>__content` (Test 6).
5. `legacy_bridge.py` `map_style` crash pada `border-radius` multi-nilai
   (`"0px 0px 8px"`) → parse komponen pertama yang aman.

**Hasil held-out (kanonik vs legacy, arm ganda):**

| Situs | Kelas | Verdict | Violations | docH | Semantic | Media |
|---|---|---|---|---|---|---|
| foodnia | native video | FAIL↔FAIL (defek lama situs) | 114 ↔ 114 | 60238→60238 | 1115/1115 ↔ 1101/1101 | OBSERVED · deltaMax 0 · motionMax 0 |
| moremedia-r | native video | FAIL↔FAIL (defek lama situs) | 213 ↔ 213 | 7745→7745 | 548/548 ↔ 543/543 | OBSERVED · deltaMax 0 · motionMax 0 |

**Aturan penerimaan (`runs/stage7/verification.json`): PASS semua** —
collins_retained (PASS · 0 violations) · no_regression_vs_legacy (tipe
violation kanonik ⊆ legacy; jumlah ≤ legacy) · semantic coverage tidak turun ·
overflow tidak naik · HCError ≤ 2 px (0) · motion ≤ noise floor (0; jumlah
UNMEASURED tercatat) · tidak ada collision baru.

**Catatan klaim:** hasil ini menutup kriteria konfirmasi #5 untuk kelas native
video. Kelas custom media/shadow held-out belum tersedia di kohor lama;
validitas lintas-situsnya masih bersandar pada COLLINS (in-domain) + fixture
terkontrol. Ini dicatat sebagai batas klaim, bukan disembunyikan.

**AUDIT 7.1 — koreksi bukti (2026-09-25).** Audit eksternal menemukan tiga
cacat pada verifikasi 7.0; semuanya diperbaiki dan hasil lama dikoreksi:

1. **Collision dibandingkan per target ternormalisasi**, bukan hanya
   jumlah/jenis. Detektor kini menormalkan id layer sintetis
   (`__content`/`__poster` → host) untuk (a) melewati pasangan layer dari satu
   logical media dan (b) membaca bukti layering referensi. Hasil: collision
   palsu `__content` di foodnia hilang; collision yang tersisa
   (`img#…3.2.2.2.0.0`, dua gambar @y=−1691) adalah **defek lama situs yang
   sama di kedua arm** (`alsoInLegacy=true`). `newNormalizedTargets = []` di
   kedua situs.
2. **Motion referensi kini benar-benar terukur** lewat `sourceNodeId` (id
   elemen sumber, bukan id layer sintetis). Coverage dilaporkan per kanal:
   moremedia 5/5 (PASS, selisih 0), foodnia 3/14 → **UNMEASURED** (bukan
   keberhasilan; sampling kandidat membatasi). Ambang 2 px dinamai jujur
   sebagai ambang tetap — noise floor motion dari replikasi belum diestimasi.
3. **Identitas artefak divalidasi**: setiap site/arm menyimpan
   `identity.json` (commit, sha256 reference/candidate/report/summary, slug,
   arm); skrip verifikasi menolak artefak yang tidak cocok. Bug salinan
   summary (file foodnia berisi moremedia) tidak bisa terulang karena tiap arm
   punya direktori evaluasi sendiri.

**Coverage semantik** kini memakai **himpunan simpul primer referensi yang
sama** (`canonicalClassOf`): foodnia 435/435 dan moremedia 296/296 di kedua
arm — angka lama (1115 vs 1101) adalah jumlah data-node kandidat dan tidak
menambah konten semantik yang direkonstruksi.

**Status 7.1 (`runs/stage7/verification.json`): 12 PASS + 1 UNMEASURED;
`allPass=false`** karena kebijakan: UNMEASURED tidak dihitung sebagai
keberhasilan. Klaim yang sah saat ini:

> Implementasi telah diuji pada COLLINS, fixture terkontrol, dan dua situs
> native-video tambahan. Pengujian lintas situs menemukan serta memperbaiki
> lima masalah implementasi. Validasi akhir non-regresi dan kelayakan promosi
> diagnostik masih memerlukan rekonsiliasi artefak (selesai), diagnosis
> collision (selesai: defek lama situs, bukan regresi), dan cakupan motion
> referensi (selesai dilaporkan; foodnia UNMEASURED).

**Dua koreksi metodologis yang mengikat:**

- Foodnia & moremedia kini **development/regression set**, bukan held-out
  final — keduanya dipakai menemukan bug. Uji akhir non-regresi harus memakai
  situs baru yang belum dipakai memperbaiki metode; jika perbaikan diperlukan
  di sana, situs itu berpindah menjadi data pengembangan.
- **Kanal MEDIUM tetap diagnostik.** Promosi gate per kanal memerlukan bukti
  tambahan: motion (gerak salah terdeteksi; sampling berbeda & gerak relatif
  sah tidak dihukum), phase conflation (loading/ready pada scroll & waktu
  terkontrol), fallback unavailable (poster hilang terdeteksi; poster native
  sah diterima; marker dibedakan dari keberhasilan pemuatan) — dengan kontrol
  benar + varian defect yang disengaja, melaporkan terdeteksi/terlewat/false
  positive/UNMEASURED, dan ambang ditetapkan sebelum pengujian akhir.

---

### Tahap 7.2 — Kalibrasi & promosi kanal (kerangka)

**Pra-registrasi:** `docs/STAGE72_CALIBRATION_PROTOCOL.md` (aturan, mutasi,
ambang, kriteria promosi — dikunci sebelum situs held-out baru direkam).
**Runner dev:** `scripts/stage72-calibrate.ts` (mutasi deterministik pada trace
kandidat dev; tanpa menyentuh situs baru). **Mekanisme pembekuan:**
`scripts/stage72-lock.ts` → `runs/stage72/protocol-lock.json` (commit + sha256
protokol/evaluator/generator + ambang + keputusan dev).

**Hasil dev-set (Fase A):**

| Kanal | deteksi | false positive | cakupan | keputusan dev |
|---|---|---|---|---|
| `MEDIA_HOST_MISALIGNMENT` | 3/3 | 0 | HC 1,0 | `MAINTAIN_GATE` |
| `MEDIA_CONTENT_MISSING` | 3/3 | 0 | HC 1,0 | `MAINTAIN_GATE` |
| `MEDIA_PHASE_CONFLATION` | 1/1 (satu-satunya sumber bergeometri beda) | 0 | 1,0 | `PROMOTE_CANDIDATE` (menunggu held-out) |
| `MEDIA_MOTION_DECOUPLING` | 3/3 | 0 | foodnia 0,214 | **`BLOCKED_UNMEASURED`** |
| `MEDIA_FALLBACK_UNAVAILABLE` | 2/2 (foodnia N/A tanpa poster) | 0 | 1,0 | `PROMOTE_CANDIDATE` (menunggu held-out) |

**Blocker motion:** cakupan foodnia 3/14 (keyframe kandidat untuk elemen besar/
off-screen). Sensitivitas dan spesifisitas lulus, tetapi aturan §4.6 menahan
promosi — kanal motion **tetap diagnostik**. Lock v1 mencatat keputusan ini.
Jika cakupan ditingkatkan (mis. seri motion dari dense sample), itu perubahan
dev-phase: protokol naik versi dan kalibrasi diulang sebelum held-out.

**Berikutnya:** Fase C — rekam situs baru yang belum dipakai memperbaiki metode
(target ≥1 custom media + ≥1 shadow DOM), evaluasi, lalu promosikan kanal satu
per satu. Draft metode/arsitektur/protokol eksperimen paper boleh berjalan
paralel; bagian hasil menunggu Fase C.

**FASE C SELESAI — held-out (2026-09-25).** Seleksi berbasis bukti struktur
sebelum evaluasi (`runs/stage72/heldout/selection.json`): **mux-home**
(6 custom element, 23 shadow media, readiness 5/5) memenuhi syarat
custom+shadow; **written-in-the-stars** (10 native video, readiness 10/10)
sebagai native kedua; kontrol timeout/imej dicatat (mimosa, emotion-agency,
format); kandidat tipis dieksklusi dengan alasan (numa, 14islands, disko).

**Hasil (lock v1; identitas digest penuh, 0 masalah; determinisme ✓):**

| Situs | Verdict | Violations (kan ↔ leg) | docH | Semantic | Media |
|---|---|---|---|---|---|
| mux-home | FAIL↔FAIL (defek lama) | 161 ↔ 161 | 6807→6807 | 0,986 ↔ 0,986 | HC 1,0 · motion 0,438 |
| written-in-the-stars | FAIL↔FAIL (defek lama) | 755 ↔ 755 | 8044→8044 | 1,0 ↔ 1,0 | HC 1,0 · motion 0,8 |

`newNormalizedTargets = 0` di kedua situs (normalisasi audit tag-insensitive
`div#`↔`video#` + layer→host; drift yang sama di kedua arm). Satu residual
collision di written-in-the-stars diklasifikasi **kelas F2 lama** (svg/canvas
dirender kotak; node yang sama ada di kedua arm; bukan regresi lifecycle).

**Keputusan promosi per kanal (Fase D, lock v2):**
- `MEDIA_HOST_MISALIGNMENT`, `MEDIA_CONTENT_MISSING` — gate dipertahankan
  (dev 3/3 + held-out 2/2, FP 0).
- `MEDIA_FALLBACK_UNAVAILABLE` — **PROMOTED MEDIUM → HIGH** (dev 2/2, held-out
  2/2, FP 0/2, cakupan 1,0, determinisme).
- `MEDIA_PHASE_CONFLATION` — **UNMEASURED** di held-out (tidak ada geometri
  loading≠ready) → tetap diagnostik.
- `MEDIA_MOTION_DECOUPLING` — tetap diagnostik (aturan lock v1: cakupan dev
  foodnia 0,214 < 0,8; konsisten meski mux-home 0,438).

Lock v2: `runs/stage72/protocol-lock.json`. Draft metode/arsitektur/protokol
eksperimen paper boleh ditulis sekarang; bagian hasil mengacu pada tabel di
atas setelah finalisasi.

**AUDIT 7.3 (setelah audit eksternal Fase C/D).** Enam koreksi dieksekusi:

1. **Replay penuh** (`scripts/stage72-replay-check.py`): generator deterministik
   (komponen/kinetics byte-identik), tetapi **probe tidak** — jumlah aset media
   124 vs 121, tinggi beberapa elemen, EPR edges berbeda antar-run. Kriteria
   determinisme §4.4 gagal ⇒ **promosi `MEDIA_FALLBACK_UNAVAILABLE` dicabut**
   (kembali MEDIUM diagnostik). Bukti: `runs/stage72/heldout/replay.json`.
2. **Collision pair-identity**: target `tag#idA+tag#idB`; klasifikasi residual
   memakai predikat terukur (ref elemen tergantikan + kandidat img + rasio
   aspek berubah + id ada di legacy). Residual written-in-the-stars →
   `F2_REPLACED_ASPECT`; `reviewRequired = 0`.
3. **Arm eksplisit**: `expectedArm` (env `EVAL_ARM`); kanonik tanpa marker →
   `MEDIA_ARM_INVALID` HIGH (Test 30), bukan legacy yang tidak dihukum.
4. **Motion `ax.t`**: gerak transform-only kini terdeteksi (Test 29);
   `media-poster-image` diakui sebagai poster layer (Test 7).
5. **Lock v3**: SHA-256 penuh, cakupan file diperluas (probe/sensor/bridge/
   runner/package-lock), versi runtime, guard monotonis; identitas held-out
   dengan provenance commit + lock version.
6. **Ditunda eksplisit:** readiness per-media (`vr/vn/ic`) + default trace lama
   `UNOBSERVED` (butuh re-record referensi); situs held-out tambahan (custom
   non-Mux, geometri loading≠ready); kanal report-quality (viewport anchor,
   drift, appearance, F2).

**Status kanal setelah 7.3:** HIGH gates dipertahankan; `PHASE_CONFLATION`
diagnostik (UNMEASURED di held-out); `MOTION_DECOUPLING` diagnostik (cakupan
dev 0,214); `FALLBACK_UNAVAILABLE` diagnostik (promosi dicabut karena replay).

**7.4 — READINESS PER MEDIA SELESAI.** Sensor ekstensi + probe kandidat merekam
`vr/vn/ic` per elemen; bridge meneruskan. `entryReadiness()` memetakan elemen
sumber referensi → OBSERVED/UNOBSERVED/UNMEASURED; violation media pasangan
non-OBSERVED ber-flag `ungated` (tidak memblokir PASS); trace tanpa
`environment.media` default UNOBSERVED. Test 31 mengunci.

Held-out direkam ulang dengan sensor baru + rantai penuh (lock v4):
mux-home 13 OBSERVED/3 UNOBSERVED, written-in-the-stars 10 OBSERVED;
`newNormalizedTargets=0`, `newCollisions=0`, `reviewRequired=0`. Keputusan
kanal tetap. **Catatan:** dev references (COLLINS/foodnia/moremedia) belum
direkam ulang → pasangan dev UNMEASURED (ungated); re-record dev adalah langkah
berikutnya agar gate dev aktif kembali.

**7.4-DEV — RE-RECORD DEV SELESAI (2026-09-25, lock v6).** Ketiga referensi
dev direkam ulang dengan sensor readiness via driver reproducible
`scripts/stage74-dev-rerecord.sh` (rekam dengan `config/cft.yaml` → bridge →
stdir → strip legacy `scripts/strip-canonical-media.mjs` → compile 2 arm →
eval 2 arm; artefak lokal `runs/{site,demo,eval}-stage74/`): collins 314
frame · moremedia-r 309 · foodnia 967 (docH 60238 utuh). Hasil: **5/5 sumber
OBSERVED (collins 2, foodnia 16, moremedia-r 5 pasangan), 0 UNMEASURED —
gate dev aktif kembali.** Kalibrasi ulang: HOST_MISALIGNMENT 3/3 ·
CONTENT_MISSING 3/3 (FP 0, HC 1,0) → MAINTAIN_GATE; PHASE 1/1 · FALLBACK 2/2
→ PROMOTE_CANDIDATE (dev; keputusan akhir tetap dipegang held-out/lock);
MOTION BLOCKED_UNMEASURED (cakupan foodnia 0,188 < 0,8). Dua catatan jujur:
(1) M5a (+60px) kini SILENT pada pasangan collins baru (sensitivitas motion
dev 2/3) — situs collins bergeser sejak rekaman lama (308→305 elemen, docH
+2px). Triage M5a menunjukkan ini **miss terukur, bukan mutasi gagal**:
target content ditemukan tepat satu kali, `statesChanged=true`, coupling kandidat
naik 0→5,00 px/langkah, sedangkan referensi 16,47 px/langkah sehingga ambang
yang berlaku adalah 18,47 px/langkah. Guard baru menyimpan bukti ini; bila target
tidak ditemukan atau serialisasi tidak berubah, kasus dicatat UNMEASURED dan
dikeluarkan dari denominator sensitivitas. (2) verdict situs live kini FAIL 2 violation (ALIGNMENT_DRIFT +
COMPOUND_MEDIA_COLLISION) IDENTIK di kedua arm — kanal report-quality (bukan
lifecycle; media violations kosong), sejajar dengan keluhan mux-home.
Perbaikan harness ikut dibekukan di v6: verifier held-out membaca referensi
dari identity (sebelumnya path era-7.3 — membuat mutasi/semantik verifikasi
dihitung pada referensi tanpa readiness), `stage72-calibrate.ts` kini merekam
readiness per sumber di `calibration.json`, dan lock turut mencakup driver
`scripts/stage74-dev-rerecord.sh` serta guard mutasi M5a.

---

## 4. Rekonsiliasi varian ablasi A–F dengan P0 yang sudah ada

Rencana awal mendefinisikan `Baseline: raw media nodes + current generator`,
lalu varian A (hapus x/y transient), C (poster fallback). **Kenyataan repo:**
A dan C sudah ada di working tree (bagian P0). Maka ablasi harus dijalankan
dengan definisi yang dapat direproduksi:

| Arm | Isi | Cara reproduksi |
|---|---|---|
| **B0 — baseline mentah** | sebelum P0 | `git worktree add /tmp/opencode/baseline 8370a65` |
| **B1 — baseline P0** | working tree sekarang (beku Tahap 0) | commit baseline |
| **A** | B1 tanpa snap `top/left 0` | flag build/compile |
| **B** | paksa layer `inset: 0` | flag generator |
| **C** | tambah poster fallback (sudah di B1) | — (terukur oleh B0 vs B1) |
| **D** | canonical media graph (Tahap 3–4) | spec ber-lifecycle |
| **E** | lifecycle loading/ready (Tahap 1) | trace ber-phase |
| **F** | D+E+B+host-owned motion (Tahap 5) | spec kanonik + generator baru |

Prinsip: **setiap arm menghasilkan `stdir.json` + `GeneratedPage.tsx` yang
berbeda** — evaluator membandingkan semua ke referensi yang sama. Tidak perlu
mengubah kode saat evaluasi; cukup variasi artefak. Ini menjaga eksperimen
deterministik dan menghindari risiko "mengubah probe, bridge, generator, dan
evaluator sekaligus" yang diperingatkan pengguna.

**Verdict: BISA.** Biaya waktu: 8 arm × (build+compile+probe+eval) ≈ 30–40
menit; dapat dibatasi ke arm kunci (B0, B1, D, F) untuk iterasi pertama.

---

## 5. Kriteria konfirmasi akar masalah (dari usulan, dipertahankan utuh)

1. Gejala dapat direproduksi pada baseline. → B0/B1 + fixture 2 `poster-video`.
2. Masalah dapat diisolasi via fixture minimal. → `fixtures/media/` Tahap 2.
3. Intervensi pada canonicalization menghilangkan gejala. → arm D.
4. Intervensi tidak memerlukan offset khusus COLLINS. → arm D/F tidak memuat
   `#1`, `mux`, atau koordinat 84 px hardcoded.
5. Berlaku di ≥1 situs lain. → Tahap 7, minimal 1 native video + 1 custom media.
6. Metrik lifecycle mendeteksi otomatis. → Tahap 6 (baseline menyala, perbaikan
   senyap).
7. Gate v3 lama tetap lulus. → verdict PASS + diagnosis 0 + 8 suite test.

Jika hanya 1–3: **local bug fix**. Jika 1–7: **general method improvement**.

---

## 6. Urutan eksekusi & dependency

```
Tahap 0 (freeze) ──► Tahap 1 (evidence) ──► Tahap 2 (fixture)
                                              │
                                              ▼
                        Tahap 3 (canonical graph) ──► Tahap 4 (STDIR)
                                              │
                                              ▼
                        Tahap 5 (generator host/layer) ──► Tahap 6 (validasi)
                                              │
                                              ▼
                        Tahap 7 (generalisasi) ──► klaim kontribusi riset
```

Tahap 1 dan 2 dapat berjalan paralel. Tahap 3 tidak boleh mulai sebelum fixture
2 & 3 memberi jawaban "stage mana yang kehilangan informasi".

**Kontribusi riset yang akan diklaim (setelah tinjauan pustaka):**
(1) lifecycle-aware browser observation, (2) canonical media graph,
(3) host-owned motion reconstruction, (4) phase-aware fidelity evaluation —
semuanya harus menunggu bukti Tahap 6–7, bukan diklaim dari perbaikan COLLINS
semata.

---

## 7. Di luar scope (sengaja)

WebGL/canvas rendering, konten terpersonalisasi, animasi acak, dan playback
stream HLS sebagai *gate* — observability-nya berbeda dan harus menjadi
penelitian terpisah. Untuk stream: gunakan poster + geometri sebagai objek
evaluasi; status `readyState` hanya diagnostik.

---

## Lampiran — perintah kunci

```bash
# Test suite (kontrak regresi)
npm test && npm run typecheck

# Rantai COLLINS penuh
python3 stdir-v3/pipeline/legacy_bridge.py runs/site/wearecollins/trace-v3.jsonl \
  -o runs/demo/wearecollins-v3/trace.json --meta runs/site/wearecollins/meta.json
npx tsx src/dsl/run.ts --trace runs/demo/wearecollins-v3/trace.json \
  --out runs/demo/wearecollins-v3/stdir.json
npx tsx src/compiler/run.ts --spec runs/demo/wearecollins-v3/stdir.json \
  --out src/generated/wearecollins-v3
EVAL_OUT_DIR=runs/eval-v3 npx tsx src/eval/run.ts --variants wearecollins-v3

# Bridge selftest
python3 stdir-v3/pipeline/legacy_bridge.py --selftest
```
