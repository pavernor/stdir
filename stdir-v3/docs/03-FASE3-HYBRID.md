# 03 — Fase 3: Ekstraksi Hybrid ST-DIR (Pemisahan Otoritas)

Prinsip: **PyAutoGUI hanya fase anti-bot; setelah halaman "bersih", kendali
ekstraksi pindah total ke ekstensi.** Tidak ada tumpang tindih operasi.

## 1. Pembatasan PyAutoGUI (pilot)

Boleh: `move`, `click`, `click_page`, `type`, `press`, `locate_and_click`, `wait`.
Terlarang: **segala bentuk scroll** — `pilot/navigator.py` melempar
`ScrollIsForbidden` secara programatik, bukan sekadar konvensi.

### Mengapa mouse wheel dilarang keras

Operasi wheel di level OS menghasilkan **lompatan jarak gulir tak terprediksi**:
`deltaY` per notch tergantung driver/skema akselerasi/`smooth scrolling` (sering
100–120px, bisa lebih di Firefox/X11 remap), plus animasi smooth-scroll
kompositor. Kalibrasi **Δy = 25px** ST-DIR hancur sebelum sensor bekerja.
Ekstensi memakai `window.scrollTo({top: Y, behavior: 'instant'})` — presisi
matematis, tanpa interpolasi kompositor.

## 2. Mesin status handoff

```
WAIT_PILOT ──aksi deklaratif selesai──▶ HANDOFF ──BEGIN_EXTRACTION──▶ SCRUB ──DONE──▶ TEARDOWN
    │                                       │
    └─ timeout / PILOT_ERROR ───────────────┴──▶ ABORT (teardown tetap rapi)
```

- Handoff berupa **pesan**, bukan SharedArrayBuffer/global: satu-satunya kanal
  `PILOT_DONE → BEGIN_EXTRACTION` lewat conductor (docs/05 §3).
- Setelah `BEGIN_EXTRACTION` terkirim, pilot dilarang mengirim aksi gerak baru;
  conductor menolaknya (`LATE_PILOT_INPUT`).

## 3. Aksi pilot deklaratif (per situs)

Ditulis di `config/sites.yaml`, dieksekusi `pilot/navigator.py:run_actions`:

```yaml
turnstile-site:
  url: https://example.org/
  actions:
    - {do: wait,          ms: 9000}          # biarkan challenge muncul
    - {do: locate_click,  img: assets/turnstile.png, confidence: 0.8}
    - {do: wait,          ms: 5000}
    - {do: click_page,    x: 360, y: 320}    # koordinat HALAMAN, dikoreksi offset
    - {do: press,         key: esc}
```

`click_page(x,y)` memakai offset viewport yang dilaporkan ekstensi (`SCAN.viewport`)
sehingga koordinat halaman dikonversi ke koordinat layar Xvfb dengan benar —
inilah manfaat injeksi WM Fase 1.

## 4. Mengapa klik harus OS-level

Event X11 asli menghasilkan `event.isTrusted === true` di halaman — syarat
mutlak checkbox Turnstile/reCAPTCHA dan tombol yang memverifikasi
`isTrusted`. Setelah fase ini, TIDAK ADA lagi klik yang dibutuhkan untuk
pengukuran, sehingga ekstensi cukup membaca & menggulir.

## 5. Kegagalan & kebijakan

| Kondisi | Kebijakan |
|---|---|
| `HELLO` tak datang ≤60s | ABORT, log flag Chrome, cek ID ekstensi/install manifest |
| `PILOT_DONE` tak datang ≤ `pilot_timeout` | ABORT (situs mungkin loop challenge → tandai situs, lanjut kohor) |
| `ERROR` dari ekstensi | catat ke meta, coba selesaikan frame parsial, status `error` |
| Frame parsial (`parts` tak lengkap) | buang frame + hitung di meta `dropped_frames` |
