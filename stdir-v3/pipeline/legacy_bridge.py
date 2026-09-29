#!/usr/bin/env python3
"""Seam v3 → v2: trace-v3.jsonl → ProbeOutput (src/probe/types.ts).

Implementasi penuh docs/04 §4 — pengganti STUB:
  1. states[] dari frame kontigu (pos.y) + identitas node stabil via `q` (path)
  2. matrix3d mentah → dekomposisi sumbu (translate/scale/rotate/skew) → F4
  3. clip-path + transition → `trig` (threshold, durasi, easing, delay) → F5
  4. hscroll → `hscroll` + track `hx` (rect.x vs scrollLeft) → F6
  5. retensi semantik: heading/teks/media tak dibuang kuota → F8
  6. field tambahan v3 (ax/ta/clip/trig/hscroll/media/shadow/q/d) bersifat
     aditif: builder v2 mengabaikan yang tak dikenal (JSON dimuat sebagai any).

Pemakaian:
    python3 pipeline/legacy_bridge.py runs/site/x/trace-v3.jsonl -o trace.json
    python3 pipeline/legacy_bridge.py runs/site/x/trace-v3.jsonl --check
    python3 pipeline/legacy_bridge.py --selftest
"""
from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import sys
import urllib.parse
from collections import Counter, OrderedDict

NUM_RE = re.compile(r"-?\d*\.?\d+(?:e[-+]?\d+)?", re.I)
TRANS_RE = re.compile(
    r"([a-z-]+)\s+([\d.]+)s\s+(cubic-bezier\([^)]*\)|[a-z-]+)(?:\s+([\d.]+)s)?")


class MediaIndex:
    """Indeks aset media multi-tier: exact URL, clean URL (tanpa query/hash),
    embedded proxy URL, path domain-agnostik, dan basename berkas unik.
    Mencegah kerapuhan pemetaan prefix."""
    def __init__(self, media_entries: list[dict]):
        self.exact: dict[str, str] = {}
        self.clean: dict[str, str] = {}
        self.path: dict[str, str] = {}
        self.basename: dict[str, str] = {}
        
        for m in media_entries:
            url = m.get("url")
            local_path = m.get("path")
            if not url or not local_path:
                continue
            if url.startswith("//"):
                url = "https:" + url
            self.exact[url] = local_path
            
            clean = url.split("?")[0].split("#")[0]
            self.clean[clean] = local_path
            self.clean[urllib.parse.unquote(clean)] = local_path
            
            parsed = urllib.parse.urlparse(clean)
            if parsed.path:
                clean_p = re.sub(r"/+", "/", parsed.path)
                self.path[parsed.path] = local_path
                self.path[clean_p] = local_path
                self.path[urllib.parse.unquote(clean_p)] = local_path
                bname = os.path.basename(clean_p)
                if bname and len(bname) > 4 and bname not in ("asset.bin", "thumbnail.webp"):
                    self.basename[bname] = local_path
                    self.basename[urllib.parse.unquote(bname)] = local_path

    def _resolve_single(self, candidate: str, base_url: str = "") -> str | None:
        if not candidate or candidate.startswith("data:"):
            return candidate
        candidate = candidate.strip().rstrip(";")
        if candidate.startswith("url(") and candidate.endswith(")"):
            candidate = candidate[4:-1].strip('\'" ;')
        if candidate.startswith("//"):
            candidate = "https:" + candidate

        # 1. Exact match
        if candidate in self.exact:
            return self.exact[candidate]

        # 2. Clean URL match (tanpa query string/hash)
        clean = candidate.split("?")[0].split("#")[0]
        if clean in self.clean:
            return self.clean[clean]
        unquoted = urllib.parse.unquote(clean)
        if unquoted in self.clean:
            return self.clean[unquoted]

        # 3. Embedded query URL (mis. /_next/image?url=... atau CDN proxy)
        parsed = urllib.parse.urlparse(candidate)
        if parsed.query:
            qs = urllib.parse.parse_qs(parsed.query)
            for param in ("url", "src", "target", "image", "uri", "file"):
                if param in qs and qs[param]:
                    embedded = urllib.parse.unquote(qs[param][0])
                    res = self._resolve_single(embedded, base_url=base_url)
                    if res and res != embedded:
                        return res

        # 4. Path match (domain-agnostik)
        if parsed.path:
            clean_path = re.sub(r"/+", "/", parsed.path)
            if clean_path in self.path:
                return self.path[clean_path]
            unquoted_path = urllib.parse.unquote(clean_path)
            if unquoted_path in self.path:
                return self.path[unquoted_path]

        # 5. Relative URL resolved against site base_url
        if base_url and (candidate.startswith("/") or candidate.startswith("./") or candidate.startswith("../")):
            abs_url = urllib.parse.urljoin(base_url, candidate)
            abs_clean = abs_url.split("?")[0].split("#")[0]
            if abs_clean in self.clean:
                return self.clean[abs_clean]
            abs_parsed = urllib.parse.urlparse(abs_clean)
            if abs_parsed.path and abs_parsed.path in self.path:
                return self.path[abs_parsed.path]

        # 6. Distinctive basename match
        bname = os.path.basename(parsed.path or clean)
        if bname in self.basename:
            return self.basename[bname]

        return None

    def resolve(self, src: str | None, base_url: str = "") -> str | None:
        if not src:
            return None

        s = src.strip().rstrip(";")
        is_css_url = False
        if s.startswith("url(") and s.endswith(")"):
            is_css_url = True
            s = s[4:-1].strip('\'" ;')

        # Evaluasi semua kandidat jika src adalah srcset berkoma.
        # Pemisah entry srcset adalah koma+spasi; koma TANPA spasi adalah
        # bagian URL (mis. Sanity `rect=0,1231,2880,1440`) — split koma polos
        # memotongnya menjadi `rect=0` → HTTP 400 (dua kartu placeholder).
        raw_candidates = [part.strip().split()[0].strip() for part in s.split(", ") if part.strip()]
        if not raw_candidates:
            return src

        # Cek dari kandidat tertinggi/terakhir ke pertama
        for cand in reversed(raw_candidates):
            resolved = self._resolve_single(cand, base_url=base_url)
            if resolved:
                return f"url('{resolved}')" if is_css_url else resolved

        # Fallback ke penyelesaian tunggal kandidat pertama jika belum terindeks
        primary = raw_candidates[0]
        res = self._resolve_single(primary, base_url=base_url) or primary
        return f"url('{res}')" if is_css_url else res


# ── matriks ─────────────────────────────────────────────────────────────────
def parse_matrix(value: str | None) -> list[float] | None:
    """matrix(a,b,c,d,e,f) atau matrix3d(a1..a16) → 16 angka kolom-mayor."""
    if not value or "matrix" not in value:
        return None
    body = value[value.index("(") + 1: value.rindex(")")]
    nums = [float(x) for x in NUM_RE.findall(body)]
    if len(nums) == 6:
        a, b, c, d, e, f = nums
        return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1]
    return nums if len(nums) == 16 else None


def _norm(v):
    return math.sqrt(sum(x * x for x in v))


