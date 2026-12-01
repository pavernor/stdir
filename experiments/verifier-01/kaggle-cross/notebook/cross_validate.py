#!/usr/bin/env python
"""verifier — validasi silang-mesin (Kaggle GPU vs Pc-D A30), versi 2.

Pertanyaan: apakah probe resep ketat di mesin lain memberikan geometri settle s=0 yang sama dengan Pc-D?
8 halaman yang sama dengan validasi resep ringan, resep ketat, BERURUTAN (yang diuji hanya efek mesin).
Ambang (ditetapkan sebelum menjalankan): id elemen sama dan >= 99% kotak cocok <= 0,5 px; SEMUA 8 lulus.

Perubahan dari versi 1 (gagal di penyiapan): setiap langkah penyiapan mencatat hasilnya sendiri dan
memiliki jalur cadangan; apt yang gagal sebagian tidak menghentikan semuanya; pemasang dan node_modules
di /kaggle/tmp (bukan keluaran); hanya trace.json, log, dan laporan yang disimpan sebagai keluaran.
"""
import json
import os
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import traceback

WORK = "/kaggle/working"
DATA = None   # ditemukan saat berjalan: Kaggle memasang dataset di jalur yang tidak persis sama dengan slug
CHROME_VERSION = "154.0.8037.97"   # versi Chrome di Pc-D
TMP = "/kaggle/tmp" if os.path.isdir("/kaggle/tmp") and os.access("/kaggle/tmp", os.W_OK) else "/tmp/stdir"
REPO = f"{TMP}/repo"
TRACES = f"{TMP}/traces"
TOL, PASS_FRAC = 0.5, 0.99
LOG = open(f"{WORK}/run.log", "a")


def log(message):
    print(message, flush=True)
    LOG.write(message + "\n")
    LOG.flush()


def sh(cmd, cwd=None, env=None, timeout=None):
    """Jalankan, catat, kembalikan (returncode, stdout). Tidak pernah melempar."""
    log(f"$ {cmd[:170]}")
    try:
        result = subprocess.run(cmd, shell=True, cwd=cwd, env=env, timeout=timeout, capture_output=True, text=True)
    except subprocess.TimeoutExpired:
        log(f"  → TIMEOUT setelah {timeout}s")
        return 124, ""
    out = (result.stdout or "")
    tail = out[-1500:]
    if result.returncode:
        tail += "\n[stderr] " + (result.stderr or "")[-1000:]
    if tail.strip():
        log("\n".join("  " + line for line in tail.strip().splitlines()[-25:]))
    log(f"  → exit {result.returncode}")
    return result.returncode, out


