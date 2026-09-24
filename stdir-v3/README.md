# ST-DIR v3 — Hybrid Extraction Stack

**Xvfb/Xephyr + PyAutoGUI + Chrome Native Messaging** — peta jalan implementasi
dari `RESEARCH_AND_IMPLEMENTATION_PLAN.md` untuk mengatasi tiga masalah fundamental v2:

1. **Blokir anti-bot** — Playwright/CDP terdeteksi di 15 situs kohor (Cloudflare,
   Akamai). v3 beroperasi di level OS: kursor asli `isTrusted=true`, tanpa CDP.
2. **Sensor buta (COLLINS F1–F8)** — probe lama tidak merekam `text-align`,
   `clip-path`, `overflow-x`/`scrollLeft`, dan `matrix3d` mentah. Sensor v3
   menutup keempatnya plus media shadow-DOM.
3. **Evaluator buta & distorsi rekonstruksi (COLLINS F9–F10)** — KVF v2 melaporkan skor
   1.000 palsu pada layout yang rusak akibat reduksi skalar 2D. v3 merumuskan blueprint
   evaluator berbasis Teori Graf & Metrik Spatiotemporal untuk menutup KVF palsu dan
   memberikan feedback loop yang akurat bagi LLM.

Folder ini self-contained: bisa dijalankan sendiri, lalu hasil `trace-v3.jsonl`
dijembatani ke pipeline lama (`src/dsl`, `src/compiler`).

## Peta folder → fase master plan

| Fase | Isi | Lokasi |
|---|---|---|
| — | Master plan, arsitektur, alur data | `docs/00-ARSITEKTUR.md` |
| **Fase 1** — Isolasi OS/X11 | Xvfb (produksi) / Xephyr (dev), injeksi WM fluxbox, pool display `:10 :11 :12`, profil Chrome terisolasi | `orchestrator/`, `scripts/`, `docs/01-FASE1-INFRASTRUKTUR.md` |
| **Fase 2** — Kamuflase | Kursor Bézier (easing + micro-jitter + overshoot), spoof `getParameter` GPU via ekstensi MAIN-world | `pilot/bezier.py`, `extension/stealth/`, `docs/02-FASE2-KAMUFLASE.md` |
| **Fase 3** — Hybrid ST-DIR | Pemisahan otoritas: PyAutoGUI (klik anti-bot saja, **scroll dilarang**) ⇄ ekstensi (scroll matematis 25px), handoff via Native Messaging | `pilot/navigator.py`, `extension/`, `native_host/`, `docs/03-FASE3-HYBRID.md` |
| **Fase 4** — Sensor v3 | Time-freezing V8 (`rAF`/`Date.now`/`performance.now` + pump deterministik), sensor 4 atribut vital, format `trace-v3.jsonl` | `extension/content/`, `docs/04-FASE4-SENSOR.md` |
| — | Protokol kawat (framing NM, unix socket, tabel pesan) | `docs/05-PROTOKOL-NATIVE-MESSAGING.md` |
| — | Cakupan cacat: COLLINS F1–F10 → komponen v3 | `docs/06-CAKUPAN-CACAT.md` |
| — | Catatan integrasi: 11 bug yang ditemukan saat dijalankan + batasannya | `docs/07-CATATAN-INTEGRASI.md` |
| — | Validasi anti-bot: Turnstile (managed/non-interactive/invisible) | `docs/08-UJI-TURNSTILE.md` |
| **Fase 5** — Evaluator Spatiotemporal (F9/F10) | Peta jalan & implementasi referensi berbasis Teori Graf (DSRG), ST-DTW, dan Weighted L2 Norm $\mathbb{R}^{11}$; umpan balik diagnostik LLM | `src/eval/metrics-v3.ts`, § Blueprint Algoritma Evaluator, `docs/06-CAKUPAN-CACAT.md` |

