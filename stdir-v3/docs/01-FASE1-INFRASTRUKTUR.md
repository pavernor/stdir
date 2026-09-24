# 01 — Fase 1: Infrastruktur Isolasi & Visualisasi (Level OS/X11)

Tujuan: sandbox OS yang **tidak menyentuh layar utama** (Wayland/KDE `:0`) dan
mendukung paralelisasi tinggi.

## 1. Xvfb vs Xephyr

| | Xephyr | Xvfb |
|---|---|---|
| Peran | **development** — nested window di `:0`, bot terlihat bergerak di dalam satu jendela KDE | **production** massal, buta/headless |
| Kursor fisik | tak tersentuh (pointer ada di dalam server nested) | tak ada sama sekali |
| Perintah | `Xephyr :20 -screen 1600x900x24 -ac` | `Xvfb :10 -screen 0 1920x1080x24 -nolisten tcp` |

Keduanya dibungkus `orchestrator/display.py` (`driver: xvfb|xephyr` di
`config/defaults.yaml`). Launcher manual: `scripts/start_xephyr_dev.sh`,
`scripts/start_xvfb_worker.sh`.

## 2. Injeksi Window Manager — TIDAK BOLEH DILEWATI

Xvfb murni tidak punya window manager: jendela Chrome lahir tanpa frame, tanpa
geometri yang dijanjikan, sering 0×0 atau asal-place. Konsekuensinya koordinat
absolut PyAutoGUI **selalu meleset**. Aturan v3:

1. satu WM per display virtual: `fluxbox -display :10 &` (openbox juga sah);
2. Chrome selalu diluncurkan dengan `--window-position=0,0 --window-size=WxH`
   supaya viewport menempati wilayah (0,0)–(W,H) yang bisa dihitung;
3. offset Chrome UI (`screenY` = `outerY + outerHeight − innerHeight`) **diukur**,
   bukan diaspumsikan — dikirim ekstensi lewat `SCAN.viewport` (docs/00 §4).

### 2a. Isolasi display — invarian wajib (docs/07 B10)

Chrome bisa **lolos dari Xvfb** karena kotoran env sesi host, dan hasilnya
pipeline mengukur layar yang salah (atau jendela muncul di desktop fisik).
Invarian yang ditegakkan kode:

1. **Env disanitasi** (`VirtualDisplay.env`): `WAYLAND_DISPLAY`,
   `XDG_SESSION_TYPE`, `XAUTHORITY`, `BAMF_DESKTOP_FILE_HINT`,
   `GIO_LAUNCHED_DESKTOP_FILE`, `CHROME_DESKTOP`, `DESKTOP_STARTUP_ID`,
   `XDG_ACTIVATION_TOKEN` dibuang dari env Xvfb/Chrome. Bukti empiris: tanpa
   ini, jendela CfT ber-`WM_CLASS="code (…)","Code"` karena terminal VS Code.
2. **Ozone dipaksa X11**: `--ozone-platform=x11` + `--class=google-chrome`
   (identitas jendela stabil, tidak mewarisi desktop-file host).
3. **Pilot aman-auth**: `run_site` menulis `.Xauthority` kosong per run dan
   menunjuknya (`XAUTHORITY`) — tanpa itu python-xlib jatuh ke
   `~/.Xauthority` dan gagal walau Xvfb v3 tidak ber-auth.
4. **Guard**: setelah `HELLO`, `has_visible_window(pid=chrome.pid)` memeriksa
   `xdotool search --pid …` di display virtual; kalau tak ada jendela milik
   Chrome → pipeline **berhenti** (bukan mengukur layar salah).
5. Bukti rutin: `DISPLAY=:<n> import -window root` (screenshot Xvfb) dan
   `WM_CLASS` jendela dapat diperiksa kapan pun tanpa menyentuh sesi host.

## 3. Paralelisasi dinamis

- alokasi display: `base_display + i` → `:10 :11 :12 …` (`orchestrator/pool.py`);
- satu **profil Chrome per worker**: `runs/profiles/w{i}` (`--user-data-dir`)
  — cookie, service worker, dan trust-store tidak bocor antar worker;
- conductor per situs = satu proses Python; kohor besar → `pipeline/run_cohort.py`
  (queue slug → worker bebas). Prinsip: satu display punya tepat satu Chrome,
  satu profil, satu socket conductor.

## 4. Matriks perintah cepat

```bash
# produksi: Xvfb + fluxbox + chrome pada :10
scripts/start_xvfb_worker.sh 10

# dev: lihat bot di dalam jendela Xephyr di desktop KDE Anda
scripts/start_xephyr_dev.sh 20
DISPLAY=:20 fluxbox &
DISPLAY=:20 google-chrome --window-position=0,0 ...
```

Verifikasi cepat bahwa WM hidup dan Chrome menempati (0,0):

```bash
DISPLAY=:10 xdpyinfo | grep dimensions      # 1920x1080
DISPLAY=:10 xdotool search --onlyvisible --name "." getwindowgeometry
```

## 5. Checklist kesiapan (otomatis: `make check`)

- [ ] `Xvfb`, `Xephyr`, `fluxbox`, `xdpyinfo` terpasang
- [ ] binary Chrome = Chromium/Chrome-for-Testing (branded ≥136 menolak
      `--load-extension` — docs/00 §6)
- [ ] sesi Anda Wayland? Xvfb/Xephyr tetap X11 murni dan tidak terganggu;
      hanya pastikan tidak mengekspor `DISPLAY=:0` global di shell riset ini
