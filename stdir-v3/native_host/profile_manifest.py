#!/usr/bin/env python3
"""Manifest NM per-profil (docs/05 §2).

Chrome mencari host di `<user-data-dir>/NativeMessagingHosts/`. Karena v3
selalu memakai profil isolat (`runs/site/<slug>/profile`), manifest global di
`~/.config/google-chrome/` TIDAK terlihat — gejala: log Chrome
`Can't find manifest for native messaging host com.stdir.host`, lalu
`HELLO tak datang ≤60s` di conductor (run COLLINS pertama, 2026-09-23).

ID ekstensi unpacked adalah turunan path absolut (sha256 → 32 hex → a-p),
jadi tak perlu menyalin ID dari chrome://extensions.
"""
from __future__ import annotations

import hashlib
import json
import os

HOST_ID = "com.stdir.host"


def unpacked_extension_id(ext_dir: str) -> str:
    """ID deterministik ekstensi unpacked dari path absolut direktori extension/."""
    digest = hashlib.sha256(os.path.abspath(ext_dir).encode("utf-8")).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in digest)


def install(profile_dir: str, ext_dir: str, host_script: str) -> str:
    """Tulis manifest NM ke dalam profil Chrome; kembalikan path manifest."""
    manifest_dir = os.path.join(profile_dir, "NativeMessagingHosts")
    os.makedirs(manifest_dir, exist_ok=True)
    os.chmod(host_script, 0o755)
    manifest = {
        "name": HOST_ID,
        "description": "ST-DIR v3 native messaging host (sensor ekstraksi)",
        "path": os.path.abspath(host_script),
        "type": "stdio",
        "allowed_origins": [
            f"chrome-extension://{unpacked_extension_id(ext_dir)}/",
        ],
    }
    path = os.path.join(manifest_dir, f"{HOST_ID}.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
    return path