```
stdir-v3/
├── orchestrator/     # Fase 1: display virtual + WM + pool worker + IPC
├── pilot/            # Fase 2+3a: Bézier mouse + navigator PyAutoGUI (tanpa scroll)
├── extension/        # Fase 3b+4: ekstensi Chrome (sensor, scroller, stealth)
│   ├── content/      #   00-timefreeze → 01-sensor → 02-scroller (driver ekstraksi)
│   ├── stealth/      #   90-webgl-spoof (MAIN world, document_start)
│   └── background/   #   service worker: jembatan Native Messaging
├── native_host/      # Host NM (stdio ⇄ unix socket) + installer manifest
├── pipeline/         # Conductor end-to-end: run_site.py, run_cohort.py
├── config/           # defaults.yaml + daftar situs kohor
├── scripts/          # cek dependensi, launcher Xephyr dev / Xvfb worker
└── runs/             # output: trace-v3.jsonl, meta.json, profil Chrome (di-gitignore)
```

## Quickstart

```bash
# 0. dependensi OS (sekali)
sudo apt install xvfb x11-utils fluxbox chromium        # Debian/Ubuntu
sudo pacman -S xorg-server-xvfb xorg-server-xephyr xorg-xdpyinfo fluxbox openbox xdotool   # Arch
# pyautogui tidak ada di repo Arch (AUR-only) → venv:
python3 -m venv .venv && .venv/bin/pip install pyautogui pyyaml pillow

# 1. cek kesiapan lingkungan
make check

# 2. pasang host Native Messaging (butuh ID ekstensi, lihat docs/05 §install)
make host-install EXT_ID=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

# 3. ekstraksi satu situs end-to-end
#    PY=...        → interpreter dengan pyautogui (default: python3)
#    CONFIG=...    → override YAML, mis. chrome_bin ke Chrome for Testing
make site URL=https://example.com SLUG=example PY=.venv/bin/python

# 4. kohor paralel (3 worker → display :10 :11 :12)
make cohort FILE=config/sites.example.yaml WORKERS=3
```

> `make host-install` hanya untuk Chrome berprofil default. Pipeline v3 selalu
> memakai profil isolat dan menulis manifest NM-nya sendiri saat launch
> (`native_host/profile_manifest.py`), jadi langkah 2 opsional untuk `make site`.

Output per situs:

```
runs/site/<slug>/
├── meta.json          # status, scan awal, viewport offset, konfigurasi efektif
├── trace-v3.jsonl     # 1 baris = 1 frame @ Δy=25px (nodes + jam virtual)
└── conductor.sock     # (sementara, dihapus saat teardown)
```

## Status implementasi

| Komponen | Status |
|---|---|
| Xvfb/Xephyr + fluxbox per display, pool paralel | ✅ jalan |
| IPC unix-socket (conductor ⇄ host ⇄ ekstensi) | ✅ jalan |
| Bézier mouse (easing, jitter, overshoot) | ✅ jalan |
| Native messaging host + framing 4-byte | ✅ jalan |
| Time-freeze rAF/Date/performance + pump | ✅ jalan |
| Sensor (4 atribut COLLINS + shadow-DOM media) | ✅ jalan |
| Scroller 25px `behavior:'instant'` + h-scroller | ✅ jalan |
| WebGL spoof `getParameter` | ✅ jalan (batas: raster tetap llvmpipe — docs/02 §batas) |
| Pilot anti-bot per situs (klik Turnstile dll.) | ✅ teruji: managed Turnstile **"Success!"** via template+Bézier click; kontrol tanpa klik tetap idle; non-interactive lolos tanpa interaksi — `docs/08-UJI-TURNSTILE.md` |
| Isolasi display (anti-Ozone/Wayland, guard jendela, WM_CLASS bersih) | ✅ teruji di env host bermusuhan — docs/01 §2a, docs/07 B10 |
| Jembatan trace v3 → `src/dsl` (ST-DIR v2 builder) | ✅ `legacy_bridge.py` penuh: `q`/`p`/`d`, `ax`, `trig`, `hscroll`+`hx`, retensi semantik; builder v2 → schema VALID (310 node, 121 timeline) |
| Kanal Evaluator F9/F10 & Konsumsi `ax`/`trig`/`hx`/`ta` | ✅ **Implementasi referensi & 7 uji lulus** (`src/eval/metrics-v3.ts`, via `npm test`); builder DSL/compiler v2 tuntas mengonsumsi atribut v3 |

