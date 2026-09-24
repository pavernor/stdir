"""IPC conductor: unix socket newline-JSON.

Satu socket per sesi situs (runs/<out>/conductor.sock). Klien:
  - native_host/stdir_host.py  (jembatan NM ⇄ ekstensi)
  - (pilot berjalan in-process — cukup memanggil handler conductor)
"""
from __future__ import annotations

import json
import logging
import os
import socket
import threading

log = logging.getLogger("stdir.ipc")


class ConductorServer:
    """Menerima banyak klien; setiap pesan → on_message(client_id, obj)."""

    def __init__(self, sock_path: str, on_message):
        self.sock_path = sock_path
        self.on_message = on_message
        self._clients: dict[int, socket.socket] = {}
        self._lock = threading.Lock()
        self._next = 0
        self._running = True
        if os.path.exists(sock_path):
            os.unlink(sock_path)
        self._srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._srv.bind(sock_path)
        self._srv.listen(8)
        threading.Thread(target=self._accept_loop, daemon=True).start()

    # -- server side ----------------------------------------------------
    def _accept_loop(self):
        while self._running:
            try:
                conn, _ = self._srv.accept()
            except OSError:
                return
            with self._lock:
                cid = self._next
                self._next += 1
                self._clients[cid] = conn
            threading.Thread(target=self._reader, args=(cid, conn),
                             daemon=True).start()

    def _reader(self, cid: int, conn: socket.socket):
        try:
            fh = conn.makefile("r", encoding="utf-8")
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    self.on_message(cid, json.loads(line))
                except Exception:  # pesan satu klien tak boleh mematikan server
                    log.exception("handler error (cid=%s)", cid)
        except OSError:
            pass
        finally:
            with self._lock:
                self._clients.pop(cid, None)
            try:
                conn.close()
            except OSError:
                pass

    def send(self, cid: int, obj: dict) -> bool:
        with self._lock:
            conn = self._clients.get(cid)
        if conn is None:
            return False
        try:
            conn.sendall((json.dumps(obj) + "\n").encode("utf-8"))
            return True
        except OSError:
            return False

    def stop(self):
        self._running = False
        with self._lock:
            for conn in self._clients.values():
                try:
                    conn.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            self._clients.clear()
        try:
            self._srv.close()
        except OSError:
            pass
        try:
            os.unlink(self.sock_path)
        except OSError:
            pass


class ConductorClient:
    """Klien untuk proses eksternal (mis. host NM)."""

    def __init__(self, sock_path: str, timeout: float = 10.0):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(timeout)
        self.sock.connect(sock_path)
        self._fh = self.sock.makefile("r", encoding="utf-8")

    def send(self, obj: dict):
        self.sock.sendall((json.dumps(obj) + "\n").encode("utf-8"))

    def recv(self, timeout: float | None = None) -> dict | None:
        if timeout is not None:
            self.sock.settimeout(timeout)
        line = self._fh.readline()
        if not line:
            return None
        return json.loads(line)

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass
