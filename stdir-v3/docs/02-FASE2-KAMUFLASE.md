# 02 — Fase 2: Kamuflase Perangkat Keras & Anti-Deteksi

Tujuan: melewati penjaga situs (Cloudflare/Akamai) tanpa memicu alarm
"bot detected" — dua lapis: **perilaku input** dan **identitas GPU**.

## 1. Dinamika kursor Bézier (`pilot/bezier.py`)

Pergerakan linier PyAutoGUI standar = temuan behavioral anomaly termudah. v3:

1. **Kurva kubik dengan 2 titik kontrol acak** — titik kontrol ditarik tegak-
   lurus dari garis start→end sejauh `spread × jarak` dengan tanda acak, jadi
   lintasan melengkung berbeda setiap klik;
2. **Easing smoothstep** `t²(3−2t)` pada parameter kurva → akselerasi di awal,
   perlambatan mendekati target (mirip gerakan tangan);
3. **Micro-jitter** Gaussian σ≈0.7px per titik antara (titik akhir eksak);
4. **Overshoot** berpeluang ~7% (untuk jarak >60px): melewati target 4–12px
   lalu kembali — koreksi kecil khas manusia;
5. **Timing**: 18–96 segmen (≈1 titik/10px), jeda 4–14ms per langkah.

Semua `moveTo` berada di dalam Xvfb ⇒ kursor fisik KDE Anda tidak tersentuh.

```python
from pilot.bezier import human_move_to
human_move_to(960, 540)            # dari posisi kursor kini
```

## 2. Spoof identitas GPU (`extension/stealth/90-webgl-spoof.js`)

Xvfb merender dengan **llvmpipe** (CPU). Anti-bot menanyakan:

- `WEBGL_debug_renderer_info`: `UNMASKED_VENDOR_WEBGL (0x9245)`,
  `UNMASKED_RENDERER_WEBGL (0x9246)`;
- parameter GL dasar `VENDOR (0x1F00)`, `RENDERER (0x1F01)`.

Ekstensi memalsukannya di **MAIN world, `document_start`** — sebelum skrip
halaman pertama berjalan:

```
vendor   → "Google Inc. (NVIDIA)"
renderer → "ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11
            vs_5_0 ps_5_0, D3D11)"
```

Verifikasi manual di tab target (DevTools console):

```js
const gl = document.createElement('canvas').getContext('webgl');
gl.getExtension('WEBGL_debug_renderer_info')
  ? gl.getParameter(gl.getParameter === undefined || 0x9246)
  : gl.getParameter(0x1F01);
```

Ubah string GPU lewat `extension/stealth/90-webgl-spoof.js` (konstanta di atas
file — sengaja baked-in karena harus aktif sebelum pesan pertama memungkinkan).

## 3. Lapisan perilaku lain yang ikut terkandung

| Sinyal anti-bot | Jawaban v3 |
|---|---|
| `navigator.webdriver` | tidak pernah di-set (bukan Playwright; flag `--disable-blink-features=AutomationControlled` sebagai bantalan) |
| Timing klik terlalu sempurna | jitter waktu di pilot (aksi `wait` acak ±20%) |
| Klik tanpa gerakan | semua klik lewat Bézier, bukan teleport |
| Scroll pitch seragam | scroll bukan tugas pilot; ekstensi memakai `scrollTo` matematis 25px (di luar jalur deteksi wheel) |

## 4. Batas spoofing JS (jangan bohongi diri sendiri)

`getParameter` yang dipalsukan **tidak mengubah rasterizer**: hash render,
profil timing `drawArrays`, dan hasil `toDataURL` tetap llvmpipe. Detektor
kuat bisa membandingkan render referensi. Eskalasi bertahap:

1. (murah) rotasi string GPU + `--use-gl=angle --use-angle=swiftshader` agar
   setidaknya konsisten "SwiftShader/ANGLE" bukan llvmpipe;
2. (sedang) Xorg dummy driver dengan GPU riil + EGL passthrough (butuh mesin
   dengan GPU, keluar dari Xvfb murni);
3. (mahal) VM per worker dengan virgl/GPU paravirtualisasi.

Status v3: tingkat 1. Sisanya tercatat sebagai risiko di docs/00 §6.
