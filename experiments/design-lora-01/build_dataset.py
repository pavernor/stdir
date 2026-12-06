#!/usr/bin/env python3
"""design-lora-01 — Extract semantic DesignBlueprint (design-intent/1.0) datasets
for QLoRA SFT + DPO from real curated ST-DIR traces & specs.

Trains a model to make DESIGN DECISIONS (typography hierarchy, color system,
spatial composition, anti-uniform rhythm, scroll choreography), NOT boilerplate code.
Strictly splits train vs held-out test by domain (80/20, deterministic seed).
"""
import glob
import hashlib
import json
import math
import os
import random
import re
import sys
from collections import Counter
from urllib.parse import urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "experiments", "verifier-05"))
import extract_rich as E

OUT_DIR = os.path.join(HERE, "data")

SYSTEM_PROMPT_DESIGN = (
    "You are an expert digital art director and spatiotemporal web design architect. "
    "Given a brand/content brief, output ONE valid JSON object conforming strictly to the "
    "`design-intent/1.0` schema. Make deliberate, high-craft design decisions: disciplined "
    "typographic scale with strong display-to-body contrast and tight display tracking, "
    "distinctive authentic typeface pairing (never generic Arial/Roboto/Bootstrap defaults), "
    "coherent palette with intentional surface contrast, strong above-the-fold visual anchor, "
    "asymmetric/editorial section rhythm (avoiding uniform 3-column SaaS card rows), and "
    "purposeful scroll choreography. Output ONLY valid JSON — no markdown fences, no commentary."
)

SYSTEM_PROMPT_UPGRADE = (
    "You are an expert digital art director upgrading a collapsed generic/template webpage "
    "blueprint into a distinctive, high-craft `design-intent/1.0` blueprint using structured "
    "craft-verifier critique. Preserve the brand's content intent while decisively fixing "
    "typographic scale, font discipline, hero visual presence, layout rhythm, and scroll "
    "choreography. Output ONLY valid JSON — no markdown fences, no commentary."
)

DESIGN_SCHEMA_SUMMARY = (
    "Required keys: version ('design-intent/1.0'), archetype, artDirection, "
    "theme {surfaceMode, colors {ground, surface, ink, muted, accent}, "
    "typography {displayFamily, bodyFamily, scalePx[], scaleRatio, displayWeight, bodyWeight, displayTrackingEm}}, "
    "composition {scrollDepthScreens, heroStrategy, aboveFoldMediaRatio, antiUniformGrid, sectionGapPx, "
    "sections[{id, role, layout, heightScreens, surface, headlinePx, headline, subcopy, hasMedia, mediaStyle, cardCount, equalRowGrid, motion}]}, "
    "kinetics {paradigm, motionDensity, hasMidpagePin, parallaxLayers}."
)


def domain_of(url):
    h = urlsplit(url or "").netloc.lower().split(":")[0]
    return h[4:] if h.startswith("www.") else h


def clean_text(s, limit=120):
    if not s:
        return ""
    s = re.sub(r"\s+", " ", str(s)).strip()
    return s[:limit]


def hex_or_default(c, fallback):
    if not c or not isinstance(c, str):
        return fallback
    s = c.strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", s):
        return s.lower()
    if re.fullmatch(r"#[0-9a-fA-F]{3}", s):
        return "#" + "".join(ch * 2 for ch in s[1:]).lower()
    m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)", s)
    if m:
        r, g, b = (min(255, max(0, int(x))) for x in m.groups())
        return f"#{r:02x}{g:02x}{b:02x}"
    return fallback


def shift_hex(hex_col, delta):
    r = max(0, min(255, int(hex_col[1:3], 16) + delta))
    g = max(0, min(255, int(hex_col[3:5], 16) + delta))
    b = max(0, min(255, int(hex_col[5:7], 16) + delta))
    return f"#{r:02x}{g:02x}{b:02x}"


def mix_hex(a, b, t=0.5):
    ar, ag, ab = int(a[1:3], 16), int(a[3:5], 16), int(a[5:7], 16)
    br, bg, bb = int(b[1:3], 16), int(b[3:5], 16), int(b[5:7], 16)
    r = int(round(ar * (1 - t) + br * t))
    g = int(round(ag * (1 - t) + bg * t))
    bl = int(round(ab * (1 - t) + bb * t))
    return f"#{r:02x}{g:02x}{bl:02x}"