> **Verifikasi pertama (2026-09-23).** Klaim ✅ di atas baru diuji jalan pada
> run COLLINS: 384 frame, `dropped_frames=0`, F1–F8 cocok ground-truth.
> Delapan bug integrasi ditemukan & diperbaiki lebih dulu — rincian dan
> batasannya di `docs/07-CATATAN-INTEGRASI.md`. Pakai `pipeline/coverage_check.py`
> untuk memverifikasi trace baru; browser harus Chromium/Chrome for Testing
> (branded ≥136 mengabaikan `--load-extension`).

Batasan jujur & mitigasinya didokumentasikan di tiap dokumen fase — mulai dari
`docs/00-ARSITEKTUR.md §Batasan`.

---

## Blueprint Algoritma Evaluator: Menyembuhkan Evaluator yang Buta (Resolusi F9 & F10)

Sesuai diagnosis pada `docs/06-CAKUPAN-CACAT.md` dan `docs/COLLINS_DIAGNOSIS.md` (root repository), keberhasilan ekstraksi probe v3 (F1–F8) tidak akan bermakna jika sistem evaluasi dan loop rekonstruksi LLM tetap menderita **kebutaan metrik (F9)** dan **jebakan rekonstruksi lossy (F10)**.

### 1. Posisi Arsitektur: Mengapa Evaluator Lama Buta (Akar F9 & F10)

Evaluator v2 (`src/eval/metrics.ts`) mengevaluasi kinematika (`KinematicValue`) hanya lewat empat skalar 2D sederhana:
```ts
interface KinematicValue {
  translateX: number;
  translateY: number;
  opacity: number;
  scale: number; // dihitung dari rerata norma kolom 2D: (hypot(a,b) + hypot(c,d)) / 2
}
```

Penyederhanaan ekstrem ini memicu malapetaka evaluasi pada benchmark COLLINS:
1. **Pereduksian 3D Matrix (F4)**: Un-tilt kartu 3D (`rotateX: 40° → 0°`) menjaga lebar kartu konstan ($\Delta w = 0$) sambil memanjangkan tinggi ($\Delta h = +211$). Karena evaluator meratakan transformasi menjadi skalar `scale` tunggal, rotasi 3D terdegradasi menjadi penyusutan isotropis. Evaluator tidak bisa membedakan distorsi ini.
2. **Ketiadaan Kanal Alignment (F1)**: Kegagalan merekam dan mengevaluasi `text-align: center` menggeser judul utama sebesar ~372px ke kiri. Namun karena translasi absolut diperiksa per elemen tanpa memvalidasi relasi topologis terhadap kontainer, skor KVF tidak menghukum pergeseran ini.
3. **Peregangan Trigger Kinetik (F5)**: Transisi on-enter CSS (`transition: clip-path 0.8s`) yang semestinya instan diregangkan oleh builder v2 menjadi scrub lambat sepanjang 4.600px gulir. Evaluator lockstep frame-by-frame gagal mendeteksi anomali ini karena toleransi lokal per langkah terpenuhi.
4. **Pembekuan Kontainer Horizontal (F6)**: Kontainer shelf dengan lintasan 3.582px macet total di `scrollLeft = 0`. Karena evaluator hanya mengukur scroll vertikal global, defek kritis ini sama sekali tidak terdeteksi.
5. **Jebakan Monoton LLM (F10)**: Evaluator v2 memberikan skor sempurna palsu (**KVF 1.000**, **RCI 1.000**) pada halaman yang rusak visualnya. Rantai kausal `sensor → AST → schema → prompt → LLM → compiler → metric` bersifat monoton: karena metrik melaporkan KVF 1.000, loop optimasi/refinement LLM tidak menerima sinyal gradien kesalahan untuk melakukan *self-correction*. Dipandu aturan anti-halusinasi ("do not invent elements"), LLM secara setia mereproduksi artefak cacat.

Untuk menyembuhkan F9 dan membebaskan LLM dari F10, v3 menetapkan cetak biru evaluasi modern berbasis **Teori Graf Spasial Dinamis**, **Perataan Temporal Elastis**, dan **Jarak Vektor Dimensi Tinggi**.

---

### 2. Dynamic Spatial Relationship Graph (DSRG) & Edge Preservation Rate (EPR)

