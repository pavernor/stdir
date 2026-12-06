# verifier-06 / Craft Verifier v2 Multimodal — Frozen Vision (DINOv2 & SigLIP) + Structural Fusion

Dibangun 2026-12-02 sebagai **Tangga 1** menuju model yang benar-benar memahami desain visual (bukan sekadar kode/DOM), tanpa LoRA penuh pada `N ≈ 90` agar nol overfitting. Seluruh berkas protokol beku `experiments/verifier-01/` tidak disentuh, dan seluruh ekstraksi berjalan di CPU lokal tanpa menyentuh GPU A30.

## 1. Data & Arsitektur

- **Korpus visual lengkap:** `103/103` situs (`412` PNG multi-stop: `step_0.0`, `step_0.25`, `step_0.5`, `step_0.75`): `51` kurasi bersih (`>=100` elemen), `23` template situs utuh (`standalone`), `11` admin/utility, `5` galeri doc (`shadcn`/`flowbite`/`preline`), `8` kurasi minimalis `<100` elemen, dan `4` kontrol tulisan tangan `control-a30`.
- **Dua *frozen vision backbones* (bobot pretrained 100% beku):**
  1. **DINOv2 (`vit_small_patch14_dinov2.lvd142m @ 336px`, 384-dim):** representasi visual murni *self-supervised* (komposisi, tekstur tipografi, *figure-ground*, tanpa bias teks/caption).
  2. **SigLIP (`ViT-B-16-SigLIP`, `webli`, 768-dim):** representasi visual-semantik + **10 konsep desain *zero-shot*** yang dapat dibaca manusia (`zs_editorial_award`, `zs_monumental_type`, `zs_designed_space`, `zs_generic_template`, `zs_generic_saas`, dsb.).
- **Late Logit Fusion (bebas *meta-overfitting*):** tiap cabang dilatih terpisah di dalam setiap lipatan latih (CV domain-grouped `20 benih × 5 lipatan = 100 lipatan`), dinormalisasi skala logit-nya terhadap SD latih, lalu digabung dengan bobot tetap (`0,5 / 0,5` atau `0,4 / 0,3 / 0,3`).

## 2. Benchmark Utama & Audit Perancu Warna / *Dark Mode*

### A. All-Generic (`51` kurasi vs `39` generik, 15 domain tak terlihat)

| Lengan | CV AUC (`20×5`) | Min / Med sumber | Framer | MinSaaS | Light-only AUC | Dark-only AUC | `r(dark)` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `S1` — Struktural `static` (17) | `0,938 ± 0,059` | `0,819 / 0,957` | `0,810` | `0,51 (44%)` | `0,932` | `0,905` | `+0,26` |
| `S2` — Struktural `full` (22) | `0,949 ± 0,052` | `0,771 / 0,962` | `0,739` | `0,53 (44%)` | `0,940` | `0,948` | `+0,23` |
| `V1` — Lantai piksel luma/warna (6) | `0,674 ± 0,130` | `0,477 / 0,615` | `0,497` | `0,62 (44%)` | `0,584` | `0,710` | `+0,64` |
| `V2` — DINOv2 hero (warna) | `0,789 ± 0,134` | `0,459 / 0,903` | `0,556` | `0,45 (44%)` | `0,778` | `0,729` | `+0,37` |
| **`V4` — DINOv2 hero (*grayscale*, 0 warna)** | **`0,798 ± 0,124`** | `0,508 / 0,887` | `0,529` | `0,47 (44%)` | **`0,789`** | **`0,743`** | `+0,36` |
| `V3` — DINOv2 multi-stop (4 stop) | `0,881 ± 0,086` | `0,722 / 0,936` | `0,725` | `0,59 (56%)` | `0,860` | `0,895` | `+0,50` |
| `V6` — SigLIP 10 konsep *zero-shot* multi | `0,947 ± 0,062` | `0,702 / 0,974` | `0,693` | **`0,60 (78%)`** | `0,926` | `0,990` | `+0,35` |
| `V8` — SigLIP multi-stop (768) | `0,949 ± 0,054` | `0,774 / 0,973` | `0,758` | **`0,59 (78%)`** | `0,932` | `0,971` | `+0,35` |
| **`F2` — `full` + SigLIP multi (terbaik)** | **`0,968 ± 0,042`** | **`0,797 / 0,995`** | `0,765` | `0,56 (67%)` | **`0,956`** | **`0,976`** | **`+0,30`** |
| **`F4` — `static` + SigLIP hero (tanpa scroll)** | **`0,965 ± 0,043`** | **`0,794 / 0,992`** | `0,758` | `0,53 (44%)` | **`0,966`** | **`0,962`** | **`+0,27`** |
| `F5` — `full` + DINO multi + SigLIP multi | `0,959 ± 0,046` | `0,803 / 0,993` | `0,784` | `0,57 (56%)` | `0,946` | `0,962` | `+0,37` |