def decompose(m: list[float]) -> dict:
    """Dekomposisi 3D ala CSS (unmatrix): translate, scale, skew, rotate XYZ."""
    R = [[m[c * 4 + r] for c in range(4)] for r in range(4)]  # baris-mayor
    persp = any(abs(R[3][c]) > 1e-6 for c in range(3)) or abs(R[3][3] - 1) > 1e-6
    if abs(R[3][3]) > 1e-12 and abs(R[3][3] - 1) > 1e-12:
        w = R[3][3]
        R = [[v / w for v in row] for row in R]

    tx, ty, tz = R[0][3], R[1][3], R[2][3]
    row = [R[0][:3], R[1][:3], R[2][:3]]

    sx = _norm(row[0]) or 1.0
    row[0] = [v / sx for v in row[0]]
    skew_xy = sum(a * b for a, b in zip(row[0], row[1]))
    row[1] = [b - a * skew_xy for a, b in zip(row[0], row[1])]
    sy = _norm(row[1]) or 1.0
    row[1] = [v / sy for v in row[1]]
    skew_xy /= sy

    skew_xz = sum(a * b for a, b in zip(row[0], row[2]))
    row[2] = [c - a * skew_xz for a, c in zip(row[0], row[2])]
    skew_yz = sum(a * b for a, b in zip(row[1], row[2]))
    row[2] = [c - a * skew_yz for a, c in zip(row[1], row[2])]
    sz = _norm(row[2]) or 1.0
    row[2] = [v / sz for v in row[2]]
    skew_xz /= sz
    skew_yz /= sz

    det = (
        row[0][0] * (row[1][1] * row[2][2] - row[1][2] * row[2][1])
        - row[0][1] * (row[1][0] * row[2][2] - row[1][2] * row[2][0])
        + row[0][2] * (row[1][0] * row[2][1] - row[1][1] * row[2][0])
    )
    if det < 0:
        sx, sy, sz = -sx, -sy, -sz
        row = [[-v for v in r] for r in row]

    clamp = lambda v: max(-1.0, min(1.0, v))  # noqa: E731
    ry = math.asin(clamp(-row[2][0]))
    rx = math.atan2(row[2][1], row[2][2])
    rz = math.atan2(row[1][0], row[0][0])

    out: dict = {}
    if abs(tx) > 0.01 or abs(ty) > 0.01 or abs(tz) > 0.01:
        out["t"] = [round(tx, 2), round(ty, 2), round(tz, 2)]
    if abs(sx - 1) > 0.001 or abs(sy - 1) > 0.001 or abs(sz - 1) > 0.001:
        out["s"] = [round(sx, 4), round(sy, 4), round(sz, 4)]
    if abs(rx) > 0.01 or abs(ry) > 0.01 or abs(rz) > 0.01:
        out["r"] = [round(math.degrees(rx), 2), round(math.degrees(ry), 2),
                    round(math.degrees(rz), 2)]
    if abs(skew_xy) > 0.001 or abs(skew_xz) > 0.001 or abs(skew_yz) > 0.001:
        out["k"] = [round(skew_xy, 4), round(skew_xz, 4), round(skew_yz, 4)]
    if persp:
        out["p"] = 1
    return out


def parse_transition(value: str) -> list[dict]:
    """'clip-path 0.8s cubic-bezier(...) 0.22s, …' → [{p,durMs,ease,delayMs}]."""
    out = []
    for match in TRANS_RE.finditer(value or ""):
        prop, dur, ease, delay = match.groups()
        out.append({"p": prop, "durMs": round(float(dur) * 1000),
                    "ease": ease, "delayMs": round(float(delay or 0) * 1000)})
    return out


def zero_inset(clip: str) -> str:
    """Kembaran 'terbuka' dari inset(): angka → 0, unit & round() dipertahankan.

    GSAP hanya menginterpolasi inset→inset berstruktur sama; inset→none snap
    (diuji di browser, docs/07 §8). Jadi clipTo = zero_inset(clipFrom).
    """
    body = _inset_body(clip)
    if body is None:
        return "inset(0% 0% 0% 0px)"
    head, _, radius = body.strip().partition(" round ")
    lengths = []
    for value in _split_lengths(head):
        unit = re.sub(r"^-?[\d.]+", "", value) or "px"
        lengths.append(f"0{unit}")
    twin = "inset(" + " ".join(lengths)
    if radius:
        twin += f" round {radius}"
    return twin + ")"


def _percent(value: str) -> float:
    """'12.5%' → 12.5 (bentuk persen kanonik bridge)."""
    return float(value.strip().rstrip("%"))


def _fmt_percent(value: float) -> str:
    text = f"{value:.3f}".rstrip("0").rstrip(".")
    return f"{text or '0'}%"


def _inset_body(clip: str | None) -> str | None:
    """Isi inset(...) dengan kurung berimbang; None bila bukan inset murni."""
    match = re.match(r"\s*inset\(", clip or "")
    if not match:
        return None
    depth = 1
    index = match.end()
    start = index
    while index < len(clip or ""):
        char = clip[index]
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return clip[start:index] if not clip[index + 1:].strip() else None
        index += 1
    return None


def _split_lengths(body: str) -> list[str]:
    """Pisah token spasi pada level atas saja (calc(0% + 3px) tetap utuh)."""
    out: list[str] = []
    depth = 0
    current = ""
    for char in body:
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        if char.isspace() and depth == 0:
            if current:
                out.append(current)
                current = ""
        else:
            current += char
    if current:
        out.append(current)
    return out


_CALC_RE = re.compile(
    r"^calc\(\s*(-?[\d.]+)%\s*([+-])\s*(-?[\d.]+)px\s*\)$")


def _length_to_percent(token: str, base: float | None) -> float | None:
    """Token inset → persen; None bila memakai var()/calc non-standar."""
    token = token.strip()
    if not token:
        return 0.0
    if token.endswith("%"):
        try:
            return _percent(token)
        except ValueError:
            return None
    if token.endswith("px"):
        number = float(re.sub(r"px$", "", token) or 0.0)
        return number / base * 100 if base else number
    calc = _CALC_RE.match(token)
    if calc:
        pct, sign, px = float(calc.group(1)), calc.group(2), float(calc.group(3))
        if not base:
            return pct + (px if sign == "+" else -px)
        return pct + (px / base * 100 if sign == "+" else -px / base * 100)
    try:
        return float(token)  # angka tanpa unit = px per spesifikasi
    except ValueError:
        return None


def normalize_inset(clip: str | None, width: float | None = None,
                    height: float | None = None) -> str | None:
    """inset() → bentuk 4-sisi kanonik dalam persen (syarat interpolasi GSAP).

    Sintaks shorthand (1..3 sisi) tidak bisa di-tween lintas-pivot karena
    jumlah parameter berbeda; px & calc(A% ± Bpx) dikonversi memakai dimensi
    kotak (kiri/kanan relatif lebar, atas/bawah relatif tinggi) agar struktur
    dan satuan sepadan. Bentuk yang tak bisa dikanonikalisasi (url()/var()/
    polygon()) mengembalikan None — pemanggil wajib melewatinya, bukan
    menaruh nilai setengah jadi.
    """
    if not clip:
        return None
    body = _inset_body(clip)
    if body is None:
        return None
    head, _, radius = body.strip().partition(" round ")
    tokens = _split_lengths(head) or ["0%"]
    base_w = float(width) if width and width > 0 else None
    base_h = float(height) if height and height > 0 else None

    top = _length_to_percent(tokens[0], base_h)
    first = tokens[0]
    right_token = tokens[1] if len(tokens) > 1 else first
    bottom_token = tokens[2] if len(tokens) > 2 else first
    left_token = tokens[3] if len(tokens) > 3 else right_token
    values = [
        top,
        _length_to_percent(right_token, base_w),
        _length_to_percent(bottom_token, base_h),
        _length_to_percent(left_token, base_w),
    ]
    if any(value is None for value in values):
        return None
    out = "inset(" + " ".join(_fmt_percent(value) for value in values)  # type: ignore[arg-type]
    if radius.strip():
        out += f" round {radius.strip()}"
    return out + ")"


def is_open_inset(clip: str | None) -> bool:
    """True bila inset sudah membuka penuh (semua sisi 0)."""
    body = _inset_body(clip)
    if body is None:
        return False
    head, _, _ = body.strip().partition(" round ")
    for token in _split_lengths(head):
        try:
            if abs(_percent(token)) > 1e-6:
                return False
        except ValueError:
            return False
    return True


