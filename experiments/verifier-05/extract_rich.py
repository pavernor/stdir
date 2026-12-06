#!/usr/bin/env python3
"""verifier-05 / craft-verifier-v1 — clean, bug-fixed, anti-gaming feature extractor.

Extracts two aligned feature tiers directly from ST-DIR `trace.json` files:
  1. STATIC (s=0 geometry + typography + visual style) — computable from static DOM
     snapshots or `trace.json` without scroll scrubbing.
  2. FULL (STATIC + spatiotemporal scroll kinetics + webfont/asset signals) —
     uses scroll `states` and metadata from full ST-DIR traces.

Pure Python stdlib so it runs identically on laptop and Pc-D (CPU-only, read-only).
Does NOT touch any frozen verifier-01..04 files.
"""
import hashlib
import json
import math
import os
import re
import sys
from urllib.parse import urlsplit

ROLES = ["heading", "typography", "button", "card", "media", "container"]
HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
# Excludes <iframe> so doc/component preview frames (e.g. shadcn/blocks) are not
# misclassified as curated full-bleed hero media.
HERO_MEDIA_TAGS = {"img", "video", "canvas", "svg", "picture"}
INTERACTIVE_TAGS = {"a", "button", "summary", "label"}
NAMED_LUM = {"white": 1.0, "black": 0.0, "transparent": None, "none": None}

GENERIC_FONT_TOKENS = {
    "", "sans-serif", "serif", "monospace", "system-ui", "-apple-system",
    "blinkmacsystemfont", "segoe ui", "roboto", "helvetica", "helvetica neue",
    "arial", "noto sans", "liberation sans", "dejavu sans", "times",
    "times new roman", "georgia", "courier", "courier new", "ui-sans-serif",
    "ui-serif", "ui-monospace", "apple color emoji", "segoe ui emoji",
    "open sans", "source sans pro", "source sans 3", "lato", "montserrat",
    "poppins", "nunito", "ubuntu", "cantarell", "fira sans", "droid sans",
}

N_MAX = 256
VIEWPORTS = 4.0


def _channel(v):
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def luminance(color):
    if color is None:
        return None
    text = str(color).strip()
    if not text:
        return None
    low = text.lower()
    if low in NAMED_LUM:
        return NAMED_LUM[low]
    if low.startswith("#"):
        digits = low[1:]
        if len(digits) in (3, 4, 6, 8) and re.fullmatch(r"[0-9a-f]+", digits):
            unit = len(digits) // 3 if len(digits) in (3, 6) else len(digits) // 4
            parts = [int(digits[i:i + unit], 16) / (16 ** unit - 1) for i in range(0, len(digits), unit)]
            if len(parts) == 4 and parts[3] < 0.05:
                return None
            y = 0.2126 * _channel(parts[0]) + 0.7152 * _channel(parts[1]) + 0.0722 * _channel(parts[2])
            return y ** (1.0 / 2.2)
        return None
    m = re.match(r"^(rgba?|oklch|oklab)\(([^)]*)\)", low)
    if not m:
        return None
    kind, args = m.group(1), [a.strip() for a in m.group(2).replace(",", " ").replace("/", " ").split() if a.strip()]
    try:
        if kind in ("rgb", "rgba"):
            if len(args) >= 4 and float(args[3].rstrip("%")) / (100.0 if args[3].endswith("%") else 1.0) < 0.05:
                return None
            y = 0.2126 * _channel(float(args[0]) / 255.0) + 0.7152 * _channel(float(args[1]) / 255.0) + 0.0722 * _channel(float(args[2]) / 255.0)
            return y ** (1.0 / 2.2)
        if kind in ("oklch", "oklab"):
            val = float(args[0].rstrip("%"))
            return max(0.0, min(1.0, val / 100.0 if args[0].endswith("%") else val))
    except (ValueError, IndexError):
        return None
    return None


