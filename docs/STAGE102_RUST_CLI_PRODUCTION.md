# STAGE102 — Production Rust CLI (`stdir`) + Portable Unified Export/Verify (Hybrid Optimal)

**Status:** CLOSED
**Date:** 2026-11-24
**Baseline HEAD:** `a506e99` (post-STAGE101)
**Toolchain terverifikasi:** `rustc 1.93.1`, `cargo`, `node v25.4.0`, `npm`
**Proof:** `runs/stage102-rust-cli/proof.json`

---

## 1. Arsitektur Hybrid Optimal (TERKUNCI)

- **TypeScript core engine tetap single source of truth:** `src/compiler/export-app.ts` + modul teruji (24/24 suite) untuk Playwright probe, ST-DIR builder, React/Vite compiler, offline verifier, dan visual scroll contract (`scripts/demo-run.ts`). **JANGAN duplikasi logika DOM/ST-DIR/GSAP ke Rust.**
- **Rust production CLI (`crates/stdir-cli/`, binary `stdir`)** adalah entrypoint produksi yang instan (`<10ms`): CLI UX (`clap`), auto-resolve `STDIR_HOME` (jalan dari direktori mana saja), `stdir doctor`, supervisi **process-group Unix** (`process_group(0)` + kill `-pgid` pada Ctrl-C/timeout agar nol zombie Chromium/`vite preview`), streaming stdout/stderr real-time, exit code terstandar, dan generator `REPORT.md` jujur dari `export-manifest.json`.

## 2. Batasan Keras (TERKUNCI)

1. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`, `spillRate < 5%`, `scrollWidth <= vw + 2` — tidak berubah.
2. **DILARANG hardcoding per situs** dan **DILARANG memodifikasi** `runs/cohort75/*` atau proof stage sebelumnya (`runs/stage95-*`..`runs/stage101-*`).
3. **Dependensi Rust tetap ramping:** cukup crate ringan (`clap` derive, `serde`, `serde_json`, `ctrlc`, `libc`) — tanpa framework berat (tidak perlu `tokio` full-features); pakai `std::process` + thread ringan agar compile cepat & binary kecil.
4. `crates/*/target/` ditambahkan ke `.gitignore` agar artefak build Rust tidak pernah masuk git.
5. **Selalu matikan `vite preview` server PID** dan bersihkan direktori temporer.

## 3. Bagian A — Upgrade Core TS (`src/compiler/export-app.ts`)

1. **Preset `--profile <strict|fast>`** (default `strict`); saat `--url` dipakai (L307–323):
   - `strict` (sama persis dengan parameter teruji STAGE95–101): `--viewport 1440x900 --max-elements 600 --max-keyframes 80 --max-text-length 0 --dense-step 25 --time-window 6000 --time-runs 2 --interaction-discover` (+ `--channel chrome` default bila `--channel` tidak diberikan), dengan `NODE_OPTIONS=--max-old-space-size=8192`.
   - `fast` (iterasi cepat): `--viewport 1440x900 --max-elements 300 --max-keyframes 60 --max-text-length 0 --dense-step 50 --time-window 2000 --time-runs 1 --interaction-discover`.
2. **Flag `--verify-visual`** (terpisah, bisa digabung dengan `--verify-offline`; otomatis mengimplikasikan `--build`):
   - Bila `tracePath` tersedia dan folder `screenshots/` referensi ada di sampingnya, jalankan kontrak visual scroll offline penuh (`scripts/demo-run.ts --offline --channel <ch>`) di direktori temporer terisolasi; wajib matikan `artifact.json` `serverPid` di blok `finally` dan hapus direktori temporer.
   - Sematkan ringkasan `visualVerification` ke `export-manifest.json`: `ok`, `verdict`, `traceConsistent`, `referenceFaithful`, `pass`, `fail`, `unverified`, `vacuous`, `fails`, `vacuousChecks`, `visuals`. Bila `--verify-visual` diminta tapi tidak ada trace/screenshots referensi → laporkan jujur `{ ok: false, skipped: true, reason: "..." }` — **jangan dianggap PASS**.
   - Bila `--verify-visual` aktif dan `visualVerification.verdict !== 'pass'`, set `process.exitCode = 1`.
3. **Flag `--portable`:**
   - Saat aktif, `vite.config.ts` yang dihasilkan **TIDAK BOLEH mengandung path absolut mesin host** (hilangkan `resolve.alias.three` / `server.fs.allow` absolut — L509; andalkan dependensi `three` di `package.json`).
   - Setelah `--build` / `--verify-offline` selesai, hapus symlink `node_modules` sementara di `<out>/node_modules` (hanya bila ia benar-benar symlink ke `playground-demo/node_modules` — L525–530) sehingga output 100% bersih & portabel (`npm install && npm run build` jalan di mesin mana saja).
4. **Kompatibilitas mundur penuh:** pemanggilan lama `export-app.ts --trace ... --out ... --build --verify-offline` tetap bekerja identik (zero regression pada seluruh script STAGE93/96/100B/101).

## 4. Bagian B — Binary Native Rust (`crates/stdir-cli/`, binary `stdir`)

1. **Resolusi `STDIR_HOME`** (jalan dari CWD mana saja), urutan: (1) flag global `--engine-dir <path>`, (2) env `STDIR_HOME`, (3) telusuri parent dari `std::env::current_exe()` sampai menemukan direktori berisi `package.json` + `src/compiler/export-app.ts`, (4) `std::env::current_dir()`. Gagal dengan pesan error jelas bila tidak ditemukan.
2. **Supervisi proses Unix anti-zombie:** spawn anak (`npx`/`node`) dengan `.process_group(0)`; otomatis injeksi `NODE_OPTIONS=--max-old-space-size=8192` bila belum diset; stream `stdout`/`stderr` langsung (atau captured saat `--json`); handler `SIGINT`/`SIGTERM` (`ctrlc`) + opsi `--timeout <detik>` yang mematikan seluruh process group (`libc::kill(-pgid, SIGTERM)` → grace 2s → `SIGKILL`).
3. **5 subcommand (`clap` derive):**
   - `stdir doctor [--json]` — verifikasi engine root, versi `node >= 20`, `npm`/`npx`, browser Chromium/Playwright, cache build `playground-demo/node_modules`; status `ok` (exit 0/1).
   - `stdir probe --url <url> --out <dir> [--profile strict|fast] [--channel chrome] [--timeout <sec>]` — menjalankan `src/probe/run.ts` dengan preset profil.
   - `stdir export (--url <url> | --trace <path> | --spec <path>) --out <dir> [--profile strict|fast] [--auto-scene] [--build] [--verify-offline] [--verify-visual] [--portable] [--channel chrome] [--json] [--timeout <sec>]` — menjalankan `export-app.ts`, membaca `<out>/export-manifest.json`, **menulis `<out>/REPORT.md` otomatis** (jujur: sumber, profil, skor `visual:0.00..1.00`, tabel multi-viewport `1440/1024/768/390`, media lokal/missing/dead-upstream, font, mode scene/denseRaster, portabilitas, daftar fail/residual), lalu mencetak ringkasan terminal (atau JSON murni saat `--json`).
   - `stdir verify --trace <path> [--out <dir>] [--offline-only | --visual-only] [--channel chrome] [--json] [--timeout <sec>]` — verifikasi ulang pada trace yang sudah ada (temp dir bila `--out` tidak diisi, dibersihkan sesudahnya).
   - `stdir report --manifest <path> [--out <REPORT.md>]` — pure-Rust (`<10ms`) mengubah `export-manifest.json` menjadi `REPORT.md` (teruji unit test tanpa browser).
4. Script `"build:cli": "cargo build --release --manifest-path crates/stdir-cli/Cargo.toml"` di `package.json`; `crates/*/target/` di `.gitignore`.

## 5. Kriteria Lulus (Acceptance Criteria)

1. **Rust unit tests** (`cargo test --manifest-path crates/stdir-cli/Cargo.toml`):
   - Resolusi `STDIR_HOME` (flag eksplisit, env, ancestor exe, error jelas bila invalid).
   - Parsing CLI semua 5 subcommand + mutual exclusion `--url`/`--trace`/`--spec`.
   - Generator `REPORT.md` untuk kasus **FULL PASS** (visual + multi-viewport + portable) dan **FAIL jujur** (memuat daftar fail, vacuous, dead-upstream sanitized).
   - Supervisi timeout/process-group kill: spawn `sh -c 'sleep 30 & sleep 30'` dengan `--timeout 1` → mati `<3s` dan **tidak ada child yatim tersisa**.
2. **Rust release build bersih:** `cargo build --release ...` 0 error, 0 warnings.
3. **TS:** `npm run typecheck && npm test` → semua suite PASS (24/24+).
4. **Uji E2E nyata dengan binary release dari luar repo (`cd /tmp/...`):**
   - `stdir doctor --json` → `ok: true`, exit 0.
   - `stdir export --trace <abs trace two26/overreacted> --out /tmp/.../app-e2e --build --verify-offline --verify-visual --portable` **×2 deterministik**: jalan dari CWD `/tmp`, `offlineVerification.ok === true` DAN `visualVerification.verdict === 'pass'`, `REPORT.md` lengkap & konsisten dengan manifest, `vite.config.ts` bebas path absolut host, symlink `node_modules` sudah dibersihkan, **0 proses `vite preview` tersisa**.
   - **1 uji E2E `--url` 1-perintah pada situs live** (mis. `https://overreacted.io/` atau `https://two26.studio/`, `--profile strict --build --verify-offline --verify-visual --portable`) untuk membuktikan alur URL → probe → build → verify-offline → verify-visual → `REPORT.md` penuh dalam satu perintah.
5. Simpan proof di `runs/stage102-rust-cli/proof.json`, tutup dokumen ini (`Status: CLOSED`), verifikasi `git status` tidak mencantumkan `target/` maupun `runs/cohort75/*`, commit file eksplisit, push ke `origin/master`.

## 6. Fase 2 (HANYA SETELAH KONTRAK DISETUJUI)

1. Update `.gitignore` (`crates/*/target/`) & `package.json` (`build:cli`).
2. Implementasi Bagian A (`src/compiler/export-app.ts`).
3. Implementasi Bagian B (`crates/stdir-cli/Cargo.toml` + `src/...` lengkap dengan unit tests).
4. `cargo test`, `cargo build --release`, `npm run typecheck && npm test` (semua hijau, 0 warnings).
5. Seluruh uji E2E binary release `stdir` dari CWD `/tmp/...` (doctor, export --trace ×2 deterministik, 1× export --url live), verifikasi tidak ada `vite preview` tersisa.
6. Simpan `runs/stage102-rust-cli/proof.json`, tutup dokumen (`Status: CLOSED`), commit file eksplisit, push ke `origin/master`.

---

## 7. HASIL EKSEKUSI (Status: CLOSED)

### 7.1 Build & test

- `cargo test`: **15/15 PASS** — resolusi `STDIR_HOME` (flag eksplisit, env, ancestor exe, error jelas), parsing 5 subcommand + mutual exclusion `--url/--trace/--spec`, preset profil = TS engine, generator REPORT.md (FULL PASS / FAIL jujur / skipped-bukan-PASS / <10ms), supervisi timeout: `sh -c 'sleep 30 & sleep 30'` dengan `--timeout 1` mati <3s dengan **0 anggota process group yang masih hidup** (scan `/proc` by pgrp, zombie tidak dihitung).
- `cargo build --release`: **0 error, 0 warnings**; binary `stdir` ~1.5MB.
- `npm run typecheck` clean; `npm test` **exit 0 — semua 24 suite PASS** (zero regression).
- `.gitignore` memuat `crates/*/target/`; `package.json` memuat `build:cli`.

### 7.2 E2E nyata dari luar repo (`cd /tmp/opencode/stdir-e2e`, binary release langsung)

| Uji | Hasil |
| --- | --- |
| `stdir doctor --json` | `ok: true`, exit 0; engine root ter-resolve via **ancestor of current_exe** → `/home/alvn/Documents/Riset/OpenCode`; node v25.4.0, npm/npx, playwright cache, chromium executable, build cache semua ada |
| `stdir export --trace <two26> --out ./app-e2e-r{1,2} --build --verify-offline --verify-visual --portable --json` ×2 | exit 0; `offlineVerification.ok=true det=true`; `visualVerification.verdict='pass'` **30/0/0/0**, lifts `0.6936/0.6322/0.6105/0.5003/0.6149` (**identik dengan proof STAGE96**); deterministik ×2 menurut definisi runner (verdict/counts/fails identik; satu skor beda noise desimal ke-4); `vite.config.ts` **tanpa path absolut host**; symlink `node_modules` **sudah dihapus**; `REPORT.md` terbentuk |
| `stdir export --url https://overreacted.io/ --out ./app-live --profile strict --build --verify-offline --verify-visual --portable` (1 perintah penuh) | exit 0; probe strict → trace di `app-live/.probe/`; offline ok det; visual **pass 36/0/0/0** lifts `0.8768/0.8473/0.807/0.7958/0.7963` (**identik dengan cohort75 overreacted**); portabel bersih; `REPORT.md` overall **PASS (offline + visual full strict)** |
| `stdir verify --trace <14islands> --visual-only --json` | `ok=true`, `visualVerdict=pass`, exit 0, temp dir dibersihkan |
| `stdir report --manifest ... --out REPORT-copy.md` | murni Rust, **0.001s** (<10ms) |
| **0 proses `vite preview` tersisa** setelah semua uji (pgrep) | ✓ |

### 7.3 Kompatibilitas mundur

Pemanggilan lama dari repo root `npx tsx src/compiler/export-app.ts --trace runs/stage96-awwwards-heldout/traces/resend/trace.json --out /tmp/.../app-oldstyle --build --verify-offline` → `ok=true det=true`, `portable=false`, `visualVerification=null` (flag baru default off), hasil **identik dengan proof STAGE96 resend** (fonts=10, spill 0.0% semua viewport). Catatan: path argumen user di CLI Rust di-absolutkan terhadap CWD sebelum `current_dir(engine_root)`, sehingga `--out ./my-app` dari `/tmp/work` menulis ke `/tmp/work/my-app`; symlink `node_modules` dihapus di blok `finally` setelah `--build`/`--verify-offline`/`--verify-visual` selesai; probe `--url` mewarisi `NODE_OPTIONS=--max-old-space-size=8192`.

### 7.4 Kebersihan

`git status` tidak mencantumkan `target/` (di-ignore) maupun perubahan `runs/cohort75/*`; proof blind `runs/stage100b-blind-wave2` & `runs/stage101-root-and-discovery` tidak berubah; ambang beku tidak disentuh; tidak ada hardcoding per situs.
