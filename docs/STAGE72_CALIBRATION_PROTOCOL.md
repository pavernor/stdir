# Tahap 7.2 — Protokol Kalibrasi & Promosi Kanal (PRA-REGISTRASI)

**Status:** protokol dikunci sebelum situs held-out baru direkam. Berkas ini
adalah pra-registrasi: aturan, mutasi, ambang, dan kriteria promosi **tidak
boleh diubah** setelah data held-out dilihat. Jika perubahan diperlukan,
versi protokol dinaikkan dan status situs yang sudah diuji dicatat.

**Klarifikasi v1.1 (sebelum held-out, hasil dev sudah ada):**
- Injeksi M1a/M2/M3/M4/M5a hanya berlaku pada **sumber kanonik**; arm legacy
  adalah kontrol (mode legacy tidak memiliki layer).
- Mutasi rect host memakai **koordinat kandidat sendiri**, bukan koordinat
  referensi (probe kandidat bisa berada di state scroll berbeda).
- M4 hanya berlaku bila geometri loading ≠ ready di referensi (media tunggal
  dengan poster-atribut memiliki rect yang sama → tidak dapat diuji).
- C2: subsample 1/2 harus tetap terukur & senyap; subsample 1/3 boleh menjadi
  UNMEASURED (kategori tersendiri, bukan false positive).

**Tanggal:** 2026-09-25
**Pendamping:** `docs/MEDIA_LIFECYCLE_PLAN.md` §3.6–3.7,
`runs/stage7/verification.json` (audit 7.1), `runs/stage72/calibration.json`.

---

## 1. Tujuan & ruang lingkup

Menetapkan bukti minimum agar kanal diagnostik media dapat **mempromosikan**
diri dari MEDIUM (diagnostik) menjadi gate yang memblokir PASS — atau
dipertahankan sebagai diagnostik jika bukti tidak cukup.

Kanal yang dikalibrasi:

| Kanal | Severity saat ini | Definisi operasional |
|---|---|---|
| `MEDIA_HOST_MISALIGNMENT` | HIGH (sudah gate) | max\|Δ_gen(host−content) − Δ_ref(host−content)\| > 3 px |
| `MEDIA_CONTENT_MISSING` | HIGH (sudah gate) | host bertanda `data-media-host` tanpa layer content pada mode canonical |
| `MEDIA_PHASE_CONFLATION` | MEDIUM | host kandidat ≈ geometri loading referensi dan ≠ geometri ready |
| `MEDIA_MOTION_DECOUPLING` | MEDIUM | coupling kandidat > max(2 px, coupling referensi + 2 px) pada grid progress bersama, **dengan kedua sisi terukur** |
| `MEDIA_FALLBACK_UNAVAILABLE` | MEDIUM | layer poster tidak ada pada mode canonical. **Cakupan klaim: ketiadaan layer, bukan kegagalan pemuatan gambar.** |

Kategori keluaran yang diakui: **PASS** (terbukti), **FAIL** (pelanggaran
terukur), **UNMEASURED** (bukti tidak cukup). UNMEASURED **bukan** PASS dalam
hitungan apa pun (termasuk cakupan promosi).

---

## 2. Definisi kasus

### 2.1 Kasus benar (harus menyala)
Dibangkitkan sebagai mutasi deterministik pada trace kandidat dev-set
(operasi pada elemen target saja; elemen lain dibiarkan):

| Kode | Mutasi | Kanal yang harus menyala |
|---|---|---|
| M1a | rect host digeser +84 px pada sumbu y | `MEDIA_HOST_MISALIGNMENT` |
| M2 | elemen content (id asli atau `__content`) dihapus | `MEDIA_CONTENT_MISSING` |
| M3 | keberadaan poster dihapus (layer `__poster`/poster dihapus; untuk native: atribut `mp` dihapus) | `MEDIA_FALLBACK_UNAVAILABLE` |
| M4 | rect host diubah ke rect loading (poster) referensi | `MEDIA_PHASE_CONFLATION` |
| M5a | trajektori `lm` content diberi gerak independen +60 px (linear terhadap progress) | `MEDIA_MOTION_DECOUPLING` |

