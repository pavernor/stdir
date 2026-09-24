"""Konfigurasi efektif: defaults.yaml → override → dataclass."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any, Optional

import yaml

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIG = os.path.join(REPO_ROOT, "config", "defaults.yaml")


@dataclass
class Config:
    # Fase 1
    driver: str = "xvfb"
    base_display: int = 10
    screen: tuple = (1920, 1080, 24)
    wm: str = "fluxbox"
    chrome_bin: str = "google-chrome"
    # Fase 3
    scroll_step: int = 25
    pilot_timeout: int = 180
    frame_s: float = 0.9
    pilot_actions: list = field(default_factory=lambda: [{"do": "wait", "ms": 9000}])
    # Fase 4
    pump_ms: int = 16
    node_cap: int = 2500
    max_frames: Optional[int] = None
    # Fase 2
    bezier: dict = field(default_factory=lambda: {
        "jitter": 0.7, "spread": 0.30, "overshoot_prob": 0.07})

    @classmethod
    def load(cls, path: Optional[str] = None) -> "Config":
        cfg = cls()
        for p in (DEFAULT_CONFIG, path):
            if not p or not os.path.exists(p):
                continue
            with open(p, "r", encoding="utf-8") as fh:
                data = yaml.safe_load(fh) or {}
            for key, val in data.items():
                if key == "screen" and isinstance(val, list):
                    val = tuple(val)
                if hasattr(cfg, key):
                    setattr(cfg, key, val)
        return cfg

    def extension_arg(self) -> str:
        """--load-extension untuk satu ekstensi v3 (content + stealth)."""
        return os.path.join(REPO_ROOT, "extension")

    def as_dict(self) -> dict[str, Any]:
        return {
            "driver": self.driver, "base_display": self.base_display,
            "screen": list(self.screen), "wm": self.wm,
            "chrome_bin": self.chrome_bin, "scroll_step": self.scroll_step,
            "pilot_timeout": self.pilot_timeout, "frame_s": self.frame_s,
            "pump_ms": self.pump_ms, "node_cap": self.node_cap,
            "max_frames": self.max_frames, "bezier": self.bezier,
        }