Evaluasi koordinat kartesius 2D absolut $(x, y)$ sangat rapuh: perbedaan ukuran font raster, rounding layout engine, atau padding mikro dapat merusak skor pencocokan posisi, sementara perubahan tata letak struktural besar (seperti heading lari ke kiri) bisa lolos jika jarak pikselnya kebetulan berada di ambang toleransi.

DSRG memodelkan tata letak visual pada setiap langkah waktu/gulir $t$ sebagai graf spasial berarah teratribusi:
$$G_t = (V_t, E_t)$$

- **Node ($V_t$)**: Setiap elemen visual DOM aktif yang terisolasi dalam viewport pada langkah $t$.
- **Tepi Berarah ($E_t$)**: Relasi spasial dan topologis terarah antara pasangan elemen $(u, v) \in V_t \times V_t$ dengan tipe relasi $r \in \mathcal{R}$:
  1. **Topologi Kontainer & Hierarki (`contains`, `inside`)**:
     Menyatakan apakah bounding-box elemen $v$ berada di dalam elemen $u$ ($B_v \subseteq B_u$) atau merupakan anak struktural dalam hierarki visual layout.
  2. **Relasi Direksional Spasial (`above`, `below`, `left-of`, `right-of`)**:
     Menyandikan posisi relatif antar-elemen berdasarkan interval aljabar spasial Allen, memperhitungkan titik jangkar alignment (`text-align: center`, perataan `margin: auto`, dan flex/grid alignment). Jika heading terlempar ke kiri (F1), busur orientasi terhadap garis tengah kontainer terbalik.
  3. **Tumpang-tindih & Penyingkapan (`overlaps`, `occludes`, `clip-masked`)**:
     Memodelkan hubungan *stacking context*, indeks elevasi visual $z$, serta batas penyingkapan poligon `clip-path` (apakah elemen $v$ sedang di-clip oleh kontainer $u$).

**Metrik Edge Preservation Rate (EPR)**:
Kesesuaian topologis antara ground-truth referensi ($G_t^{\text{ref}}$) dan hasil rekonstruksi ($G_t^{\text{gen}}$) diukur via rasio pelestarian busur topologis:
$$EPR(t) = \frac{|E_t^{\text{ref}} \cap E_t^{\text{gen}}|}{|E_t^{\text{ref}}|}$$

Skor agregat sepanjang seluruh rentang scroll/waktu:
$$\overline{EPR} = \frac{1}{T} \sum_{t=1}^T EPR(t)$$

*Dampak terhadap F1 & F8*: Kehilangan paragraf editorial (F8) memutus puluhan busur relasi spasial tetangga, menjatuhkan $EPR$ secara drastis. Pergeseran alignment (F1) merusak simetri busur direksional terhadap kontainer induk tanpa bergantung pada koordinat piksel mentah.

---

### 3. Spatiotemporal Dynamic Time Warping (ST-DTW)

Pencocokan frame-by-frame kaku (lockstep) gagal menangani perilaku kinetik dinamis. Sintesis CSS transition dari LLM sering kali memiliki pergeseran fase mikro: transisi on-enter `clip-path` (F5) mungkin terpicu pada offset scroll $s = 0.42$ alih-alih $s = 0.40$, atau durasi transisi berbeda beberapa milidetik akibat engine threading. Di sisi lain, lockstep v2 membiarkan transisi yang diregangkan ke seluruh panjang halaman ($s=0 \to 0.857$) lolos karena setiap frame individu hanya diperiksa terhadap selisih lokal.

ST-DTW menerapkan penyelarasan temporal elastis antara trajektori referensi $R = (r_1, r_2, \dots, r_N)$ dan trajektori rekonstruksi $G = (g_1, g_2, \dots, g_M)$ sepanjang dimensi gulir/waktu:

$$DTW(R, G) = \min_{W} \frac{1}{K} \sum_{k=1}^K d_{\text{state}}(r_{i_k}, g_{j_k})$$

