# verifier-02 — uji arsitektur: pooling sadar-distribusi (dibekukan sebelum pelatihan)

Ditulis 2026-11-30, sebelum pelatihan pertama untuk uji ini. Tidak diubah setelah melihat hasil.

## Pertanyaan

Pada data yang sama (34 halaman), apakah jarak 0,14–0,16 antara DeepSets dan pembanding linear
disebabkan oleh arsitektur — atau murni oleh data?

Alasan mencurigai arsitektur: semua fitur pembanding adalah statistik distribusi (rentang ukuran tipe,
variasi tinggi kartu, entropi ukuran, variasi jarak). Pooling DeepSets hanya mean, max, dan simpangan
bau per saluran — statistik itu sulit dibentuk darinya.

## Yang diuji

Tiga lengan, semuanya pada himpunan utama yang sama, lipatan menurut domain yang sama (5 × benih
{0, 1, 2}), sampel uji yang sama, anggaran latih yang sama (≤400 epoch, kesabaran 60, Adam lr 1e-3):

| Kode | Nama | Pooling | Parameter (perkiraan) |
|---|---|---|---|
| A0 | DeepSets (referensi, diulang dalam proses yang sama) | mean, max, simpangan baku | 77,6 ribu |
| A1 | Quantile-φ | 7 kuantil (0, 10, 25, 50, 75, 90, 100%) tiap saluran, setelah φ | ≈143 ribu |
| A2 | Quantile-raw | 7 kuantil pada 24 fitur mentah, tanpa φ | ≈30 ribu |

Pembanding linear (13 fitur tesis) dihitung ulang di setiap lipatan sebagai garis atas.

## Uji utama (satu saja)

Selisih berpasangan Δ = AUC(A1) − AUC(A0) pada 15 pasangan benih × lipatan, uji pada halaman yang tak terlihat,
negatif campuran kuat.

| Hasil | Keputusan |
|---|---|
| Δ ≥ +0,05 **dan** interval 95% (t, df = 14) tidak memuat 0 | Arsitektur adalah kendala |
| Δ < +0,02 | Arsitektur bukan kendala utama → data |
| lain | Tak tentu |

## Sekunder (dilaporkan apa adanya)

- **A1 terhadap pembanding:** selisih ≤ 0,02 = "menyusul"; ≥ 0,05 = "masih tertinggal".
- **A2:** bila ≈ pembanding (≤ 0,02), pooling distribusi saja sudah cukup.
- **Perpindahan** (24 halaman resep lama, tak pernah dilatih) untuk A1: ≥ 0,85 lulus, < 0,75 gagal.
- **Leave-one-operator-out** untuk A1: ≥ 4 dari 6 operator dengan AUC ≥ 0,75 = "generalisasi melewati operator".
- **Kontrol generik** (4 halaman, tak pernah dilatih): skor tiap kontrol dibandingkan dengan distribusi
  skor **per halaman** kurasi uji (tiap halaman muncul saat berada di lipatan uji). "Konsisten menolak
  generik" bila keempat kontrol di bawah persentil ke-10 distribusi itu. Dihitung untuk A0, A1, A2, dan
  pembanding.

## Catatan

- Uji utama satu; selebihnya sekunder. Tidak ada penyetelan hiperparameter setelah melihat hasil.
- A1 punya 1,8× parameter A0. Kapasitas sebagai penjelas diperiksa dengan hasil run utama: DeepSets 256
  (302 ribu parameter) hanya +0,024 di atas DeepSets 128.
- CPU lokal. Hasil run sebelumnya (A0 Kaggle 0,731, lokal 0,745, titik kurva belajar 0,748) sudah terlihat
  sebelum protokol ini; A1 dan A2 belum.
