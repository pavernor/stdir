---
name: stdir-unattended-automation-rules
description: Aturan wajib untuk pekerjaan tanpa pengawasan di Pc-D (A30) — dicari dari kegagalan nyata, bukan niat baik. Baca ini sebelum menyusun perintah setelah restart server.
type: memory
created: 2026-12-01
tags: [stdir, otomasi, pelajaran, a30, post-mortem]
---

# Aturan otomasi tanpa pengawasan (pelajaran STDIR verifier-04)

Semua aturan di bawah berasal dari kegagalan nyata pada 30 Nov–1 Des 2026, di kode "perekat"
(satu baris perintah, skrip peluncur/penunggu) — bukan di kode eksperimen. Setiap kegagalan terjadi
kata perintah tidak diuji sebelum dilepas berjalan berjam-jam. **Setelah restart server, baca catatan
ini dan `experiments/verifier-01/PROTOCOL-04.md` sebelum menyusun perintah.**

## Aturan

1. **Jangan cari atau matikan proses dengan pola teks** (`pgrep -f`, `pkill -f`). Baris perintah sendiri
   memuat teks yang dicari → mencocokkan diri sendiri. Tulis PID saat meluncurkan (`echo $$ > x.pid`) dan
   matikan menurut PID/PGID dari berkas itu. Browser: `pgrep -u "$U" -x chrome` (nama eksak).
2. **Status antar-skrip lewat berkas penanda** yang namanya didefinisikan sekali (variabel), jangan diketik
   ulang. Bash: `${*// /-}` menerapkan substitusi per argumen — spasi penggabung tidak tersentuh;
   pakai `phases="$*"; ${phases// /-}`.
3. **Uji end-to-end sebelum pelepasan**, dengan konfigurasi mini: setiap cabang (lolos, gagal, timeout,
   GPU sibuk) harus pernah dijalankan sekali. Lalu periksa satu menit setelah peluncuran bahwa ia sampai
   ke keadaan pertama yang diharapkan.
4. **`timeout` menaruh anaknya di grup proses sendiri.** Mematikan grup rantai tidak mematikan probe yang
   sedang berjalan; matikan grup probe secara terpisah (menurut PID dari berkas).
5. **`/tmp` hilang saat restart.** Simpan skrip di repo; bangun ulang lingkungan virtual
   (`python3 -m venv /tmp/opencode/verifier-venv` + numpy, scikit-learn, torch cpu).
6. **Berkas `.ts` di luar pohon repo → CommonJS**: tidak ada `await` tingkat atas; bungkus `main()` asinkron.
7. **Jangan sunting skrip bash yang sedang berjalan** — bash membacanya bertahap.
8. **GPU bersama: cek suhu dan alasan throttle, bukan hanya VRAM.** A30: 89 °C = *software thermal slowdown*
   (`0x20`), batas operasi 90 °C. Util ≥ 80% dari proses pengguna lain → tunggu, jangan rebut.
   "VRAM kosong" ≠ "GPU kosong".
9. **Polarisasi resep diukur, bukan diasumsikan.** Resep ringan tanpa frame referensi identik pada halaman
   statis tetapi mengubah geometri halaman kurasi beranimasi (2/4) → ditolak. Validasi dulu, ambang ditulis dulu.

10. **Kaggle bukan lingkungan render GPU.** Dataset terpasang di `/kaggle/input/datasets/<pemilik>/<slug>`
    (bukan `/kaggle/input/<slug>`); arsip diekstrak otomatis saat unggah; WebGL jatuh ke `llvmpipe` (perangkat
    lunak — `libEGL_nvidia` tidak ada). Halaman statis identik dengan Pc-D, halaman beranimasi tidak (5/8).
    Jangan pernah mengunduh seluruh `/kaggle/working` buta-butaan (ribuan berkas → API dibatasi 429); simpan
    pemasang dan `node_modules` di `/kaggle/tmp`; ambil keluaran dengan `--file-pattern`. Di mesin asing,
    cetak keadaan lebih dulu (`find /kaggle/input`, versi Chrome), jangan berasumsi.

11. **Pekerja tanpa pengawasan tidak boleh berhenti permanen karena kondisi sementara** (GPU sibuk, panas):
    tunggu dan catat, sampai anggaran habis. Beri penanda unik per peluncuran, dan hapus penanda lama
    sebelum meluncurkan ulang. Berikan jalur **absolut** ke skrip latar (skrip sering `cd` lebih dulu).
    Tulis penunggu di bash (`read a b <<<"$OUT"`); zsh tidak memecah variabel tak dikutip.

## Post-mortem

| Kapan | Apa | Biaya |
|---|---|---|
| 30 Nov | `pkill -f` & `pgrep -f` mencocokkan perintah sendiri (3×, termasuk membunuh sesi SSH) | 3 putaran |
| 30 Nov | `sys.argv` ditimpa sebelum argumen dibaca → `--smoke` mati | run penuh tanpa uji |
| 30 Nov | Agregasi jatuh setelah 135 pelatihan (kunci kamus salah) | hasil hanya di log |
| 1 Des | `${*// /-}` → penanda `done-light compare`; orkestrator menunggu 5 jam | ≈ 4 jam GPU |
| 1 Des | Skrip `.ts` di `/tmp` pakai `await` tingkat atas | 1 putaran |
| 1 Des | `done`-penanda & penunggu tidak pernah diuji end-to-end | semua di atas |
| 1 Des | Kernel Kaggle v1: `apt-get update` sebagian gagal dianggap fatal | 1 putaran |
| 1 Des | Kernel Kaggle v2: jalur dataset `/kaggle/input/<slug>` keliru | 1 putaran |
| 1 Des | Unduh seluruh keluaran Kaggle (pohon Node) → API 429 | log tertunda >1 jam |
| 1 Des | Asumsi Chrome sama; Kaggle 158 vs Pc-D 154 | diperbaiki di v3 (154.0.8037.97) |
| 1 Des | Asumsi Kaggle merender dengan GPU; nyatanya `llvmpipe` | validasi 5/8, ~0,7 jam kuota |
| 2 Des | Pekerja berhenti permanen setelah 60 menit menunggu GPU orang lain; tak ada yang menjalankan ulang | **≈15 jam kampanye berhenti** |
| 2 Des | Peluncuran ulang memakai jalur antrean relatif (skrip `cd` dulu) → 0 baris → selesai | 1 putaran |
| 2 Des | Penanda `done-<tag>` sisa dari peluncuran gagal membuat penunggu baru kembali seketika | 1 putaran |
| 2 Des | Penunggu zsh: `set -- $OUT` tak memecah variabel → tak pernah berhenti lebih awal | penunggu mati |