### 2.2 Kontrol (harus senyap)
| Kode | Kontrol | Ekspektasi |
|---|---|---|
| C0 | trace kandidat dev-set tanpa mutasi | senyap (semua kanal) |
| C1 | mutasi di bawah ambang: host +2 px | senyap (HOST_MISALIGNMENT) |
| C2 | sampling berbeda: states di-subsample ½ dan ⅓ | senyap (MOTION_DECOUPLING) |
| C3 | offset relatif konstan (inset statis): `lm` content +30 px konstan | senyap (MOTION_DECOUPLING) |
| C4 | arm legacy eksplisit (tanpa marker) | senyap (semua kanal media) |

### 2.3 Kasus tidak terukur (UNMEASURED, bukan PASS/FAIL)
| Kode | Mutasi | Ekspektasi |
|---|---|---|
| U1 | states content dikosongkan | motion pair = UNMEASURED (coverage turun) |
| U2 | readiness referensi UNOBSERVED/TIMEOUT | kanal media diagnostic-only (`gate_eligible=false`) |

---

## 3. Ambang (tetap; tidak diubah setelah held-out dilihat)

- `HCError` (host↔content, diferensial): **≤ 3 px** menyala; ≤ 2 px dianggap
  memenuhi sasaran kualitas (dilaporkan, bukan gate).
- Motion coupling: **≤ 2 px per langkah grid** (12 titik, interpolasi linear).
- Cakupan minimum untuk **promosi**: motion **≥ 0,8 pasangan terukur** pada
  dev-set canonical; HC = 1,0; phase = 1,0 (rect-based).
- Noise floor motion dari replikasi **belum** diestimasi; ambang 2 px adalah
  ambang tetap dan harus disebut demikian dalam paper.

---

## 4. Kriteria promosi (per kanal, ditetapkan sebelum held-out)

Kanal boleh dipromosikan dari MEDIUM → gate HV (memblokir PASS) **hanya jika
seluruhnya terpenuhi** pada dev-set **dan** held-out:

1. **Sensitivitas:** ≥ 90% mutasi kasus-benar terdeteksi (dinyalakan dengan
   tipe kanal yang benar), dan setiap kode mutasi M* terwakili ≥ 1 sumber.
2. **Spesifisitas:** 0 false positive pada seluruh kontrol C0–C4.
3. **Cakupan:** memenuhi cakupan minimum §3 pada sumber canonical dev-set.
4. **Determinisme:** dua eksekusi identik (tanpa perbedaan numerik).
5. **Non-regresi:** gate lama tidak berubah perilaku (COLLINS tetap PASS;
   audit 7.1 tetap 12 PASS + 1 UNMEASURED kecuali cakupan motion naik).
6. **UNMEASURED dihitung terpisah:** kanal dengan pasangan UNMEASURED di atas
   1 − cakupan minimum tidak dapat dipromosikan; promosi parsial tidak
   diizinkan (seluruh media host harus tercakup atau kanal tetap diagnostik).

Keputusan akhir per kanal: `PROMOTE` | `RETAIN_DIAGNOSTIC` |
`BLOCKED_UNMEASURED`. Kanal HIGH yang sudah gate hanya boleh **diturunkan**
jika spesifisitasnya gagal pada held-out (dicatat sebagai anomali).

---

## 5. Prosedur eksekusi

**Fase A — Dev-set (sekarang, sebelum situs baru):**
1. Jalankan `npx tsx scripts/stage72-calibrate.ts` pada sumber dev:
   COLLINS, foodnia, moremedia-r (canonical) + arm legacy sebagai kontrol.
2. Hasil: `runs/stage72/calibration.json` + `summary.md` (confusion matrix per
   kanal: terdeteksi / terlewat / false positive / tidak terukur).
3. Keputusan dev-set per kanal ditulis, **tanpa** mengubah ambang/mutasi.

**Fase B — Pembekuan:**
4. Bekukan kode, ambang, dan aturan: tulis `runs/stage72/protocol-lock.json`
   berisi commit hash, sha256 protokol + konstanta ambang + file evaluator
   kunci. Setelah pembekuan, perubahan apa pun membatalkan status held-out.

**Fase C — Held-out (setelah pembekuan):**
5. Rekam situs baru yang **belum dipakai memperbaiki metode** dengan sensor v3;
   target komposisi: ≥ 1 custom media (mux/player/web component), ≥ 1 shadow
   DOM, sisanya native/static. Situs dev (COLLINS, foodnia, moremedia-r,
   fixture) dikecualikan.
