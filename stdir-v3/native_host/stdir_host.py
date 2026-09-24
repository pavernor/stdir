#!/usr/bin/env python3
"""Fase 3 — host Native Messaging: jembatan stdio ⇄ conductor unix socket.

Chrome meluncurkan proses ini dengan argv[1] = origin ekstensi dan env
STDIR_SOCKET + STDIR_WORKER diwarisi dari proses Chrome (lihat run_site.py).
Framing dua arah: [uint32 LE panjang][JSON UTF-8]  (docs/05 §1).
"""
from __future__ import annotations

import json
import os
import socket
import struct
import sys
import threading

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_msg(buf):
    header = buf.read(4)
    if len(header) < 4:
        return None
    (n,) = struct.unpack("<I", header)
    if n == 0:
        return {}
    return json.loads(buf.read(n).decode("utf-8"))


def write_msg(out, obj) -> None:
    data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    out.write(struct.pack("<I", len(data)))
    out.write(data)
    out.flush()


def main() -> int:
    origin = sys.argv[1] if len(sys.argv) > 1 else ""
    if not origin.startswith("chrome-extension://"):
        print(f"stdir_host: origin mencurigakan: {origin!r}", file=sys.stderr)

    sock_path = os.environ.get("STDIR_SOCKET")
    worker = os.environ.get("STDIR_WORKER", "w0")
    if not sock_path:
        print("stdir_host: STDIR_SOCKET tidak diset", file=sys.stderr)
        return 1

    try:
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.connect(sock_path)
    except OSError as exc:
        print(f"stdir_host: gagal konek conductor: {exc}", file=sys.stderr)
        return 1

    fh = conn.makefile("r", encoding="utf-8")
    _send_line(conn, {"type": "HELLO", "worker": worker, "origin": origin})

    # conductor → chrome
    def pump_socket():
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                write_msg(sys.stdout.buffer, json.loads(line))
            except Exception as exc:  # pesan rusak: laporkan, jangan matikan
                print(f"stdir_host: pesan conductor rusak: {exc}", file=sys.stderr)
        # socket conductor ditutup → tidak ada gunanya hidup lagi
        os._exit(0)

    threading.Thread(target=pump_socket, daemon=True).start()

    # chrome → conductor
    stdin = sys.stdin.buffer
    while True:
        try:
            msg = read_msg(stdin)
        except Exception as exc:
            print(f"stdir_host: pesan chrome rusak: {exc}", file=sys.stderr)
            break
        if msg is None:
            break
        msg.setdefault("worker", worker)
        if not _send_line(conn, msg):
            break
    os._exit(0)


def _send_line(conn: socket.socket, obj: dict) -> bool:
    try:
        conn.sendall((json.dumps(obj) + "\n").encode("utf-8"))
        return True
    except OSError:
        return False


if __name__ == "__main__":
    sys.exit(main())
