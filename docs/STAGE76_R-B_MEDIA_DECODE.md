# R-B — Kebijakan Decode Media (offline) `.mov` / MIME / HLS

**Status:** implementasi R-B (papan `docs/STAGE76_PAPAN.md` §3).
**Prinsip:** halaman generated WAJIB menampilkan media yang benar secara
offline. Hari ini check "media: decoded images" hanya menguji GAMBAR — video
hitam/broken lolos senyap (howvideo: hero `stream.mux.com/….m3u8` tidak
pernah tertangkap, segmen `.ts` yatim tanpa playlist). Scene v2 memakai
kanal aset yang sama — tekstur/video scene masuk lewat pintu ini.

## 1. Baseline terukur (HEAD `d2f84ab`)

| Fakta | Bukti |
|---|---|
| Guard MIME menolak playlist: `unsupported media MIME: application/vnd.apple.mpegurl` | `runs/cohort75/howvideo/assets/coverage.json` — 37/38, m3u8 unresolved |
| 5 segmen `.ts` (MPEG-TS, `video/mp2t` lolos guard) yatim — tidak bisa diputar tanpa MSE+playlist | `runs/cohort75/howvideo/assets/media/*_{0,1,2,3}.ts` |
| Generated howvideo memuat runtime HLS eksternal (`data-hls` → `stream.mux.com`) + fallback `<source type=video/mp4>` ke URL EKSTERNAL `high.mp4` — offline keduanya mati | `src/generated/c75-howvideo-det/GeneratedPage.tsx` L290–320 |
| Check evaluator hanya gambar: video broken tidak terdeteksi | `scripts/demo-run.ts` "media: decoded images + HTTP/MIME" |
| cuberto: 11 `.mp4` native + 3 `.bin` piksel pelacak | `runs/cohort75/cuberto/assets/manifest.json` |
| ffmpeg tersedia (n9.0.2) untuk remux | `which ffmpeg` |

## 2. Kebijakan aset (BEKU)

| Kelas | MIME / ekstensi | Perlakuan |
|---|---|---|
| **Final (boleh terikat halaman)** | `image/*`, `video/mp4`, `video/webm`, `video/ogg`, `audio/*`, svg | tersimpan + terlokalisasi `/assets/media/…`; decode `native` |
| **Intermediate (JANGAN pernah terikat halaman)** | `.m3u8` (`application/vnd.apple.mpegurl`), `.ts` (`video/mp2t`), `.mov` (`video/quicktime`) | tersimpan sebagai provenance; WAJIB lewat remux/aturan khusus sebelum mengikat kanal |
| **Remux** | m3u8 & mov | `ffmpeg -c copy` → `assets/media/*.mp4` (batas 30 MiB, timeout 120 dtk); sukses → entri manifest `decode:'remuxed'` + `sourceUrl`; gagal → `decode:'unsupported'` |
| **Unsupported** | remux gagal / aset tidak decodable | halaman TETAP menampilkan poster; spec & coverage menandai `mediaDecode:'unsupported'` EKSPLISIT — tidak diam-diam |

Aturan mengikat: `visual.src` video hanya boleh berupa `/assets/media/*.mp4|webm`,
`data:`-URI, atau diberi tanda `mediaDecode:'unsupported'` dengan poster.
URL HLS eksternal tidak boleh menjadi satu-satunya sumber kanal konten.

## 3. Konsumen (evaluator) — decode-fail ≠ render-fail

1. Check baru `media: video decode readiness (offline)`: setiap `<video>`
   halaman generated harus `readyState ≥ 2` (HAVE_CURRENT_DATA) ATAU
   ber-tanda `data-media-decode="unsupported"` dengan poster terlihat.
2. **Decode-fail**: `readyState 0` + `MediaError.code` (src gagal dimuat /
   tidak decodable) pada aset ber-flag decodable → FAIL.
3. **Render-fail**: video ter-decode tetapi salah gambar/posisi → milik
   kanal visual-diff; dicatat sebagai catatan, bukan decode-fail.
4. Aset `unsupported` keluar dari denominator decode dan DIHITUNG sebagai
   abstain eksplisit (dilaporkan, pola jujur vacuous).

## 4. Kriteria tutup R-B (dari papan) — HASIL

1. **Kebijakan + implementasi** ✅ — komit `2116a0c` (kontrak, probe
   remux, guard intermediate, `mediaDecode` eksplisit, generator attr,
   evaluator check, tool remux) + `fbca60b` (fix evaluator: state video
   diukur sebelum `browser.close()` — bug run pertama).
2. **0 media gagal decode offline, bukti 2×** ✅
   (`runs/stage76/{howvideo,cuberto}/contract.rb{1,2}.json`):

   | Situs | Video di halaman | `media: video decode readiness (offline)` | 2× |
   |---|---|---|---|
   | howvideo | 0 elemen `<video>` (hero = band frame multiphase, berbasis gambar) | **not-applicable** dengan alasan jujur | identik |
   | cuberto | 3 `<video>` mp4 lokal | **pass: decoded=3/3, decode-fail=0** | identik |

3. **Coverage membawa verdict decode** ✅ — howvideo: 38 native +
   **1 remuxed** (m3u8 mux → h264 mp4 2,8 MB, 16 dtk) + 5 intermediate
   (`.ts` provenance) + **0 unsupported**; unresolved **1 → 0**
   (`runs/stage76/howvideo/{coverage,decode-report}.json`).

## 5. Temuan bukti (jujur)

- **Lubang pengukuran yang ditutup:** check "media: decoded images" lama
  hanya menguji gambar — video hitam/broken lolos senyap (howvideo:
  m3u8 tidak pernah tertangkap, 5 segmen `.ts` yatim). Kini decode video
  adalah check kontrak dengan pembedaan decode-fail vs render-fail.
- **Run pertama crash terdokumentasi:** check video memanggil
  `page.evaluate` setelah `browser.close()` → crash sebelum contract
  tertulis, dan `cp` sempat menyalin contract basi 16 Nov tanpa terlihat.
  Perbaikan `fbca60b` + artefak basi dihapus; bukti final diambil dari
  run yang sehat (fresh `generatedAt` diverifikasi).
- **Remux terbukti:** `stream.mux.com/….m3u8` → `e819b75a08ec_*.mp4`
  (h264, 16,0 dtk, 2,8 MB, `-c copy` tanpa re-encode) — pipeline siap
  untuk kohor HLS berikutnya; howvideo lama tetap berbasis band frame.

## 6. Batas klaim pasca R-B

- Decode readiness menjamin *media ter-decode offline*; kesalahan gambar/
  posisi video tetap milik kanal visual-diff (render-fail dilaporkan di
  sana, tidak digandakan di sini).
- Aset `unsupported` = abstain eksplisit dengan poster: keluar dari
  denominator decode dan WAJIB dilaporkan (pola jujur vacuous §5 papan).
- Remux `-c copy` mempertahankan codec sumber; sumber non-h264/vp9 tidak
  dijanjikan decodable oleh kebijakan ini — ia jatuh ke `unsupported`
  (poster), bukan dire-encode (re-encode mengubah bukti visual).

## Log

- 2026-11-18 — Kebijakan dibekukan sebelum implementasi bukti (pra-registrasi).
- 2026-11-18 — Kriteria tutup terpenuhi (§4): bukti 2× howvideo (not-applicable
  jujur) & cuberto (3/3 decode pass); coverage decode lengkap (1 remuxed,
  unresolved 1→0); lubang "video hitam lolos check gambar" ditutup.