# ── semantik ────────────────────────────────────────────────────────────────
HEADING = {"h1", "h2", "h3", "h4", "h5", "h6"}
TEXT_TAGS = {"p", "span", "li", "blockquote", "figcaption", "label", "small",
             "strong", "em", "time", "dd", "dt"}
MEDIA_TAGS = {"img", "video", "picture", "canvas", "svg", "mux-video",
              "model-viewer", "iframe"}


def infer_role(tag: str, cls: str, node: dict) -> str:
    if tag in HEADING:
        return "heading"
    if node.get("media") or tag in MEDIA_TAGS:
        return "media"
    if tag == "button" or re.search(r"\b(btn|cta|button)\b", cls):
        return "button"
    if "card" in cls:
        return "card"
    if tag in TEXT_TAGS or tag == "a":
        return "typography"
    return "container"


def first_family(ff: str | None) -> str | None:
    if not ff:
        return None
    return ff.split(",")[0].strip().strip('"').strip("'") or None


def map_style(s: dict) -> dict:
    st: dict = {}
    fs = s.get("fontSize")
    if fs and fs.endswith("px"):
        v = float(fs[:-2])
        if v:
            st["fs"] = round(v, 2)
    fw = s.get("fontWeight")
    if fw and fw.isdigit():
        st["fw"] = int(fw)
    if s.get("color"):
        st["c"] = s["color"]
    if s.get("backgroundColor"):
        st["bg"] = s["backgroundColor"]
    # computed border-radius bisa multi-nilai ("0px 0px 8px" / "8px 0px ..."):
    # ambil komponen pertama, parse aman — nilai aneh tidak boleh mematikan bridge.
    br = s.get("borderRadius")
    if br:
        first = br.split()[0] if br.split() else ""
        if first.endswith("px"):
            try:
                v = float(first[:-2])
            except ValueError:
                v = 0.0
            if v:
                st["br"] = round(v, 2)
    fam = first_family(s.get("fontFamily"))
    if fam:
        st["ff"] = fam
    # object-fit (Pilar 2): 'cover'/'contain' kanonik untuk pemutar media —
    # memaksa semuanya cover membuat video contain terpotong.
    ofit = s.get("objectFit")
    if ofit in ("cover", "contain", "none", "scale-down"):
        st["of"] = ofit
    ls = s.get("letterSpacing")
    if ls and ls.endswith("px"):
        v = float(ls[:-2])
        if abs(v) > 0.001:
            st["ls"] = round(v, 3)
    tt = {"uppercase": "upper", "lowercase": "lower", "capitalize": "cap"}.get(
        s.get("textTransform", ""))
    if tt:
        st["tt"] = tt
    return st


def parent_path(path: str) -> str | None:
    """'0.1.3s.2' → '0.1.3' (host bayangan); '0.1.3' → '0.1'; '0' → None."""
    if "." not in path:
        return None
    head, _ = path.rsplit(".", 1)
    if head.endswith("s"):
        head = head[:-1]
    return head


def assign_ids(els: dict) -> dict[str, str]:
    """id stabil = 'q<path>'; tabrakan path antar-tag diberi sufiks."""
    used: dict[str, int] = {}
    ids: dict[str, str] = {}
    for key in els:
        q = key.split("|", 1)[0]
        base = q if q.startswith("q") else f"e{len(ids)}"
        n = used.get(base, 0)
        used[base] = n + 1
        ids[key] = base if n == 0 else f"{base}#{n}"
    return ids


def load_frames(path: str):
    v, h = [], []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if rec.get("type") == "FRAME":
                v.append(rec)
            elif rec.get("type") == "HFRAME":
                h.append(rec)
    # Urutan EMISI (fid), bukan pos.y: frame `lag` (scrollY reset transien ke 0
    # di tengah sweep) tidak boleh dipindah ke awal — itu merusak urutan temporal
    # scrollSteps/trajektori (foodnia fid 141–142 → [0, 0, 0, 25, …]).
    v.sort(key=lambda r: r.get("fid", 0))
    return v, h


def element_key(node: dict) -> str:
    q = node.get("q")
    if q:
        return f"q{q}|{node['t']}"
    cls = (node.get("c") or "")[:24]
    rect = ",".join(str(round(x)) for x in node.get("r", [0, 0, 0, 0]))
    return f"{node['t']}|{cls}|{rect}"


ROLE_PRIORITY = {"heading": 1.0, "media": 0.95, "button": 0.85,
                 "typography": 0.8, "card": 0.7, "container": 0.3}

# keluarga bawaan browser/bukan-identitas: jangan dipilih sebagai dominan
GENERIC_FAMILIES = {
    "times new roman", "times", "arial", "helvetica", "helvetica neue",
    "georgia", "verdana", "tahoma", "courier new", "courier", "serif",
    "sans-serif", "monospace", "system-ui", "-apple-system",
    "blinkmacsystemfont", "segoe ui", "roboto", "cambria", "calibri",
    "liberation serif", "liberation sans", "dejavu sans", "noto sans",
    "ubuntu", "cantarell", "freesans", "nimbus sans", "nimbus roman",
}