def domain_of(url, slug=""):
    if (url or "").startswith(("http://127.0.0.1", "http://localhost", "file:")):
        return "control:" + (slug or url)
    host = urlsplit(url).netloc.lower().split(":")[0]
    if host.startswith("www."):
        host = host[4:]
    parts = host.split(".")
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in {"co", "com", "org", "net", "gov", "ac", "edu"}:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def primary_font_name(ff):
    if not ff:
        return ""
    first = str(ff).split(",")[0].strip().strip('"').strip("'").strip().lower()
    # Strip Next.js / CSS-module hash suffixes like __inter_abc123
    first = re.sub(r"^__([a-z0-9_-]+?)_[0-9a-f]{6,}$", r"\1", first)
    return first


def is_custom_font(ff):
    name = primary_font_name(ff)
    if not name or name in GENERIC_FONT_TOKENS:
        return False
    # Treat pure Inter / Geist / Plus Jakarta / DM Sans as common framework defaults?
    # Keep rule strictly to generic OS + classic template defaults to avoid overfitting!
    return True


def ever_visible(el):
    states = el.get("states") or []
    return any(s.get("v", 1) != 0 for s in states) if states else True


def rest_boxes(trace):
    meta = trace.get("metadata") or {}
    zero = next((s for s in (meta.get("settledGeometry") or []) if s.get("progress") == 0), None)
    if zero is not None and zero.get("scrollY") == 0:
        return zero.get("boxes") or {}, True
    return {}, False


def parse_number(v):
    if isinstance(v, (int, float)) and math.isfinite(v):
        return float(v)
    if isinstance(v, str):
        m = re.match(r"^\s*(-?\d+(?:\.\d+)?)", v)
        if m:
            return float(m.group(1))
    return None


def percentile(sorted_vals, q):
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = q * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def mean(vals):
    return sum(vals) / len(vals) if vals else 0.0


def std(vals):
    if len(vals) < 2:
        return 0.0
    m = mean(vals)
    return math.sqrt(sum((v - m) ** 2 for v in vals) / len(vals))


def union_fold_coverage(items, vw, vh, grid_step=10):
    gw = max(1, int(round(vw / grid_step)))
    gh = max(1, int(round(vh / grid_step)))
    grid = bytearray(gw * gh)
    for it in items:
        x0, y0, w, h = it["x"], it["y"], it["w"], it["h"]
        if y0 >= vh or y0 + h <= 0 or x0 >= vw or x0 + w <= 0:
            continue
        c0 = max(0, int(math.floor(x0 / grid_step)))
        c1 = min(gw, int(math.ceil((x0 + w) / grid_step)))
        r0 = max(0, int(math.floor(y0 / grid_step)))
        r1 = min(gh, int(math.ceil((y0 + h) / grid_step)))
        for r in range(r0, r1):
            base = r * gw
            for c in range(c0, c1):
                grid[base + c] = 1
    return sum(grid) / float(gw * gh)


def find_equal_rows(items, vw, width_tol=2.0):
    """Rows of >=3 similar-role, non-overlapping, equal-width elements."""
    used = set()
    in_row = set()
    for role in (2, 3, 4):  # button, card, media
        idxs = [i for i, it in enumerate(items) if it["role"] == role and i not in used]
        idxs.sort(key=lambda i: (items[i]["y"], items[i]["x"]))
        for i in idxs:
            if i in used:
                continue
            top, height = items[i]["y"], items[i]["h"]
            members = [
                j for j in idxs
                if j not in used
                and abs(items[j]["h"] - height) <= 0.12 * height
                and min(items[j]["y"] + items[j]["h"], top + height) - max(items[j]["y"], top) >= 0.5 * min(items[j]["h"], height)
            ]
            if len(members) < 3:
                continue
            members.sort(key=lambda j: items[j]["x"])
            overlap = any(items[a]["x"] + items[a]["w"] > items[b]["x"] + 0.02 * vw for a, b in zip(members, members[1:]))
            if overlap:
                continue
            ws = [items[j]["w"] for j in members]
            if max(ws) - min(ws) > width_tol:
                continue
            used.update(members)
            in_row.update(members)
    return in_row


