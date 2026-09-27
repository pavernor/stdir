# 05 — Protokol Native Messaging & IPC

## 1. Framing NM (Chrome ⇄ host)

Kedua arah memakai framing identik:

```
[uint32 LE panjang][JSON UTF-8]
```

- Chrome → host: batas praktis 4GB; host → Chrome: **~1MB per pesan** ⇒
  `FRAME` dipecah `FRAME_PART` @400 nodes (ekstensi `02-scroller.js`).
- Chrome selalu meluncurkan host dengan argv[1] = origin ekstensi
  (`chrome-extension://<id>/`) — divalidasi `stdir_host.py`.

## 2. Pemasangan manifest (`native_host/`)

**Chrome mencari host di `<user-data-dir>/NativeMessagingHosts/`.** Karena v3
selalu memakai profil isolat (`runs/site/<slug>/profile`), `run_site.py`
menulis manifest itu otomatis saat launch (`native_host/profile_manifest.py`)
— tak ada langkah manual. ID ekstensi unpacked = turunan sha256 path absolut
`extension/` (32 hex → a-p), jadi cocok tanpa membaca chrome://extensions.

Manifest `com.stdir.host.json` di salah satu direktori *global* berikut hanya
diperlukan untuk Chrome yang profilnya default (di luar pipeline v3):

```
~/.config/google-chrome/NativeMessagingHosts/
~/.config/chromium/NativeMessagingHosts/
~/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/
```

```bash
# ID ekstensi terbaca di chrome://extensions setelah Load unpacked
make host-install EXT_ID=<32-a-p>
```

Isi manifest: `{"name":"com.stdir.host","type":"stdio","path":"<abs>/stdir_host.py",
"allowed_origins":["chrome-extension://<EXT_ID>/"]}`. Izin ekstensi:
`"nativeMessaging"` (sudah di `extension/manifest.json`).

## 3. Tabel pesan (kanal conductor)

Transport conductor = unix socket **newline-JSON** (`orchestrator/ipc.py`);
host NM menjembatani stdio ⇄ socket. Arah dari sudut pandang pengirim.

| Pesan | Pengirim → Penerima | Isi inti |
|---|---|---|
| `HELLO` | host → conductor | `worker` (dari env `STDIR_WORKER`) |
| `REGISTER` | 02-scroller → SW/conductor | `{url}` — kunci tab kerja sebelum `BEGIN_EXTRACTION` tiba (SW) |
| `PILOT_STATUS` / `PILOT_DONE` / `PILOT_ERROR` | pilot → conductor | status fase anti-bot |
| `BEGIN_EXTRACTION` | conductor → ekstensi | `{step:25, pumpMs:16, nodeCap, maxFrames}` |
| `SCAN` | ekstensi → conductor | `{docHeight, docWidth, clientHeight, maxScroll, hScrollers, viewport{screenX,screenY,innerW,innerH}}` — `maxScroll` = docHeight − clientHeight (P4) |
| `FRAME` / `HFRAME` (+`_PART`) | ekstensi → conductor | frame sensor (docs/04 §3) |
| `DONE` | ekstensi → conductor | `{url, frames}` |
| `ERROR` | semua → conductor | `{where, message}` |

`viewport` pada `SCAN` adalah jembatan koordinat: pilot mengoreksi
page→screen memakai `screenX/screenY` Chrome di dalam Xvfb.

## 4. Aturan ukuran & ketahanan

1. Frame > 400 nodes → `FRAME{parts:N, nodes:[]}` lalu `N× FRAME_PART`;
   conductor menyusun ulang per `fid`; kegagalan lengkap → frame dibuang
   (`dropped_frames` di meta).
2. MV3 service worker bisa tertidur: port NM dibuat ulang on-demand
   (`getPort()`), tab kerja dikunci dari pesan `REGISTER` pertama dengan
   fallback tab-aktif (B2 di docs/07); `SCAN` menegaskan tab yang menggulir.
3. Socket mati di tengah sesi → host me-`_exit(0)`; conductor menandai
   `error:"socket_closed"` di meta (tak ada data palsu ditulis).

## 5. Alur byte contoh (satu frame)

```
ext 02-scroller ──sendMessage──▶ service-worker ──port.postMessage──▶ stdir_host
    {type:"FRAME", fid:12, parts:1, nodes:[...]}   (JSON, prefix 4-byte)
stdir_host ──line JSON──▶ conductor socket ──▶ run_site.py append trace-v3.jsonl
```