def build(trace_path: str, meta_path: str | None, max_elements: int) -> dict:
    v, h = load_frames(trace_path)
    if not v:
        raise SystemExit("trace tanpa FRAME — tidak ada yang bisa dikonversi")
    meta = {}
    if meta_path and os.path.exists(meta_path):
        meta = json.loads(open(meta_path, encoding="utf-8").read())
    scan = (meta.get("scan") or {})
    viewport = scan.get("viewport") or v[0].get("viewport") or {}
    inner_h = float(viewport.get("innerH") or 900)
    doc_h = float(scan.get("docHeight") or v[-1].get("pos", {}).get("y", 1) or 1)

    # P4 (viewport-anchor Fase C): kontrak rentang gulir.
    #  - Sensor P4 menulis `pos.maxScroll` PER FRAME (dihitung ulang: dokumen
    #    bisa tumbuh/menyusut saat digulir — foodnia 59106…59363). Invarian
    #    divalidasi per frame terhadap bound frame itu sendiri (bukan SCAN
    #    tunggal): pos.y ≤ pos.maxScroll. `maxScroll` metadata = bound terbesar
    #    yang pernah berlaku (tak ada frame valid yang melampauinya);
    #    `scrollBounds` menyimpan bound per frame sejajar `scrollSteps`.
    #  - Trace pra-P4 (tanpa `requested`): bound = docHeight − innerH (fallback,
    #    meleset ≤ tinggi scrollbar); ekor y > bound dihitung dan DITANDAI,
    #    tidak dipangkas.
    #  - Frame `lag` (scrollY < diminta: reset transien situs) bukan sampel
    #    scroll-driven: dikeluarkan dari states[] secara EKSPLISIT (dihitung di
    #    `scrollLagSamples`, tetap ada di trace-v3.jsonl mentah).
    #  - `scrollComplete`/`scrollCoverage`: sweep mencapai bound atau tidak
    #    (run timeout = PARSIAL; ekor 0 pada trace parsial hanya membuktikan
    #    bagian yang teramati).
    step_px = float(scan.get("step") or (meta.get("config") or {}).get("scroll_step") or 25)
    fallback_bound = max(0.0, doc_h - inner_h)
    scroll_clamped = all("requested" in (f.get("pos") or {}) for f in v)

    def bound_of(frame: dict) -> float:
        b = (frame.get("pos") or {}).get("maxScroll")
        return float(b) if b is not None else fallback_bound

    def y_of(frame: dict) -> float:
        return float((frame.get("pos") or {}).get("y", 0))

    tail_frames = [f for f in v if y_of(f) > bound_of(f) + 0.5]
    invariant_flags = [f for f in v if (f.get("pos") or {}).get("invariantViolation")]
    lag_frames = [f for f in v if (f.get("pos") or {}).get("lag")]
    if scroll_clamped and (tail_frames or invariant_flags):
        raise SystemExit(
            f"invarian sensor dilanggar: {len(tail_frames)} frame y > maxScroll frame-nya "
            f"({len(invariant_flags)} ditandai sensor) — trace ditolak, periksa scroller")
    if tail_frames:
        print(f"[bridge] PERINGATAN: sensor pra-clamp — {len(tail_frames)}/{len(v)} frame "
              f"melampaui bound {fallback_bound:g}; ekor ditandai scrollTailSamples, tidak dipangkas",
              file=sys.stderr)
    if lag_frames:
        print(f"[bridge] {len(lag_frames)} frame lag (scrollY < diminta, reset transien situs) "
              f"dikeluarkan dari states[] — dicatat scrollLagSamples", file=sys.stderr)
        v = [f for f in v if not (f.get("pos") or {}).get("lag")]
    scroll_bounds = [bound_of(f) for f in v]
    max_scroll = max(scroll_bounds) if scroll_bounds else fallback_bound
    max_observed_y = max(y_of(f) for f in v)
    last_pos = v[-1].get("pos") or {}
    if scroll_clamped:
        scroll_complete = float(last_pos.get("requested", -1)) >= bound_of(v[-1]) - 0.5
    else:
        scroll_complete = max_observed_y >= fallback_bound - step_px
    scroll_coverage = round(min(1.0, max_observed_y / max_scroll), 4) if max_scroll > 0 else 1.0

    manifest_dirs = [
        os.path.join(os.path.dirname(trace_path), "assets"),
        os.path.dirname(trace_path),
        os.path.join(os.path.dirname(os.path.dirname(trace_path)), "assets"),
        os.path.dirname(os.path.dirname(trace_path)),
    ]
    media_entries = []
    for mdir in manifest_dirs:
        mpath = os.path.join(mdir, "manifest.json")
        if os.path.exists(mpath):
            try:
                with open(mpath, "r", encoding="utf-8") as f:
                    manifest = json.loads(f.read())
                if isinstance(manifest, list):
                    media_entries = manifest
                elif isinstance(manifest, dict):
                    media_entries = manifest.get("media") or manifest.get("images") or manifest.get("assets", [])
                if media_entries:
                    break
            except Exception:
                pass
    media_index = MediaIndex(media_entries)
    site_url = scan.get("url") or meta.get("url") or ""

    debug_srcs = [0]
    els: "OrderedDict[str, dict]" = OrderedDict()
    hscroll_order: list[str] = []

    for frame in v:
        y = float(frame.get("pos", {}).get("y", 0))
        for node in frame.get("nodes", []):
            key = element_key(node)
            e = els.get(key)
            if e is None:
                e = {
                    "id": key if key.startswith("q") else f"e{len(els)}",
                    "key": key, "tag": node["t"], "cls": node.get("c") or "",
                    "rect0": node["r"], "style": {}, "text": "",
                    "states": [], "ax_seen": Counter(), "clip": None,
                    "trans": None, "media": False, "shadow": False,
                    "atomic": False,
                    "hscroll": None, "depth": node.get("d"), "ta": None,
                    "flags": set(), "src": None, "poster": None,
                    "vr": None, "vn": None, "ic": None,
                    "pos0": None, "_last_pos": None,
                    "cb": None, "sc": None,
                }
                els[key] = e
            s = node.get("s", {})
            rect = node["r"]
            # Kontrak pengukuran A (docs/MEASUREMENT_CONTRACT.md): computed
            # `position` per-frame dari sensor diteruskan — nilai awal non-static
            # ke style["pos"], perubahan nilai (termasuk kembali ke 'static',
            # yang difilter sensor sebagai noise) ke state["ps"]. Sebelumnya
            # fakta ini hilang di bridge dan builder harus menebak ulang
            # mekanisme anchoring dari trajektori + guard.
            pos_now = s.get("position")
            if pos_now and e["pos0"] is None:
                e["pos0"] = pos_now
            # ps hanya untuk perubahan SETELAH frame observasi pertama
            # (nilai awal sudah dibawa style["pos"]); frame 0 bukan switch.
            pos_changed = bool(e["states"]) and pos_now != e["_last_pos"]
            e["_last_pos"] = pos_now
            # Identitas containing-block efektif (cb) + scrollport (sc) dari
            # sensor P5; rekaman lama tidak memilikinya → tetap None (kontrak
            # aditif, konsumen wajib memperlakukan null = tidak direkam).
            if node.get("cb") and e["cb"] is None:
                e["cb"] = node["cb"]
            if node.get("sc") and e["sc"] is None:
                e["sc"] = node["sc"]
            if not e["style"]:
                e["style"] = map_style(s)
                # `color` on replaced/media hosts is normally inherited CSS
                # state, not a measurement of painted pixels. SVG fill and
                # media pixels are not recoverable from this compact sensor
                # record, so do not promote that inherited value to v2 visual
                # color (the evaluator applies the same rule to candidates).
                if node.get("media") or node.get("t", "").lower() in {
                    "img", "video", "picture", "svg", "canvas", "model-viewer",
                    "mux-player", "mux-video",
                }:
                    e["style"].pop("c", None)
            if node.get("x") and len(node["x"]) > len(e["text"]):
                e["text"] = node["x"]
            e["media"] = e["media"] or bool(node.get("media"))
            e["shadow"] = e["shadow"] or bool(node.get("shadow"))
            e["atomic"] = e["atomic"] or bool(node.get("atomic"))
            # Tahap 7.4: readiness per-media (vr/vn/ic) — dasar gate per pasangan.
            if node.get("vr") is not None:
                e["vr"] = int(node["vr"])
            if node.get("vn") is not None:
                e["vn"] = int(node["vn"])
            if node.get("ic") is not None:
                e["ic"] = int(node["ic"])
            if node.get("src") and e["src"] is None:
                # buang descriptor srcset ("... 525w" → URL bersih); src mentah
                # dengan descriptor memicu 404 di <img src="... 525w">
                e["src"] = str(node["src"]).strip().split(" ")[0]
            # F2/F3: markup svg inline (wordmark/ikon) dari sensor
            if node.get("svg") and e.get("svg") is None:
                e["svg"] = node["svg"]
            if node.get("poster") and e.get("poster") is None:
                e["poster"] = node["poster"]
            if node.get("mediaType") and e.get("mediaType") is None:
                e["mediaType"] = node["mediaType"]
            bg_val = s.get("backgroundImage") or s.get("background")
            if bg_val and "url(" in bg_val and e["src"] is None:
                e["src"] = bg_val
            if s.get("textAlign"):
                e["ta"] = s["textAlign"]
            if s.get("clipPath"):
                # Nilai AWAL (state pertama) = kontrak visual statis; nilai
                # per-frame dibawa state["clip"] di bawah. Sebelumnya field ini
                # ditimpa tiap frame → visual.clipPath membeku pada nilai akhir.
                if e["clip"] is None:
                    e["clip"] = normalize_inset(s["clipPath"], rect[2], rect[3])
            if s.get("transition"):
                e["trans"] = s["transition"]
            if node.get("hscroll") and e["hscroll"] is None:
                e["hscroll"] = node["hscroll"]
                hscroll_order.append(key)

            matrix = parse_matrix(s.get("transform"))
            ax = decompose(matrix) if matrix else None
            if ax:
                e["ax_seen"][json.dumps(ax, sort_keys=True)] += 1

            own_t = (ax or {}).get("t", [0, 0, 0])
            lm = [round(rect[0] - e["rect0"][0] - own_t[0], 2),
                  round(rect[1] - e["rect0"][1] - own_t[1], 2)]
            vis = 1 if (rect[1] + rect[3] > y and rect[1] < y + inner_h) else 0
            state = {"s": round(min(1.0, max(0.0, y / doc_h)), 4), "y": y,
                     "v": vis, "x": round(rect[0], 2)}
            if pos_changed:
                # Reklasifikasi JS teramati pada frame ini (mis. threshold-pin
                # foodnia, consent bar yang muncul). 'static' eksplisit = nilai
                # non-static sebelumnya hilang dari computed style.
                state["ps"] = pos_now if pos_now is not None else "static"
            op = s.get("opacity")
            if op:
                try:
                    val = float(op)
                    if abs(val - 1) > 0.001:
                        state["o"] = val
                except ValueError:
                    pass
            if s.get("transform"):
                state["t"] = s["transform"]
            if ax:
                state["ax"] = ax
            # F5/Pilar 3: lintasan clip-path per-state. Nilai dinormalisasi ke
            # inset() 4-sisi (interpolasi GSAP) dan diteruskan saat berubah —
            # termasuk saat computed style kembali 'none' (transisi ke terbuka):
            # saat itu dipakai kembaran terbuka agar trajektori tidak berlubang.
            raw_clip = s.get("clipPath")
            if raw_clip:
                norm_clip = normalize_inset(raw_clip, rect[2], rect[3])
                if norm_clip and norm_clip != e.get("_last_clip"):
                    state["clip"] = norm_clip
                    e["_last_clip"] = norm_clip
                    if e["clip"] is None:
                        e["clip"] = norm_clip
            elif e.get("_last_clip"):
                twin = zero_inset(e["_last_clip"])
                if twin != e["_last_clip"]:
                    state["clip"] = twin
                    e["_last_clip"] = twin
            if any(abs(v2) > 1 for v2 in lm):
                state["lm"] = lm
            # sumber media (sparse): src http terakhir (gambar lazy berganti src)
            nsrc = node.get("src")
            if nsrc and not nsrc.startswith("data:"):
                cand = nsrc.strip().split(",")[0].strip().split()[0].strip()
                if cand and (cand.startswith("http") or cand.startswith("//") or cand.startswith("/")) and cand != e.get("src"):
                    if cand.startswith("//"):
                        cand = "https:" + cand
                    elif cand.startswith("/") and site_url:
                        cand = urllib.parse.urljoin(site_url, cand)
                    e["src"] = cand
            # ukuran per-state (sparse, hanya saat berubah): desain = maksimum,
            # supaya animasi "kotak membesar" (F4 un-tilt) tidak hilang.
            # warna teks beranimasi (teks gelap→terang saat kanvas menggelap)
            color_now = s.get("color")
            if color_now and color_now != e.get("_last_color", e["style"].get("c")):
                state["col"] = color_now
                e["_last_color"] = color_now
            # latar beranimasi (mis. html COLLINS: terang → rgb(20,7,0))
            bg_now = s.get("backgroundColor")
            if bg_now and bg_now != e.get("_last_bg", e["style"].get("bg")):
                state["bg"] = bg_now
                e["_last_bg"] = bg_now
            sz = [round(rect[2], 1), round(rect[3], 1)]
            if sz != e.get("_last_sz", [round(e["rect0"][2], 1), round(e["rect0"][3], 1)]):
                state["sz"] = sz
                e["_last_sz"] = sz
            e["states"].append(state)

    # ── hx: posisi horizontal vs scrollLeft (per indeks scroller) ───────────
    by_key_h: dict[str, dict[str, list]] = {}
    for frame in h:
        idx = str(frame.get("pos", {}).get("index", 0))
        sl = float(frame.get("pos", {}).get("scrollLeft", 0))
        for node in frame.get("nodes", []):
            key = element_key(node)
            if key not in els:
                continue
            rec = by_key_h.setdefault(key, {}).setdefault(idx, [])
            x = round(node["r"][0], 1)
            if not rec or rec[-1][1] != x:
                rec.append([sl, x])

    # ── trig: transisi terpicu (F5) ─────────────────────────────────────────
    def build_trig(e: dict):
        if not e["trans"]:
            return None
        props = parse_transition(e["trans"])
        if not props:
            return None
        pick = next((p for p in props if p["p"] == "clip-path"),
                    next((p for p in props if p["p"] == "transform"), props[0]))
        at = None
        at_start = None
        clip_from = clip_to = None

        def _sig(st):
            # opacity ikut jadi sinyal: situs punya transisi opacity-only
            # (COLLINS video hero: 0,039 → 1 dalam 4 sampel) yang sebelumnya
            # luput dan terpaksa direpresentasikan sebagai scrub lebar.
            return (st.get("clip"), st.get("t"), round(st.get("o", 1), 3),
                    json.dumps(st.get("ax") or None, sort_keys=True))

        # Jendela transisi: state pertama..terakhir yang signature-nya BERBEDA
        # dari state awal (elemen bisa state awalnya sudah ber-clip/ber-transform).
        window = None
        if e["states"]:
            # Klaster perubahan pertama (dibatasi 12 state ≈ 0,05 progress):
            # transisi = peristiwa lokal; jangan menjangkau perubahan lain
            # (hero COLLINS punya fade-out lanjutan yang membalik fade-in).
            first_sig = _sig(e["states"][0])
            limit = min(len(e["states"]) - 1, 12)
            i1 = 0
            for i in range(1, limit + 1):
                if _sig(e["states"][i]) != first_sig:
                    i1 = i
            if i1 > 0:
                at_start = e["states"][0]["s"]
                window = (e["states"][0], e["states"][min(i1 + 1, len(e["states"]) - 1)])

        def _chan(st):
            ax = st.get("ax") or {}
            t = ax.get("t") or [0, 0, 0]
            sc = ax.get("s") or [1, 1, 1]
            r = ax.get("r") or [0, 0, 0]
            k = ax.get("k") or [0, 0, 0]
            return {
                "translateX": t[0], "translateY": t[1], "translateZ": t[2],
                "scaleX": sc[0], "scaleY": sc[1], "scaleZ": sc[2],
                "rotateX": r[0], "rotateY": r[1], "rotateZ": r[2],
                "skewX": k[0], "skewY": k[1],
                "opacity": st.get("o", 1),
            }

        from_to = None
        if window:
            a, b = _chan(window[0]), _chan(window[1])
            # Nilai from→to dari JENDELA, bukan ujung trajektori: hero COLLINS
            # berakhir di opacity 0,027 (fade-out lain) sehingga memakai ujung
            # trajektori membalik fade-in menjadi fade-out.
            from_to = {key: [a[key], b[key]] for key in a if abs(a[key] - b[key]) > 1e-3}
        prev_clip = prev_transform = prev_o = None
        for i, st in enumerate(e["states"]):
            cur_clip, cur_t, cur_o = st.get("clip"), st.get("t"), st.get("o", 1)
            if prev_clip is not None and cur_clip != prev_clip:
                at = e["states"][i]["s"]
                clip_from, clip_to = prev_clip, cur_clip
                break
            if prev_transform is not None and cur_t != prev_transform and not cur_t:
                at = e["states"][i]["s"]
                break
            if prev_o is not None and abs(cur_o - prev_o) > 0.01:
                at = e["states"][i]["s"]
                break
            prev_clip, prev_transform, prev_o = cur_clip, cur_t, cur_o
        if at is None:
            return None
        trig = {"at": at, "durMs": pick["durMs"], "ease": pick["ease"],
                "delayMs": pick["delayMs"], "prop": pick["p"]}
        # Timing PER-PROPERTI: situs sering memberi delay berbeda per kanal
        # (COLLINS hero: transform delay 0,5s, opacity tanpa delay). Memakai
        # satu timing untuk semua kanal membuat opacity tertunda 500 ms.
        trig["props"] = {item["p"]: {"durMs": item["durMs"], "ease": item["ease"],
                                     "delayMs": item["delayMs"]} for item in props}
        if from_to:
            trig["fromTo"] = from_to
        # Titik picu = AWAL perubahan (bukan akhir): trigger harus menyala saat
        # referensi mulai bertransisi (uji fisika: hero 549 px vs 800 px).
        if at_start is not None:
            trig["atStart"] = at_start
        if clip_from:
            trig["clipFrom"] = clip_from
        if clip_to:
            trig["clipTo"] = clip_to
        elif clip_from:
            # 'none' tak bisa di-tween GSAP; pakai kembaran terbuka
            trig["clipTo"] = zero_inset(clip_from)
        return trig

    # ── susun elemen v2 + retensi semantik (F8) ─────────────────────────────
    keep = []
    for e in els.values():
        states = e["states"]
        if not states:
            continue
        role = infer_role(e["tag"], e["cls"], e)
        motion = (
            len({s.get("clip") for s in states}) > 1
            or len({s.get("t") for s in states}) > 1
            or any("lm" in s for s in states)
            or bool(e["hscroll"])
        )
        score = ROLE_PRIORITY[role] * 100
        if e["text"]:
            score += min(30, len(e["text"]) / 4)
        if motion:
            score += 25
        if e["media"]:
            score += 10
        area = e["rect0"][2] * e["rect0"][3]
        score += min(10, area / 20000)
        keep.append((score, role, e, motion))

    keep.sort(key=lambda r: -r[0])
    if len(keep) > max_elements:
        keep = keep[:max_elements]
    kept_keys = {e["key"] for _, _, e, _ in keep}
    ids = assign_ids(els)

    def parent_id(key: str) -> str | None:
        q = key.split("|", 1)[0]
        if not q.startswith("q"):
            return None
        path = q[1:]
        # A3: naik berjenjang sampai leluhur TERDEKAT yang lolos pruner.
        # Sebelumnya hanya satu tingkat — kontainer perantara yang
        # tereliminasi memutus rantai containing-block dan anaknya
        # dilempar ke root dokumen (build-stdir:762).
        while True:
            pp = parent_path(path)
            if pp is None:
                return None
            prefix = f"q{pp}|"
            for k in kept_keys:
                if k.startswith(prefix):
                    return ids[k]
            path = pp

    elements = []
    for _, role, e, motion in keep:
        states = e["states"]
        element: dict = {
            "id": ids[e["key"]], "tag": e["tag"], "role": role,
            "rect": [round(v, 2) for v in e["rect0"]],
            "states": states,
        }
        if e["text"]:
            element["text"] = e["text"][:160]
        if e["style"] or e["pos0"]:
            st = dict(e["style"])
            if e["pos0"]:
                st["pos"] = e["pos0"]
            element["style"] = st
        # cb/sc: id leluhur bila lolos pruner; q-path mentah bila terprune
        # (konsumen wajib memeriksa keberadaan id di daftar elemen).
        if e["cb"]:
            cb_prefix = f"q{e['cb']}|"
            cb_id = next((ids[k] for k in kept_keys if k.startswith(cb_prefix)), None)
            element["cb"] = cb_id if cb_id else f"q{e['cb']}"
        if e["sc"]:
            sc_prefix = f"q{e['sc']}|"
            sc_id = next((ids[k] for k in kept_keys if k.startswith(sc_prefix)), None)
            element["sc"] = sc_id if sc_id else f"q{e['sc']}"
        parent = parent_id(e["key"])
        if parent:
            element["p"] = parent
        if e["depth"]:
            element["d"] = e["depth"]
        element["q"] = e["key"].split("|", 1)[0][1:]
        # field v3 (aditif)
        if e["ta"]:
            element["ta"] = e["ta"]
        if e["clip"]:
            element["clip"] = e["clip"]
        if e["trans"]:
            element["trans"] = e["trans"]
        if e["media"]:
            element["media"] = 1
        if e["atomic"]:
            element["atomic"] = 1
        if e["shadow"]:
            element["shadow"] = 1
        if e["src"]:
            element["src"] = media_index.resolve(e["src"], base_url=site_url)
        if e.get("poster"):
            element["poster"] = media_index.resolve(e["poster"], base_url=site_url)
        if e.get("mediaType"):
            element["mediaType"] = e["mediaType"]
        # Tahap 7.4: readiness per-media lolos ke trace bridged.
        if e.get("vr") is not None:
            element["vr"] = e["vr"]
        if e.get("vn") is not None:
            element["vn"] = e["vn"]
        if e.get("ic") is not None:
            element["ic"] = e["ic"]
        ax_common = e["ax_seen"].most_common(1)
        if ax_common:
            element["ax"] = json.loads(ax_common[0][0])
        trig = build_trig(e)
        if trig:
            element["trig"] = trig
        if e["hscroll"]:
            element["hscroll"] = e["hscroll"]
        if e["key"] in by_key_h:
            # jangan emit dict kosong: hx {} truthy di sisi TS ikut dihitung
            # sebagai pembawa hx dan meracuni kepemilikan lintas generasi
            element["hx"] = {k: v2 for k, v2 in by_key_h[e["key"]].items() if len(v2) > 1} or None
        elements.append(element)

    fam_weights: Counter = Counter()
    for _, _, e, _ in keep:
        fam = e["style"].get("ff")
        if not fam:
            continue
        fam_weights[fam] += (min(50, len(e["text"])) if e["text"] else 2)
    named = [(f, w) for f, w in fam_weights.items()
             if f.lower() not in GENERIC_FAMILIES]
    dominant = (sorted(named or fam_weights.items(), key=lambda kv: -kv[1])[0][0]
                if (named or fam_weights) else "system-ui")
    raw_nodes = max((len(f.get("nodes", [])) for f in v), default=0)
    text_chars = sum(len(e["text"]) for _, _, e, _ in keep)

    # mux: satu playback ID per halaman -> video stream HLS + poster
    all_srcs = [x.get("src") for x in elements if x.get("src")]
    mux_id = None
    for src in all_srcs:
        m = re.search(r"(?:image|stream)\.mux\.com/([A-Za-z0-9]+)", src)
        if m:
            mux_id = m.group(1)
            break
    if mux_id:
        mux_re = re.compile(r"(?:image|stream)\.mux\.com/([A-Za-z0-9]+)")

        def own_pid(x: dict) -> str | None:
            """Playback ID milik elemen: src/poster sendiri, lalu keturunan
            shadow/light terdekat — bukan ID halaman (mencegah kartu mewarisi
            stream hero)."""
            for candidate in (x.get("src") or "", x.get("poster") or ""):
                match = mux_re.search(candidate)
                if match:
                    return match.group(1)
            base_id = x["id"].split("#", 1)[0]
            prefixes = (base_id + ".", base_id + "s")
            for y in elements:
                if y is x or not y["id"].startswith(prefixes):
                    continue
                if ("video" not in y["tag"] and "poster" not in y["tag"]
                        and not y.get("mediaType")):
                    continue
                for candidate in (y.get("src") or "", y.get("poster") or ""):
                    match = mux_re.search(candidate)
                    if match:
                        return match.group(1)
            return None

        for x in elements:
            cur = x.get("src", "")
            is_mux_tag = "mux" in x["tag"]
            is_mux_url = bool(cur and "mux.com" in cur)
            is_video = "video" in x["tag"] or x.get("mediaType") == "video"
            is_image = "img" in x["tag"] or "poster" in x["tag"] or x.get("mediaType") == "image"

            if is_image:
                # Gambar/poster tetap gambar: jangan beri stream .m3u8 ke <img>
                if is_mux_url and "stream.mux.com" in cur:
                    pid_val = own_pid(x) or mux_id
                    x["src"] = f"https://image.mux.com/{pid_val}/thumbnail.webp?width=1200"
                    x["mediaType"] = "image"
                continue

            if is_mux_tag or (is_video and (is_mux_url or not cur)):
                pid2 = own_pid(x) or mux_id
                hls_stream = f"https://stream.mux.com/{pid2}.m3u8?redundant_streams=true"
                poster = f"https://image.mux.com/{pid2}/thumbnail.webp?width=1200"
                # Poster yang sudah terpetakan ke aset lokal tetap dipertahankan.
                x["src"] = hls_stream
                if not x.get("poster"):
                    x["poster"] = poster
                x["mediaType"] = "video"

    # P3: materialise the same scroller inventory that the Playwright probe
    # writes.  Earlier bridge versions preserved `hscroll`/`hx` on elements but
    # left this list empty, so the trace claimed H-pass execution without a
    # verifiable scroller identity/range/containment contract.
    hpass_scrollers = []
    if h:
        frame_indexes = sorted({
            int(frame.get("pos", {}).get("index", 0))
            for frame in h
        })
        for order, key in enumerate(hscroll_order):
            scroller_id = ids.get(key)
            scroller = next((item for item in elements if item.get("id") == scroller_id and item.get("hscroll")), None)
            if not scroller:
                continue
            index = frame_indexes[order] if order < len(frame_indexes) else order
            info = scroller["hscroll"]
            q_path = key.split("|", 1)[0]
            contains = [
                item["id"]
                for item in elements
                if item is not scroller
                and item.get("q")
                and f"q{item['q']}".startswith(f"{q_path}.")
            ]
            frames_for_index = sum(
                1 for frame in h
                if int(frame.get("pos", {}).get("index", 0)) == index
            )
            hpass_scrollers.append({
                "id": scroller["id"],
                "index": index,
                "sw": info["sw"],
                "cw": info["cw"],
                "maxScrollLeft": max(0, info["sw"] - info["cw"]),
                "frames": frames_for_index,
                "contains": contains,
            })

    metadata = {
        "url": scan.get("url") or meta.get("url") or "",
        "slug": meta.get("slug") or "",
        "title": (scan.get("url") or "").rstrip("/").rsplit("/", 1)[-1],
        "viewport": [round(float(viewport.get("innerW") or 1440), 1), round(inner_h, 1)],
        "totalScrollHeight": round(doc_h, 1),
        # P4: kontrak rentang gulir (lihat komentar di atas).
        "maxScroll": round(max_scroll, 1),
        "maxScrollAtScan": scan.get("maxScroll"),
        "maxObservedY": round(max_observed_y, 1),
        "scrollTailSamples": len(tail_frames),
        "scrollClamped": scroll_clamped,
        "scrollLagSamples": len(lag_frames),
        "scrollLagExcluded": bool(lag_frames),
        "scrollComplete": scroll_complete,
        "scrollCoverage": scroll_coverage,
        "recordStatus": meta.get("status"),
        "scrollSteps": [f.get("pos", {}).get("y", 0) for f in v],
        **({"scrollBounds": [round(b, 1) for b in scroll_bounds]} if scroll_clamped else {}),
        "denseScanCount": len(v),
        "keyframeCoverage": 1.0,
        "sampledAt": (
            datetime.datetime.fromtimestamp(float(meta["ended"])).isoformat()
            if meta.get("ended") else ""),
        "elementCount": len(elements),
        "rawDomNodeCount": raw_nodes,
        "domTokensEstimate": round(text_chars / 4),
        "estimatedTokens": round((text_chars + len(elements) * 60) / 4),
        "renderingParadigm": "dom",
        "dominantFontFamily": dominant,
        "fontFamilies": [[f, w] for f, w in sorted(
            fam_weights.items(), key=lambda kv: -kv[1])[:6]],
        "capturedAssets": {"fonts": 0, "models": 0},
        "consentDismissed": None,
        "userAgent": (scan.get("env") or {}).get("userAgent") or "",
        "source": "st-dir v3 (trace-v3.jsonl)",
        # P1: sensor merekam text-align SETIAP simpul dan memfilter 'start'
        # sebagai noise → simpul tanpa `ta` bernilai 'start' (terukur).
        # P3: H-pass referensi (scrubH) dengan langkah yang sama dengan V-pass.
        "observability": {
            "textAlign": "all",
            "hpass": {
                "executed": len(h) > 0,
                "stepPx": int(scan.get("step") or (meta.get("config") or {}).get("scroll_step") or 25),
                "windowScrollY": round(float(v[-1].get("pos", {}).get("y", 0))),
                "scrollers": hpass_scrollers,
            },
        },
        "coverage": {
            "frames": len(v), "hframes": len(h),
            "kept": len(elements), "candidates": len(els),
            "textAlign": sum(1 for el in elements if el.get("ta")),
            "matrix3dAxis": sum(1 for el in elements if el.get("ax")),
            "clipPath": sum(1 for el in elements if el.get("clip")),
            "clipTrajectory": sum(
                1 for el in elements
                if len({st.get("clip") for st in el["states"]}) > 1),
            "trigger": sum(1 for el in elements if el.get("trig")),
            "hscroll": sum(1 for el in elements if el.get("hscroll")),
            "media": sum(1 for el in elements if el.get("media")),
            "shadow": sum(1 for el in elements if el.get("shadow")),
            "text": sum(1 for el in elements if el.get("text")),
            "parentLinked": sum(1 for el in elements if el.get("p")),
            # Kontrak A: fakta anchoring yang bertahan melewati bridge.
            "position": sum(1 for el in elements if (el.get("style") or {}).get("pos")),
            "positionSwitched": sum(
                1 for el in elements
                if any("ps" in st for st in el["states"])),
            "containingBlock": sum(1 for el in elements if el.get("cb")),
        },
    }

    # P0: kondisi pengukuran teramati sensor (trace lama: tidak ada → evaluator
    # menandai field terkait 'unverified', bukan mengarangnya).
    env = scan.get("env")
    if env:
        metadata["environment"] = {
            k: env[k] for k in ("viewport", "layoutWidth", "deviceScaleFactor", "userAgent",
                                "locale", "colorScheme", "reducedMotion", "fonts", "media")
            if k in env
        }

    return {
        "metadata": metadata,
        "legend": ("ST-DIR v3 bridge: states[] = FRAME Δ25px (jam virtual beku); "
                   "ax = dekomposisi matrix3d per sumbu; trig = transisi terpicu; "
                   "hx = posisi vs scrollLeft; lm = offset wrapper non-transform."),
        "elements": elements,
        "screenshots": [],
    }