### B. Standalone Bersih (`51` kurasi vs `23` template situs utuh, 7 domain — tanpa admin & tanpa galeri doc)

| Lengan | CV AUC (`20×5`) | Min / Med sumber | Framer | MinSaaS | Light-only AUC | Dark-only AUC | `r(dark)` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `S1` — Struktural `static` (17) | `0,913 ± 0,086` | `0,790 / 0,958` | `0,784` | `0,50 (44%)` | `0,902` | `0,810` | `+0,17` |
| `S2` — Struktural `full` (22) | `0,922 ± 0,087` | `0,737 / 0,984` | `0,739` | `0,55 (56%)` | `0,913` | `0,887` | `+0,15` |
| `V1` — Lantai piksel luma/warna (6) | `0,558 ± 0,191` | `0,435 / 0,504` | `0,471` | `0,60 (44%)` | `0,411` | `0,637` | `+0,62` |
| `V7` — SigLIP hero (768) | `0,939 ± 0,088` | `0,732 / 0,970` | `0,739` | **`0,66 (89%)`** | `0,911` | `0,976` | **`+0,14`** |
| `V8` — SigLIP multi (768) | `0,951 ± 0,076` | `0,758 / 0,980` | `0,765` | `0,66 (67%)` | `0,927` | `1,000` | `+0,25` |
| **`F2` — `full` + SigLIP multi** | **`0,955 ± 0,072`** | **`0,773 / 0,993`** | `0,784` | `0,61 (67%)` | **`0,942`** | **`0,982`** | **`+0,22`** |
| **`F4` — `static` + SigLIP hero** | **`0,953 ± 0,063`** | **`0,808 / 0,983`** | **`0,817`** | `0,58 (56%)` | **`0,951`** | **`0,970`** | **`+0,17`** |

### C. Temuan Kunci yang Membantah Perancu & Menutup Celah `craft-v1`

1. **Bukan detektor *dark mode* atau warna:**
   - Lantai piksel luma/saturasi (`V1`) hanya mendapat **`0,558`** di *standalone* (`0,411` pada halaman terang).
   - **DINOv2 *grayscale* (0 warna)** justru sedikit **lebih tinggi** daripada DINOv2 berwarna (`0,798` vs `0,789` di all-generic; `0,668` vs `0,641` di standalone).
   - Di dalam **halaman *light-mode* saja** (`mean_luma > 0,5`), `F2` mencapai **`0,942–0,956`** dan `F4` mencapai **`0,951–0,966`** dengan korelasi *dark-mode* rendah (`r = +0,17..+0,22`).
2. **Menyelamatkan kurasi minimalis SaaS & `<100` elemen:**
   - `linear.app`: struktural `0,537` → SigLIP **`0,868`** / DINO **`0,845`** / Fusion **`0,759`**.
   - `resend.com`: `0,837` → **`0,914`**; `raycast.com`: `0,791` → **`0,902–0,954`**; `superlist.com`: `0,398` → SigLIP **`0,649`**; `brittanychiang.com`: `0,328` → DINO **`0,672`**; `overreacted.io`: `0,233` → SigLIP **`0,490`**.
   - **8 situs Awwwards `<100` elemen** (tidak pernah masuk latih): struktural `0,38` → **DINO `0,758` / SigLIP `0,721` / Fusion `0,629`**.
3. **Uji *zero-shot* kelas luar tetap bersih (dilatih hanya pada `51` vs `23` standalone):**
   - `control-a30` (4 halaman klise): rata-rata **`0,115`** (maks `0,132`) — 4/4 ditolak telak.
   - `admin` (11 halaman): rata-rata **`0,262`** (maks `0,448`) — 11/11 ditolak.
   - `doc-gallery` (5 halaman): rata-rata **`0,304`** (maks `0,382`) — 5/5 ditolak.

## 3. Cara Pemakaian Siap Pakai

Artefak bobot tersimpan di `models/craft-verifier-v2-multimodal.json` (~60 KB).

```bash
# 1. Multimodal fusion (default: siglip_full = trace.json + 4 screenshot)
npm run craft:score-visual -- runs/cohort-new/linear

# 2. Best-of-N reranker lintas kandidat
npm run craft:score-visual -- --rank runs/cohort75/cuberto runs/cohort-new/linear runs/cohort75/overreacted

# 3. Mode cepat tanpa scroll (s=0 DOM + 1 hero screenshot, Framer AUC 0,817!)
npm run craft:score-visual -- --recipe siglip_static_hero runs/cohort75/lume-land

# 4. Skor screenshot tunggal tanpa trace.json (visual-only)
npm run craft:score-visual -- experiments/taste-01/control/house-ui.png
```
