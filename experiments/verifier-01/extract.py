#!/usr/bin/env python3
"""verifier-01 — ekstrak tabel elemen (pose diam s=0) dari trace ST-DIR.

Satu berkas JSON per URL. Dedupe antar-mesin dilakukan saat pelatihan
(urutan: kualitas settledGeometry, lalu jumlah elemen).

    python3 extract.py --root runs --out pages-laptop --label laptop
    python3 extract.py --root runs/control --out pages-control --label control --min-elements 1

Kalau --root berkas, --out dipakai sebagai satu berkas keluaran (satu trace).
"""
import argparse
import hashlib
import json
import math
import os
import re
import sys

ROLES = ["heading", "typography", "button", "card", "media", "container"]
HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
MEDIA_TAGS = {"img", "video", "canvas", "svg", "picture", "iframe"}
INTERACTIVE_TAGS = {"a", "button", "summary", "label"}
TAG_CLASSES = ["heading", "media", "interactive", "other"]
NAMED = {"white": 1.0, "black": 0.0, "transparent": None, "none": None}

_FLAG_FIXED = 1
_FLAG_TEXT = 2
_FLAG_MEDIA = 4


def _channel(value):
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def luminance(color):
    """Kejelasan persepsi 0..1, atau None bila tidak terbaca (gradien, named langka)."""
    if color is None:
        return None
    text = str(color).strip()
    if not text:
        return None
    low = text.lower()
    if low in NAMED:
        return NAMED[low]
    if low.startswith("#"):
        digits = low[1:]
        if len(digits) in (3, 4, 6, 8) and re.fullmatch(r"[0-9a-f]+", digits):
            unit = len(digits) // 3 if len(digits) in (3, 6) else len(digits) // 4
            parts = [int(digits[i:i + unit], 16) / (16 ** unit - 1) for i in range(0, len(digits), unit)]
            y = 0.2126 * _channel(parts[0]) + 0.7152 * _channel(parts[1]) + 0.0722 * _channel(parts[2])
            return y ** (1 / 2.2)
        return None
    match = re.match(r"^(rgba?|oklch|oklab|hsla?)\(([^)]*)\)", low)
    if not match:
        return None
    kind, args = match.group(1), [a.strip() for a in match.group(2).replace(",", " ").split()]
    try:
        if kind in ("rgb", "rgba"):
            y = 0.2126 * _channel(float(args[0]) / 255) + 0.7152 * _channel(float(args[1]) / 255) + 0.0722 * _channel(float(args[2]) / 255)
            return y ** (1 / 2.2)
        if kind in ("oklch", "oklab"):
            return max(0.0, min(1.0, float(args[0].rstrip("%")) / (100 if args[0].endswith("%") else 1)))
    except (ValueError, IndexError):
        return None
    return None


def role_index(element):
    role = element.get("role")
    return ROLES.index(role) if role in ROLES else ROLES.index("container")


def tag_class(element):
    tag = (element.get("tag") or "").lower()
    if tag in HEADING_TAGS:
        return 0
    if tag in MEDIA_TAGS:
        return 1
    if tag in INTERACTIVE_TAGS:
        return 2
    return 3


def ever_visible(element):
    """Terlihat di setidaknya satu state. Tanpa state = dianggap terlihat."""
    states = element.get("states") or []
    return any(state.get("v", 1) != 0 for state in states) if states else True


def rest_boxes(trace):
    """Kotak pose diam s=0: geometri settle bila ada, jika tidak rect prune."""
    metadata = trace.get("metadata") or {}
    zero = next((sample for sample in (metadata.get("settledGeometry") or []) if sample.get("progress") == 0), None)
    if zero is not None and zero.get("scrollY") == 0:
        return zero.get("boxes") or {}, True
    return {}, False