6. Evaluasi arm kanonik vs legacy + jalankan kalibrasi/verifikasi yang sama.
7. Situs yang memerlukan perbaikan kode berpindah menjadi data pengembangan;
   held-out diganti dengan situs baru.

**Fase D — Promosi:**
8. Promosikan kanal satu per satu sesuai §4; yang gagal tetap diagnostik.
9. Tulis hasil akhir untuk paper setelah Fase C selesai; bagian metode,
   arsitektur, dan protokol eksperimen boleh ditulis paralel dengan Fase C.

---

## 6. Fase A — hasil dev-set (bukan bagian aturan)

Sumber: COLLINS, foodnia, moremedia-r (kanonik) + dua arm legacy sebagai
kontrol. Artefak: `runs/stage72/calibration.json`, `summary.md`.

| Kanal | injected | detected | missed | false positive | unmeasured | cakupan | keputusan dev |
|---|---|---|---|---|---|---|---|
| `MEDIA_HOST_MISALIGNMENT` | 3 | 3 | 0 | 0 | 0 | HC 1,0 | `MAINTAIN_GATE` |
| `MEDIA_CONTENT_MISSING` | 3 | 3 | 0 | 0 | 0 | HC 1,0 | `MAINTAIN_GATE` |
| `MEDIA_PHASE_CONFLATION` | 1* | 1 | 0 | 0 | 0 | 1,0 | `PROMOTE_CANDIDATE`** |
| `MEDIA_MOTION_DECOUPLING` | 3 | 3 | 0 | 0 | 6*** | foodnia 0,214 | `BLOCKED_UNMEASURED` |
| `MEDIA_FALLBACK_UNAVAILABLE` | 2* | 2 | 0 | 0 | 0 | 1,0 | `PROMOTE_CANDIDATE`** |

\* M4/M3 hanya berlaku bila referensi punya geometri poster berbeda / layer
poster; foodnia (poster tak ada) = N/A, bukan miss.
\** Kandidat promosi tetap menunggu Fase C (held-out) sesuai §4.
\*** 6 UNMEASURED = C2(1/3) dan U1 yang memang dirancang UNMEASURED, bukan
kegagalan deteksi.

**Blocker utama:** cakupan motion foodnia 3/14 (sampling keyframe kandidat
untuk elemen besar/off-screen). Sesuai §4.6 kanal motion tetap diagnostik
sampai cakupan memenuhi syarat. Keputusan ini dicatat di
`runs/stage72/protocol-lock.json` (v1).

## 7. Fase C/D — hasil held-out & keputusan promosi

**Held-out (lock v1):** `mux-home` (custom + shadow media; 6 custom, 23 shadow,
readiness 5/5) dan `written-in-the-stars` (10 native video, readiness 10/10);
identitas digest penuh divalidasi (0 masalah), determinisme dua eksekusi
identik, `newNormalizedTargets = 0` di kedua situs (normalisasi audit
tag-insensitive + layer→host), satu residual collision di
written-in-the-stars diklasifikasi sebagai kelas F2 lama (svg/canvas kotak,
ada di kedua arm, bukan regresi lifecycle). Artefak:
`runs/stage72/heldout/{selection.json, verification.json, summary.md}`.

| Kanal | held-out injeksi | deteksi | FP | cakupan | keputusan |
|---|---|---|---|---|---|
| `MEDIA_HOST_MISALIGNMENT` | 2 | 2 | 0 | HC 1,0 | gate dipertahankan |
| `MEDIA_CONTENT_MISSING` | 2 | 2 | 0 | HC 1,0 | gate dipertahankan |
| `MEDIA_PHASE_CONFLATION` | 0 (tidak berlaku) | — | 0 | — | **UNMEASURED → diagnostik** |
| `MEDIA_MOTION_DECOUPLING` | 2 | 2 | 0 | mux 0,438 / others 0,8 | **diagnostik** (lock v1 rule, dev coverage gagal) |
| `MEDIA_FALLBACK_UNAVAILABLE` | 2 | 2 | 0 | 1,0 | **PROMOTED** (MEDIUM → HIGH) |

