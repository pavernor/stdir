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

## 4. Kriteria tutup R-C (dari papan)

1. Arm waktu memakai replay deterministik dari spec (satu sumber rumus
   `startPx` dengan runtime) ✅ di commit implementasi.
2. **cuberto 2× fresh-load**: hasil time-arm stabil antar-run; 14 fail
   pra-R-C terurai jujur (pass via replay / unverified konteks / fail nyata).
3. `played:false` tidak lagi otomatis fail: konteks mustahil → unverified;
   konteks terbangun tapi tetap mati → fail nyata.

## Log

- 2026-11-18 — Protokol dibekukan sebelum bukti dijalankan (pra-registrasi).
