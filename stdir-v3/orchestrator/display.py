"""Fase 1 — display virtual per worker: Xvfb (produksi) / Xephyr (dev).

Aturan wajib: display TANPA window manager membuat geometri Chrome tak
terprediksi → koordinat PyAutoGUI meleset. start_wm() wajib dipanggil.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import time
from dataclasses import dataclass, field


class DisplayError(RuntimeError):
    pass


def _require(binary: str, hint: str):
    if not shutil.which(binary):
        raise DisplayError(f"'{binary}' tidak ditemukan. {hint}")


@dataclass
class VirtualDisplay:
    number: int
    width: int = 1920
    height: int = 1080
    depth: int = 24
    driver: str = "xvfb"      # xvfb | xephyr
    wm: str = "fluxbox"

    _proc: subprocess.Popen | None = field(default=None, repr=False)
    _wm_proc: subprocess.Popen | None = field(default=None, repr=False)

    @property
    def display(self) -> str:
        return f":{self.number}"

    @property
    def env(self) -> dict:
        e = os.environ.copy()
        e["DISPLAY"] = self.display
        # Kotoran sesi host wajib dibuang: Chrome/Ozone yang melihat
        # WAYLAND_DISPLAY bisa melompati Xvfb dan menembus layar fisik
        # (KDE Plasma/Wayland); variabel desktop-file (VS Code/KDE) meracuni
        # WM_CLASS Chrome — terbukti: jendela CfT ber-WM_CLASS "code …"
        # (docs/01 §2, docs/07 B10).
        for var in ("WAYLAND_DISPLAY", "XAUTHORITY",
                    "BAMF_DESKTOP_FILE_HINT", "GIO_LAUNCHED_DESKTOP_FILE",
                    "CHROME_DESKTOP", "DESKTOP_STARTUP_ID",
                    "XDG_ACTIVATION_TOKEN"):
            e.pop(var, None)
        # pyscreeze/pyautogui memilih backend screenshot dari env ini: tanpa
        # 'x11' eksplisit (atau WAYLAND_DISPLAY hadir), scrot tak dipakai dan
        # locateOnScreen gagal — jadi dipaksa, bukan dihapus (docs/07 B11).
        e["XDG_SESSION_TYPE"] = "x11"
        return e

    def has_visible_window(self, pid: int | None = None,
                           timeout: float = 12.0) -> bool:
        """True bila proses (pid) punya jendela terlihat di display ini.

        Kalau Chrome lolos ke Wayland/layar fisik, tak ada jendela miliknya di
        Xvfb — pipeline berhenti, bukan mengukur layar yang salah (docs/01 §2).
        """
        if not shutil.which("xdotool"):
            return True  # tanpa xdotool: tak bisa memverifikasi, jangan blokir
        deadline = time.time() + timeout
        while time.time() < deadline:
            args = ["xdotool", "search", "--onlyvisible"]
            args += ["--pid", str(pid)] if pid else ["--name", ".+"]
            r = subprocess.run(args, env=self.env, capture_output=True, text=True)
            if r.stdout.strip():
                return True
            time.sleep(0.5)
        return False

    # -- lifecycle --------------------------------------------------------
    def start(self):
        if self.driver == "xvfb":
            _require("Xvfb", "sudo apt install xvfb")
            cmd = ["Xvfb", self.display, "-screen", "0",
                   f"{self.width}x{self.height}x{self.depth}",
                   "-nolisten", "tcp"]
        elif self.driver == "xephyr":
            _require("Xephyr", "sudo apt install xserver-xephyr (dev saja)")
            cmd = ["Xephyr", self.display, "-ac",
                   "-screen", f"{self.width}x{self.height}x{self.depth}"]
        else:
            raise DisplayError(f"driver tak dikenal: {self.driver}")
        self._proc = subprocess.Popen(cmd, env=self.env,
                                      stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL)
        self._wait_ready()

    def _wait_ready(self, timeout: float = 20.0):
        _require("xdpyinfo", "sudo apt install x11-utils")
        deadline = time.time() + timeout
        while time.time() < deadline:
            r = subprocess.run(["xdpyinfo", "-display", self.display],
                               env=self.env, capture_output=True)
            if r.returncode == 0:
                return
            if self._proc.poll() is not None:
                raise DisplayError(f"{self.driver} mati saat start (display {self.display})")
            time.sleep(0.25)
        raise DisplayError(f"display {self.display} tidak siap dalam {timeout}s")

    def start_wm(self):
        _require(self.wm, f"sudo apt install {self.wm}")
        # fluxbox/openbox memahami -display; env juga diset untuk aman.
        self._wm_proc = subprocess.Popen(
            [self.wm, "-display", self.display], env=self.env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.0)  # beri WM waktu memetakan root window

    def stop(self):
        for proc in (self._wm_proc, self._proc):
            if proc and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()

    def __enter__(self):
        self.start()
        self.start_wm()
        return self

    def __exit__(self, *exc):
        self.stop()


if __name__ == "__main__":  # util manual: python3 -m orchestrator.display --no 20
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--no", type=int, default=20)
    ap.add_argument("--driver", default="xephyr", choices=["xvfb", "xephyr"])
    ap.add_argument("--size", default="1600x900x24")
    a = ap.parse_args()
    w, h, d = (int(x) for x in a.size.split("x"))
    vd = VirtualDisplay(a.no, w, h, d, driver=a.driver)
    vd.start()
    vd.start_wm()
    print(f"{a.driver} {vd.display} siap ({a.size}, WM {vd.wm}). Ctrl-C untuk matikan.")
    try:
        signal_wait = getattr(time, "sleep")
        while True:
            signal_wait(3600)
    except KeyboardInterrupt:
        vd.stop()