Promosi diformalkan sebagai lock v2 (`runs/stage72/protocol-lock.json`,
`scripts/stage72-lock.ts`); artefak held-out dihitung di bawah lock v1 dan
tetap sah. Perubahan severity `MEDIA_FALLBACK_UNAVAILABLE` memblokir PASS
hanya bila readiness referensi teramati (gate_eligible).

## 8. Tahap 7.3 — audit hardening (setelah audit eksternal Fase C/D)

**Determinisme = dua eksekusi PENUH, bukan dua panggilan fungsi.**
`scripts/stage72-replay-check.py` menjalankan ulang rantai penuh (recompile →
probe → evaluate) dan membandingkan hash konten (field volatil dibuang).
Hasil: **generator deterministik** (komponen & kinetics byte-identik di semua
arm/situs) tetapi **probe tidak** — candidate trace berbeda pada jumlah aset
media (124 vs 121), tinggi beberapa elemen, dan EPR edges; laporan/summary ikut
berbeda. Menurut kriteria §4.4, **promosi `MEDIA_FALLBACK_UNAVAILABLE`
DICABUT** (kembali MEDIUM diagnostik). Artefak: `runs/stage72/heldout/replay.json`.

**Collision = identitas pasangan + predikat terukur.** Target collision kini
`tag#idA+tag#idB` (urutan diabaikan). Klasifikasi residual tidak lagi berupa
string tetap: `classifyCollision()` memakai predikat terukur — kedua node
referensi elemen tergantikan (svg/canvas/picture), kandidat merender keduanya
sebagai img, rasio aspek berubah >0,5, dan kedua id ada di arm legacy. Selain
itu → `REVIEW_REQUIRED` (tidak dianggap F2 otomatis). Hasil held-out:
`q0.1.3.3.0+q0.1.3.4.0` → `F2_REPLACED_ASPECT`; `reviewRequired = 0`.

**Arm eksplisit.** `evaluateV3(ref, cand, { expectedArm })` (env `EVAL_ARM`) —
kandidat arm kanonik tanpa marker `data-media-host` memunculkan
`MEDIA_ARM_INVALID` (HIGH), bukan jatuh ke jalur legacy yang tidak dihukum.
Test 30 mengunci perilaku ini.

**Motion mencakup transform.** `motionCouplingOf` kini menambahkan `ax.t`
elemen sendiri di atas akumulasi `lm` leluhur; Test 29 memastikan decoupling
transform-only menyala dan ax yang sama tetap senyap. `media-poster-image`
diakui sebagai poster layer (Test 7).

**Lock v3:** SHA-256 penuh (bukan prefiks), cakupan berkas diperluas (probe,
sensor, bridge, runner replay/held-out, package-lock), versi runtime dicatat,
dan guard monotonis menolak penulisan versi lebih rendah tanpa `--force`.
Identitas held-out membawa provenance commit + lock version per arm.

**Ditunda (langkah berikutnya, di luar 7.3):** (a) readiness per-media
(`vr/vn/ic`) + default trace lama `UNOBSERVED` — butuh re-record referensi;
(b) situs held-out tambahan termasuk custom media non-Mux dan situs dengan
geometri loading ≠ ready; (c) perbaikan kanal report-quality
(VIEWPORT_ANCHOR_INVERSION, ALIGNMENT_DRIFT, appearance, F2).

## 9. Tahap 7.4 — readiness per media (implementasi)

**Observasi.** Sensor ekstensi dan probe kandidat merekam readiness per elemen
media: video `vr` (readyState) + `vn` (networkState), gambar `ic` (complete);
host atomik mengambil nilai dari video di shadow. Bridge meneruskan ketiganya
ke trace `vr/vn/ic`.

**Gating per pasangan.** `entryReadiness()` memetakan elemen SUMBER referensi:
- `OBSERVED` — terukur dan siap (video readyState ≥ 2, img complete);
- `UNOBSERVED` — terukur tetapi belum siap;
- `UNMEASURED` — trace lama tanpa field readiness.

Violation media dari pasangan non-OBSERVED tetap dilaporkan dengan flag
`ungated: true` dan **tidak memblokir PASS**; verdict hanya memakai violation
ber-`readiness OBSERVED`. Trace tanpa `environment.media` kini default
**UNOBSERVED** (sebelumnya OBSERVED implisit). Test 31 mengunci ketiga jalur.

