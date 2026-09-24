# 08 — Validasi Anti-Bot: Cloudflare Turnstile (2026-09-23)

Uji klaim Fase 2+3 ("input X11 asli + kursor Bézier, bukan CDP") terhadap
challenge nyata. Semua pada **halaman uji**, bukan situs produksi pihak ketiga.

## 1. Metode

- **Target**: `https://peet.ws/turnstile-test/` — varian `managed.html`,
  `non-interactive.html`, `invisible.html` (sitekey uji publik, mode Turnstile
  asli dari `challenges.cloudflare.com`).
- **Pilot**: templat checkbox dipotong dari screenshot Xvfb sendiri
  (deteksi klaster piksel gelap → crop 28×28) lalu
  `{"do":"locate_click","img":…,"confidence":0.9}` + jeda 15 dtk.
- **Bukti**: screenshot display virtual (`import -window root`) sebelum/sesudah,
  `trace-v3.jsonl`, `meta.json`, dan **kontrol tanpa interaksi**.
- **Isolasi**: env host sengaja bermusuhan (`WAYLAND_DISPLAY=wayland-0`,
  `B10a`–`B10d` di docs/07 §6); seluruh sesi di Xvfb :10, desktop fisik tak
  tersentuh.

## 2. Hasil

| Varian | Interaksi | Hasil (screenshot :10) |
|---|---|---|
| `managed` — **kontrol** | tidak ada (24 dtk) | tetap **idle**: "Verify you are human" |
| `managed` — **uji** | klik Bézier @ (63, 368) | "Verifying…" → **"Success!"** (13 dtk) |
| `non-interactive` | tidak ada | **"Success!"** (11 dtk; widget 75 px) |
| `invisible` | tidak ada | widget **0 px** (tanpa UI; tantangan tak tampil) |

Kausalitas terbukti: tanpa klik, challenge managed **tidak** selesai; dengan
satu klik native X11 (`isTrusted=true`) lewat lintasan Bézier, challenge selesai.
Varian non-interactive lolos **tanpa interaksi** — itu ujian lapisan stealth
(fingerprint), bukan lapisan kursor.

## 3. Yang diklaim dan tidak

**Terbukti (n=1 per varian, satu sesi).**
1. Turnstile *interactive* dapat diselesaikan pipeline ini: template-match +
   Bézier + klik X11 asli, tanpa CDP, tanpa API solver.
2. Lapisan stealth lolos challenge non-interactive tanpa sentuhan.

**Tidak diklaim.**
1. Generalisasi ke situs produksi / Cloudflare *bot management* penuh
   ("Just a moment…" saat navigasi) — belum diuji.
2. Statistik: satu kali per varian; keputusan CF bergantung reputasi IP, waktu,
   dan konfigurasi widget situs.
3. Spoof IP/ASN/UA maju: tidak ada; yang berperan = CfT + sanitasi env +
   input native + `getParameter` palsu (raster tetap llvmpipe).
4. Nama/akun: tidak ada pendaftaran atau aksi apa pun di pihak ketiga.

## 4. Catatan teknis yang ditemukan saat uji

- **Widget CF tak terlihat sensor DOM**: checkbox berada di *closed shadow DOM*
  + iframe lintas-origin; trace hanya memuat `div.cf-turnstile`
  (managed & non-interactive 1834×75; invisible 1834×0). Interaksi **wajib**
  visual — inilah alasan `locate_click` berbasis templat, bukan selektor.
- **Dependensi screenshot** (docs/07 B11): `pyscreeze` butuh `scrot` **dan**
  `XDG_SESSION_TYPE=x11` (tanpa itu ia mengira Wayland lalu gagal);
  `WAYLAND_DISPLAY` wajib absen. Sudah ditambahkan ke `setup_checks.sh`.
- **`locateOnScreen` melempar** `ImageNotFoundException` (bukan `None`) →
  `pilot.locate_and_click` kini menangkapnya sebagai "belum terlihat".
- Template checkbox + screenshot uji disimpan di `/tmp/opencode/`
  (`turnstile-checkbox.png`, `ts-widget-combo.png`) untuk audit ulang.

## 5. Reproduksi

```bash
make site URL=https://peet.ws/turnstile-test/managed.html SLUG=ts-managed \
    PY=.venv/bin/python CONFIG=<config>.yaml ACTIONS=<aksi.json>

# aksi.json
[ {"do":"wait","ms":6000},
  {"do":"locate_click","img":"turnstile-checkbox.png","confidence":0.9},
  {"do":"wait","ms":15000} ]
```