def gpu_query(fields):
    try:
        return subprocess.run(["nvidia-smi", f"--query-gpu={fields}", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=20).stdout.strip().splitlines()[0]
    except Exception:
        return "?"


def chrome_present():
    return bool(shutil.which("google-chrome") or shutil.which("google-chrome-stable"))


try:
    log("=== verifier: validasi silang-mesin v2 (Kaggle GPU vs Pc-D A30) ===")
    log(f"whoami={subprocess.run(['whoami'], capture_output=True, text=True).stdout.strip()} | cwd={os.getcwd()} | python={sys.version.split()[0]}")
    sh("lsb_release -ds 2>/dev/null; echo \"cpu $(nproc) | $(free -g | awk '/Mem:/ {print $2}') GB | disk $(df -h /kaggle | awk 'NR==2 {print $4}') bebas\"")
    log("GPU: " + gpu_query("name,driver_version,memory.total").replace(",", " | "))
    os.makedirs(TMP, exist_ok=True)
    # ── temukan dataset: jalur pemasangan Kaggle tidak selalu /kaggle/input/<slug> ──
    _, listing = sh("find /kaggle/input -maxdepth 3 2>/dev/null | head -40")
    hits = [os.path.dirname(os.path.join(root, name)) for root, _, files in os.walk("/kaggle/input") for name in files if name == "validate.json"]
    if not hits:
        raise SystemExit("dataset tidak terpasang: tidak ada validate.json di bawah /kaggle/input")
    globals()["DATA"] = hits[0]
    log(f"DATA: {DATA}")
    for required in ("fonts.txt", "reference.json", "src.tar.gz"):
        log(f"  {required}: {'ada' if os.path.exists(os.path.join(DATA, required)) else 'tidak ada'}")
    os.makedirs(TRACES, exist_ok=True)
    os.makedirs(f"{WORK}/traces", exist_ok=True)
    env = dict(os.environ)

    # ── Node 24.14.1 (versi runtime Pc-D) ───────────────────────────────
    node_dir = f"{TMP}/node-v24.14.1-linux-x64"
    if not os.path.exists(f"{node_dir}/bin/node"):
        code, _ = sh(f"cd {TMP} && wget -q https://nodejs.org/dist/v24.14.1/node-v24.14.1-linux-x64.tar.xz && tar xJf node-v24.14.1-linux-x64.tar.xz", timeout=420)
        if code:
            log("  cadangan: NodeSource apt")
            sh("apt-get install -y -qq ca-certificates curl gnupg && mkdir -p /etc/apt/keyrings && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg && echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main' > /etc/apt/sources.list.d/nodesource.list && apt-get update -qq && apt-get install -y -qq nodejs", timeout=900)
    env["PATH"] = f"{node_dir}/bin:" + env["PATH"]
    sh("node -v; npm -v", env=env)

    # ── Google Chrome stabil (probe memakai --channel chrome) ───────────
    sh("apt-get update -qq 2>&1 | tail -2; true", timeout=600)   # repo pihak ketiga boleh gagal; jangan hentikan
    _, version = sh("google-chrome --version 2>&1 || true")
    if CHROME_VERSION not in version:
        # versi PERSIS dengan Pc-D dari pool resmi Google (mesin beda versi Chrome = perancu yang tak perlu)
        deb = f"{TMP}/google-chrome-stable_{CHROME_VERSION}-1_amd64.deb"
        sh(f"cd {TMP} && wget -q 'https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_{CHROME_VERSION}-1_amd64.deb' -O {deb}", timeout=600)
        code, _ = sh(f"apt-get install -y -qq --allow-downgrades {deb} 2>&1 | tail -8", timeout=900)
        if code or CHROME_VERSION not in sh('google-chrome --version 2>&1 || true')[1]:
            log("  cadangan Chrome: versi stabil terbaru")
            code, _ = sh(f"cd {TMP} && wget -q https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -O {TMP}/google-chrome-stable_current_amd64.deb && apt-get install -y -qq --allow-downgrades {TMP}/google-chrome-stable_current_amd64.deb 2>&1 | tail -8", timeout=900)
    else:
        code = 0
    if not chrome_present():
        if code or not chrome_present():
            log("  cadangan 1: apt-get -f install")
            sh("apt-get -f install -y -qq 2>&1 | tail -6", timeout=900)
        if not chrome_present():
            log("  cadangan 2: dpkg -i lalu perbaiki dependensi")
            sh(f"dpkg -i {deb} 2>&1 | tail -6; apt-get -f install -y -qq 2>&1 | tail -6", timeout=900)
        if not chrome_present():
            log("  cadangan 3: dependensi manual (nama paket Ubuntu 24.04)")
            sh("apt-get install -y -qq libasound2t64 libatk-bridge2.0-0 libatk1.0-0 libcups2 libdbus-1-3 libdrm2 libgbm1 libgtk-3-0 libnspr4 libnss3 libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 libxrandr2 xdg-utils fonts-liberation 2>&1 | tail -6; dpkg -i " + deb + " 2>&1 | tail -6", timeout=900)
    sh("google-chrome --version 2>&1 || google-chrome-stable --version 2>&1")
    log(f"CHROME TERPASANG: {chrome_present()}")

    # ── font: paket yang sama dengan Pc-D ───────────────────────────────
    fonts = open(f"{DATA}/fonts.txt").read().split()
    _, out = sh("apt-cache pkgnames fonts- 2>/dev/null | sort -u")
    known = set(out.split())
    missing = [f for f in fonts if f not in known]
    fonts_ok = [f for f in fonts if f in known]
    log(f"font Pc-D: {len(fonts)} paket | dikenal apt: {len(fonts_ok)} | tidak ada di sini ({len(missing)}): {missing[:10]}")
    if fonts_ok:
        sh("apt-get install -y -qq " + " ".join(fonts_ok) + " 2>&1 | tail -3", timeout=900)
    sh('echo "fontconfig: $(fc-list : family 2>/dev/null | sort -u | wc -l) keluarga (Pc-D: 208) | sans→ $(fc-match sans-serif | cut -d: -f1) | serif→ $(fc-match serif | cut -d: -f1) | mono→ $(fc-match monospace | cut -d: -f1)"')

    # ── kode probe ──────────────────────────────────────────────────────
    if not os.path.exists(f"{REPO}/package.json"):
        os.makedirs(REPO, exist_ok=True)
        if os.path.exists(f"{DATA}/src.tar.gz"):
            with tarfile.open(f"{DATA}/src.tar.gz") as archive:
                archive.extractall(REPO)
        else:
            # Kaggle mengekstrak arsip saat unggah: cari pohon yang memuat package.json + src/
            candidates = [os.path.dirname(os.path.join(root, name)) for root, _, files in os.walk(DATA) for name in files
                          if name == "package.json" and os.path.isdir(os.path.join(root, "src"))]
            if not candidates:
                raise SystemExit("sumber probe tidak ditemukan di dataset (tidak ada src.tar.gz maupun package.json + src/)")
            shutil.copytree(candidates[0], REPO, dirs_exist_ok=True)
            log(f"sumber: pohon terekstrak di {candidates[0]}")
    code, _ = sh("npm ci --no-audit --no-fund 2>&1 | tail -4", cwd=REPO, env=env, timeout=900)
    log(f"NPM CI: exit {code}")

    # ── perender WebGL di Chrome dengan resep yang sama ────────────────
    with open(f"{REPO}/webgl-check.mjs", "w") as handle:
        handle.write("""
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--hide-scrollbars', '--disable-dev-shm-usage', '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl-egl'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const info = await page.evaluate(() => {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!gl) return 'WebGL: TIDAK TERSEDIA';
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return 'WebGL: ' + (debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
});
console.log(info);
await browser.close();
""")
    sh("node webgl-check.mjs 2>&1 | tail -3", cwd=REPO, env=env, timeout=180)
    sh('ls /usr/lib/x86_64-linux-gnu/libEGL_nvidia* 2>/dev/null | head -1 || echo "libEGL_nvidia: tidak ada"')

    # ── probe berurutan, dengan pencatat suhu ──────────────────────────
    pages = json.load(open(f"{DATA}/validate.json"))
    monitor = {"peak": 0, "run": True}

    def sampler():
        while monitor["run"]:
            value = gpu_query("temperature.gpu")
            if value.isdigit():
                monitor["peak"] = max(monitor["peak"], int(value))
            time.sleep(5)

    threading.Thread(target=sampler, daemon=True).start()
    STRICT = ("--viewport 1440x900 --max-elements 600 --max-text-length 0 --dense-step 25 "
              "--time-window 6000 --time-runs 2 --interaction-discover --channel chrome --gpu-angle gl-egl")
    for page in pages:
        slug = page["slug"]
        if os.path.exists(f"{WORK}/traces/{slug}.json"):
            continue
        monitor["peak"] = 0
        started = time.time()
        log(f"=== probe {slug} ===")
        code, _ = sh(f"timeout 900 npx tsx src/probe/run.ts --url '{page['url']}' --out {TRACES}/{slug} {STRICT} > {TRACES}/{slug}.console.log 2>&1", cwd=REPO, env=env, timeout=960)
        if os.path.exists(f"{TRACES}/{slug}/trace.json"):
            shutil.copy(f"{TRACES}/{slug}/trace.json", f"{WORK}/traces/{slug}.json")
        with open(f"{WORK}/traces/{slug}.console.log", "w") as handle:
            handle.write(open(f"{TRACES}/{slug}.console.log").read()[-6000:] if os.path.exists(f"{TRACES}/{slug}.console.log") else "(tanpa log)")
        log(f"[exit {slug}={code} @ {int(time.time() - started)}s | puncak suhu {monitor['peak']}°C | trace: {os.path.exists(f'{WORK}/traces/{slug}.json')}]")
    monitor["run"] = False

    # ── bandingkan dengan referensi Pc-D ────────────────────────────────
    reference = json.load(open(f"{DATA}/reference.json"))

    def new_geometry(path):
        trace = json.load(open(path))
        md = trace.get("metadata") or {}
        zero = next((s for s in (md.get("settledGeometry") or []) if s.get("progress") == 0 and s.get("scrollY") == 0), None)
        return ({e["id"]: e.get("rect") for e in trace.get("elements") or []},
                {k: v.get("rendered") for k, v in ((zero or {}).get("boxes") or {}).items() if v.get("rendered")},
                len(trace.get("elements") or []), md.get("totalScrollHeight"))

    rows, passed = [], 0
    for page in pages:
        slug = page["slug"]
        path = f"{WORK}/traces/{slug}.json"
        if not os.path.exists(path):
            rows.append({"slug": slug, "pass_": False, "why": "trace tidak ada"})
            continue
        rects, settled, n, height = new_geometry(path)
        ref = reference[slug]
        a, b = ref["settled0"], settled
        both = set(a) & set(b)
        row = {"slug": slug, "elements": (ref["elements"], n), "height": (ref["height"], height)}
        if not both:
            row.update(pass_=False, why="tidak ada kotak settle yang cocok")
        else:
            def box_delta(k):
                return max(abs(a[k][i] - b[k][i]) for i in range(4))

            diffs = [box_delta(k) for k in both]
            ok = sum(1 for d in diffs if d <= TOL)
            ra, rb = ref["rects"], rects
            rboth = [k for k in set(ra) & set(rb) if ra[k] and rb[k]]
            rdiffs = [max(abs(ra[k][i] - rb[k][i]) for i in range(4)) for k in rboth]
            rok = sum(1 for d in rdiffs if d <= TOL)
            same_ids = set(a) == set(b)
            row["matched"] = len(both)
            row["only_ref"] = len(set(a) - set(b))
            row["only_new"] = len(set(b) - set(a))
            row["settle_frac_ok"] = ok / len(diffs)
            row["rect_frac_ok"] = (rok / len(rdiffs)) if rdiffs else None
            row["max_diff"] = max(diffs)
            row["worst"] = max(both, key=box_delta)
            row["worst_tag"] = ref.get("tags", {}).get(row["worst"])
            row["pass_"] = same_ids and ok / len(diffs) >= PASS_FRAC and (not rdiffs or rok / len(rdiffs) >= PASS_FRAC)
        rows.append(row)
        passed += 1 if row.get("pass_") else 0

    verdict = ("MESIN KAGGLE SETARA (resep ketat, probe berurutan)" if passed == len(pages)
               else "TIDAK SETARA — korpus dua mesin tidak boleh dicampur")
    lines = ["# Validasi silang-mesin: Kaggle GPU vs Pc-D A30", "",
             "| halaman | elemen (Pc-D / Kaggle) | tinggi (Pc-D / Kaggle) | cocok | hanya satu sisi | settle ≤0,5px | rect ≤0,5px | maks Δ | terburuk | lulus |", "|---|---|---|---|---|---|---|---|---|---|"]
    for row in rows:
        if "why" in row:
            lines.append(f"| {row['slug']} | — | — | — | — | — | — | — | — | {row['why']} |")
            continue
        rf = row["rect_frac_ok"]
        lines.append(f"| {row['slug']} | {row['elements'][0]} / {row['elements'][1]} | {row['height'][0]} / {row['height'][1]} | {row['matched']} | {row['only_ref']} / {row['only_new']} | "
                     f"{row['settle_frac_ok']:.4f} | {'n/a' if rf is None else format(rf, '.4f')} | {row['max_diff']:.2f} | {row.get('worst_tag', '?')} | {'YA' if row['pass_'] else 'TIDAK'} |")
    lines += ["", f"**{passed}/{len(pages)} lulus → {verdict}**", ""]
    with open(f"{WORK}/compare.json", "w") as handle:
        json.dump({"verdict": verdict, "passed": passed, "n": len(pages), "rows": rows}, handle, indent=1, default=float)
    with open(f"{WORK}/report.md", "w") as handle:
        handle.write("\n".join(lines) + "\n")
    log("\n".join(lines))

except BaseException as error:   # kegagalan apa pun harus meninggalkan jejak yang jelas
    log(f"!!! GAGAL: {type(error).__name__}: {error}")
    log(traceback.format_exc()[-3000:])
    with open(f"{WORK}/FAILED.txt", "w") as handle:
        handle.write(f"{type(error).__name__}: {error}\n\n" + traceback.format_exc()[-3000:])
    raise
