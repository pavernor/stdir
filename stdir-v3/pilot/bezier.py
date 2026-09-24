"""Fase 2 — dinamika kursor Bézier: akselerasi, easing, micro-jitter, overshoot.

Meniru gerakan tangan: lintasan kubik acak, smoothstep easing, jitter Gaussian,
dan koreksi kecil setelah melewati target. Kursor bergerak di dalam display
virtual — kursor fisik mesin tidak tersentuh.
"""
from __future__ import annotations

import math
import random
import time

_PG = None


def _pg():
    """Import PyAutoGUI lazy: DISPLAY harus sudah diset sebelum import."""
    # Nama cache wajib beda dari nama fungsi: `_pg = None` lalu `def _pg()`
    # membuat `_pg is None` tak pernah benar → yang kembali objek fungsi
    # (ditemukan saat uji jalur pilot, 2026-09-23).
    global _PG
    if _PG is None:
        import pyautogui as pg
        pg.PAUSE = 0          # kita atur timing sendiri per langkah
        pg.FAILSAFE = False   # failsafe sudut layar tak berarti di sandbox
        _PG = pg
    return _PG


def _smoothstep(t: float) -> float:
    return t * t * (3.0 - 2.0 * t)


def _bez(p0, p1, p2, p3, t):
    mt = 1.0 - t
    return (
        mt**3 * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t**3 * p3[0],
        mt**3 * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t**3 * p3[1],
    )


def plan_path(start, end, *, jitter=0.7, spread=0.30, segs=None,
              rng: random.Random = random):
    """Titik-titik lintasan Bézier kubik start→end (titik akhir eksak)."""
    dx, dy = end[0] - start[0], end[1] - start[1]
    dist = math.hypot(dx, dy) or 1.0
    if segs is None:
        segs = max(18, min(96, int(dist / 10)))

    # dua titik kontrol: 25% & 75% sepanjang garis, ditarik tegak lurus acak
    ux, uy = dx / dist, dy / dist
    px, py = -uy, ux
    m1 = dist * spread * rng.uniform(-0.5, 0.5)
    m2 = dist * spread * rng.uniform(-0.5, 0.5)
    p0 = (float(start[0]), float(start[1]))
    p1 = (start[0] + dx * 0.25 + px * m1, start[1] + dy * 0.25 + py * m1)
    p2 = (start[0] + dx * 0.75 + px * m2, start[1] + dy * 0.75 + py * m2)
    p3 = (float(end[0]), float(end[1]))

    pts = []
    for i in range(1, segs + 1):
        t = _smoothstep(i / segs)
        x, y = _bez(p0, p1, p2, p3, t)
        if i < segs:  # micro-jitter; titik terakhir tetap eksak
            x += rng.gauss(0.0, jitter)
            y += rng.gauss(0.0, jitter)
        pts.append((x, y))
    return pts


def human_move_to(tx: float, ty: float, *, jitter=0.7, spread=0.30,
                  overshoot_prob=0.07, rng: random.Random = random):
    """Gerakkan kursor ke (tx,ty) seperti manusia. Koordinat = layar display."""
    pg = _pg()
    sx, sy = pg.position()
    dist = math.hypot(tx - sx, ty - sy)

    target = (tx, ty)
    overshoot = dist > 60 and rng.random() < overshoot_prob
    if overshoot:  # lewat 4–12px lalu kembali
        ox = tx + (tx - sx) / dist * rng.uniform(4, 12)
        oy = ty + (ty - sy) / dist * rng.uniform(4, 12)
        target = (ox, oy)

    for x, y in plan_path((sx, sy), target, jitter=jitter, spread=spread, rng=rng):
        pg.moveTo(int(round(x)), int(round(y)))
        time.sleep(rng.uniform(0.004, 0.014))

    if overshoot:  # koreksi kecil menuju target sebenarnya
        for x, y in plan_path(target, (tx, ty), jitter=jitter * 0.5,
                              spread=0.05, segs=8, rng=rng):
            pg.moveTo(int(round(x)), int(round(y)))
            time.sleep(rng.uniform(0.006, 0.012))
    pg.moveTo(int(round(tx)), int(round(ty)))
