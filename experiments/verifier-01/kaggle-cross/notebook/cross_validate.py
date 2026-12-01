#!/usr/bin/env python
"""verifier — validasi silang-mesin (Kaggle GPU vs Pc-D A30).

Pertanyaan: apakah probe resep ketat di mesin lain memberikan geometri settle s=0 yang sama dengan Pc-D?
Kalau ya, sisa kampanye bisa diprobe di sini. Kalau tidak, korpus dua mesin tidak boleh dicampur.

8 halaman yang sama dengan validasi resep ringan. Ambang (ditetapkan sebelum menjalankan):
id elemen sama dan >= 99% kotak cocok <= 0,5 px; SEMUA 8 harus lulus.
Probe berurutan (bukan paralel) supaya yang diuji hanya efek mesin.
"""
import json
import os
import shutil
import subprocess
import tarfile
import threading
import time

WORK = "/kaggle/working"
DATA = "/kaggle/input/stdir-probe-cross"
REPO = f"{WORK}/repo"
TRACES = f"{WORK}/traces"
TOL, PASS_FRAC = 0.5, 0.99
LOG = open(f"{WORK}/run.log", "a")


def log(message):
    print(message, flush=True)
    LOG.write(message + "\n")
    LOG.flush()


def sh(cmd, cwd=None, env=None, timeout=None, check=False):
    log(f"$ {cmd[:170]}")
    result = subprocess.run(cmd, shell=True, cwd=cwd, env=env, timeout=timeout, capture_output=True, text=True)
    tail = (result.stdout or "")[-1200:]
    if result.returncode:
        tail += "\n[stderr] " + (result.stderr or "")[-800:]
    if tail.strip():
        log(tail.strip())
    if check and result.returncode:
        raise SystemExit(f"PERINTAH GAGAL ({result.returncode}): {cmd[:120]}")
    return result