Jalur perataan (warping path) $W = (w_1, w_2, \dots, w_K)$ dengan $w_k = (i_k, j_k)$ tunduk pada:
1. **Kondisi Batas**: $w_1 = (1, 1)$ dan $w_K = (N, M)$.
2. **Kondisi Monotonik & Kontinuitas**: $0 \le i_k - i_{k-1} \le 1$ dan $0 \le j_k - j_{k-1} \le 1$.
3. **Kendala Sakoe-Chiba Band**:
   $$|i_k - j_k| \le T_{\text{phase}}$$
   Jendela $T_{\text{phase}}$ memberikan toleransi elastis terhadap pergeseran fase kecil dari LLM ($\pm 50\text{px}$ scroll atau $\pm 50\text{ms}$ waktu), namun **secara matematis menolak** peregangan transisi ekstrem (seperti bug F5 di mana transisi 0.8s diregangkan 4.600px). Warping path pada transisi yang rusak akan membentur batas koridor Sakoe-Chiba dan menghasilkan lonjakan penalti akumulasi biaya yang sangat tajam.

---

### 4. High-Dimensional Vector Distance (Weighted L2 Norm / $\mathcal{D}_{\text{state}}$)

Fungsi jarak status $d_{\text{state}}(r_i, g_j)$ di dalam matriks DTW menggantikan perbandingan skalar sederhana dengan jarak Euclidean berbobot dalam ruang vektor kinematika berdimensi tinggi:

$$\mathbf{x}_{\text{kin}} = \begin{bmatrix} \mathbf{t} \\ \mathbf{s} \\ \mathbf{r} \\ o \\ h_x \end{bmatrix} \in \mathbb{R}^{11}, \quad \mathbf{x} = \begin{bmatrix} \mathbf{x}_{\text{kin}} \\ c_p \end{bmatrix} \in \mathbb{R}^{11+1}$$

Komponen vektor $\mathbf{x}_{\text{kin}}$ (11 dimensi kanonikal) dan ekstensi penyingkapan geometri:
- $\mathbf{t} = [t_x, t_y, t_z]^\top$: Vektor translasi 3 dimensi (diekstrak dari `ax.t` / dekomposisi `matrix3d`).
- $\mathbf{s} = [s_x, s_y, s_z]^\top$: Vektor skala independen 3 sumbu (diekstrak dari `ax.s`). **Resolusi F4**: membedakan secara tegas apakah $s_x$ dan $s_y$ bergerak independen (seperti un-tilt 3D kartu video) vs penyusutan isotropis skalar.
- $\mathbf{r} = [r_x, r_y, r_z]^\top$: Vektor sudut rotasi 3 dimensi / Euler angles (diekstrak dari `ax.r`).
- $o \in [0, 1]$: Nilai keterlihatan / opacity.
- $h_x$: Offset gulir horizontal kontainer lokal (`scrollLeft` dari probe `hscroll`/`hx`). **Resolusi F6**: mendeteksi shelf yang lumpuh ($h_x = 0$ sepanjang scroll).
- $c_p \in [0, 1]$: Parameter penyingkapan geometri `clip-path` (vektor batas inset terdekomposisi atau rasio luas reveal). **Resolusi F5**.

Formulasi jarak status berbobot:
$$\mathcal{D}_{\text{state}}(\mathbf{x}_{\text{ref}}, \mathbf{x}_{\text{gen}}) = \sqrt{ \sum_{k=1}^D w_k \cdot \left( \frac{x_{\text{ref}, k} - x_{\text{gen}, k}}{\sigma_k} \right)^2 }$$

di mana:
- $w_k$ adalah bobot prioritas kanonikal per dimensi (misal: penalti tinggi pada divergensi sumbu skala terpisah $s_x \neq s_y$ dan macetnya $h_x$).
- $\sigma_k$ adalah skala normalisasi unit (derajat sudut untuk rotasi, piksel untuk translasi, rentang $[0, 1]$ untuk skala dan opacity).

---

### 5. Penutupan Feedback Loop Rekonstruksi LLM (Resolusi F10)

Dengan menggabungkan metrik topologi graf dan kinematika multi-dimensi, skor kesetiaan komposit didefinisikan secara transparan:
$$\mathcal{S}_{\text{fidelity}} = \alpha \cdot \overline{EPR} + (1 - \alpha) \cdot \exp\left( - \lambda \cdot DTW_{\mathcal{D}_{\text{state}}}(R, G) \right)$$

