# R-C — Kontrak Time-Arm Deterministik (`played:false`, cuberto 14×)

**Status:** implementasi R-C (papan `docs/STAGE76_PAPAN.md` §3).
**Prinsip:** lengan visual sudah deterministik (jadwal sintetis +
pumpUntilIdle — `aab4493`, `dcae2ed`); lengan waktu belum. Verifikasi yang
membaca `__stdirRuntime.timeTracks.played` sekali di akhir sesi bergantung
pada konteks gulir kebetulan: ScrollTrigger `once:true` tidak pernah
menyala bila halaman dibuka di posisi yang sudah melewati start — 14 fail
time cuberto terdokumentasi sebagai varian pemuatan (`c41a140`). Itu
evaluator dusta arah kedua: animasi sah diadili gagal karena konteks replay.

## 1. Baseline terukur (HEAD `0ab0bab`, cuberto `contract.rb1.json`)

69 check time: 55 pass, **14 fail — semuanya `played:false, complete:false`**
(`elem_398/translateY`, `elem_423..525/opacity|translateY`). Runtime
(`src/compiler/behavior-builder.ts`): track `load` diputar segera; track
`scroll` = `ScrollTrigger.create({ once: true, onEnter: play })` dengan
`start = progress × maxScroll` (px kanonik, sama dengan kontrak §12-Celah-2).

## 2. Protokol replay time-arm (BEKU)

Untuk setiap `spec.timeTracks[]`, evaluator mengadili dengan urutan keputusan
mengikat (disiplin yang sama dengan gate R-A):

1. **Konteks dibangun ulang secara deterministik**: untuk track `scroll`
   yang belum `played`, gulir ke `startPx = trigger.progress × maxScroll`
   (rumus runtime yang PERSIS), dari atas (startPx − 200) lalu turun melewati
   start (startPx + 120), settle, tunggu `durationMs + delayMs + 500`.
2. **Reachable & dimainkan setelah replay** → `pass` (dengan bukti
   `replayed:true`).
3. **Reachable tapi tetap tidak dimainkan/diselesaikan setelah replay** →
   `fail` — ini defek nyata (trigger mati / durasi overran), bukan konteks.
4. **Konteks mustahil** (elemen hilang di halaman kandidat; `startPx` di luar
   [0, maxScroll]; progress ≥ 1 dengan rentang nol yang tidak terjangkau) →
   **`unverified`** — abstain jujur, BUKAN fail kanal.
5. **Track `load` yang tidak `played`** → `unverified` dengan alasan
   konteks-muat (protokol replay tidak bisa mengulang muat halaman dalam
   sesi yang sama; dilaporkan jujur, bukan fail).
6. Track yang sudah `played && complete` → `pass` langsung tanpa replay.

**Ambang beku:** ofset atas 200 px, ofset tembus 120 px, tenggang tunggu =
`durationMs + delayMs + 500 ms`, settle = `settleScroll` (stabil 2 bacaan,
80 ms) — satu sumber rumus dengan runtime (`startPx`), bukan dua.

## 3. Kenapa ini jembatan ke v2

Timeline/raf sintetis adalah tulang punggung scrub scene (scroll ≠ timeline
kamera). Kontrak "pemicu dijadwalkan ulang secara deterministik dari spec"
adalah bentuk primitif dari replay fase scene: konteks (scroll ATAU waktu)
dibangun ulang, baru keadaan diadili. R-A mengontrakkan konteks gulir;
R-C mengontrakkan konteks waktu.

## 4. Kriteria tutup R-C (dari papan) — HASIL

1. **Replay deterministik satu sumber rumus** ✅ — komit `9cc409c` (+fix
   tipe test); rumus pemicu identik dengan runtime (`startPx = progress ×
   maxScroll` untuk rentang nol; `'top 92%'` elemen untuk progress < 1).
2. **cuberto 2× fresh-load** ✅ (`runs/stage76/cuberto/contract.rc{1,2}.json`):

   | Kanal waktu pra-R-C | Pasca-R-C |
   |---|---|
   | 69 check: 55 pass, **14 fail (`played:false`)** | **68/68 pass via replay deterministik, identik 2×** |

   Fail keseluruhan cuberto **16 → 2**; dua fail sisa = stop visual 0,00 &
   0,25 (lift < ambang — defek kanal visual pra-ada, bukan kanal waktu).
   Hipotesis `c41a140` ("14 fail time = varian pemuatan") terkonfirmasi
   mekanistik: konteks gulir verifikasi tidak pernah MEMASUKI pemicu
   (`once:true` tidak menyala bila halaman dibuka sudah melewati start).
3. **`played:false` tidak lagi otomatis fail** ✅ — empat kasus kontrak
   terkunci di test e2e: pass via replay / fail nyata (trigger mati meski
   konteks terbangun) / unverified konteks-muat (track `load`) /
   unverified target-hilang.
4. **Kalibrasi-delta two26** ✅ — pass → pass; satu-satunya delta adalah
   check baru R-B (aditif); nol perubahan status pada check lama
   (`two26-calibration.rc.json`).

## 5. Batas klaim pasca R-C

- Replay time-arm mengonstruksi konteks pemicu; ketepatan *isi animasi*
  (durasi/ease sampel) tetap milik kanal KTF-time (`timearm-verify.ts`).
- Track `load` yang gagal termainkan = unverified konteks-muat — kolom ini
  HARUS dilaporkan (pola jujur §5 papan), tidak boleh dihitung fail maupun
  pass.
- Replay menunggu `durationMs + delayMs + 500` — animasi yang lebih lambat
  dari rekaman teradili fail nyata dengan alasan "belum selesai dalam
  tenggang".

## Log

- 2026-11-18 — Protokol dibekukan sebelum bukti dijalankan (pra-registrasi).
- 2026-11-18 — Kriteria tutup terpenuhi (§4): 14 fail cuberto terurai jujur
  menjadi 0 fail kanal waktu (68/68 pass via replay, deterministik 2×);
  kalibrasi two26 nol delta.