def gpu_query(fields):
    return subprocess.run(["nvidia-smi", f"--query-gpu={fields}", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout.strip().splitlines()[0]


# ── 1. lingkungan ─────────────────────────────────────────────────────────
log("=== verifier: validasi silang-mesin (Kaggle GPU vs Pc-D A30) ===")
sh("lsb_release -ds 2>/dev/null; echo \"cpu $(nproc) | $(free -g | awk '/Mem:/ {print $2}') GB\"")
log("GPU: " + gpu_query("name,driver_version,memory.total").replace(",", " | "))
env = dict(os.environ)

# ── 2. Node 24.14.1 (versi runtime Pc-D) ─────────────────────────────────
node_dir = f"{WORK}/node-v24.14.1-linux-x64"
if not os.path.exists(f"{node_dir}/bin/node"):
    sh(f"cd {WORK} && wget -q https://nodejs.org/dist/v24.14.1/node-v24.14.1-linux-x64.tar.xz && tar xJf node-v24.14.1-linux-x64.tar.xz", timeout=300, check=True)
env["PATH"] = f"{node_dir}/bin:" + env["PATH"]
sh("node -v; npm -v", env=env)

# ── 3. Google Chrome stabil (probe memakai --channel chrome) ─────────────
if not (shutil.which("google-chrome") or shutil.which("google-chrome-stable")):
    sh(f"cd {WORK} && wget -q https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && apt-get update -qq && apt-get install -y -qq ./google-chrome-stable_current_amd64.deb", timeout=900, check=True)
sh("google-chrome --version")

# ── 4. font: paket yang sama dengan Pc-D (font sistem menentukan metrik teks) ──
fonts = open(f"{DATA}/fonts.txt").read().split()
sh("apt-get update -qq 2>&1 | tail -1", timeout=600)
known = set(sh("apt-cache pkgnames fonts- 2>/dev/null").stdout.split())
missing = [f for f in fonts if f not in known]
fonts_ok = [f for f in fonts if f in known]
log(f"font Pc-D: {len(fonts)} paket | dikenal apt: {len(fonts_ok)} | tidak ada di sini: {missing[:8]}{'…' if len(missing) > 8 else ''}")
if fonts_ok:
    sh("apt-get install -y -qq " + " ".join(fonts_ok) + " 2>&1 | tail -3", timeout=900)
sh('echo "fontconfig: $(fc-list : family | sort -u | wc -l) keluarga (Pc-D: 208) | sans→ $(fc-match sans-serif | cut -d: -f1) | serif→ $(fc-match serif | cut -d: -f1) | mono→ $(fc-match monospace | cut -d: -f1)"')

# ── 5. kode probe ─────────────────────────────────────────────────────────
os.makedirs(REPO, exist_ok=True)
with tarfile.open(f"{DATA}/src.tar.gz") as archive:
    archive.extractall(REPO)
sh("npm ci --no-audit --no-fund 2>&1 | tail -3", cwd=REPO, env=env, timeout=900, check=True)

# ── 6. perender WebGL di Chrome dengan resep yang sama (gl-egl) ──────────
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
const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
console.log(info + ' | font body: ' + font);
await browser.close();
""")
sh("node webgl-check.mjs", cwd=REPO, env=env, timeout=180)
sh('ls /usr/lib/x86_64-linux-gnu/libEGL_nvidia* 2>/dev/null | head -1 || echo "libEGL_nvidia: tidak ada"')

# ── 7. probe berurutan, dengan pencatat suhu ─────────────────────────────
os.makedirs(TRACES, exist_ok=True)
pages = json.load(open(f"{DATA}/validate.json"))
monitor = {"peak": 0, "run": True}


def sampler():
    while monitor["run"]:
        try:
            monitor["peak"] = max(monitor["peak"], int(gpu_query("temperature.gpu")))
        except Exception:
            pass
        time.sleep(5)


threading.Thread(target=sampler, daemon=True).start()
STRICT = ("--viewport 1440x900 --max-elements 600 --max-text-length 0 --dense-step 25 "
          "--time-window 6000 --time-runs 2 --interaction-discover --channel chrome --gpu-angle gl-egl")
for page in pages:
    slug = page["slug"]
    if os.path.exists(f"{TRACES}/{slug}/trace.json"):
        continue
    monitor["peak"] = 0
    started = time.time()
    log(f"=== probe {slug} ===")
    result = sh(f"timeout 900 npx tsx src/probe/run.ts --url '{page['url']}' --out {TRACES}/{slug} {STRICT} > {TRACES}/{slug}.log 2>&1", cwd=REPO, env=env, timeout=960)
    log(f"[exit {slug}={result.returncode} @ {int(time.time() - started)}s | puncak suhu {monitor['peak']}°C]")
monitor["run"] = False

# ── 8. bandingkan dengan referensi Pc-D ──────────────────────────────────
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
    path = f"{TRACES}/{slug}/trace.json"
    if not os.path.exists(path):
        rows.append({"slug": slug, "pass": False, "why": "trace tidak ada"})
        continue
    rects, settled, n, height = new_geometry(path)
    ref = reference[slug]
    a, b = ref["settled0"], settled
    both = set(a) & set(b)
    row = {"slug": slug, "elements": (ref["elements"], n), "height": (ref["height"], height)}
    if not both:
        row.update(pass_=False, why="tidak ada kotak settle yang cocok")
    else:
        diffs = [max(abs(a[k][i] - b[k][i]) for i in range(4)) for k in both]
        ok = sum(1 for d in diffs if d <= TOL)
        ra, rb = ref["rects"], rects
        rboth = [k for k in set(ra) & set(rb) if ra[k] and rb[k]]
        rdiffs = [max(abs(ra[k][i] - rb[k][i]) for i in range(4)) for k in rboth]
        rok = sum(1 for d in rdiffs if d <= TOL)
        def box_delta(k):
            return max(abs(a[k][i] - b[k][i]) for i in range(4))

        same_ids = set(a) == set(b)
        row["matched"] = len(both)
        row["only_ref"] = len(set(a) - set(b))
        row["only_new"] = len(set(b) - set(a))
        row["settle_frac_ok"] = ok / len(diffs)
        row["rect_frac_ok"] = (rok / len(rdiffs)) if rdiffs else None
        row["max_diff"] = max(diffs)
        row["worst"] = max(both, key=box_delta)
        row["pass_"] = same_ids and ok / len(diffs) >= PASS_FRAC and (not rdiffs or rok / len(rdiffs) >= PASS_FRAC)
        row["worst_tag"] = ref.get("tags", {}).get(row["worst"])
    rows.append(row)
    passed += 1 if row.get("pass_") else 0

verdict = "MESIN KAGGLE SETARA (resep ketat, probe berurutan)" if passed == len(pages) else "TIDAK SETARA — korpus dua mesin tidak boleh dicampur"
lines = ["# Validasi silang-mesin: Kaggle GPU vs Pc-D A30", "",
         "| halaman | elemen (Pc-D / Kaggle) | tinggi | cocok | hanya satu sisi | settle ≤0,5px | rect ≤0,5px | maks Δ | terburuk | lulus |", "|---|---|---|---|---|---|---|---|---|---|"]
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