**Held-out refresh (lock v4).** Dua situs direkam ulang dengan sensor baru,
rantai penuh dijalankan ulang: mux-home `readiness = 13 OBSERVED / 3
UNOBSERVED`, written-in-the-stars `10 OBSERVED`; `newNormalizedTargets = 0`,
`newCollisions = 0`, `reviewRequired = 0`, mutasi konsisten. Keputusan kanal
tidak berubah (fallback tetap diagnostik karena replay nondeterministik pada
v3). Dev references (COLLINS/foodnia/moremedia) **belum** direkam ulang → pasangan
dev masih `UNMEASURED` (ungated); ini langkah berikutnya.

## 9a. Tahap 7.4-dev — re-record dev & kalibrasi ulang (lock v5)

**Prosedur.** Driver reproducible `scripts/stage74-dev-rerecord.sh` per situs:
rekam sensor v3 (`config/cft.yaml` — Chrome for Testing; Chrome branded
mengabaikan `--load-extension`) → `legacy_bridge.py` → `src/dsl/run.ts` →
spec legacy via `scripts/strip-canonical-media.mjs` (field kanonik dilepas,
generator kembali ke jalur P0) → compile kedua arm → eval kedua arm
(`EVAL_ARM` eksplisit). Artefak lokal:
`runs/{site,demo,eval}-stage74/` (tidak di-track; provenance via hash di
`calibration.json`), kecuali `runs/stage72/`.

**Hasil re-record:** collins 314 frame · moremedia-r 309 · foodnia 967
(docHeight 60238 utuh, 0 frame drop). Readiness **5/5 sumber OBSERVED** —
collins 2, foodnia 16, moremedia-r 5 pasangan; 0 UNMEASURED → **gate dev
aktif kembali**.

| Kanal | injeksi | deteksi | FP | cakupan | keputusan dev (v5) |
|---|---|---|---|---|---|
| `MEDIA_HOST_MISALIGNMENT` | 3 | 3 | 0 | HC 1,0 | `MAINTAIN_GATE` |
| `MEDIA_CONTENT_MISSING` | 3 | 3 | 0 | HC 1,0 | `MAINTAIN_GATE` |
| `MEDIA_PHASE_CONFLATION` | 1 | 1 | 0 | 1,0 | `PROMOTE_CANDIDATE`* |
| `MEDIA_MOTION_DECOUPLING` | 3 | 2 | 0 | foodnia 0,188 | `BLOCKED_UNMEASURED` |
| `MEDIA_FALLBACK_UNAVAILABLE` | 2 | 2 | 0 | 1,0 | `PROMOTE_CANDIDATE`* |

\* Kandidat promosi tetap menunggu held-out sesuai §4; fallback tetap
diagnostik hukuman replay v3.

**Catatan jujur v5:** (1) M5a (+60px motion independen) SILENT pada pasangan
collins baru — sensitivitas motion dev 2/3; situs collins bergeser sejak
rekaman sebelumnya (308→305 elemen, docHeight +2px), lingkungan pengukuran
identik (1911×988, layout 1896). Kanal motion tetap diagnostik lewat aturan
cakupan yang sudah diregistrasi. (2) Verdict situs live kini membawa 2
violation report-quality (ALIGNMENT_DRIFT + COMPOUND_MEDIA_COLLISION) yang
identik di kedua arm — bukan kanal lifecycle (media violations kosong); track
perbaikan terpisah, sejajar keluhan mux-home. (3) Perbaikan harness dibekukan
bersama v5: verifier held-out membaca referensi dari identity (bukan path
rekaman era-7.3 yang tanpa readiness), dan kalibrasi merekam readiness per
sumber di `calibration.json`.

## 10. Yang TIDAK diklaim protokol ini

- `MEDIA_FALLBACK_UNAVAILABLE` tidak mengukur durasi/opasitas eksposur maupun
  keberhasilan pemuatan poster (butuh sinyal probe baru: `naturalWidth`/
  `complete` per layer). Jika ingin diklaim, buat kanal baru + mutasi baru dan
  naikkan versi protokol.
- Motion noise floor dari replikasi belum diestimasi.
- Cakupan custom/shadow held-out belum ada di kohor lama; Fase C harus
  merekamnya, bukan menyimpulkannya dari COLLINS.