def audit(path: str) -> dict:
    v, h = load_frames(path)
    nodes = [n for f in (v + h) for n in f.get("nodes", [])]
    got = Counter()
    for n in nodes:
        s = n.get("s", {})
        got["q"] += "q" in n
        got["textAlign"] += "textAlign" in s
        got["clipPath"] += "clipPath" in s
        got["matrix3d"] += "matrix3d" in s.get("transform", "")
        got["hscroll"] += bool(n.get("hscroll"))
        got["media"] += bool(n.get("media"))
        got["shadow"] += bool(n.get("shadow"))
        got["text"] += bool(n.get("x"))
    return {"frames": len(v), "hframes": len(h), "nodes": len(nodes),
            "unique_paths": len({n.get("q") for n in nodes if n.get("q")}),
            "recovered": dict(got)}


def selftest() -> int:
    def check(name, matrix, expect, keys):
        got = decompose(matrix)
        ok = True
        for k in keys:
            actual = got.get(k, [1, 1, 1] if k == "s" else [0, 0, 0])
            for i in range(len(expect[k])):
                if abs(actual[i] - expect[k][i]) >= 0.05:
                    ok = False
        print(f"{'ok  ' if ok else 'GAGAL'} {name}: {got}")
        return ok

    def rx(deg):
        c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]

    def tz(x, y):
        return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1]

    def sc(x, y):
        return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

    def rs(deg, s):
        """rotateX(deg) · scale(s) dengan m44 = 1 (konvensi CSS)."""
        c, sn = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        return [s, 0, 0, 0, 0, s * c, s * sn, 0, 0, -s * sn, s * c, 0, 0, 0, 0, 1]

    ok = [
        check("translate(10,20)", tz(10, 20), {"t": (10, 20, 0)}, ["t"]),
        check("rotateX(50)", rx(50), {"r": (50, 0, 0)}, ["r"]),
        check("scale(2,0.5)", sc(2, 0.5), {"s": (2, 0.5, 1)}, ["s"]),
        check("rotateX(50)+scale(2)", rs(50, 2),
              {"r": (50, 0, 0), "s": (2, 2, 2)}, ["r", "s"]),
    ]
    collins = [1, 0, 0, 0, 0, 0.642788, 0.766044, 0, 0, -0.766044, 0.642788, 0, 0, 0, 0, 1]
    ok.append(check("matrix COLLINS (rotateX 50°)", collins, {"r": (50, 0, 0)}, ["r"]))

    # ── MediaIndex selftest ──
    sample_manifest = [
        {"url": "https://cdn.sanity.io/images/site/prod/da140abf-1600x2000.png?w=2000&auto=format", "path": "assets/media/da140abf-1600x2000.png"},
        {"url": "https://example.com/static/photos/hero.webp", "path": "assets/media/hero.webp"},
    ]
    idx = MediaIndex(sample_manifest)
    m_ok = True
    if idx.resolve("https://example.com/static/photos/hero.webp") != "assets/media/hero.webp":
        m_ok = False
    if idx.resolve("https://cdn.sanity.io/images/site/prod/da140abf-1600x2000.png?w=800") != "assets/media/da140abf-1600x2000.png":
        m_ok = False
    if idx.resolve("https://cdn.sanity.io/images/site/prod/da140abf-1600x2000.png?w=800 800w") != "assets/media/da140abf-1600x2000.png":
        m_ok = False
    if idx.resolve("/static/photos/hero.webp?q=75", base_url="https://example.com") != "assets/media/hero.webp":
        m_ok = False
    if idx.resolve("https://img.cdn.com/resize/da140abf-1600x2000.png") != "assets/media/da140abf-1600x2000.png":
        m_ok = False
    # srcset dengan kandidat kedua yang cocok
    if idx.resolve("https://example.com/unmatched-small.webp 400w, https://example.com/static/photos/hero.webp 1200w") != "assets/media/hero.webp":
        m_ok = False
    # protocol-relative URL
    if idx.resolve("//example.com/static/photos/hero.webp") != "assets/media/hero.webp":
        m_ok = False
    # Next.js / CDN proxy parameter unpacking
    if idx.resolve("/_next/image?url=https%3A%2F%2Fcdn.sanity.io%2Fimages%2Fsite%2Fprod%2Fda140abf-1600x2000.png%3Fw%3D2000&w=1920&q=75") != "assets/media/da140abf-1600x2000.png":
        m_ok = False
    # CSS url('...') wrapper preservation
    if idx.resolve("url('https://example.com/static/photos/hero.webp')") != "url('assets/media/hero.webp')":
        m_ok = False
    # CSS url('...') with trailing semicolon
    if idx.resolve("url('https://example.com/static/photos/hero.webp');") != "url('assets/media/hero.webp')":
        m_ok = False
    # Multi-slash path normalization
    if idx.resolve("https://example.com//static//photos///hero.webp") != "assets/media/hero.webp":
        m_ok = False
    # List-based manifest and unquoted basename resolution
    idx_list = MediaIndex([
        {"url": "https://example.com/static/hero%20graphic.png", "path": "assets/media/hero graphic.png"}
    ])
    if idx_list.resolve("https://example.com/static/hero%20graphic.png") != "assets/media/hero graphic.png":
        m_ok = False
    if idx_list.resolve("https://other.com/cdn/hero%20graphic.png") != "assets/media/hero graphic.png":
        m_ok = False
    print(f"{'ok  ' if m_ok else 'GAGAL'} MediaIndex robust asset resolution (multi-tier, srcset, proxy, protocol-relative, css-url, list-manifest, unquote)")
    ok.append(m_ok)

    # ── normalize_inset / zero_inset: kanonikalisasi 4-sisi untuk GSAP ──
    n_ok = True
    cases = [
        # (input, width, height, expect)
        ("inset(0% 10% 15% round 16px)", 1228.0, 691.0,
         "inset(0% 10% 15% 10% round 16px)"),
        ("inset(0% round 16px)", 1228.0, 691.0, "inset(0% 0% 0% 0% round 16px)"),
        ("inset(0px 10px 15px 20px)", 200.0, 100.0,
         "inset(0% 5% 15% 10%)"),
        ("inset(0px 10% 15% round 16px)", None, None,
         "inset(0% 10% 15% 10% round 16px)"),
        ("inset(100% 0% -100% 0px round 16px)", 100.0, 100.0,
         "inset(100% 0% -100% 0% round 16px)"),
        ("inset(0px calc(0% + 333.5px) 28% 333.5px round 24px)", 1896.0, 691.0,
         "inset(0% 17.59% 28% 17.59% round 24px)"),
        ("inset(0px var(--gap) 0px 0px)", 100.0, 100.0, None),
        ("url(#clip0)", 100.0, 100.0, None),
        ("polygon(0 0, 100% 0)", 100.0, 100.0, None),
        (None, 100.0, 100.0, None),
    ]
    for source, w, h, expect in cases:
        got = normalize_inset(source, w, h)
        if got != expect:
            n_ok = False
            print(f"  GAGAL normalize_inset({source!r}, {w}, {h}) = {got!r}, harap {expect!r}")
    if zero_inset("inset(0% 10% 15% 10% round 16px)") != "inset(0% 0% 0% 0% round 16px)":
        n_ok = False
        print("  GAGAL zero_inset tidak mempertahankan struktur 4-sisi")
    if not is_open_inset("inset(0% 0% 0% 0% round 16px)") or is_open_inset("inset(0% 10% 0% 10%)"):
        n_ok = False
        print("  GAGAL is_open_inset salah klasifikasi")
    print(f"{'ok  ' if n_ok else 'GAGAL'} normalize_inset 4-sisi + zero_inset + is_open_inset")
    ok.append(n_ok)

    print("selftest:", "LULUS" if all(ok) else "ADA YANG GAGAL")
    return 0 if all(ok) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("trace", nargs="?")
    ap.add_argument("-o", "--out")
    ap.add_argument("--meta", help="meta.json run (default: sibling)")
    ap.add_argument("--max-elements", type=int, default=1500)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()

    if args.selftest:
        return selftest()
    if not args.trace:
        ap.error("trace wajib (atau --selftest)")

    if args.check:
        print(json.dumps(audit(args.trace), indent=2))
        return 0

    meta_path = args.meta or os.path.join(os.path.dirname(args.trace), "meta.json")
    out = build(args.trace, meta_path, args.max_elements)
    out_path = args.out or os.path.join(os.path.dirname(args.trace), "trace.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    cov = out["metadata"]["coverage"]
    print(f"[bridge] {out_path} ({os.path.getsize(out_path)/1e6:.1f} MB)")
    print(f"[bridge] elemen {cov['kept']}/{cov['candidates']} kandidat, "
          f"parent-linked {cov['parentLinked']}, frame {cov['frames']}+{cov['hframes']}")
    for k in ("textAlign", "matrix3dAxis", "clipPath", "clipTrajectory",
              "trigger", "hscroll", "media", "shadow", "text"):
        print(f"[bridge]   {k:<14} {cov[k]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