def extract_features_from_trace(trace, source_path="", label=""):
    meta = trace.get("metadata") or {}
    url = (meta.get("url") or "").strip()
    viewport = meta.get("viewport") or [1440, 900]
    vw, vh = float(viewport[0]), float(viewport[1])
    total_h = float(meta.get("totalScrollHeight") or 0.0)
    boxes, settled = rest_boxes(trace)
    dom_font = meta.get("dominantFontFamily") or ""

    raw_items = []
    # Also compute kinetics across ALL visible elements (not just top 4 viewports)
    n_vis_all = 0
    n_anim_transform = 0
    n_anim_opacity = 0
    n_local_motion = 0
    n_midpage_pin = 0
    vel_buckets = set()
    font_families = set()
    if dom_font:
        font_families.add(primary_font_name(dom_font))

    for el in (trace.get("elements") or []):
        if el.get("hid"):
            continue
        if not ever_visible(el):
            continue
        rendered = (boxes.get(el.get("id")) or {}).get("rendered")
        rect = rendered if rendered else el.get("rect")
        if not rect or len(rect) < 4:
            continue
        x, y, w, h = float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3])
        if w < 1.0 or h < 1.0:
            continue
        if total_h and x <= 1.0 and w >= vw - 2.0 and h >= 0.9 * total_h:
            continue  # document shell

        n_vis_all += 1
        style = el.get("style") or {}
        tag = (el.get("tag") or "").lower()
        role_str = el.get("role") or "container"
        role_idx = ROLES.index(role_str) if role_str in ROLES else ROLES.index("container")
        text = el.get("text") or ""
        has_text = bool(text)
        is_text = has_text or (role_idx in (0, 1, 2))
        is_hero_media = tag in HERO_MEDIA_TAGS
        is_iframe = tag == "iframe"

        fs = parse_number(style.get("fs"))
        fs = fs if (fs is not None and fs > 0) else 16.0
        fw = parse_number(style.get("fw"))
        fw = fw if (fw is not None and fw > 0) else 400.0
        ls = parse_number(style.get("ls"))
        br = parse_number(style.get("br"))
        lum_c = luminance(style.get("c"))
        lum_bg = luminance(style.get("bg"))
        ff = style.get("ff") or dom_font
        if ff:
            font_families.add(primary_font_name(ff))

        # --- Spatiotemporal kinetics per element ---
        states = el.get("states") or []
        if len(states) >= 2:
            ts = {s.get("t") for s in states if s.get("t") not in (None, "", "none")}
            if len(ts) >= 2 or (len(ts) == 1 and any("t" not in s for s in states)):
                n_anim_transform += 1
            opacs = [float(s.get("o", 1.0)) for s in states]
            if (max(opacs) - min(opacs)) >= 0.05:
                n_anim_opacity += 1
            is_pinned_any = any(bool(s.get("p")) for s in states)
            if is_pinned_any and y >= 120.0:
                n_midpage_pin += 1
            # True non-pinned local motion (parallax / scroll-driven wrapper offset)
            if not is_pinned_any:
                lms = [(float(s.get("s", 0.0)), s.get("lm")) for s in states if isinstance(s.get("lm"), (list, tuple)) and len(s["lm"]) >= 2]
                if lms:
                    dxs = [float(v[0]) for _, v in lms]
                    dys = [float(v[1]) for _, v in lms]
                    span_x = max(dxs) - min(dxs)
                    span_y = max(dys) - min(dys)
                    max_mag = max(max(abs(v) for v in dxs), max(abs(v) for v in dys))
                    if max(span_x, span_y, max_mag) > 5.0:
                        n_local_motion += 1
                        if total_h > vh and len(lms) >= 2:
                            ds = lms[-1][0] - lms[0][0]
                            scroll_span = ds * (total_h - vh)
                            if abs(scroll_span) > 50.0:
                                vel = (lms[-1][1][1] - lms[0][1][1]) / scroll_span
                                b = round(vel, 1)
                                if abs(b) >= 0.1 and abs(b - 1.0) >= 0.1:
                                    vel_buckets.add(b)

        raw_items.append({
            "x": x, "y": y, "w": w, "h": h,
            "fs": fs, "fw": fw, "ls": ls, "br": br,
            "lum_c": lum_c, "lum_bg": lum_bg,
            "role": role_idx, "tag": tag,
            "has_text": has_text, "is_text": is_text,
            "is_hero_media": is_hero_media, "is_iframe": is_iframe,
            "is_fixed": style.get("pos") in ("fixed", "sticky"),
            "ff": ff, "text_len": min(len(text), 4000),
            "depth": float(el.get("d") or 0.0),
        })

    if not raw_items:
        return None

    # Window to first 4 viewports, max 256 largest-area elements (same contract as verifier)
    win = [it for it in raw_items if it["y"] < VIEWPORTS * vh]
    if len(win) > N_MAX:
        win.sort(key=lambda it: -(it["w"] * it["h"]))
        win = win[:N_MAX]
    win.sort(key=lambda it: (it["y"], it["x"]))

    # --- 1. CLEAN STATIC GEOMETRY & TYPOGRAPHY (14 features) ---
    text_items = [it for it in win if it["is_text"]]
    fs_vals = sorted(it["fs"] for it in text_items)
    head_fs = [it["fs"] for it in win if it["role"] == 0]
    body_fs = sorted(it["fs"] for it in text_items if it["role"] != 0)

    if len(fs_vals) > 1:
        fs_min_robust = max(percentile(fs_vals, 0.05), 8.0)
        fs_max_robust = min(fs_vals[-1], 400.0)
        type_range = math.log2(max(fs_max_robust / fs_min_robust, 1.0))
    else:
        type_range = 0.0

    head_body_ratio = math.log2(max(head_fs) / max(percentile(body_fs, 0.5), 1.0)) if (head_fs and body_fs) else 0.0
    heading_scale = math.log2(max(head_fs) / 16.0) if head_fs else 0.0

    rounded_counts = {}
    for v in fs_vals:
        r = round(v * 2.0) / 2.0
        rounded_counts[r] = rounded_counts.get(r, 0) + 1
    total_fs = sum(rounded_counts.values())
    if len(rounded_counts) > 1 and total_fs > 0:
        probs = [c / total_fs for c in rounded_counts.values()]
        font_entropy = -sum(p * math.log(p) for p in probs) / math.log(len(probs))
    else:
        font_entropy = 0.0
    log_font_variety = math.log(max(len(rounded_counts), 1))

    # Fold coverages (true union, separated hero media vs text, excluding iframe!)
    fold_media_items = [it for it in win if it["is_hero_media"]]
    fold_text_items = [it for it in win if it["is_text"]]
    fold_ink_items = [it for it in win if it["is_text"] or it["is_hero_media"]]
    media_cov = union_fold_coverage(fold_media_items, vw, vh)
    text_cov = union_fold_coverage(fold_text_items, vw, vh)
    ink_cov = union_fold_coverage(fold_ink_items, vw, vh)

    # Also compute true hero layering ratio (clipped box sum / union) separately
    ink_sum = 0.0
    for it in fold_ink_items:
        vis_h = max(0.0, min(it["y"] + it["h"], vh) - max(it["y"], 0.0))
        vis_w = max(0.0, min(it["x"] + it["w"], vw) - max(it["x"], 0.0))
        ink_sum += vis_w * vis_h
    ink_sum_ratio = ink_sum / (vw * vh)
    fold_layer_ratio = math.log(max(ink_sum_ratio / max(ink_cov, 1e-3), 1.0))

    log_fold_media = math.log(media_cov + 1e-3)
    log_fold_text = math.log(text_cov + 1e-3)

    # True horizontal asymmetry (clip each box at vw/2 into left vs right area)
    top2 = [it for it in fold_ink_items if it["y"] < 2.0 * vh]
    left_area = right_area = total_mass = centered_sum = 0.0
    for it in top2:
        x0 = max(0.0, min(it["x"], vw))
        x1 = max(0.0, min(it["x"] + it["w"], vw))
        h = max(0.0, it["h"])
        lw = max(0.0, min(x1, vw / 2.0) - x0)
        rw = max(0.0, x1 - max(x0, vw / 2.0))
        left_area += lw * h
        right_area += rw * h
        m = it["w"] * it["h"]
        cx = it["x"] + it["w"] / 2.0
        total_mass += m
        if abs(cx - vw / 2.0) < 0.04 * vw:
            centered_sum += m
    asymmetry_true = abs(left_area - right_area) / (left_area + right_area) if (left_area + right_area) > 0 else 0.0
    centered_mass = centered_sum / total_mass if total_mass > 0 else 0.0

    # Equal-width rows (cards/media)
    card_idxs = [i for i, it in enumerate(win) if it["role"] in (3, 4)]
    in_row = find_equal_rows(win, vw, width_tol=2.0)
    equal_row_fraction = sum(1 for i in card_idxs if i in in_row) / len(card_idxs) if card_idxs else 0.0

    # Vertical gaps between heading / wide text blocks (true median + None if 0 gaps)
    blocks = [it for it in win if it["role"] == 0 or (it["role"] == 1 and it["is_text"] and it["w"] > 0.15 * vw)]
    blocks.sort(key=lambda it: it["y"])
    gaps = []
    if len(blocks) >= 2:
        max_bottom = blocks[0]["y"] + blocks[0]["h"]
        for blk in blocks[1:]:
            g = blk["y"] - max_bottom
            if g > 0:
                gaps.append(g)
            b = blk["y"] + blk["h"]
            if b > max_bottom:
                max_bottom = b
    gaps_sorted = sorted(gaps)
    gap_cv = (std(gaps) / mean(gaps)) if (len(gaps) > 1 and mean(gaps) > 0) else None
    log_median_gap = math.log(percentile(gaps_sorted, 0.5) / vh + 1e-3) if gaps_sorted else None

    card_heights = [win[i]["h"] for i in card_idxs]
    card_height_cv = (std(card_heights) / mean(card_heights)) if (len(card_heights) > 1 and mean(card_heights) > 0) else None

    # --- 2. RICH TYPOGRAPHY & STYLE FEATURES (also s=0, no scroll needed!) ---
    custom_font_count = sum(1 for f in font_families if is_custom_font(f))
    custom_font_flag = 1.0 if custom_font_count > 0 else 0.0
    log_scroll_depth = math.log(max(total_h / vh, 1.0)) if total_h > 0 else 0.0

    # Tight negative tracking (classic display/crafted typography cue)
    neg_ls_frac = sum(1 for it in text_items if it["ls"] is not None and it["ls"] <= -0.15) / len(text_items) if text_items else 0.0
    fw_distinct = len({round(it["fw"] / 100.0) * 100 for it in text_items})
    log_weight_variety = math.log(max(fw_distinct, 1))

    # Surface luminance & dark-mode / contrast cues
    bg_lums = [it["lum_bg"] for it in win if it["lum_bg"] is not None]
    bg_lum_std = std(bg_lums) if len(bg_lums) >= 2 else 0.0
    text_lums = [it["lum_c"] for it in text_items if it["lum_c"] is not None]
    text_lum_mean = mean(text_lums) if text_lums else 0.5

    # --- 3. SPATIOTEMPORAL KINETICS (full trace only) ---
    denom_k = float(max(n_vis_all, 1))
    anim_transform_frac = n_anim_transform / denom_k
    anim_opacity_frac = n_anim_opacity / denom_k
    local_motion_frac = n_local_motion / denom_k
    midpage_pin_frac = n_midpage_pin / denom_k
    log_parallax_diversity = math.log(1.0 + len(vel_buckets))
    has_webgl = 1.0 if (meta.get("renderingParadigm") in ("webgl", "webgl-canvas", "hybrid")) else 0.0
    cap_fonts = float((meta.get("capturedAssets") or {}).get("fonts") or 0)
    log_captured_fonts = math.log(1.0 + cap_fonts)

    features = {
        # Tier 1: Clean Static Geometry (14)
        "type_range": type_range,
        "head_body_ratio": head_body_ratio,
        "heading_scale": heading_scale,
        "font_entropy": font_entropy,
        "log_font_variety": log_font_variety,
        "log_fold_media": log_fold_media,
        "log_fold_text": log_fold_text,
        "fold_layer_ratio": fold_layer_ratio,
        "asymmetry_true": asymmetry_true,
        "centered_mass": centered_mass,
        "equal_row_fraction": equal_row_fraction,
        "gap_cv": gap_cv,
        "log_median_gap": log_median_gap,
        "card_height_cv": card_height_cv,
        # Tier 2: Static Style & Typography (6)
        "custom_font_flag": custom_font_flag,
        "log_scroll_depth": log_scroll_depth,
        "neg_tracking_frac": neg_ls_frac,
        "log_weight_variety": log_weight_variety,
        "bg_lum_std": bg_lum_std,
        "text_lum_mean": text_lum_mean,
        # Tier 3: Spatiotemporal Kinetics & Assets (7)
        "anim_transform_frac": anim_transform_frac,
        "anim_opacity_frac": anim_opacity_frac,
        "local_motion_frac": local_motion_frac,
        "midpage_pin_frac": midpage_pin_frac,
        "log_parallax_diversity": log_parallax_diversity,
        "has_webgl": has_webgl,
        "log_captured_fonts": log_captured_fonts,
    }

    return {
        "id": hashlib.sha1((url or source_path).encode("utf-8")).hexdigest()[:10],
        "url": url,
        "domain": domain_of(url, meta.get("slug") or ""),
        "slug": meta.get("slug") or os.path.basename(os.path.dirname(source_path)),
        "label": label,
        "source": source_path,
        "viewport": [vw, vh],
        "settled": settled,
        "n_elements": n_vis_all,
        "n_window": len(win),
        "dominant_font": dom_font,
        "fonts_seen": sorted(f for f in font_families if f)[:12],
        "features": features,
    }