Evaluator tidak lagi sekadar mengeluarkan vonis biner `KVF: 1.000` yang membutakan sistem, melainkan memancarkan **vektor diagnostik bergradien** yang dapat dikonsumsi langsung oleh agent generator/refiner LLM:

```json
{
  "fidelity_score": 0.342,
  "topological_evaluation": {
    "epr": 0.418,
    "violations": [
      {
        "type": "ALIGNMENT_INVERSION",
        "target": "h1.head__title",
        "expected": "text-align: center",
        "actual": "text-align: left",
        "lateral_drift_px": 372
      },
      {
        "type": "MISSING_TOPOLOGICAL_NEIGHBOR",
        "missing_element": "p.editorial_manifesto",
        "broken_edges": 14
      }
    ]
  },
  "kinematic_evaluation": {
    "dtw_cost": 2.871,
    "violations": [
      {
        "type": "AXIS_COLLAPSE_F4",
        "target": "div.card__inner",
        "expected_scale": {"sx": 1.00, "sy": 1.62},
        "actual_scale": {"sx": 0.82, "sy": 0.82},
        "diagnosis": "3D rotateX un-tilt collapsed into uniform 2D isotropic scale"
      },
      {
        "type": "TRIGGER_STRETCHED_F5",
        "target": "div.card__reveal",
        "expected_nature": "transition: clip-path 0.8s (on-enter trigger)",
        "actual_nature": "continuous scrub across 4600px scroll"
      },
      {
        "type": "FROZEN_CONTAINER_F6",
        "target": "div.shelf",
        "expected_hscroll_max": 4025,
        "actual_hscroll_max": 0
      }
    ]
  }
}
```

Umpan balik diagnostik ini memutus lingkaran setan F10:
- LLM kini menerima panduan korektif eksplisit: "perbaiki alignment class", "pecah track transform menjadi scaleX dan scaleY terpisah", "bungkus animasi dalam trigger on-enter alih-alih timeline scrub linier", dan "kaitkan kontroler scroll horizontal".
- Model divalidasi berdasarkan kesetiaan struktural riil, bukan ilusi angka KVF.

---

### 6. Implementasi Referensi & Bukti Verifikasi Empiris (`src/eval/metrics-v3.ts`)

Cetak biru arsitektur evaluator spatiotemporal di atas telah diwujudkan dalam implementasi referensi produksi TypeScript di `src/eval/metrics-v3.ts` dan divalidasi penuh oleh unit test di `src/eval/metrics-v3.test.ts`.

#### A. Arsitektur Komponen yang Diimplementasikan

1. **Topological Graph Engine (`buildSpatialGraph` & `computeEPR`)**:
   - Fungsi `buildSpatialGraph` mengekstraksi node `SpatialNode` dan mengkalkulasi 9 relasi spasial berarah (`contains`, `inside`, `above`, `below`, `left_of`, `right_of`, `aligned_center`, `overlaps`, `clip_masked`). Relasi `aligned_center` secara matematis memvalidasi simetri titik tengah kotak anak terhadap kontainer induk sekaligus menyelaraskan deklarasi `textAlign`.
   - Fungsi `computeEPR` menghitung *Edge Preservation Rate* secara deterministik serta mengembalikan himpunan busur yang putus (`brokenEdges`) dan busur baru yang tidak diharapkan (`novelEdges`).

2. **Kinematic Distance dalam $\mathbb{R}^{11}$ (`computeStateDistance`)**:
   - Fungsi `computeStateDistance` mengevaluasi vektor kinematika 11 dimensi kanonikal `KinematicVector11D`: translasi 3D $[t_x, t_y, t_z]$, skala independen 3 sumbu $[s_x, s_y, s_z]$, sudut rotasi Euler $[r_x, r_y, r_z]$, opacity $o$, offset horizontal $h_x$, dan ekstensi penyingkapan `clipReveal`.
   - Menerapkan bobot kanonikal `DEFAULT_WEIGHTS` dengan penalti khusus pada kolaps skala anisotropik ($w_s=2.0$), pembekuan shelf horizontal ($w_{hx}=2.5$), dan manipulasi mask geometri ($w_{clip}=2.0$).