def extract_trace(path, label):
    with open(path, "r", encoding="utf-8") as handle:
        trace = json.load(handle)
    metadata = trace.get("metadata") or {}
    url = (metadata.get("url") or "").strip()
    if not url:
        return None
    viewport = metadata.get("viewport") or [1440, 900]
    vw, vh = float(viewport[0]), float(viewport[1])
    total_height = float(metadata.get("totalScrollHeight") or 0)
    boxes, settled = rest_boxes(trace)
    rows = []
    for element in trace.get("elements") or []:
        if element.get("hid"):
            continue
        if not ever_visible(element):
            continue
        rendered = (boxes.get(element.get("id")) or {}).get("rendered")
        rect = rendered if rendered else element.get("rect")
        if not rect:
            continue
        x, y, w, h = (float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3]))
        if w < 1 or h < 1:
            continue
        if total_height and x <= 1 and w >= vw - 2 and h >= 0.9 * total_height:
            continue  # cangkang dokumen
        style = element.get("style") or {}
        text = element.get("text") or ""
        lum_text, lum_bg = luminance(style.get("c")), luminance(style.get("bg"))
        flags = 0
        if style.get("pos") in ("fixed", "sticky"):
            flags |= _FLAG_FIXED
        if text:
            flags |= _FLAG_TEXT
        if (element.get("tag") or "").lower() in MEDIA_TAGS:
            flags |= _FLAG_MEDIA
        fs = style.get("fs")
        fw = style.get("fw")
        rows.append([
            round(x, 2), round(y, 2), round(w, 2), round(h, 2),
            float(fs) if isinstance(fs, (int, float)) and fs > 0 else 16.0,
            float(fw) if isinstance(fw, (int, float)) and fw > 0 else 400.0,
            -1.0 if lum_text is None else round(lum_text, 3),
            -1.0 if lum_bg is None else round(lum_bg, 3),
            role_index(element), tag_class(element), min(len(text), 4000), flags,
            float(element.get("d") or 0),
        ])
    if not rows:
        return None
    return {
        "id": hashlib.sha1(url.encode("utf-8")).hexdigest()[:10],
        "url": url,
        "slug": metadata.get("slug") or os.path.basename(os.path.dirname(path)),
        "label": label,
        "source": path,
        "viewport": [vw, vh],
        "settled": settled,
        "n": len(rows),
        "elements": rows,
    }


def iter_traces(root):
    if os.path.isfile(root):
        yield root
        return
    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in ("node_modules", "assets", ".git")]
        if "trace.json" in files:
            yield os.path.join(base, "trace.json")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--min-elements", type=int, default=100)
    args = parser.parse_args()

    if os.path.isfile(args.root):
        page = extract_trace(args.root, args.label)
        if page is None:
            sys.exit("trace kosong / tanpa URL")
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as handle:
            json.dump(page, handle, separators=(",", ":"))
        print(f"{page['slug']}: {page['n']} elemen, settled={page['settled']} → {args.out}")
        return

    best = {}
    scanned = kept = 0
    for path in iter_traces(args.root):
        scanned += 1
        try:
            page = extract_trace(path, args.label)
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            continue
        if page is None or page["n"] < args.min_elements:
            continue
        if page["url"].startswith(("http://127.0.0.1", "http://localhost", "file:", "chrome")):
            continue
        current = best.get(page["url"])
        if current is None or (page["settled"], page["n"]) > (current["settled"], current["n"]):
            best[page["url"]] = page
    pages_dir = os.path.join(args.out, "pages")
    os.makedirs(pages_dir, exist_ok=True)
    for stale in os.listdir(pages_dir):
        os.remove(os.path.join(pages_dir, stale))
    for page in best.values():
        with open(os.path.join(pages_dir, page["id"] + ".json"), "w", encoding="utf-8") as handle:
            json.dump(page, handle, separators=(",", ":"))
    manifest = {
        "label": args.label,
        "root": args.root,
        "minElements": args.min_elements,
        "tracesScanned": scanned,
        "pages": sorted(best.values(), key=lambda page: (not page["settled"], -page["n"], page["slug"])),
    }
    with open(os.path.join(args.out, "manifest.json"), "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, indent=1)
    settled_n = sum(1 for page in best.values() if page["settled"])
    print(f"{args.label}: {scanned} trace dipindai → {len(best)} URL unik (≥{args.min_elements} elemen); {settled_n} dengan geometri settle")


if __name__ == "__main__":
    main()
