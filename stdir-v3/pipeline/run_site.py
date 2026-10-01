#!/usr/bin/env python3
"""Conductor end-to-end satu situs — merangkai Fase 1..4.

Urutan (docs/00 §4):
  Xvfb+fluxbox → Chrome(+ekstensi, profil isolat) → HELLO → pilot anti-bot
  → PILOT_DONE → BEGIN_EXTRACTION → FRAME*/DONE → trace-v3.jsonl + meta.json
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from native_host.profile_manifest import install as install_nm_manifest  # noqa: E402
from orchestrator.config import Config           # noqa: E402
from orchestrator.display import VirtualDisplay  # noqa: E402
from orchestrator.ipc import ConductorServer     # noqa: E402
from pilot.navigator import Pilot, run_actions   # noqa: E402


class Conductor:
    """State machine: WAIT_PILOT → HANDOFF → SCRUB → DONE (docs/03 §2)."""

    def __init__(self, server: ConductorServer, trace_path: str):
        self.server = server
        self.trace = open(trace_path, "a", encoding="utf-8")
        self.ext_cid = None
        self.scan = None
        self.offset = (0, 0)
        self.frames = 0
        self.dropped = 0
        self.failed = None
        self.last_route_error = None
        self._parts: dict[int, dict] = {}
        self.chrome_ready = threading.Event()
        self.pilot_done = threading.Event()
        self.finished = threading.Event()

    # -- pesan masuk (server thread / pilot in-process) -------------------
    def handle(self, cid, msg: dict):
        t = msg.get("type")
        if t == "HELLO":
            self.ext_cid = cid
            self.chrome_ready.set()
        elif t == "SCAN":
            self.scan = msg
            vp = msg.get("viewport", {})
            self.offset = (vp.get("screenX", 0), vp.get("screenY", 0))
        elif t == "PILOT_STATUS":
            print(f"[pilot] {msg.get('did')} @ ({msg.get('x')},{msg.get('y')})")
        elif t == "PILOT_DONE":
            self.pilot_done.set()
        elif t == "PILOT_ERROR":
            self.failed = f"pilot: {msg.get('message')}"
            self.pilot_done.set()
        elif t in ("FRAME", "HFRAME"):
            if msg.get("parts", 1) <= 1:
                self._write(msg, msg.get("nodes", []))
            else:
                self._parts[msg["fid"]] = {"head": msg, "chunks": {}}
        elif t in ("FRAME_PART", "HFRAME_PART"):
            acc = self._parts.get(msg["fid"])
            if acc is None:
                self.dropped += 1
                return
            acc["chunks"][msg["seq"]] = msg.get("nodes", [])
            head = acc["head"]
            if len(acc["chunks"]) == head["parts"]:
                if all(i in acc["chunks"] for i in range(head["parts"])):
                    nodes: list = []
                    for i in range(head["parts"]):
                        nodes.extend(acc["chunks"][i])
                    self._write(head, nodes)
                else:
                    self.dropped += 1
                del self._parts[msg["fid"]]
        elif t == "DONE":
            self.last_route_error = None
            self.finished.set()
        elif t == "ERROR":
            # routeToTab bisa error SEBELUM frame (race injeksi content script:
            # BEGIN_EXTRACTION diantre lalu ditembak ulang, percobaan pertama
            # jatuh) maupun SESUDAH ekstraksi (tab ditutup saat finalisasi).
            # Keduanya kosmetik bila run akhirnya selesai — simpan dulu,
            # putuskan saat finalisasi (DONE membersihkannya).
            self.last_route_error = f"{msg.get('where')}: {msg.get('message')}"

    def _write(self, head: dict, nodes: list):
        rec = {k: head[k] for k in
               ("type", "fid", "pos", "tv", "viewport", "truncated", "total")
               if k in head}
        rec["nodes"] = nodes
        self.trace.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.trace.flush()
        self.frames += 1

    # -- transisi ----------------------------------------------------------
    def begin_extraction(self, cfg: Config):
        if not self.server.send(self.ext_cid, {
                "type": "BEGIN_EXTRACTION",
                "step": cfg.scroll_step, "pumpMs": cfg.pump_ms,
                "nodeCap": cfg.node_cap, "maxFrames": cfg.max_frames or 0}):
            self.failed = "socket: BEGIN_EXTRACTION gagal terkirim"

    def wait_offset(self, timeout: float = 15.0):
        deadline = time.time() + timeout
        while self.scan is None and time.time() < deadline:
            time.sleep(0.1)
        return self.offset


def launch_chrome(cfg: Config, disp: VirtualDisplay, out_dir: str, url: str,
                  sock_path: str) -> subprocess.Popen:
    profile = os.path.join(out_dir, "profile")  # profil ketat per sesi (docs/01 §3)
    # Profil bekas memulihkan tab sesi lama: beberapa tab hidup bersamaan dan
    # BEGIN_EXTRACTION bisa mendarat di tab zombie → SCAN tak pernah datang
    # (dibuktikan run smoke 2026-09-23: 7 REGISTER dari 7 tab). Sesi = profil baru.
    if os.path.isdir(profile):
        shutil.rmtree(profile, ignore_errors=True)
    os.makedirs(profile, exist_ok=True)
    # Manifest NM WAJIB di dalam profil: Chrome mencari di <user-data-dir>/,
    # bukan ~/.config/google-chrome (docs/05 §2).
    nm_path = install_nm_manifest(
        profile, cfg.extension_arg(),
        os.path.join(ROOT, "native_host", "stdir_host.py"))
    print(f"[stdir] manifest NM profil: {nm_path}")
    w, h, _ = cfg.screen
    env = disp.env.copy()
    env["STDIR_SOCKET"] = sock_path
    env["STDIR_WORKER"] = f"d{disp.number}"
    cmd = [
        cfg.chrome_bin,
        f"--user-data-dir={profile}",
        "--no-first-run", "--no-default-browser-check",
        "--disable-session-crashed-bubble", "--disable-infobars",
        "--disable-blink-features=AutomationControlled",
        # Paksa X11/Ozone: jangan pernah biarkan Chrome memilih Wayland dan
        # menembus layar fisik (env host sudah dibersihkan di VirtualDisplay.env).
        "--ozone-platform=x11",
        # WebGL software rendering (Xvfb tanpa GPU): situs WebGL/3D hang tanpa ini.
        "--enable-unsafe-swiftshader",
        "--use-gl=angle", "--use-angle=swiftshader",
        # Identitas jendela stabil: tanpa ini WM_CLASS mewarisi desktop-file
        # host (terbukti "code …" karena BAMF_DESKTOP_FILE_HINT VS Code).
        "--class=google-chrome",
        f"--window-size={w},{h}", "--window-position=0,0",
        f"--load-extension={cfg.extension_arg()}",
        url,
    ]
    import tempfile
    logf = open(os.path.join(out_dir, 'chrome-stderr.log'), 'w')
    return subprocess.Popen(cmd, env=env,
                            stdout=logf, stderr=logf)


def load_actions(spec: str | None, cfg: Config) -> list:
    if not spec:
        return cfg.pilot_actions
    if spec.startswith("@"):
        with open(spec[1:], "r", encoding="utf-8") as fh:
            return json.load(fh)
    return json.loads(spec)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--url", required=True)
    ap.add_argument("--slug")
    ap.add_argument("--out", default=None)
    ap.add_argument("--display-no", type=int, default=None)
    ap.add_argument("--driver", choices=["xvfb", "xephyr"], default=None)
    ap.add_argument("--config", default=None)
    ap.add_argument("--actions", default=None,
                    help="JSON aksi pilot, atau @file.json (docs/03 §3)")
    ap.add_argument("--skip-pilot", action="store_true")
    args = ap.parse_args()

    cfg = Config.load(args.config)
    if args.driver:
        cfg.driver = args.driver
    slug = args.slug or args.url.split("//")[-1].split("/")[0].replace("www.", "")
    out_dir = args.out or os.path.join(ROOT, "runs", "site", slug)
    os.makedirs(out_dir, exist_ok=True)

    started = time.time()
    # Wajib absolut: host NM di-spawn Chrome dengan CWD berbeda — path
    # relatif membuat sock.connect jatuh ENOENT dan HELLO tak pernah datang
    # (terdiagnosis dari chrome-stderr.log: "Host has exited").
    sock_path = os.path.abspath(os.path.join(out_dir, "conductor.sock"))
    trace_path = os.path.join(out_dir, "trace-v3.jsonl")
    if os.path.exists(trace_path):
        os.unlink(trace_path)

    conductor = Conductor(None, trace_path)
    server = ConductorServer(sock_path, conductor.handle)
    conductor.server = server
    disp = VirtualDisplay(
        number=args.display_no if args.display_no is not None else cfg.base_display,
        width=cfg.screen[0], height=cfg.screen[1], depth=cfg.screen[2],
        driver=cfg.driver, wm=cfg.wm)
    chrome = None
    status = "abort"

    try:
        print(f"[stdir] {slug}: display {disp.display} ({cfg.driver}) + {cfg.wm}")
        disp.start()
        disp.start_wm()
        chrome = launch_chrome(cfg, disp, out_dir, args.url, sock_path)

        if not conductor.chrome_ready.wait(timeout=60):
            raise RuntimeError("HELLO tak datang ≤60s (cek ID ekstensi/install "
                               "manifest — docs/05 §2)")
        print("[stdir] ekstensi terhubung (HELLO)")
        # Guard isolasi: pastikan Chrome benar-benar render di display virtual.
        if not disp.has_visible_window(pid=chrome.pid):
            raise RuntimeError(
                "Chrome tak punya jendela di display virtual — kemungkinan render "
                "di Wayland/layar fisik (WAYLAND_DISPLAY/Ozone; docs/01 §2)")

        if not args.skip_pilot:
            # DISPLAY diset sebelum Pilot menyentuh pyautogui (Fase 1 → 3a).
            # XAUTHORITY wajib menunjuk file (kosong) milik run ini: tanpa itu
            # python-xlib jatuh ke ~/.Xauthority dan gagal — padahal Xvfb v3
            # tidak memakai auth sama sekali (ditemukan saat uji env bersih).
            os.environ["DISPLAY"] = disp.display
            os.environ.pop("WAYLAND_DISPLAY", None)
            # pyscreeze butuh sinyal X11 eksplisit untuk memakai scrot
            # (docs/07 B11) — dipaksa, bukan dihapus.
            os.environ["XDG_SESSION_TYPE"] = "x11"
            auth_path = os.path.join(out_dir, ".Xauthority")
            with open(auth_path, "w", encoding="utf-8"):
                pass
            os.environ["XAUTHORITY"] = auth_path
            pilot = Pilot(
                emit=lambda m: conductor.handle("pilot", m),
                request_offset=lambda: conductor.wait_offset(),
                bezier_cfg=cfg.bezier)
            try:
                run_actions(pilot, load_actions(args.actions, cfg))
            except Exception as exc:
                conductor.handle("pilot", {"type": "PILOT_ERROR",
                                           "message": str(exc)})

            if not conductor.pilot_done.wait(timeout=cfg.pilot_timeout):
                raise RuntimeError("PILOT_DONE tak datang ≤ "
                                   f"{cfg.pilot_timeout}s — situs mungkin loop challenge")
        else:
            conductor.pilot_done.set()

        if conductor.failed:
            raise RuntimeError(conductor.failed)
        print("[stdir] handoff → ekstensi (BEGIN_EXTRACTION)")
        conductor.begin_extraction(cfg)

        # SCAN datang SETELAH protokol font/media ekstensi (≤ ~18 s): jangan
        # hitung estimasi dari scan=None (doc_h 0 → est 99 s → foodnia timeout
        # pada 887/2424 frame, trace parsial). Tunggu SCAN dulu.
        scan_deadline = time.time() + 60
        while (conductor.scan is None and not conductor.finished.is_set()
               and not conductor.failed and time.time() < scan_deadline):
            time.sleep(0.2)
        doc_h = (conductor.scan or {}).get("docHeight", 0)
        est = (doc_h / cfg.scroll_step + 20) * (cfg.frame_s * 2 + 0.15) + 60
        if conductor.finished.wait(timeout=est):
            status = "done" if not conductor.failed else "error"
        else:
            status = "timeout"
        if conductor.failed and status != "error":
            status = "error"
        # Error route yang tak pernah dibersihkan DONE = run memang tak selesai.
        if conductor.last_route_error and status == "timeout":
            status = "error"
            conductor.failed = conductor.last_route_error
    except Exception as exc:
        conductor.failed = str(exc)
        status = "abort"
        print(f"[stdir] GAGAL: {exc}", file=sys.stderr)
    finally:
        meta = {
            "version": 3, "url": args.url, "slug": slug, "status": status,
            "error": conductor.failed, "frames": conductor.frames,
            "dropped_frames": conductor.dropped, "scan": conductor.scan,
            "display": disp.display, "driver": cfg.driver,
            "config": cfg.as_dict(),
            "started": started, "ended": time.time(),
            "duration_s": round(time.time() - started, 1),
        }
        with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf-8") as fh:
            json.dump(meta, fh, ensure_ascii=False, indent=2)
        print(f"[stdir] {slug}: status={status} frames={conductor.frames} "
              f"dropped={conductor.dropped} ({meta['duration_s']}s)")

        if chrome and chrome.poll() is None:
            chrome.terminate()
            try:
                chrome.wait(timeout=10)
            except subprocess.TimeoutExpired:
                chrome.kill()
        disp.stop()
        server.stop()
        conductor.trace.close()
    return 0 if status == "done" else 1


if __name__ == "__main__":
    sys.exit(main())