3. **Elastic Warping Engine (`computeSTDTW`)**:
   - Fungsi `computeSTDTW` melakukan pemrograman dinamis penyelarasan temporal dengan pembatasan koridor pita Sakoe-Chiba ($T_{\text{phase}}$ default 20% rentang).
   - Menghasilkan toleransi fase mikro yang lentur terhadap variasi latensi rendering LLM, dinormalisasi berdasarkan panjang jalur perataan $K = |W|$, sekaligus memblokir secara matematis pemanjangan transisi instan menjadi scrub linier halaman penuh (`corridorExceeded=true` memicu penalti eksponensial).

4. **Composite Evaluator & Diagnostic Generator (`evaluateSpatiotemporalV3`)**:
   - Fungsi `evaluateSpatiotemporalV3` mengagregasi skor $\mathcal{S}_{\text{fidelity}} = \alpha \cdot \text{EPR} + (1 - \alpha) \cdot e^{-\lambda \cdot \text{DTW}}$ (default $\alpha=0.4, \lambda=0.5$).
   - Menerbitkan laporan diagnostik `EvaluationReportV3` berstatus `PASS` / `FAIL` serta rincian pelanggaran terstruktur `DiagnosticViolation` (`ALIGNMENT_INVERSION`, `AXIS_COLLAPSE_F4`, `TRIGGER_STRETCHED_F5`, `FROZEN_CONTAINER_F6`, `MISSING_TOPOLOGICAL_NEIGHBOR`).

#### B. Hasil Validasi Test Suite (7 Uji Empiris Lulus)

Seluruh skenario defek utama benchmark COLLINS diverifikasi secara otomatis melalui `src/eval/metrics-v3.test.ts` dan terintegrasi ke dalam runner utama `npm test`:

| No | Uji Kasus Empiris | Perilaku Evaluator Lama (v2) | Hasil Evaluator Baru v3 (`src/eval/metrics-v3.ts`) | Status |
|:---:|---|---|---|:---:|
| **1** | **Baseline Invariance**<br>Ground-truth vs dirinya sendiri | KVF = 1.000 | $\text{EPR} = 1.000$, $\text{DTW} = 0.000$, Skor $= 1.000$, Vonis: `PASS` | ✅ Lulus |
| **2** | **COLLINS F1: Pergeseran Alignment Heading**<br>Drift lateral judul 372px | KVF $\approx 1.000$ (hanya menguji delta $y$ lokal tanpa relasi topologis) | $\text{EPR} = 0.750$, busur `aligned_center` terputus, terbit `ALIGNMENT_INVERSION` | ✅ Lulus |
| **3** | **COLLINS F4: Kolaps Rotasi 3D rotateX**<br>Un-tilt 3D diratakan jadi skala isotropis 2D | KVF = 1.000 (rerata skala memenuhi toleransi skalar) | Jarak vektor $\mathcal{D}_{\text{state}} > 2.0$, DTW Cost $= 3.92$, terbit `AXIS_COLLAPSE_F4` | ✅ Lulus |
| **4** | **COLLINS F5: Peregangan Trigger CSS Transition**<br>On-enter `clip-path` 0.8s diregangkan 4.600px scrub | KVF $\approx 1.000$ (evaluasi lockstep lokal per frame lolos) | DTW Cost $= 2.857$, disparitas durasi transisi terpicu vs scrub gulir ($\Delta s = 0.90$ vs $\le 0.15$), terbit `TRIGGER_STRETCHED_F5`, Vonis: `FAIL` | ✅ Lulus |
| **5** | **COLLINS F6: Kontainer Horizontal Shelf Membeku**<br>Shelf geser 3.582px macet total di `scrollLeft = 0` | KVF = 1.000 (evaluator lama buta sumbu X) | Vektor $h_x$ mendeteksi divergensi fatal, skor $= 0.000$, Vonis: `FAIL` (`FROZEN_CONTAINER_F6`) | ✅ Lulus |
| **6** | **COLLINS F8: Paragraf Editorial Terpangkas**<br>Pruner membuang teks semantik penting | KVF $\approx 1.000$ (elemen visual lain tetap ada) | $\text{EPR}$ anjlok ke $0.333$, puluhan relasi tetangga putus, terbit `MISSING_TOPOLOGICAL_NEIGHBOR` | ✅ Lulus |
| **7** | **Bukti Kontras False Positive v2**<br>Uji head-to-head langsung terhadap `computeKVF` lama | **KVF = 1.000 (Palsu!)** | Evaluator v3 secara tegas menolak layout cacat dengan bukti diagnostik dimensional (Skor $= 0.489$, Vonis: `FAIL`, terbit `AXIS_COLLAPSE_F4`) | ✅ Lulus |

