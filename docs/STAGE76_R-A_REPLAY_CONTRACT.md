# R-A — Kontrak Replay Interaksi (gate scroll+visibility)

**Status:** implementasi R-A (papan `docs/STAGE76_PAPAN.md` §3).
**Prinsip:** rekaman interaksi tanpa konteks terkontrak membuat evaluator
dusta dua arah — PASS bisa berarti "kebetulan diklik di konteks yang cocok",
FAIL bisa berarti "gate tidak terpenuhi saat pengadilan", bukan defek
rekonstruksi. Scene v2 (state kamera/fase) memakai kontrak yang sama, hanya
pemicunya berbeda.

## 1. Yang sudah ada (baseline HEAD `c47ff0e`)

| Sisi | Yang ada | Lokasi |
|---|---|---|
| Produsen (plan) | state machine click-driven + burst sampler + validasi settle/drift/reproduksi | `src/probe/interactions.ts` |
| Produsen (discovery) | BFS graf otomatis, filter stabil, dedup pewarisan | `src/probe/discovery.ts` |
| Runtime | handler klik + replay frames per-keadaan (`data-behavior-state`) | `src/compiler/behavior-builder.ts` |
| Evaluator | verifikasi keadaan awal + telusur edge (BFS bila buntu), klik hit-test native, cek lompatan scroll | `src/eval/demo-contract.ts` |

**Yang hilang (= R-A):** konteks **scroll + visibility** tempat keadaan/edge
direkam tidak direkam dan tidak dikontrak. Replay menggulir ad-hoc
(`scrollIntoView`), hasil pengadilan bergantung pada konteks yang tidak
tercatat, dan gate-gagal terkonflasi dengan gagal interaksi. Bukti basi:
`runs/cohort-new/superlist/proof/contract.json` (2026-11-14, artefak pra-
`88cc1a9`) menampilkan 5 fail interaksi dengan detail format-lulus —
pengadilan lama tidak bisa dipercaya arah mana pun.

## 2. Kontrak gate (aditif — rekaman tanpa gate tidak berubah perilaku)

```ts
interface InteractionGate {
  scrollY: number;      // scrollY aktual (px, kanonik) saat rekam — kontrak §12-Celah-2
  anchorFrac: number;   // fraksi tengah kontrol terhadap tinggi viewport saat rekam (0–1)
  scopeRatio: number;   // rasio kotak scope terlihat di viewport saat rekam (0–1)
  controlRatio: number; // rasio kotak kontrol terlihat di viewport saat rekam (0–1)
  anchorId?: string;    // STAGE124: node id kontrol yang BENAR diukur untuk gate ini
}
```

- `InteractionRecording.initialGate?` — konteks keadaan awal; anchor pada
  kontrol yang diukur (`anchorId`). Rekaman lama tanpa `anchorId` memakai
  kontrol transisi pertama seperti sebelumnya. Jangkar eksplisit wajib karena
  opsi pertama discovery bisa sudah aktif (klik no-op) sehingga
  `transitions[0].controlId` berasal dari lokasi lain dan menggeser scope
  keluar viewport saat replay.
- `InteractionRecording.transitions[i].gate?` — konteks edge; diukur SETELAH
  pra-gulir kontrol dan SETELAH settle, SEBELUM klik (`anchorId` = kontrol edge).

**Ambang beku (tidak disetel per kasus):**

| Ambang | Nilai | Makna |
|---|---|---|
| `GATE_FRAC_TOL` | 0,15 | anchorFrac replay boleh menyimpang ≤ 0,15 viewport |
| `GATE_RATIO_TOL` | 0,15 | rasio terlihat replay ≥ rekam − 0,15 (floor 0; scope raksasa seperti pudding otomatis longgar) |
| settle | `settleScroll` (stabil 2 bacaan, 80 ms) + burst settle yang sudah ada | gulir → settle → ukur → baru klik |

## 3. Aturan produsen (perekaman)

1. Gate diukur, bukan diasumsikan: `scrollY`, `anchorFrac`, `scopeRatio`,
   `controlRatio` dibaca dari halaman pada momen perekaman.
2. Gate dicatat untuk keadaan awal dan SETIAP edge.
3. Perekaman ulang pada fresh-load harus menghasilkan gate yang setara
   (anchorFrac ± 0,15) — kalau tidak, situs itu sendiri non-deterministik dan
   dilaporkan apa adanya.

## 4. Aturan konsumen (evaluator) — urutan keputusan mengikat