def main():
    # Mode 1: single trace path -> JSON on stdout
    # Mode 2: --manifest <json> --root <repo_root> -> JSON list on stdout
    if len(sys.argv) >= 2 and sys.argv[1] == "--manifest":
        manifest_path = sys.argv[2]
        root = sys.argv[4] if len(sys.argv) >= 5 and sys.argv[3] == "--root" else "."
        recs = json.load(open(manifest_path)) if manifest_path != "-" else json.load(sys.stdin)
        out = []
        for rec in recs:
            src = rec.get("source") or ""
            full = src if os.path.isabs(src) else os.path.join(root, src)
            if not src or not os.path.isfile(full):
                continue
            try:
                trace = json.load(open(full, encoding="utf-8"))
                row = extract_features_from_trace(trace, source_path=src, label=rec.get("label") or "")
                if row:
                    row["bucket"] = rec.get("bucket") or ""
                    row["name"] = rec.get("name") or row["slug"]
                    out.append(row)
            except Exception as exc:
                sys.stderr.write(f"WARN skip {src}: {exc}\n")
        json.dump(out, sys.stdout)
        return

    if len(sys.argv) >= 2:
        path = sys.argv[1]
        trace = json.load(open(path, encoding="utf-8"))
        row = extract_features_from_trace(trace, source_path=path)
        print(json.dumps(row, indent=2))
        return

    sys.exit("Usage: extract_rich.py <trace.json> | --manifest <file|-> [--root <dir>]")


if __name__ == "__main__":
    main()