def is_dark_hex(hex_col):
    lum = E.luminance(hex_col)
    return (lum is not None) and (lum < 0.45)


def infer_archetype(url, title, paradigm, scroll_screens, has_media, is_dark):
    txt = f"{url} {title}".lower()
    if any(k in txt for k in ("studio", "agency", "creative", "design", "digital", "media", "film", "production")):
        return "editorial_studio"
    if any(k in txt for k in ("app", "ai", "cloud", "dev", "linear", "stripe", "resend", "supabase", "raycast", "platform", "software")):
        return "minimalist_saas" if not has_media or scroll_screens < 9 else "product_showcase"
    if any(k in txt for k in ("story", "journal", "history", "museum", "archive", "festival", "awards", "tour")):
        return "interactive_story"
    if any(k in txt for k in ("portfolio", "photo", "architect", "music", "band", "art")):
        return "portfolio"
    if any(k in txt for k in ("luxury", "cartier", "beauty", "fashion", "cars", "shop", "bespoke")):
        return "luxury_brand"
    if paradigm in ("webgl-canvas", "hybrid"):
        return "interactive_story"
    return "editorial_studio" if is_dark else "product_showcase"


def extract_sections_from_trace(trace, stdir_raw, vw, vh, total_h, ground_dark, display_max):
    """Distill a page into 4–7 clean semantic design sections (no raw pixel spam)."""
    els = [e for e in (trace.get("elements") or []) if not e.get("hid") and E.ever_visible(e)]
    # Collect headings and readable text snippets sorted by y
    texts = []
    media_ys = []
    for e in els:
        rect = e.get("rect") or [0, 0, 0, 0]
        x, y, w, h = (float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3]))
        if w < 10 or h < 10:
            continue
        tag = (e.get("tag") or "").lower()
        role = e.get("role") or "container"
        st = e.get("style") or {}
        fs = E.parse_number(st.get("fs")) or 16.0
        txt = clean_text(e.get("text") or "", 90)
        states = e.get("states") or []
        has_t = any("t" in s for s in states)
        has_o = len({s.get("o", 1.0) for s in states}) >= 2
        has_p = any(s.get("p") for s in states) and y >= 120
        if tag in E.HERO_MEDIA_TAGS and w * h > 18000:
            media_ys.append((y, w, h, tag))
        if txt and len(txt) >= 3:
            texts.append({
                "y": y, "x": x, "w": w, "h": h, "fs": fs, "role": role,
                "text": txt, "has_t": has_t, "has_o": has_o, "has_p": has_p,
            })

    texts.sort(key=lambda t: (t["y"], -t["fs"]))
    n_screens = max(3.0, min(14.0, (total_h / vh) if total_h > 0 else 5.0))
    n_secs = max(4, min(7, int(round(n_screens * 0.65))))
    band_h = max(vh, (total_h or (n_secs * vh)) / n_secs)

    # Pull semantic role hints from stdir-llm-raw if available
    llm_roles = []
    if stdir_raw and isinstance(stdir_raw.get("root"), dict):
        for ch in (stdir_raw["root"].get("children") or []):
            r = (ch.get("id") or ch.get("role") or "").lower()
            llm_roles.append(r)

    role_cycle = ["editorial", "showcase", "feature_split", "gallery", "statement"]
    layout_map = {
        "hero": "full_bleed_overlay",
        "editorial": "editorial_stack",
        "showcase": "staggered_bento",
        "feature_split": "asymmetric_split",
        "gallery": "staggered_bento",
        "statement": "sticky_narrative",
        "footer": "editorial_stack",
    }

    sections = []
    used_headlines = set()
    for idx in range(n_secs):
        y0 = idx * band_h
        y1 = (idx + 1) * band_h
        band_txt = [t for t in texts if y0 <= t["y"] < y1]
        band_med = [m for m in media_ys if y0 <= m[0] < y1]

        if idx == 0:
            role = "hero"
        elif idx == n_secs - 1:
            role = "footer"
        else:
            hint = llm_roles[idx] if idx < len(llm_roles) else ""
            if "gallery" in hint or "work" in hint or "project" in hint:
                role = "gallery"
            elif "feature" in hint or "service" in hint:
                role = "feature_split"
            elif "stat" in hint or "metric" in hint or "about" in hint:
                role = "editorial"
            else:
                role = role_cycle[(idx - 1) % len(role_cycle)]

        # Pick strongest headline + subcopy in band
        hl_cand = sorted(band_txt, key=lambda t: (-t["fs"], t["y"]))
        hl_item = next((t for t in hl_cand if t["text"] not in used_headlines and len(t["text"]) >= 4), None)
        headline = hl_item["text"] if hl_item else (
            clean_text((trace.get("metadata") or {}).get("title") or "Featured Work", 60) if idx == 0
            else ("Get in Touch" if idx == n_secs - 1 else f"Section {idx + 1}")
        )
        used_headlines.add(headline)
        sub_item = next((t for t in band_txt if t["text"] != headline and len(t["text"]) >= 12), None)
        subcopy = sub_item["text"] if sub_item else ""

        hl_px = round(hl_item["fs"], 1) if hl_item else (round(display_max, 1) if idx == 0 else round(max(28.0, display_max * 0.45), 1))
        hl_px = max(20.0, min(180.0, hl_px))
        if idx == 0:
            hl_px = max(hl_px, min(160.0, display_max))

        has_media = len(band_med) > 0 or (idx == 0 and len(media_ys) > 0)
        if not has_media:
            media_style = "none"
        elif idx == 0 and any(m[1] >= 0.75 * vw for m in band_med):
            media_style = "full_bleed"
        elif any(m[3] == "canvas" for m in band_med):
            media_style = "canvas_3d"
        elif any(m[2] > m[1] * 1.15 for m in band_med):
            media_style = "tall_portrait"
        else:
            media_style = "asymmetric_frame"

        if any(t["has_p"] for t in band_txt):
            motion = "sticky_pin"
        elif any(t["has_t"] for t in band_txt):
            motion = "parallax_scrub" if idx < n_secs - 1 else "transform_enter"
        elif any(t["has_o"] for t in band_txt):
            motion = "opacity_reveal"
        else:
            motion = "opacity_reveal" if idx in (0, 1) else "static"

        if idx == 0:
            layout = "full_bleed_overlay" if media_style in ("full_bleed", "canvas_3d") else (
                "monumental_type_stage" if hl_px >= 72 else "asymmetric_split"
            )
            surface = "ground"
        elif idx == n_secs - 1:
            layout = "editorial_stack"
            surface = "inverted" if not ground_dark else "surface"
        else:
            layout = layout_map[role]
            surface = "surface" if idx % 2 == 1 else "ground"

        card_count = min(4, len(band_med)) if role in ("showcase", "gallery") else (2 if role == "feature_split" else 0)
        sections.append({
            "id": f"sec_{idx}_{role}",
            "role": role,
            "layout": layout,
            "heightScreens": round(max(0.55, min(1.8, band_h / vh)), 2),
            "surface": surface,
            "headlinePx": round(hl_px, 1),
            "headline": headline,
            "subcopy": subcopy,
            "hasMedia": has_media,
            "mediaStyle": media_style,
            "cardCount": card_count,
            "equalRowGrid": False,
            "motion": motion,
        })
    return sections


