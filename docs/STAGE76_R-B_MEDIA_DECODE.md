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

## 4. Kriteria tutup R-B (dari papan)

1. Kebijakan beku (dokumen ini) + implementasi probe (assets/extractor),
   builder/generator, dan evaluator; tool remux berdiri sendiri untuk
   kohort lama: `scripts/stage76-rb-remux.mjs`.
2. Halaman generated **howvideo & cuberto: 0 media gagal decode offline**,
   bukti 2× fresh-load (`contract.rb{1,2}.json`).
3. `coverage.json` membawa verdict decode per aset sehingga evaluator
   membedakan decode-gagal dari render-salah.

## Log

- 2026-11-18 — Kebijakan dibekukan sebelum implementasi bukti (pra-registrasi).