1. **Bangun ulang konteks**: gulir relatif agar `anchorFrac` tercapai
   (clamp ke [0, maxScroll]), settle, ukur ulang.
2. **Gate diadili sendiri**: gate tidak terpenuhi (kontrol hilang, anchor
   tak tercapai karena dokumen kandidat lebih pendek, rasio terlihat kurang)
   → check edge/keadaan = **`unverified`** dengan alasan terukur — BUKAN
   `fail`. Abstain jujur keluar dari jalur pengadilan interaksi.
3. **Gate terpenuhi** → klik + verifikasi seperti sebelumnya (runtime state,
   nilai tercatat, tanpa lompatan scroll). Detail check membawa bukti gate.
4. **Legacy**: graf tanpa gate mempertahankan jalur lama persis
   (`scrollIntoView` + klik) — jaminan aditif, pola §14 pin-progress.

## 5. Kriteria tutup R-A (dari papan) — HASIL

1. **Kontrak + implementasi** ✅ — komit `88fd7d5` (kontrak+produsen+konsumen),
   `fa6d335` (test e2e + perbaikan arah delta gulir yang tertangkap test),
   `bc9f1ec` (detail jujur: diffBehavior memakai toleransi sameBehavior).
2. **Bukti pasangan 2× fresh-load** ✅ (`runs/stage76-ra-summary.json`;
   artefak `runs/stage76/*/contract.ra{1,2}.json`):

   | Situs | Gate terekam | Gate dibangun ulang | Signature kanal interaksi 2× | Hasil edge |
   |---|---|---|---|---|
   | superlist | 4/4 edge + initialGate | y=4939, frac=0,50, cr=1,00 (identik 2×) | **identik** | 2 PASS, 2 FAIL (reproduktibel, jujur) |
   | pudding-ew | 2/2 edge + initialGate | y=20611, frac=0,50, cr=1,00 (identik 2×) | **identik** | 2/2 PASS |

3. **Kalibrasi-delta** ✅ — ref-two26 (tanpa interaksi tergate): verdict
   pass → pass, daftar check identik, 0 delta; jalur legacy (graf tanpa
   gate) terkunci di test e2e (perilaku lama persis).

## 6. Temuan bukti (jujur, tidak disembunyikan)

- **superlist — defek nyata yang dulunya tersembunyi:** edge `s0→s1` dan
  `s0→s2` gagal reproduktibel karena `elem_73/74.height` **89,1094px
  (terekam) → 119px (live)** — kartu teks yang tingginya bergantung fase
  (trace referensi sendiri mencatat 119px pada pass probe). Sebelum R-A,
  artefak basi pra-`88cc1a9` menampilkan 5 fail tanpa alasan terbaca.
  Klasifikasi: defek kanal layout/kinetik `[v1]` pada superlist — BUKAN
  cacat gate/replay. Pasca-`bc9f1ec`, detail fail hanya menampilkan
  pelanggaran nyata (derau sub-piksel 1/64px tidak lagi menggélap).
- **pudding-ew — varians discovery dilaporkan jujur:** graf `auto-0`
  (2 edge) ter-reproduce di 2 dari 3 perekaman; satu perekaman menghasilkan
  0 graf (klaster `story` skip **"diff too broad (38)"** — animasi mid-flight
  saat sampling) dan kanal melapor `not-applicable` dengan bukti skip
  lengkap. Sesuai kontrak: nihil-terukur dilaporkan, tidak dibungkam.

## 7. Batas klaim pasca R-A

- Gate menjamin *konteks pengadilan deterministik*, bukan kebenaran visual:
  skor fidelitas tetap milik kanal visual-diff.
- Situs dengan interaksi yang hanya hidup di luar jendela gate tercatat
  `unverified` per edge — kolom ini HARUS dilaporkan, tidak boleh
  dibungkam (pola jujur vacuous §5 papan).
- Discovery interaksi pada situs hidup tetap bisa bervariasi antar-muat
  (kasus pudding §6); kontrak menuntut variasi ini dilaporkan dengan bukti
  skip, bukan disamarkan.

## Log

- 2026-11-17 — Kontrak dibekukan bersama implementasi R-A; ambang §2
  dibekukan sebelum bukti dijalankan (pra-registrasi).
- 2026-11-18 — Kriteria tutup terpenuhi (§5): bukti pasangan superlist &
  pudding-ew deterministik 2× dengan gate 100% terpasang; kalibrasi-delta
  two26 nol; temuan jujur §6 dicatat.
