"""Fase 1 — pool worker paralel: display + profil Chrome terisolasi per worker."""
from __future__ import annotations

import os
from dataclasses import dataclass

from .config import Config
from .display import VirtualDisplay


@dataclass
class Worker:
    index: int
    display: VirtualDisplay
    profile_dir: str

    @property
    def env(self) -> dict:
        e = self.display.env.copy()
        e["STDIR_WORKER"] = f"w{self.index}"
        return e


class WorkerPool:
    """Alokasi dinamis worker: DISPLAY = base_display + i.

    Pemakaian (biasanya lewat run_cohort.py, bukan langsung):

        with WorkerPool(cfg, n_workers=3, profile_root="runs/profiles") as pool:
            for worker in pool.idle_workers(): ...
    """

    def __init__(self, cfg: Config, n_workers: int, profile_root: str):
        self.cfg = cfg
        self.n = n_workers
        self.profile_root = profile_root
        self.workers: list[Worker] = []

    def start(self):
        os.makedirs(self.profile_root, exist_ok=True)
        for i in range(self.n):
            disp = VirtualDisplay(
                number=self.cfg.base_display + i,
                width=self.cfg.screen[0], height=self.cfg.screen[1],
                depth=self.cfg.screen[2], driver=self.cfg.driver, wm=self.cfg.wm)
            disp.start()
            disp.start_wm()
            profile = os.path.join(self.profile_root, f"w{i}")
            os.makedirs(profile, exist_ok=True)
            self.workers.append(Worker(i, disp, profile))
        return self

    def stop(self):
        for w in self.workers:
            w.display.stop()
        self.workers.clear()

    def __enter__(self):
        return self.start()

    def __exit__(self, *exc):
        self.stop()