Perintah eksekusi pengujian:
```bash
npm test
# atau eksekusi mandiri test suite v3:
npx tsx src/eval/metrics-v3.test.ts
```

---

### 7. Rangkuman Penutupan Cacat (F1–F10) & Status Pipeline End-to-End

Dengan diselesaikannya implementasi sensor probe v3, jembatan translasi bridge, konsumsi builder DSL/compiler v2, dan evaluator graf spatiotemporal v3, seluruh rantai cacat COLLINS kini tertutup secara terukur dan transparan:

| Cacat | Deskripsi Gejala | Penambal Ekstraksi (v3 Probe) | Penambal Representasi (DSL & Compiler) | Penambal Evaluasi (Metrics v3) | Status Integrasi |
|---|---|---|---|---|:---:|
| **F1** | Judul bergeser 372px ke kiri | Ekstraksi `s.textAlign` di sensor v3 | `src/dsl/build-stdir.ts` merekam `typography.textAlign` | DSRG mendeteksi busur `aligned_center` yang patah | ✅ Tuntas |
| **F2** | Logo SVG 1×1 melar jadi kotak | Bounding box eksak `r:[x,y,w,h]` | Pemetaan sizing berbasis aspect ratio | Topologi relasi kontainer menjaga skala bentuk | ⚠️ Terekam probe; aturan sizing media compiler v2 = TODO |
| **F3** | Tinggi leaf button/text terpotong | Bounding rect `h` direkam utuh | Pengisian dimensi otomatis leaf nodes | DSRG mendeteksi interval vertikal Allen | ⚠️ Terekam probe; sizing leaf non-media compiler v2 = TODO |
| **F4** | Matrix 3D diratakan ke skala 2D | Penyimpanan string mentah `matrix3d` | Dekomposisi `ax` ke translasi, rotasi Euler, dan skala 3 sumbu | Weighted L2 Norm mendeteksi disparitas sumbu $s_x \neq s_y$ | ✅ Tuntas |
| **F5** | Transisi on-enter melar jadi scrub | Perekaman `s.clipPath` dan `s.transition` | Timeline transisi diskret (`isTrigger: true`, non-scrub) | ST-DTW koridor Sakoe-Chiba menolak peregangan scrub | ✅ Tuntas |
| **F6** | Shelf horizontal macet di 0px | Deteksi `findHScrollers()` & scrub `HFRAME` | Jalur gerak translasi horizontal terikat kontainer `hx` | Evaluasi jarak $h_x$ memicu vonis fatal jika shelf beku | ⚠️ Gerak translasi ada ($\Delta x = -2142\text{px}$); interaksi gesture scroll native v2 = TODO (`docs/07 §8b`) |
| **F7** | Media video shadow-DOM dibuang | Deteksi rekursif media dalam `shadowRoot` | Penyertaan role `media` dalam pohon semantik | Node graf memvalidasi kehadiran kontainer media | ✅ Tuntas |
| **F8** | Paragraf editorial gugur kuota | Cuplikan teks `x` & retensi prioritas | Pelestarian elemen teks editorial | DSRG memverifikasi keberadaan node tetangga teks | ✅ Tuntas |
| **F9** | Evaluator lama buta (KVF 1.000 palsu) | — | — | DSRG + ST-DTW + Weighted L2 Norm $\mathbb{R}^{11}$ di `src/eval/metrics-v3.ts` | ✅ Tuntas |
| **F10** | LLM mereproduksi artefak cacat | — | Umpan balik diagnostik JSON bergradien kesalahan terarah | Peringatan korektif memandu LLM merekonstruksi layout dengan presisi tinggi | ✅ Tuntas |