def build_curated_blueprint(trace_path):
    trace = json.load(open(trace_path, encoding="utf-8"))
    meta = trace.get("metadata") or {}
    url = (meta.get("url") or "").strip()
    if not url:
        return None
    title = clean_text(meta.get("title") or domain_of(url), 90)
    vp = meta.get("viewport") or [1440, 900]
    vw, vh = float(vp[0]), float(vp[1])
    total_h = float(meta.get("totalScrollHeight") or vh * 5.0)

    base_dir = os.path.dirname(trace_path)
    stdir = None
    stdir_raw = None
    if os.path.isfile(os.path.join(base_dir, "stdir.json")):
        try:
            stdir = json.load(open(os.path.join(base_dir, "stdir.json"), encoding="utf-8"))
        except Exception:
            pass
    if os.path.isfile(os.path.join(base_dir, "stdir-llm-raw.json")):
        try:
            stdir_raw = json.load(open(os.path.join(base_dir, "stdir-llm-raw.json"), encoding="utf-8"))
        except Exception:
            pass

    rich = E.extract_features_from_trace(trace, source_path=trace_path, label="curated")
    if not rich:
        return None
    f = rich["features"]

    # Colors from stdir.json if available, else inferred from trace
    th = (stdir or {}).get("theme") or {}
    cols = th.get("colors") or {}
    ground = hex_or_default(cols.get("ground"), "#0d0d0f" if (f["text_lum_mean"] > 0.55) else "#f7f6f2")
    dark = is_dark_hex(ground)
    ink = hex_or_default(cols.get("ink"), "#f4f3ef" if dark else "#111113")
    # Ensure readable contrast between ground & ink
    lg, li = E.luminance(ground) or 0.5, E.luminance(ink) or 0.5
    if abs(lg - li) < 0.25:
        ink = "#f4f3ef" if dark else "#111113"
    accent = hex_or_default(cols.get("accent"), "#d95d39" if dark else "#1a1a1c")
    surface = shift_hex(ground, 16 if dark else -10)
    muted = mix_hex(ink, ground, 0.42)

    # Typography: disciplined scale (4–6 clean levels) + authentic family
    typo = th.get("typography") or {}
    dom_font = (meta.get("dominantFontFamily") or "").split(",")[0].strip().strip('"').strip("'")
    disp_fam = (typo.get("displayFamily") or dom_font or "Syne").strip()
    body_fam = (typo.get("bodyFamily") or dom_font or disp_fam or "Plus Jakarta Sans").strip()
    if disp_fam.lower() in ("", "sans-serif", "serif", "arial", "helvetica"):
        disp_fam = "Syne"
    if body_fam.lower() in ("", "sans-serif", "serif", "arial", "helvetica"):
        body_fam = "Plus Jakarta Sans"

    raw_scale = sorted({round(float(x), 1) for x in (typo.get("typeScale") or []) if 10 <= float(x) <= 260})
    if len(raw_scale) < 3:
        # Derive from trace elements
        fs_all = sorted({
            round(E.parse_number((e.get("style") or {}).get("fs")) or 16.0, 1)
            for e in (trace.get("elements") or [])
            if not e.get("hid") and 10 <= (E.parse_number((e.get("style") or {}).get("fs")) or 16.0) <= 260
        })
        raw_scale = fs_all or [14.0, 18.0, 36.0, 88.0]
    # Condense into a disciplined 5-step scale preserving min/body/mid/subhead/display
    if len(raw_scale) > 6:
        idxs = [0, len(raw_scale) // 4, len(raw_scale) // 2, (3 * len(raw_scale)) // 4, len(raw_scale) - 1]
        scale_px = sorted({raw_scale[i] for i in idxs})
    else:
        scale_px = raw_scale
    scale_ratio = round(scale_px[-1] / max(scale_px[0], 10.0), 2)

    # Estimate display tracking & weights from trace
    neg_tr = f.get("neg_tracking_frac") or 0.0
    disp_tracking = -0.035 if neg_tr >= 0.2 else (-0.02 if scale_px[-1] >= 56 else -0.01)

    scroll_screens = round(max(3.5, min(14.0, total_h / vh)), 1)
    media_cov = round(max(0.0, min(1.0, math.exp(f["log_fold_media"]) - 1e-3)), 2)
    paradigm = meta.get("renderingParadigm") or "dom"
    if paradigm not in ("dom", "hybrid", "webgl-canvas"):
        paradigm = "dom"

    sections = extract_sections_from_trace(trace, stdir_raw, vw, vh, total_h, dark, scale_px[-1])
    hero_strategy = sections[0]["layout"] if sections else "full_bleed_overlay"
    archetype = infer_archetype(url, title, paradigm, scroll_screens, media_cov > 0.3, dark)

    anim_score = (f["anim_transform_frac"] or 0.0) + (f["anim_opacity_frac"] or 0.0)
    motion_density = "expressive" if anim_score >= 0.12 else ("subtle" if anim_score >= 0.02 else "minimal")
    has_pin = bool((f["midpage_pin_frac"] or 0.0) > 0.005)
    parallax_layers = max(1 if anim_score >= 0.05 else 0, min(5, int(round(math.exp(f["log_parallax_diversity"]) - 1))))

    surface_mode = "dark" if dark else ("high_contrast" if (f["bg_lum_std"] or 0) > 0.25 else "light")
    gap_px = int(round(max(80.0, min(260.0, (math.exp(f["log_median_gap"]) if f["log_median_gap"] is not None else 0.14) * vh))))

    art_dir = (
        f"{archetype.replace('_', ' ').title()} in {surface_mode} palette ({ground}/{accent}), "
        f"anchoring {disp_fam} at {scale_ratio:.1f}x display contrast with {hero_strategy.replace('_', ' ')} "
        f"and {motion_density} scroll choreography across {len(sections)} sections."
    )

    blueprint = {
        "version": "design-intent/1.0",
        "archetype": archetype,
        "artDirection": art_dir,
        "theme": {
            "surfaceMode": surface_mode,
            "colors": {
                "ground": ground,
                "surface": surface,
                "ink": ink,
                "muted": muted,
                "accent": accent,
            },
            "typography": {
                "displayFamily": disp_fam,
                "bodyFamily": body_fam,
                "scalePx": scale_px,
                "scaleRatio": scale_ratio,
                "displayWeight": 500 if scale_px[-1] >= 64 else 600,
                "bodyWeight": 400,
                "displayTrackingEm": disp_tracking,
            },
        },
        "composition": {
            "scrollDepthScreens": scroll_screens,
            "heroStrategy": hero_strategy,
            "aboveFoldMediaRatio": media_cov,
            "antiUniformGrid": True,
            "sectionGapPx": gap_px,
            "sections": sections,
        },
        "kinetics": {
            "paradigm": paradigm,
            "motionDensity": motion_density,
            "hasMidpagePin": has_pin,
            "parallaxLayers": parallax_layers,
        },
    }

    # Construct a ZERO-LEAKAGE Design Brief (content & intent ONLY — no hex, no fonts, no px sizes!)
    section_topics = [f"{s['role']}: \"{s['headline']}\"" + (f" ({s['subcopy'][:50]})" if s["subcopy"] else "") for s in sections]
    brief = (
        f"Brand / Page Title: {title}\n"
        f"Category: {archetype.replace('_', ' ')}\n"
        f"Content Outline ({len(sections)} sections):\n"
        + "\n".join(f"  - {t}" for t in section_topics)
        + f"\nDesign Goal: Create a memorable, bespoke web design blueprint (`design-intent/1.0`) "
        f"for this brand that avoids generic SaaS/Bootstrap templates.\n"
        f"Schema: {DESIGN_SCHEMA_SUMMARY}"
    )
    return {
        "domain": domain_of(url),
        "url": url,
        "title": title,
        "trace_path": trace_path,
        "brief": brief,
        "blueprint": blueprint,
    }


def make_generic_rejected(curated_bp, variant=0):
    """Create a realistic collapsed 'house UI' or 'flat corporate template' blueprint
    for the SAME brand content — mirroring real generic template measurements from verifier-04/05."""
    bp = json.loads(json.dumps(curated_bp))
    if variant == 0:
        # Variant 0: Classic AI / SaaS House-UI collapse (indigo buttons, white bg, 3-col uniform grid, narrow type)
        bp["artDirection"] = "Standard SaaS landing page with centered hero, indigo primary buttons, and symmetric three-column feature cards."
        bp["theme"] = {
            "surfaceMode": "light",
            "colors": {"ground": "#ffffff", "surface": "#f8fafc", "ink": "#0f172a", "muted": "#64748b", "accent": "#4f46e5"},
            "typography": {
                "displayFamily": "Roboto",
                "bodyFamily": "Roboto",
                "scalePx": [11, 12, 13, 14, 15, 16, 18, 20, 24, 30, 36],
                "scaleRatio": 3.27,
                "displayWeight": 700,
                "bodyWeight": 400,
                "displayTrackingEm": 0.0,
            },
        }
        bp["composition"]["scrollDepthScreens"] = 2.8
        bp["composition"]["heroStrategy"] = "centered_text_cta"
        bp["composition"]["aboveFoldMediaRatio"] = 0.12
        bp["composition"]["antiUniformGrid"] = False
        bp["composition"]["sectionGapPx"] = 48
    else:
        # Variant 1: Flat Bootstrap / WordPress corporate template
        bp["artDirection"] = "Standard Bootstrap corporate template with compact blue header, uniform boxed cards, and static document flow."
        bp["theme"] = {
            "surfaceMode": "light",
            "colors": {"ground": "#ffffff", "surface": "#f3f4f6", "ink": "#1f2937", "muted": "#6b7280", "accent": "#2563eb"},
            "typography": {
                "displayFamily": "Open Sans",
                "bodyFamily": "Arial",
                "scalePx": [12, 13, 14, 15, 16, 18, 21, 24, 28, 32],
                "scaleRatio": 2.67,
                "displayWeight": 700,
                "bodyWeight": 400,
                "displayTrackingEm": 0.0,
            },
        }
        bp["composition"]["scrollDepthScreens"] = 2.4
        bp["composition"]["heroStrategy"] = "boxed_header"
        bp["composition"]["aboveFoldMediaRatio"] = 0.08
        bp["composition"]["antiUniformGrid"] = False
        bp["composition"]["sectionGapPx"] = 40

    # Collapse sections into uniform 3-column static blocks
    for i, sec in enumerate(bp["composition"]["sections"]):
        sec["heightScreens"] = 0.65 if i == 0 else 0.5
        sec["surface"] = "ground" if i % 2 == 0 else "surface"
        sec["headlinePx"] = 36.0 if i == 0 else 24.0
        sec["hasMedia"] = (i == 0 and variant == 0)
        sec["mediaStyle"] = "small_thumbnail" if sec["hasMedia"] else "none"
        sec["layout"] = "uniform_three_col_grid" if 0 < i < len(bp["composition"]["sections"]) - 1 else "centered_stack"
        sec["cardCount"] = 3 if 0 < i < len(bp["composition"]["sections"]) - 1 else 0
        sec["equalRowGrid"] = (sec["cardCount"] == 3)
        sec["motion"] = "static"

    bp["kinetics"] = {
        "paradigm": "dom",
        "motionDensity": "minimal",
        "hasMidpagePin": False,
        "parallaxLayers": 0,
    }
    return bp


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    candidates = (
        glob.glob(os.path.join(ROOT, "runs/bench3/*/trace.json")) +
        glob.glob(os.path.join(ROOT, "runs/bench4/*/trace.json")) +
        glob.glob(os.path.join(ROOT, "runs/cohort75/*/trace.json")) +
        glob.glob(os.path.join(ROOT, "runs/cohort-new/*/trace.json")) +
        glob.glob(os.path.join(ROOT, "runs/demo/*/trace.json")) +
        glob.glob(os.path.join(ROOT, "runs/stage*/traces/*/trace.json")) +
        glob.glob(os.path.join(ROOT, "runs/stage*/*/trace.json"))
    )

    best_by_dom = {}
    for p in sorted(set(candidates)):
        if any(bad in p for bad in ("candidate-", "direct", "control", "axiom-power-template")):
            continue
        try:
            d = json.load(open(p, encoding="utf-8"))
            m = d.get("metadata") or {}
            url = (m.get("url") or "").strip()
            if not url or url.startswith(("http://127.", "http://localhost", "file:")):
                continue
            els = d.get("elements") or []
            if len(els) < 25:
                continue
            dm = domain_of(url)
            if "template" in dm or "webflow" in dm or "framer.website" in dm:
                continue
            has_stdir = os.path.isfile(os.path.join(os.path.dirname(p), "stdir.json"))
            has_raw = os.path.isfile(os.path.join(os.path.dirname(p), "stdir-llm-raw.json"))
            rank = (bool(m.get("settledGeometry")), has_raw, has_stdir, len(els))
            prev = best_by_dom.get(dm)
            if prev is None or rank > prev[0]:
                best_by_dom[dm] = (rank, p)
        except Exception:
            continue

    items = []
    for dm in sorted(best_by_dom):
        rec = build_curated_blueprint(best_by_dom[dm][1])
        if rec:
            items.append(rec)

    # Deterministic 80/20 split strictly by domain (held-out test domains NEVER seen in training!)
    rng = random.Random(2026)
    shuffled = list(items)
    rng.shuffle(shuffled)
    n_test = max(18, int(round(len(shuffled) * 0.2)))
    test_items = sorted(shuffled[:n_test], key=lambda x: x["domain"])
    train_items = sorted(shuffled[n_test:], key=lambda x: x["domain"])

    # Build SFT dataset (Task A: Brief -> Blueprint + Task B: Generic+Critique -> Upgraded Blueprint)
    sft_rows = []
    for it in train_items:
        target_json = json.dumps(it["blueprint"], ensure_ascii=False)
        # Task A: From scratch
        sft_rows.append({
            "task": "brief_to_blueprint",
            "domain": it["domain"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT_DESIGN},
                {"role": "user", "content": it["brief"]},
                {"role": "assistant", "content": target_json},
            ],
        })
        # Task B: Critique & Upgrade generic collapsed spec
        gen_bp = make_generic_rejected(it["blueprint"], variant=0 if hash(it["domain"]) % 2 == 0 else 1)
        critique_prompt = (
            f"{it['brief']}\n\n"
            f"CURRENT GENERIC BLUEPRINT (scored GENERIC by craft-verifier):\n"
            f"{json.dumps(gen_bp, ensure_ascii=False)}\n\n"
            f"CRAFT-VERIFIER CRITIQUE:\n"
            f"- custom_font_flag: Using generic system/template font ({gen_bp['theme']['typography']['displayFamily']}); switch to an authentic display typeface.\n"
            f"- type_range & log_font_variety: Scale ratio ({gen_bp['theme']['typography']['scaleRatio']}x) is flat across {len(gen_bp['theme']['typography']['scalePx'])} messy sizes; condense to 4–6 disciplined levels with bold display contrast.\n"
            f"- equal_row_fraction: Repeated uniform 3-column card rows detected; break into asymmetric/editorial composition.\n"
            f"- log_fold_media & kinetics: Above-the-fold lacks visual anchor and scroll motion is static; establish strong hero media/type hierarchy and purposeful scroll choreography.\n\n"
            f"Emit the upgraded `design-intent/1.0` JSON blueprint only."
        )
        sft_rows.append({
            "task": "upgrade_generic",
            "domain": it["domain"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT_UPGRADE},
                {"role": "user", "content": critique_prompt},
                {"role": "assistant", "content": target_json},
            ],
        })

    # Build DPO dataset (2 realistic generic rejected variants per train brief)
    dpo_rows = []
    for it in train_items:
        chosen_json = json.dumps(it["blueprint"], ensure_ascii=False)
        for v in (0, 1):
            rej_json = json.dumps(make_generic_rejected(it["blueprint"], variant=v), ensure_ascii=False)
            dpo_rows.append({
                "domain": it["domain"],
                "variant": v,
                "prompt": [
                    {"role": "system", "content": SYSTEM_PROMPT_DESIGN},
                    {"role": "user", "content": it["brief"]},
                ],
                "chosen": [{"role": "assistant", "content": chosen_json}],
                "rejected": [{"role": "assistant", "content": rej_json}],
            })

    # Held-out test briefs (NEVER in SFT or DPO!)
    test_rows = []
    for it in test_items:
        test_rows.append({
            "domain": it["domain"],
            "url": it["url"],
            "title": it["title"],
            "system": SYSTEM_PROMPT_DESIGN,
            "brief": it["brief"],
            "reference_blueprint": it["blueprint"],
        })

    def write_jsonl(path, rows):
        with open(path, "w", encoding="utf-8") as fh:
            for r in rows:
                fh.write(json.dumps(r, ensure_ascii=False) + "\n")

    write_jsonl(os.path.join(OUT_DIR, "sft_train.jsonl"), sft_rows)
    write_jsonl(os.path.join(OUT_DIR, "dpo_train.jsonl"), dpo_rows)
    write_jsonl(os.path.join(OUT_DIR, "heldout_test.jsonl"), test_rows)

    summary = {
        "total_unique_curated_domains": len(items),
        "train_domains": len(train_items),
        "heldout_test_domains": len(test_items),
        "sft_examples": len(sft_rows),
        "dpo_pairs": len(dpo_rows),
        "archetypes": dict(Counter(it["blueprint"]["archetype"] for it in items)),
        "avg_blueprint_chars": int(sum(len(json.dumps(it["blueprint"])) for it in items) / max(len(items), 1)),
        "heldout_domains_list": [it["domain"] for it in test_items],
    }
    with open(os.path.join(OUT_DIR, "dataset_summary.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
