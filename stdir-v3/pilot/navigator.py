"""Fase 3a — navigator pilot: SATU-SATUNYA pemegang otoritas input fase anti-bot.

BATASAN KERAS (docs/03):
  * Boleh  : move / click / click_page / type / press / locate_and_click / wait
  * HARAM  : scroll dalam bentuk apa pun. Wheel OS = lompatan gulir tak
             terprediksi → merusak kalibrasi Δy=25px ST-DIR.
             Ekstensi (02-scroller.js) yang menggulir secara matematis.
"""
from __future__ import annotations

import json
import random
import time
import typing

from .bezier import human_move_to

if typing.TYPE_CHECKING:  # pyautogui diimport lazy (butuh DISPLAY)
    import pyautogui


class ScrollIsForbidden(Exception):
    """Scroll via PyAutoGUI dilarang — lihat docs/03 §1."""


class Pilot:
    def __init__(self, emit, request_offset, bezier_cfg: dict | None = None,
                 rng: random.Random | None = None):
        """emit: callback (dict) → conductor; request_offset: () → (sx, sy)
        offset layar dari origin halaman (dari SCAN.viewport ekstensi)."""
        import pyautogui as pg  # noqa: importer wajib set DISPLAY dulu
        pg.PAUSE = 0
        pg.FAILSAFE = False
        self.pg = pg
        self.emit = emit
        self.request_offset = request_offset
        self.cfg = {"jitter": 0.7, "spread": 0.30, "overshoot_prob": 0.07,
                    **(bezier_cfg or {})}
        self.rng = rng or random.Random()

    # -- primitif gerak ---------------------------------------------------
    def move_to(self, x: float, y: float):
        human_move_to(x, y, rng=self.rng, **self.cfg)

    def click(self, x: float, y: float, *, hold: float | None = None):
        self.move_to(x, y)
        time.sleep(self.rng.uniform(0.05, 0.16))  # jeda aim khas manusia
        self.pg.mouseDown()
        time.sleep(hold if hold is not None else self.rng.uniform(0.04, 0.11))
        self.pg.mouseUp()
        self.emit({"type": "PILOT_STATUS", "did": "click", "x": x, "y": y})

    def click_page(self, px: float, py: float):
        """Klik koordinat HALAMAN → dikoreksi offset viewport Chrome."""
        ox, oy = self.request_offset()
        self.click(ox + px, oy + py)

    # -- input lain ---------------------------------------------------------
    def type(self, text: str, interval: float | None = None):
        for ch in text:
            self.pg.typewrite(ch)
            time.sleep(interval if interval is not None
                       else self.rng.uniform(0.05, 0.15))

    def press(self, key: str):
        self.pg.press(key)

    def locate_and_click(self, image: str, confidence: float = 0.8,
                         timeout: float = 30.0) -> bool:
        """Cari templat PNG di layar lalu klik (mis. checkbox Turnstile)."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                box = self.pg.locateOnScreen(image, confidence=confidence)
            except Exception:
                box = None  # pyautogui melempar ImageNotFound → anggap belum ada
            if box:
                cx, cy = box.left + box.width / 2, box.top + box.height / 2
                self.click(cx, cy)
                return True
            time.sleep(0.5)
        return False

    def wait(self, ms: int):
        time.sleep((ms / 1000.0) * self.rng.uniform(0.9, 1.2))

    # -- yang HARAM ---------------------------------------------------------
    def scroll(self, *args, **kwargs):
        raise ScrollIsForbidden(
            "PyAutoGUI dilarang menggulir (docs/03 §1): wheel OS merusak "
            "kalibrasi Δy=25px. Ekstensi yang menggulir via scrollTo instant.")

    hscroll = scroll
    scroll_to = scroll

    def done(self):
        self.emit({"type": "PILOT_DONE"})


def run_actions(pilot: Pilot, actions: list[dict]):
    """Eksekusi aksi deklaratif dari sites.yaml (docs/03 §3)."""
    dispatch = {
        "wait": lambda a: pilot.wait(int(a["ms"])),
        "move": lambda a: pilot.move_to(a["x"], a["y"]),
        "click": lambda a: pilot.click(a["x"], a["y"]),
        "click_page": lambda a: pilot.click_page(a["x"], a["y"]),
        "type": lambda a: pilot.type(a["text"]),
        "press": lambda a: pilot.press(a["key"]),
        "locate_click": lambda a: pilot.locate_and_click(
            a["img"], float(a.get("confidence", 0.8))),
    }
    for act in actions or []:
        do = act.get("do")
        if do not in dispatch:
            raise ValueError(f"aksi pilot tak dikenal: {do!r} (aksi={act})")
        dispatch[do](act)
    pilot.done()


if __name__ == "__main__":  # uji mandiri: python3 -m pilot.navigator --actions '[{"do":"wait","ms":2000}]'
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--actions", default="[]")
    a = ap.parse_args()
    run_actions(Pilot(emit=lambda m: print(json.dumps(m), flush=True),
                      request_offset=lambda: (0, 0)),
                json.loads(a.actions))
