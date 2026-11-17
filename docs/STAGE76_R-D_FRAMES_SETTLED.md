# R-D — Kontrak Settle Frame Referensi (ambient / stabilitas / sticky-offset)

**Status:** implementasi R-D minimal (papan `docs/STAGE76_PAPAN.md` §3).
**Mandat:** kolom Unverified `reference: frames settled` KOSONG — setiap stop
berujung `stable` (tersertifikasi) atau `vacuous` jujur dengan alasan
terukur. BUKAN pengejaran PASS: lift 0,19–0,24 tidak disentuh (lantai noise,
bukan syarat v2). Kontrak ini dipakai ulang scene v2 sebagai dasar
sertifikasi skor visual (kapan frame boleh jadi bukti).

## 1. Baseline terukur (HEAD `be1d61d`)

| Situs | Stop bermasalah | Bukti (`trace.metadata.referenceFrames`) |
|---|---|---|
| locomotive | 0,5 | `last=0.9588` vs 0,995 — ambient NON-video (video sudah dimask) |
| lume-land | 0 | `last=0.9896` vs 0,995; floor ambient 0,9876 sudah teradopsi (catatan) tapi tetap unstable |
| lume-land | 1 | `offset did not stick (target 7769, actual 7650)` — dokumen menyusut 119px pasca-gulir |

4 dari 6 stop bermasalah ini sebenarnya hampir settle — klasifikasi yang
hilang membuat SELURUH situs dilaporkan "unverified" (ambigu).

## 2. Tiga kelas settle (BEKU)

| Kelas | Aturan (frozen) | Konsekuensi |
|---|---|---|
| `stable` | streak 3× ≥ ambang (0,995 stop 0 / `stabilityThreshold` stop lain) — perilaku lama | stop tersertifikasi; bukti visual sah |
| `ambient` | deadline habis TAPI seri similarity terakhir terbatas: **8 sampel terakhir, `max−min ≤ 0,01` dan `min ≥ 0,95`** | stop = **vacuous jujur** (`settleClass:'ambient'` + `ambientLevel/Amplitude`); klaim fidelitas situs tetap terblokir — tapi alasan DECISIVE, bukan unverified |
| `unstable` | tidak memenuhi keduanya | unverified (jarang; tetap jujur) |
| offset-adjusted | target gulir tak tercapai TAPI offset aktual = maxScroll saat beku (dokumen menyusut) | catat `offsetAdjusted:{target,actual}`; stabilitas diadili DI POSISI AKTUAL — bukan gagal lengan |

## 3. Konsumen (evaluator)

Check `reference: frames settled`:
- semua stop stable (termasuk offset-adjusted yang stable) → **pass**
  (detail mencatat penyesuaian offset);
- stop tak-stable TAPI semuanya berkelas `ambient` → **vacuous** dengan
  bukti per-stop (level + amplitudo) — kolom Unverified kosong, klaim
  fidelitas tetap terblokir (semantik vacuous §0 demo-contract);
- ada stop `unstable` tanpa kelas → **unverified** (perilaku lama).

## 4. Kriteria tutup R-D (dari papan)

1. Kolom Unverified kohor kohort75 **kosong** untuk kedua situs kasus —
   locomotive & lume-land dilaporkan settled atau vacuous-ambient jujur.
2. Protokol + ambang beku di dokumen ini; klasifikasi murni teruji unit.
3. Timebox: kontrak + implementasi + re-probe 2 situs + QA — tanpa
   perubahan arsitektur (fixed-stage = sesi terpisah, §4 papan).

## Log

- 2026-11-18 — Kelas & ambang dibekukan sebelum re-probe (pra-registrasi).
